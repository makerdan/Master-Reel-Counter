import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  splitSqlStatements,
  stripSqlComments,
  validateMigrationSet,
} from "../validate-schema.mjs";

async function writeMigrationFixture(directory, fileName, sql) {
  await mkdir(resolve(directory, "meta"), { recursive: true });
  const tag = fileName.replace(/\.sql$/, "");
  await Promise.all([
    writeFile(resolve(directory, "meta/_journal.json"), JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: [{ idx: 0, version: "7", when: 1, tag, breakpoints: true }],
    })),
    writeFile(resolve(directory, fileName), sql),
  ]);
}

async function assertMigrationAccepted(sql) {
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-accepted-"));
  const fileName = "0001_supported_forms.sql";
  try {
    await writeMigrationFixture(directory, fileName, sql);
    const result = validateMigrationSet({
      migrationsPath: directory,
      journalPath: resolve(directory, "meta/_journal.json"),
    });
    assert.deepEqual(result.migrations, [fileName]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function assertMigrationRejected(fileName, sql, expectedError) {
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-rejected-"));
  try {
    await writeMigrationFixture(directory, fileName, sql);
    assert.throws(
      () => validateMigrationSet({
        migrationsPath: directory,
        journalPath: resolve(directory, "meta/_journal.json"),
      }),
      (error) => {
        assert.match(error.message, new RegExp(fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        assert.match(error.message, expectedError);
        return true;
      },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("tracked migrations validate with the 0033 migrations in journal order", async () => {
  const migrationsPath = resolve(import.meta.dirname, "../../migrations");
  const journal = JSON.parse(await readFile(resolve(migrationsPath, "meta/_journal.json"), "utf8"));
  const expected = [
    "0033_add_storage_cleanup_retries",
    "0033_reliable_profile_image_cleanup",
  ];
  const result = validateMigrationSet({ migrationsPath });
  assert.deepEqual(
    result.migrations.filter((name) => name.startsWith("0033_")),
    expected.map((tag) => `${tag}.sql`),
  );
  assert.deepEqual(journal.samePrefixOrder.find((group) => group.includes(expected[0])), expected);

  // Negative control: only the declaration is removed, never the tracked journal.
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-real-order-"));
  try {
    journal.samePrefixOrder = journal.samePrefixOrder.filter((group) => !group.includes(expected[0]));
    const journalPath = resolve(directory, "_journal.json");
    await writeFile(journalPath, JSON.stringify(journal));
    assert.throws(
      () => validateMigrationSet({ migrationsPath, journalPath }),
      /duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("duplicate migration prefixes require a declaration matching journal order", async (t) => {
  const tags = ["0033_first", "0033_second"];
  for (const [name, declaration, accepted] of [
    ["matching declaration passes", [tags], true],
    ["missing declaration fails", undefined, false],
    ["reversed declaration fails", [[...tags].reverse()], false],
  ]) {
    await t.test(name, async () => {
      const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-prefix-order-"));
      try {
        await mkdir(resolve(directory, "meta"));
        await Promise.all(tags.map((tag) => writeFile(
          resolve(directory, `${tag}.sql`),
          `CREATE TABLE "${tag}" ("id" integer);`,
        )));
        await writeFile(resolve(directory, "meta/_journal.json"), JSON.stringify({
          version: "7",
          dialect: "postgresql",
          ...(declaration === undefined ? {} : { samePrefixOrder: declaration }),
          entries: tags.map((tag, idx) => ({
            idx, version: "7", when: idx + 1, tag, breakpoints: true,
          })),
        }));
        const validate = () => validateMigrationSet({ migrationsPath: directory });
        if (accepted) {
          assert.deepEqual(validate().migrations, tags.map((tag) => `${tag}.sql`));
        } else {
          assert.throws(validate, /duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order/);
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});

test("migration parser accepts quoted identifiers, nested comments, and nested parentheses", async () => {
  await assertMigrationAccepted(`
    /* Header comment with nesting: /* inner */ still outer. */
    CREATE TABLE "Odd.Schema"."table ""with"" spaces" (
      "value" text DEFAULT $$semi; -- not a comment /* still body */$$,
      "depth" integer CHECK ((("depth" > 0) AND ("depth" < 10)))
    );
    -- comments may separate SQL tokens:
    ALTER /* outer /* nested */ done */ TABLE
      "Odd.Schema"."table ""with"" spaces"
      ADD COLUMN "new""value" text;
    DO $migration$
    BEGIN
      PERFORM 'semicolon; and -- text' || (SELECT 'inner'::text);
      -- A procedural comment and semicolon are inside the body.
      PERFORM 1;
    END
    $migration$;
    BEGIN;
    SET LOCAL statement_timeout = '30s';
    COMMIT;
  `);
});

test("migration lexer preserves ordinary and E strings and exposes later statements", async () => {
  const sql = String.raw`
    CREATE TABLE migration_literals (
      ordinary text DEFAULT 'semi; -- stays /* stays */ and '' quote',
      ordinary_escaped text DEFAULT 'escaped quote: \' ; -- stays /* stays */',
      escaped text DEFAULT E'escaped quote: \' ; -- stays /* stays */'
    );
    /* this real comment contains ; and a quote: ' */
    ALTER TABLE migration_literals ADD COLUMN later integer;
  `;
  const fileName = "0001_quoted_literals.sql";
  const statements = splitSqlStatements(sql, fileName);

  assert.equal(statements.length, 2);
  assert.match(statements[0], /DEFAULT 'semi; -- stays \/\* stays \*\/ and '' quote'/);
  assert.match(statements[0], /DEFAULT 'escaped quote: \\' ; -- stays \/\* stays \*\//);
  assert.match(statements[0], /DEFAULT E'escaped quote: \\' ; -- stays \/\* stays \*\/'/);
  assert.match(statements[1], /ADD COLUMN later integer/);
  assert.doesNotMatch(statements[1], /this real comment/);
  assert.doesNotMatch(stripSqlComments(sql, fileName), /this real comment/);
  assert.match(stripSqlComments(sql, fileName), /-- stays \/\* stays \*\//);
  await assertMigrationAccepted(sql);
});

test("both migration lexer paths reject malformed quotes and comments with filenames", async (t) => {
  const cases = [
    [
      "unterminated ordinary string",
      "CREATE TABLE t (value text DEFAULT 'unfinished; ALTER TABLE t ADD COLUMN later integer;",
      /unterminated quoted literal/,
    ],
    [
      "unterminated E string",
      String.raw`CREATE TABLE t (value text DEFAULT E'unfinished \'; ALTER TABLE t ADD COLUMN later integer;`,
      /unterminated quoted literal/,
    ],
    [
      "unterminated block comment",
      "CREATE TABLE t (value text); /* unfinished",
      /unterminated block comment/,
    ],
    [
      "unterminated dollar quote",
      "DO $body$ BEGIN; ALTER TABLE t ADD COLUMN later integer;",
      /unterminated dollar-quoted body/,
    ],
  ];

  for (const [name, sql, expectedError] of cases) {
    await t.test(name, async () => {
      for (const lex of [stripSqlComments, splitSqlStatements]) {
        assert.throws(
          () => lex(sql, "0001_malformed_lexical_input.sql"),
          (error) => {
            assert.match(error.message, /0001_malformed_lexical_input\.sql/);
            assert.match(error.message, expectedError);
            return true;
          },
        );
      }
      await assertMigrationRejected(
        "0001_malformed_lexical_input.sql",
        sql,
        expectedError,
      );
    });
  }
});

test("migration parser rejects unsupported or incomplete statement shapes with filenames", async (t) => {
  const cases = [
    ["0001_select.sql", 'SELECT "value" FROM "contracts";', /unsupported or malformed SQL statement/],
    ["0002_with.sql", "WITH recent AS (SELECT 1) DELETE FROM contracts;", /unsupported or malformed SQL statement/],
    ["0003_create.sql", "CREATE TABLE;", /incomplete CREATE statement/],
    ["0004_alter.sql", 'ALTER TABLE "contracts";', /incomplete ALTER statement/],
    ["0005_insert.sql", 'INSERT INTO "contracts";', /incomplete INSERT statement/],
    ["0006_update.sql", 'UPDATE "contracts" "value" = 1;', /incomplete UPDATE statement/],
    ["0007_dollar.sql", "DO $migration$ BEGIN;", /unterminated dollar-quoted body/],
    ["0008_parentheses.sql", "CREATE TABLE contracts (id integer));", /unmatched closing parenthesis/],
    ["0009_create_body.sql", 'CREATE TABLE "contracts";', /incomplete CREATE statement/],
    ["0010_alter_action.sql", 'ALTER TABLE "contracts" ADD;', /incomplete ALTER statement/],
    ["0011_insert_values.sql", 'INSERT INTO "contracts" VALUES;', /incomplete INSERT statement/],
    ["0012_update_assignment.sql", 'UPDATE "contracts" SET "value" =;', /incomplete UPDATE statement/],
  ];

  for (const [fileName, sql, expectedError] of cases) {
    await t.test(fileName, async () => {
      await assertMigrationRejected(fileName, sql, expectedError);
    });
  }
});

test("repository 0033 journal order is explicit and rejects missing or reversed declarations", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const migrationsPath = resolve(root, "migrations");
  const journal = JSON.parse(await readFile(resolve(migrationsPath, "meta/_journal.json"), "utf8"));
  const expectedOrder = [
    "0033_add_storage_cleanup_retries",
    "0033_reliable_profile_image_cleanup",
  ];
  assert.deepEqual(journal.entries.filter(({ tag }) => tag.startsWith("0033_")).map(({ tag }) => tag),
    expectedOrder, "metadata must preserve the existing journal order");
  assert.deepEqual(journal.samePrefixOrder.find(group => group[0]?.startsWith("0033_")), expectedOrder);
  assert.doesNotThrow(() => validateMigrationSet({ migrationsPath }));

  // Change only disposable journal copies. Never edit migration SQL, apply
  // migrations, or touch a database to demonstrate the original failure.
  const directory = await mkdtemp(resolve(tmpdir(), "migration-0033-order-"));
  const journalPath = resolve(directory, "_journal.json");
  try {
    const without0033 = journal.samePrefixOrder.filter(group => !group[0]?.startsWith("0033_"));
    for (const samePrefixOrder of [without0033, [...without0033, [...expectedOrder].reverse()]]) {
      await writeFile(journalPath, JSON.stringify({ ...journal, samePrefixOrder }));
      assert.throws(() => validateMigrationSet({ migrationsPath, journalPath }),
        /duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("heavy validation isolates migration and release-schema contracts before browser tests", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const [manifestText, packageText] = await Promise.all([
    readFile(resolve(root, "docs/validation/manifest.json"), "utf8"),
    readFile(resolve(root, "package.json"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const packageJson = JSON.parse(packageText);
  const steps = manifest.tiers["test-heavy"].steps;
  const names = steps.map(({ name }) => name);
  const migrationIndex = names.indexOf("migration-contract");
  const schemaIndex = names.indexOf("release-schema-contract");
  const browserIndex = names.indexOf("browser-tests");

  assert.ok(migrationIndex >= 0 && migrationIndex < browserIndex);
  assert.ok(schemaIndex >= 0 && schemaIndex < browserIndex);
  assert.deepEqual(steps[migrationIndex].command, ["npm", "run", "test:migration-contract"]);
  assert.deepEqual(steps[schemaIndex].command, ["npm", "run", "test:release-schema-contract"]);
  assert.match(packageJson.scripts["test:migration-contract"], /migration-contract\.test\.mjs/);
  assert.match(packageJson.scripts["test:release-schema-contract"], /release-schema-preflight\.test\.mjs/);
});

test("migration contract failures retain their own validation classification", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-runner-"));
  const manifestPath = resolve(directory, "manifest.json");
  try {
    await writeFile(manifestPath, JSON.stringify({
      tiers: {
        "test-heavy": {
          packageScript: "npm run test-heavy",
          resource: "validation",
          priority: 3,
          timeoutMs: 10000,
          steps: [{
            name: "migration-contract",
            kind: "test",
            command: [process.execPath, "-e", "console.error('fixture migration contract failure'); process.exitCode = 1"],
          }],
        },
      },
    }));
    const result = spawnSync(process.execPath, ["scripts/run-tier.mjs", "--execute", "test-heavy"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        VALIDATION_MANIFEST_PATH: manifestPath,
        CI_SMOKE_TEST: "",
      },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /\[validation\] Step: migration-contract/);
    assert.match(result.stderr, /fixture migration contract failure/);
    assert.match(result.stderr, /\[validation\] FAIL: migration-contract ended with exit 1/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

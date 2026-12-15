import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Client } from "pg";
import test from "node:test";
import { promisify } from "node:util";
import {
  assertIsolatedReleaseDatabase,
  assertPublicationSchema,
  assertReleaseSchema,
  compareReleaseSchema,
  executeReviewedMigrations,
  readReleaseSchema,
  releaseSchemaFingerprint,
  REVIEWED_PUBLICATION_TRANSITION,
  REVIEWED_ADDITIVE_PUBLICATION_TRANSITION,
  REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION,
  REVIEWED_PDF_JOB_PUBLICATION_TRANSITION,
  REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION,
  REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION,
  REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION,
  REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION,
  REVIEWED_STICKER_GUEST_PUBLICATION_TRANSITION,
  REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION,
  REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION,
  REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION,
  REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION,
  REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION,
  REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION,
  REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION,
  REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION,
} from "../release-schema-preflight.mjs";
import {
  validateMigrationSet,
  validateSchemaWithDrizzle,
} from "../validate-schema.mjs";
import { createOwnedDatabase, dropOwnedDatabase } from "../release-smoke-database.mjs";
import { reviewedPublicationFixture, reviewedAdditivePublicationFixture } from "./fixtures/reviewed-publication-schema.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");

function fakeClient({
  columns,
  roleValues = ["Admin", "User"],
  legacyColumns = [],
  sessions = [],
  schemaColumns = columns.map((column_name) => ({
    table_name: "users",
    column_name,
    data_type: "character varying",
    udt_name: "varchar",
    is_nullable: "YES",
    column_default: null,
  })),
  indexes = [],
}) {
  return {
    query: async (query) => {
      if (query.includes("current_database")) {
        return { rows: [{ database_name: "release_test", schema_name: "public" }] };
      }
      if (query.includes("pg_type")) {
        return { rows: roleValues.map((enumlabel) => ({ enumlabel })) };
      }
      if (query.includes("tester_password")) {
        return {
          rows: legacyColumns.map(([table_name, column_name]) => ({
            table_name,
            column_name,
          })),
        };
      }
      if (query.includes("information_schema.columns") && query.includes("table_name = 'users'")) {
        return { rows: columns.map((column_name) => ({ column_name })) };
      }
      if (query.includes("pg_indexes")) return { rows: indexes };
      if (query.includes("ORDER BY table_name, ordinal_position")) {
        return { rows: schemaColumns };
      }
      return { rows: sessions.map((table_name) => ({ table_name })) };
    },
  };
}

const currentColumns = [
  "id",
  "clerk_identity_id",
  "email",
  "first_name",
  "last_name",
  "approved",
  "rejected",
  "role",
  "capabilities",
];

function readOnlySchemaClient(schema) {
  const client = fakeClient({
    columns: schema.schemaState.columns.filter((c) => c.table_name === "users").map((c) => c.column_name),
    roleValues: schema.roleValues,
    legacyColumns: schema.legacyObjects.filter((name) => name.includes(".")).map((name) => name.split(".")),
    sessions: schema.legacyObjects.includes("sessions") ? ["sessions"] : [],
    schemaColumns: schema.schemaState.columns,
    indexes: schema.schemaState.indexes,
  });
  return {
    query: (sql) => {
      assert.match(sql.trimStart(), /^SELECT /, "publication fixture must remain read-only");
      return client.query(sql);
    },
  };
}

async function writeMigrationFixture(directory, tags, contents = {}) {
  await mkdir(resolve(directory, "meta"), { recursive: true });
  return Promise.all([
    writeFile(
      resolve(directory, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: tags.map((tag, idx) => ({
          idx,
          version: "7",
          when: idx + 1,
          tag,
          breakpoints: true,
        })),
      }),
    ),
    ...tags.map((tag) =>
      writeFile(
        resolve(directory, `${tag}.sql`),
        contents[tag] ?? "CREATE TABLE contract_fixture (id integer);",
      ),
    ),
  ]);
}

test("post-merge rejects a closed-stdin Drizzle prompt even when push exits 0", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "post-merge-prompt-"));
  const npmPath = resolve(directory, "npm");
  const outputPath = resolve(directory, "push-output");
  const callsPath = resolve(directory, "calls");
  try {
    await writeFile(npmPath, `#!/bin/sh
echo "$*" >> "$FAKE_NPM_CALLS"
if [ "$1" = "install" ]; then exit 0; fi
if [ "$1" = "run" ] && [ "$2" = "db:push" ]; then
  cat "$FAKE_PUSH_OUTPUT"
  exit "\${FAKE_PUSH_EXIT:-0}"
fi
exit 99
`);
    await chmod(npmPath, 0o755);
    const env = {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ""}`,
      FAKE_PUSH_OUTPUT: outputPath,
      FAKE_NPM_CALLS: callsPath,
    };
    const run = () => execFileAsync("bash", ["scripts/post-merge.sh"], { cwd: root, env });

    await writeFile(
      outputPath,
      "Pulling schema from database...\nIs clerk_user_id column in users table created or renamed from another column?\n❯ + clerk_user_id create column\n  ~ is_tester › clerk_user_id rename column\n",
    );
    await assert.rejects(run(), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /requires schema review and an explicit choice/);
      assert.match(error.stdout, /Is clerk_user_id column/);
      return true;
    });

    await writeFile(outputPath, "[✓] Changes applied\n");
    const success = await run();
    assert.match(success.stdout, /Changes applied/);
    assert.equal(success.stderr, "");

    env.FAKE_PUSH_EXIT = "7";
    await assert.rejects(run(), (error) => {
      assert.equal(error.code, 7);
      assert.doesNotMatch(error.stderr, /requires schema review/);
      return true;
    });
    assert.equal(
      await readFile(callsPath, "utf8"),
      "install\nrun db:push\ninstall\nrun db:push\ninstall\nrun db:push\n",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("release target identity ignores credentials and equivalent URL spelling", () => {
  for (const releaseDatabaseUrl of [
    "postgresql://alice:one@DB/release",
    "postgres://bob:two@db:5432/release",
    "postgresql://carol:three@db./release?sslmode=require",
    "postgresql://dave:four@db/release?schema=release_smoke",
    "postgresql://erin:five@db/release?options=-csearch_path%3Drelease_smoke",
  ]) {
    assert.throws(
      () => assertIsolatedReleaseDatabase({
        releaseDatabaseUrl,
        publicationDatabaseUrl: "postgresql://publisher:secret@db:5432/release?schema=public",
      }),
      /dedicated target distinct/,
    );
  }
});

test("schema contract rejects a source that Drizzle cannot load", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "schema-contract-invalid-"));
  const schemaPath = resolve(directory, "schema.ts");
  try {
    await writeFile(schemaPath, "// export is not a Drizzle schema\n");
    assert.throws(
      () => validateSchemaWithDrizzle({ schemaPath, cwd: root }),
      /configured Drizzle schema could not be loaded|exported no PostgreSQL tables or types/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migration contract rejects malformed SQL instead of accepting non-empty text", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-malformed-"));
  try {
    await writeMigrationFixture(directory, ["0001_malformed"], {
      "0001_malformed": "this is not SQL;",
    });
    assert.throws(
      () =>
        validateMigrationSet({
          migrationsPath: directory,
          journalPath: resolve(directory, "meta/_journal.json"),
        }),
      /unsupported or malformed SQL statement/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migration contract rejects duplicate journal identities", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-duplicate-"));
  try {
    await writeMigrationFixture(directory, ["0001_first"]);
    await writeFile(
      resolve(directory, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [
          { idx: 0, version: "7", when: 1, tag: "0001_first", breakpoints: true },
          { idx: 1, version: "7", when: 2, tag: "0001_first", breakpoints: true },
        ],
      }),
    );
    assert.throws(
      () =>
        validateMigrationSet({
          migrationsPath: directory,
          journalPath: resolve(directory, "meta/_journal.json"),
        }),
      /duplicate identity/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migration contract rejects journal order that moves backward", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "migration-contract-order-"));
  try {
    await writeMigrationFixture(directory, ["0001_first", "0002_second"]);
    await writeFile(
      resolve(directory, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [
          { idx: 0, version: "7", when: 1, tag: "0002_second", breakpoints: true },
          { idx: 1, version: "7", when: 2, tag: "0001_first", breakpoints: true },
        ],
      }),
    );
    assert.throws(
      () =>
        validateMigrationSet({
          migrationsPath: directory,
          journalPath: resolve(directory, "meta/_journal.json"),
        }),
      /journal order is not monotonic/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("release target fails closed when endpoint aliases cannot be proven distinct", () => {
  for (const releaseDatabaseUrl of [
    "postgresql://smoke:secret@db-alias/release_smoke",
    "postgresql://smoke:secret@db:6543/release_smoke",
  ]) {
    assert.throws(
      () => assertIsolatedReleaseDatabase({
        releaseDatabaseUrl,
        publicationDatabaseUrl: "postgresql://publisher:secret@db/release",
      }),
      /endpoint aliases cannot be proven distinct/,
    );
  }
  assert.throws(
    () => assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: "postgresql://smoke@db/release_smoke?host=db-alias",
      publicationDatabaseUrl: "postgresql://publisher@db/release",
    }),
    /cannot prove effective identity when host is supplied/,
  );
});

test("release target must be explicit, valid, and a different database", () => {
  assert.throws(
    () => assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: "",
      publicationDatabaseUrl: "postgresql://postgres:secret@db/public",
    }),
    /RELEASE_SMOKE_DATABASE_URL is required/,
  );
  assert.throws(
    () => assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: "postgresql://smoke@db",
      publicationDatabaseUrl: "postgresql://publisher@db/public",
    }),
    /explicit host and database name/,
  );
  assert.throws(
    () => assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: "postgresql://smoke@db/release",
      publicationDatabaseUrl: "",
    }),
    /DATABASE_URL is required/,
  );
  assert.equal(
    assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: "postgresql://postgres:secret@db/release",
      publicationDatabaseUrl: "postgresql://postgres:secret@db/public",
    }),
    "db:5432/release",
  );
  for (const releaseDatabaseUrl of [
    "postgresql://other:changed@db/public?sslmode=require",
    "postgres://other:changed@db/public?sslmode=require",
    "postgresql://postgres:other@DB:5432/public?application_name=smoke",
    "postgresql://postgres@db/%70ublic",
  ]) {
    assert.throws(
      () => assertIsolatedReleaseDatabase({
        releaseDatabaseUrl,
        publicationDatabaseUrl: "postgresql://postgres:secret@db/public?sslmode=disable",
      }),
      /dedicated target distinct/,
    );
  }
});

test("release database creation bounds accepted PostgreSQL connections that never respond", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "release-database-stalled-connect-"));
  const statePath = resolve(directory, "state.json");
  const sockets = new Set();
  let acceptedConnections = 0;
  const server = createServer((socket) => {
    acceptedConnections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const { port } = server.address();
  const startedAt = Date.now();
  try {
    await assert.rejects(
      createOwnedDatabase(
        `postgresql://publisher:secret@127.0.0.1:${port}/publication`,
        statePath,
        {
          uuid: () => "00000000-0000-0000-0000-000000000001",
          timeouts: { connection: 100, query: 100, shutdown: 100 },
        },
      ),
      (error) => {
        assert.match(error.message, /could not create its isolated temporary database/);
        assert.match(error.message, /Cleanup also failed: Managed Clerk release could not remove/);
        assert.doesNotMatch(error.message, /publisher:secret/);
        return true;
      },
    );
    assert.ok(acceptedConnections >= 2 && acceptedConnections <= 3,
      "creation and bounded rollback retries must reach the unresponsive server");
    assert.ok(Date.now() - startedAt < 2_000, "stalled connection and rollback must remain bounded");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolveClose) => server.close(resolveClose));
    await rm(directory, { recursive: true, force: true });
  }
});

test("release database removal bounds stalled queries and reports client shutdown failure", async () => {
  let options;
  class StalledClient {
    constructor(clientOptions) {
      options = clientOptions;
    }
    async connect() {}
    query() {
      return new Promise(() => {});
    }
    end() {
      return new Promise(() => {});
    }
  }
  const startedAt = Date.now();
  await assert.rejects(
    dropOwnedDatabase(
      { owned: true, databaseName: `release_smoke_1_${"0".repeat(32)}` },
      {
        ClientClass: StalledClient,
        publicationDatabaseUrl: "postgresql://publisher:secret@db.example/publication",
        timeouts: { connection: 100, query: 50, shutdown: 50 },
      },
    ),
    (error) => {
      assert.match(error.message, /could not remove its isolated temporary database \(ETIMEDOUT\)/);
      assert.match(error.message, /Cleanup also failed: Managed Clerk release could not close its temporary database client \(ETIMEDOUT\)/);
      assert.doesNotMatch(error.message, /publisher:secret/);
      return true;
    },
  );
  assert.equal(options.connectionTimeoutMillis, 100);
  assert.equal(options.query_timeout, 50);
  assert.equal(options.statement_timeout, 50);
  assert.ok(Date.now() - startedAt < 1_000, "stalled query and client shutdown must remain bounded");
});

test("unsafe release target stops schema preparation before the first DDL command", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "release-boundary-"));
  const marker = resolve(directory, "npx-invoked");
  const fakeNpx = resolve(directory, "npx");
  await writeFile(fakeNpx, `#!/bin/sh\n: > "${marker}"\nexit 99\n`);
  await chmod(fakeNpx, 0o755);

  try {
    await assert.rejects(
      execFileAsync(
        process.execPath,
        ["scripts/prepare-release-test-database.mjs"],
        {
          cwd: root,
          env: {
            ...process.env,
            PATH: `${directory}:${process.env.PATH ?? ""}`,
            RELEASE_SMOKE_DATABASE_URL:
              "postgresql://smoke:one@db:5432/application?schema=smoke",
            DATABASE_URL:
              "postgresql://publisher:two@DB/application?options=-csearch_path%3Dpublic",
          },
        },
      ),
      /dedicated target distinct/,
    );
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("schema preflight fails before release fixtures when users.role is absent", async () => {
  await assert.rejects(
    assertReleaseSchema(fakeClient({ columns: currentColumns.filter((column) => column !== "role") })),
    /missing users\.role/,
  );
});

test("schema preflight fails before release fixtures when durable Clerk identity mapping is absent", async () => {
  await assert.rejects(
    assertReleaseSchema(
      fakeClient({ columns: currentColumns.filter((column) => column !== "clerk_identity_id") }),
    ),
    /missing users\.clerk_identity_id/,
  );
});

test("schema preflight accepts the reviewed current auth schema", async () => {
  const schema = await assertReleaseSchema(fakeClient({ columns: currentColumns }));
  assert.deepEqual(schema.missingColumns, []);
  assert.deepEqual(schema.missingRoleValues, []);
});

test("schema preflight rejects legacy tester objects and sessions", async () => {
  await assert.rejects(
    assertReleaseSchema(
      fakeClient({
        columns: currentColumns,
        legacyColumns: [["users", "is_tester"]],
        sessions: ["sessions"],
      }),
    ),
    /legacy auth objects remain/,
  );
});

test("publishing schema comparison reports structural drift", async () => {
  const expected = await assertReleaseSchema(fakeClient({ columns: currentColumns }));
  await assert.rejects(
    assertReleaseSchema(
      fakeClient({ columns: currentColumns.filter((column) => column !== "capabilities") }),
      { expectedSchema: expected, target: "publishing" },
    ),
    (error) => {
      assert.equal(error.classification, "target-drift");
      return true;
    },
  );
  assert.deepEqual(compareReleaseSchema(expected, {
    ...expected,
    schemaState: {
      ...expected.schemaState,
      columns: expected.schemaState.columns.slice(0, -1),
    },
  }), ["columns or indexes differ from the reviewed schema"]);
});

test("publication accepts an already-current schema without a transition", async () => {
  const expected = await assertReleaseSchema(fakeClient({ columns: currentColumns }));
  const reordered = fakeClient({ columns: [...currentColumns].reverse() });
  const result = await assertPublicationSchema(
    reordered,
    { expectedSchema: expected },
  );
  assert.equal(result.mode, "current");
  const changedDefault = fakeClient({
    columns: currentColumns,
    schemaColumns: currentColumns.map((column_name) => ({
      table_name: "users",
      column_name,
      data_type: "character varying",
      udt_name: "varchar",
      is_nullable: "YES",
      column_default: column_name === "approved" ? "'different'" : null,
    })),
  });
  await assert.rejects(
    assertPublicationSchema(changedDefault, { expectedSchema: expected }),
    (error) => error.classification === "target-drift",
  );
});

test("publication fingerprint uses canonical index order, not the database collation", async () => {
  const indexes = [
    { indexname: "IDX_session_expire", indexdef: 'CREATE INDEX "IDX_session_expire" ON public.sessions USING btree (expire)' },
    { indexname: "activity_logs_pkey", indexdef: "CREATE UNIQUE INDEX activity_logs_pkey ON public.activity_logs USING btree (id)" },
  ];
  const original = await readReleaseSchema(fakeClient({
    columns: currentColumns,
    indexes,
  }));
  const reordered = await readReleaseSchema(fakeClient({
    columns: [...currentColumns].reverse(),
    indexes: [...indexes].reverse(),
  }));
  assert.equal(releaseSchemaFingerprint(original), releaseSchemaFingerprint(reordered));
  assert.deepEqual(compareReleaseSchema(original, reordered), []);
  assert.equal(
    releaseSchemaFingerprint(original),
    "4dcc0c201e543b09546239c3d9f73eaa9e5899e95106d1f131aedbce5740e12b",
  );
});

test("publication accepts only the exact reviewed legacy and candidate pair", async () => {
  const current = await assertReleaseSchema(fakeClient({ columns: currentColumns }));
  const legacyColumns = currentColumns.filter(
    (column) => !["clerk_identity_id", "role", "capabilities"].includes(column),
  ).concat("is_tester");
  const legacyOptions = {
    columns: legacyColumns,
    roleValues: [],
    legacyColumns: [["users", "is_tester"], ["user_settings", "tester_password"]],
    sessions: ["sessions"],
  };
  const legacy = fakeClient(legacyOptions);
  const legacySchema = await readReleaseSchema(legacy);
  const transition = {
    schemaName: "public",
    legacyFingerprint: releaseSchemaFingerprint(legacySchema),
    candidateFingerprint: releaseSchemaFingerprint(current),
  };
  const readOnly = (client) => ({
    query: (sql) => {
      assert.match(sql.trimStart(), /^SELECT /);
      return client.query(sql);
    },
  });
  const result = await assertPublicationSchema(readOnly(fakeClient(legacyOptions)), {
    expectedSchema: current,
    transition,
  });
  assert.equal(result.mode, "reviewed-legacy");

  for (const changed of [
    { ...legacyOptions, columns: legacyColumns.concat("unreviewed") },
    { ...legacyOptions, indexes: [{ indexname: "unreviewed", indexdef: "CREATE INDEX unreviewed" }] },
    { ...legacyOptions, sessions: [] },
    { ...legacyOptions, roleValues: ["Unexpected"] },
  ]) {
    await assert.rejects(
      assertPublicationSchema(readOnly(fakeClient(changed)), { expectedSchema: current, transition }),
      (error) => error.classification === "target-drift",
    );
  }
  const changedCandidate = await assertReleaseSchema(fakeClient({
    columns: currentColumns.concat("unreviewed"),
  }));
  await assert.rejects(
    assertPublicationSchema(readOnly(fakeClient(legacyOptions)), {
      expectedSchema: changedCandidate,
      transition,
    }),
    (error) => error.classification === "target-drift",
  );
  for (const invalid of [null, {}, { ...transition, candidateFingerprint: "not-a-hash" }]) {
    await assert.rejects(
      assertPublicationSchema(readOnly(fakeClient(legacyOptions)), {
        expectedSchema: current,
        transition: invalid,
      }),
      (error) => error.classification === "target-drift",
    );
  }
});

test("release-critical migration SQL executes against an isolated PostgreSQL target", {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "release-migration-execution-"));
  const statePath = resolve(directory, "state.json");
  let owned;
  try {
    owned = await createOwnedDatabase(process.env.DATABASE_URL, statePath);
    const releaseDatabaseUrl = new URL(
      `/${owned.databaseName}`,
      process.env.DATABASE_URL,
    ).toString();
    assertIsolatedReleaseDatabase({
      releaseDatabaseUrl,
      publicationDatabaseUrl: process.env.DATABASE_URL,
    });
    const bootstrap = await execFileAsync(
      "npx",
      [
        "drizzle-kit",
        "export",
        "--sql",
        "--dialect",
        "postgresql",
        "--schema",
        "./shared/migration-schema.ts",
      ],
      {
        cwd: root,
        env: { ...process.env, DATABASE_URL: releaseDatabaseUrl },
      },
    );
    const client = new Client({ connectionString: releaseDatabaseUrl });
    try {
      await client.connect();
      await client.query(bootstrap.stdout);
      const exportedLatestCandidate = await assertReleaseSchema(client);
      // Reconstruct historical release candidates before the latest additive
      // migrations; each is tested against the exact reviewed migration below.
      await client.query('ALTER TABLE "photos" DROP COLUMN "is_alternate_viewpoint"');
      await client.query('ALTER TABLE "user_settings" DROP COLUMN "auto_link_child_pins"');
      await client.query('ALTER TABLE "pins" DROP COLUMN "parent_pin_id"');
      await client.query("ALTER TABLE upload_intents DROP COLUMN restore_metadata");
      // Reconstruct the reviewed 0043 candidate before testing the updater
      // migration; the complete Drizzle export already contains the latest shape.
      await client.query('ALTER TABLE "session_inventory_files" DROP COLUMN "updated_by_user_id"');
      const sessionInventoryFilesCandidate = await assertReleaseSchema(client);
      assert.ok(
        sessionInventoryFilesCandidate.schemaState.columns.some(
          (c) => c.table_name === "session_inventory_files" && c.column_name === "object_path",
        ),
        "0043_session_inventory_files.sql must create session_inventory_files",
      );
      await client.query('DROP TABLE "session_inventory_files"');
      await executeReviewedMigrations(client);
      const aiModelSettingsCandidate = await assertReleaseSchema(client);
      assert.ok(
        aiModelSettingsCandidate.schemaState.columns.some(
          (c) => c.table_name === "ai_model_settings" && c.column_name === "scan_model_id",
        ),
        "0042_ai_model_settings.sql must create ai_model_settings",
      );
      await client.query("DROP TABLE ai_model_settings");
      const scannerApplyCandidate = await assertReleaseSchema(client);
      assert.ok(
        scannerApplyCandidate.schemaState.columns.some(
          (c) => c.table_name === "scanner_apply_jobs" && c.column_name === "id",
        ),
        "0041_scanner_apply_jobs.sql must create scanner_apply_jobs",
      );
      await client.query("DROP TABLE scanner_apply_jobs");
      const combinedStickerGuestCandidate = await assertReleaseSchema(client);
      await client.query('ALTER TABLE "pins" DROP COLUMN "sticker_geometry"');
      await client.query('ALTER TABLE "scan_results" DROP COLUMN "geometry_revision"');
      const guestCandidate = await assertReleaseSchema(client);
      console.info("Guest candidate fingerprint:", releaseSchemaFingerprint(guestCandidate));
      await client.query("DROP TABLE session_guests");
      await client.query("ALTER TABLE upload_intents DROP COLUMN guest_id, DROP COLUMN session_id, DROP COLUMN reserved_bytes, DROP COLUMN expires_at");
      const detailPhotoCandidate = await assertReleaseSchema(client);
      console.log("Detail photo disposition candidate", JSON.stringify({
        fingerprint: releaseSchemaFingerprint(detailPhotoCandidate),
        columns: detailPhotoCandidate.schemaState.columns.filter(c =>
          c.table_name === "photos" && c.column_name === "intentional_unassigned"),
      }));
      await mkdir(resolve(root, ".local/pdf-test-evidence"), { recursive: true });
      await writeFile(resolve(root, ".local/pdf-test-evidence/schema.json"), JSON.stringify({
        fingerprint: releaseSchemaFingerprint(detailPhotoCandidate),
        columns: detailPhotoCandidate.schemaState.columns.filter(c =>
          c.table_name === "photos" && c.column_name === "intentional_unassigned"),
      }, null, 2));
      // Keep the PDF candidate immutable and test the new disposition as its
      // own exact additive transition.
      await client.query("ALTER TABLE photos DROP COLUMN intentional_unassigned");
      const pdfCandidate = await readReleaseSchema(client);
      assert.equal(
        releaseSchemaFingerprint(pdfCandidate),
        REVIEWED_PDF_JOB_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      await client.query("DROP TABLE pdf_export_jobs");
      const schema = await readReleaseSchema(client);
      assert.deepEqual(schema.missingColumns, []);
      assert.deepEqual(schema.missingRoleValues, []);
      assert.deepEqual(
        schema.schemaState.columns.filter((c) =>
          c.table_name === "folders" && c.column_name === "trashed_from_parent_folder_id"),
        [{
          table_name: "folders", column_name: "trashed_from_parent_folder_id",
          data_type: "integer", udt_name: "int4", is_nullable: "YES", column_default: null,
        }],
      );
      // Prove the additive feature migrations reconstruct this exact
      // candidate from the previously reviewed production schema.
      let beforeShared;
      await client.query("BEGIN");
      try {
        await client.query("DROP TABLE shared_wire_catalogs");
        await client.query("DROP TABLE storage_cleanup_retries");
        await client.query("DROP TABLE profile_image_revisions");
        await client.query("DROP TABLE profile_image_cleanup_jobs");
        beforeShared = await readReleaseSchema(client);
        assert.deepEqual(
          compareReleaseSchema(beforeShared, reviewedAdditivePublicationFixture(schema)), [],
          "the metadata fixture must equal the real pre-feature PostgreSQL schema",
        );
        assert.equal(
          releaseSchemaFingerprint(beforeShared),
          REVIEWED_ADDITIVE_PUBLICATION_TRANSITION.legacyFingerprint,
          "removing only shared catalogs must reproduce the prior reviewed candidate",
        );
        assert.equal(
          (await assertPublicationSchema(client, { expectedSchema: schema })).mode,
          "reviewed-additive",
          "the observed production schema must be accepted before Publish applies the additive migrations",
        );
        await assert.rejects(
          assertPublicationSchema(client, {
            expectedSchema: schema, transition: REVIEWED_PUBLICATION_TRANSITION,
          }),
          (error) => error.classification === "target-drift",
          "the historical pair alone must reject this new candidate",
        );
        await client.query(await readFile(resolve(root, "migrations/0032_add_shared_wire_catalogs.sql"), "utf8"));
        await client.query(await readFile(resolve(root, "migrations/0033_add_storage_cleanup_retries.sql"), "utf8"));
        await client.query(await readFile(resolve(root, "migrations/0033_reliable_profile_image_cleanup.sql"), "utf8"));
        assert.deepEqual(compareReleaseSchema(schema, await readReleaseSchema(client)), []);
      } finally {
        await client.query("ROLLBACK");
      }
      console.log("Additive release schema metadata", JSON.stringify({
        candidateFingerprint: releaseSchemaFingerprint(schema),
        addedColumns: schema.schemaState.columns.filter(c =>
          ["shared_wire_catalogs", "storage_cleanup_retries", "profile_image_revisions", "profile_image_cleanup_jobs"].includes(c.table_name)),
        addedIndexes: schema.schemaState.indexes.filter(i =>
          ["shared_wire_catalogs_", "storage_cleanup_retries_", "profile_image_revisions_", "profile_image_cleanup_jobs_"]
            .some(prefix => i.indexname.startsWith(prefix))),
      }));
      const previousCandidate = structuredClone(beforeShared);
      previousCandidate.schemaState.columns = previousCandidate.schemaState.columns
        .filter(c => !(c.table_name === "users" && c.column_name === "clerk_user_id") &&
          !(c.table_name === "user_settings" && c.column_name === "help_guide_version"))
        .map(c => c.table_name === "users" && c.column_name === "clerk_identity_id"
          ? { ...c, column_name: "clerk_user_id" }
          : c.table_name === "user_settings" && c.column_name === "help_guide_revision"
            ? { ...c, column_name: "help_guide_version" } : c);
      previousCandidate.schemaState.indexes = previousCandidate.schemaState.indexes.map(i => ({
        indexname: i.indexname.replace("clerk_identity_id", "clerk_user_id"),
        indexdef: i.indexdef.replaceAll("clerk_identity_id", "clerk_user_id"),
      }));
      assert.equal(
        releaseSchemaFingerprint(previousCandidate),
        "ae2154a79884211cc472bcab3ce0b754c5bc3c9a0a53b42cabd062d1f29fbf73",
        "the previous candidate differs only by the typed expansion and retained legacy columns",
      );
      assert.equal(releaseSchemaFingerprint(schema), REVIEWED_ADDITIVE_PUBLICATION_TRANSITION.candidateFingerprint);
      assert.equal(
        REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION.legacyFingerprint,
        "d8c0d7604b22e417c47d973c81bb3ec4d409d3029422ce1c1155cc51ef9e8046",
      );
      assert.equal(
        REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION.candidateFingerprint,
        releaseSchemaFingerprint(schema),
      );
      const catalogCandidate = structuredClone(schema);
      catalogCandidate.schemaState.columns = catalogCandidate.schemaState.columns
        .filter((c) => !["storage_cleanup_retries", "profile_image_revisions", "profile_image_cleanup_jobs"].includes(c.table_name));
      catalogCandidate.schemaState.indexes = catalogCandidate.schemaState.indexes
        .filter((i) => ![
          "storage_cleanup_retries_pkey",
          "storage_cleanup_retries_next_attempt_at_idx",
          "profile_image_revisions_user_type_unique",
          "profile_image_cleanup_jobs_pkey",
          "profile_image_cleanup_jobs_object_path_unique",
          "profile_image_cleanup_jobs_due_idx",
        ].includes(i.indexname));
      assert.equal(
        releaseSchemaFingerprint(catalogCandidate),
        REVIEWED_CLEANUP_RETRY_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.equal(
        (await assertPublicationSchema(readOnlySchemaClient(catalogCandidate), { expectedSchema: schema })).mode,
        "reviewed-additive",
        "the exact previously accepted catalog-only schema can add cleanup retries",
      );
      await client.query("BEGIN");
      try {
        await client.query("DROP TABLE profile_image_revisions");
        await client.query("DROP TABLE profile_image_cleanup_jobs");
        const beforeProfileCleanup = await readReleaseSchema(client);
        assert.equal(
          releaseSchemaFingerprint(beforeProfileCleanup),
          "5dc0315385d92aa1e9deff52429446323f37af4b82b6bcdd592fc16bfa2f08c0",
          "the incoming main candidate differs only by the profile cleanup tables",
        );
        assert.equal(
          (await assertPublicationSchema(client, { expectedSchema: schema })).mode,
          "reviewed-additive",
        );
        await client.query(await readFile(resolve(root, "migrations/0033_reliable_profile_image_cleanup.sql"), "utf8"));
        assert.deepEqual(compareReleaseSchema(schema, await readReleaseSchema(client)), []);
      } finally {
        await client.query("ROLLBACK");
      }
      await client.query("BEGIN");
      try {
        await client.query("ALTER TABLE pins ALTER COLUMN footage TYPE integer");
        await client.query(await readFile(resolve(root, "migrations/0030_pin_fractional_footage.sql"), "utf8"));
        assert.deepEqual(compareReleaseSchema(schema, await readReleaseSchema(client)), []);
      } finally {
        await client.query("ROLLBACK");
      }
      assert.equal(
        (await assertPublicationSchema(client, { expectedSchema: schema })).mode,
        "current",
      );

      // Execute 0029 independently without adding it to the auth migration set.
      await client.query("BEGIN");
      try {
        await client.query('ALTER TABLE folders DROP COLUMN trashed_from_parent_folder_id');
        await client.query(await readFile(resolve(root, "migrations/0029_add_folder_parent_trash_snapshot.sql"), "utf8"));
        assert.deepEqual(compareReleaseSchema(schema, await readReleaseSchema(client)), []);
      } finally {
        await client.query("ROLLBACK");
      }

      const legacy = reviewedPublicationFixture(beforeShared);
      assert.equal(legacy.schemaState.columns.length, beforeShared.schemaState.columns.length - 2);
      assert.equal(legacy.schemaState.indexes.length, beforeShared.schemaState.indexes.length);
      assert.equal(releaseSchemaFingerprint(legacy), REVIEWED_PUBLICATION_TRANSITION.legacyFingerprint);
      assert.equal(
        (await assertPublicationSchema(readOnlySchemaClient(legacy), { expectedSchema: schema })).mode,
        "reviewed-legacy",
      );
      // Negative controls mutate metadata only, never a live endpoint. Each
      // dimension is tested independently on BOTH sides of the actual pins.
      const mutations = [
        (s) => { s.schemaState.columns[0].data_type = "unexpected"; },
        (s) => { s.schemaState.columns[0].is_nullable = "YES"; },
        (s) => { s.schemaState.columns[0].column_default = "'unexpected'"; },
        (s) => { s.schemaState.indexes[0].indexdef += " /* unexpected */"; },
        (s) => { s.roleValues.push("Unexpected"); },
        (s) => {
          s.legacyObjects = s.legacyObjects.includes("sessions")
            ? s.legacyObjects.filter((name) => name !== "sessions")
            : ["sessions"];
        },
      ];
      for (const publication of [legacy, reviewedAdditivePublicationFixture(schema)]) {
        assert.equal(
          (await assertPublicationSchema(readOnlySchemaClient(publication), { expectedSchema: schema })).mode,
          publication === legacy ? "reviewed-legacy" : "reviewed-additive",
        );
        for (const mutate of mutations) {
          const changedCandidate = structuredClone(schema);
          mutate(changedCandidate);
          await assert.rejects(
            assertPublicationSchema(readOnlySchemaClient(publication), { expectedSchema: changedCandidate }),
            (error) => error.classification === "target-drift",
          );
          const changedPublication = structuredClone(publication);
          mutate(changedPublication);
          assert.notEqual(releaseSchemaFingerprint(changedPublication), releaseSchemaFingerprint(publication));
          await assert.rejects(
            assertPublicationSchema(readOnlySchemaClient(changedPublication), { expectedSchema: schema }),
            (error) => error.classification === "target-drift",
          );
        }
      }
      assert.equal(releaseSchemaFingerprint(schema), "475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f");
      assert.equal(releaseSchemaFingerprint(pdfCandidate), REVIEWED_PDF_JOB_PUBLICATION_TRANSITION.candidateFingerprint);
      for (const publication of [schema, legacy, reviewedAdditivePublicationFixture(schema), catalogCandidate]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), { expectedSchema: pdfCandidate })).mode, "reviewed-additive");
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: pdfCandidate, transition: REVIEWED_PUBLICATION_TRANSITION,
        }), error => error.classification === "target-drift");
        for (const mutate of mutations) {
          const badCandidate = structuredClone(pdfCandidate);
          mutate(badCandidate);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
            expectedSchema: badCandidate,
          }), error => error.classification === "target-drift");
          const badSource = structuredClone(publication);
          mutate(badSource);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(badSource), {
            expectedSchema: pdfCandidate,
          }), error => error.classification === "target-drift");
        }
      }
      await client.query(await readFile(resolve(root, "migrations/0034_pdf_export_jobs.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(pdfCandidate, await readReleaseSchema(client)), []);
      await client.query(await readFile(resolve(root, "migrations/0035_intentional_detail_photo_unassigned.sql"), "utf8"));
      const rebuiltDetailPhotoCandidate = await readReleaseSchema(client);
      assert.deepEqual(compareReleaseSchema(detailPhotoCandidate, rebuiltDetailPhotoCandidate), []);
      assert.equal(
        releaseSchemaFingerprint(pdfCandidate),
        REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(rebuiltDetailPhotoCandidate),
        REVIEWED_DETAIL_PHOTO_DISPOSITION_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      for (const publication of [pdfCandidate, schema, legacy, reviewedAdditivePublicationFixture(schema)]) {
        assert.equal(
          (await assertPublicationSchema(readOnlySchemaClient(publication), {
            expectedSchema: rebuiltDetailPhotoCandidate,
          })).mode,
          "reviewed-additive",
          "the new column is accepted only from an exact, reviewed prior schema",
        );
      }
      await client.query(await readFile(resolve(root, "migrations/0036_session_guest_credentials.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(guestCandidate, await readReleaseSchema(client)), []);
      assert.equal(releaseSchemaFingerprint(rebuiltDetailPhotoCandidate), REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION.legacyFingerprint);
      assert.equal(releaseSchemaFingerprint(guestCandidate), REVIEWED_GUEST_SESSION_PUBLICATION_TRANSITION.candidateFingerprint);
      for (const publication of [rebuiltDetailPhotoCandidate, pdfCandidate, schema, legacy, reviewedAdditivePublicationFixture(schema)]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), { expectedSchema: guestCandidate })).mode, "reviewed-additive");
      }
      const driftedGuestSchema = structuredClone(guestCandidate);
      driftedGuestSchema.schemaState.columns.find(c => c.table_name === "session_guests" && c.column_name === "credential_hash").is_nullable = "NO";
      await assert.rejects(assertPublicationSchema(readOnlySchemaClient(rebuiltDetailPhotoCandidate), { expectedSchema: driftedGuestSchema }),
        error => error.classification === "target-drift");
      await client.query(await readFile(resolve(root, "migrations/0040_green_sticker_scan_regions.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(combinedStickerGuestCandidate, await readReleaseSchema(client)), []);
      // Reapplying the renamed branch migration preserves any existing columns.
      await client.query(await readFile(resolve(root, "migrations/0040_green_sticker_scan_regions.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(combinedStickerGuestCandidate, await readReleaseSchema(client)), []);
      console.info("Combined sticker/guest candidate fingerprint:", releaseSchemaFingerprint(combinedStickerGuestCandidate));
      assert.equal(releaseSchemaFingerprint(combinedStickerGuestCandidate), REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION.candidateFingerprint);
      assert.equal(releaseSchemaFingerprint(guestCandidate), REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION.legacyFingerprint);
      let stickerOnly;
      await client.query("BEGIN");
      try {
        await client.query("DROP TABLE session_guests");
        await client.query("ALTER TABLE upload_intents DROP COLUMN guest_id, DROP COLUMN session_id, DROP COLUMN reserved_bytes, DROP COLUMN expires_at");
        await client.query("ALTER TABLE photos DROP COLUMN intentional_unassigned");
        stickerOnly = await readReleaseSchema(client);
        assert.equal(releaseSchemaFingerprint(stickerOnly), REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION.candidateFingerprint);
        assert.equal(releaseSchemaFingerprint(stickerOnly), REVIEWED_STICKER_GUEST_PUBLICATION_TRANSITION.legacyFingerprint);
        // Reconstruct the combined candidate from the opposite branch as well.
        await client.query(await readFile(resolve(root, "migrations/0035_intentional_detail_photo_unassigned.sql"), "utf8"));
        await client.query(await readFile(resolve(root, "migrations/0036_session_guest_credentials.sql"), "utf8"));
        assert.deepEqual(compareReleaseSchema(combinedStickerGuestCandidate, await readReleaseSchema(client)), []);
        await client.query("DROP TABLE session_guests");
        await client.query("ALTER TABLE upload_intents DROP COLUMN guest_id, DROP COLUMN session_id, DROP COLUMN reserved_bytes, DROP COLUMN expires_at");
        await client.query("ALTER TABLE photos DROP COLUMN intentional_unassigned");
        await client.query('ALTER TABLE "pins" DROP COLUMN "sticker_geometry"');
        await client.query('ALTER TABLE "scan_results" DROP COLUMN "geometry_revision"');
        assert.equal(releaseSchemaFingerprint(await readReleaseSchema(client)), REVIEWED_GREEN_STICKER_PUBLICATION_TRANSITION.legacyFingerprint);
      } finally {
        await client.query("ROLLBACK");
      }
      for (const publication of [guestCandidate, stickerOnly, rebuiltDetailPhotoCandidate, pdfCandidate, schema, legacy, reviewedAdditivePublicationFixture(schema)]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: combinedStickerGuestCandidate,
        })).mode, "reviewed-additive");
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: combinedStickerGuestCandidate,
          transition: REVIEWED_PDF_JOB_PUBLICATION_TRANSITION,
        }), error => error.classification === "target-drift", "an explicit older pair cannot authorize the combined candidate");
        for (const mutate of mutations) {
          const badSource = structuredClone(publication);
          mutate(badSource);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(badSource), {
            expectedSchema: combinedStickerGuestCandidate,
          }), error => error.classification === "target-drift");
        }
      }
      for (const [table, column] of [["pins", "sticker_geometry"], ["scan_results", "geometry_revision"], ["session_guests", "credential_hash"]]) {
        const drifted = structuredClone(combinedStickerGuestCandidate);
        drifted.schemaState.columns.find(c => c.table_name === table && c.column_name === column).udt_name = "unreviewed_type";
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(guestCandidate), {
          expectedSchema: drifted,
        }), error => error.classification === "target-drift");
      }
      await client.query(await readFile(resolve(root, "migrations/0041_scanner_apply_jobs.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(scannerApplyCandidate, await readReleaseSchema(client)), []);
      // Reapplying the scanner apply jobs migration preserves the table and indexes.
      await client.query(await readFile(resolve(root, "migrations/0041_scanner_apply_jobs.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(scannerApplyCandidate, await readReleaseSchema(client)), []);
      assert.equal(
        releaseSchemaFingerprint(scannerApplyCandidate),
        REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(combinedStickerGuestCandidate),
        REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      for (const publication of [
        combinedStickerGuestCandidate,
        guestCandidate,
        stickerOnly,
        rebuiltDetailPhotoCandidate,
        pdfCandidate,
        schema,
        legacy,
        reviewedAdditivePublicationFixture(schema),
      ]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: scannerApplyCandidate,
        })).mode, "reviewed-additive");
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: scannerApplyCandidate,
          transition: REVIEWED_GUEST_GREEN_STICKER_PUBLICATION_TRANSITION,
        }), error => error.classification === "target-drift", "an explicit older pair cannot authorize the scanner apply jobs candidate");
        for (const mutate of mutations) {
          const badSource = structuredClone(publication);
          mutate(badSource);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(badSource), {
            expectedSchema: scannerApplyCandidate,
          }), error => error.classification === "target-drift");
        }
      }
      for (const [table, column] of [["scanner_apply_jobs", "status"], ["scanner_apply_jobs", "idempotency_key"]]) {
        const drifted = structuredClone(scannerApplyCandidate);
        drifted.schemaState.columns.find(c => c.table_name === table && c.column_name === column).udt_name = "unreviewed_type";
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(combinedStickerGuestCandidate), {
          expectedSchema: drifted,
        }), error => error.classification === "target-drift");
      }
      await client.query(await readFile(resolve(root, "migrations/0042_ai_model_settings.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(aiModelSettingsCandidate, await readReleaseSchema(client)), []);
      // Reapplying the AI model settings migration preserves the singleton table.
      await client.query(await readFile(resolve(root, "migrations/0042_ai_model_settings.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(aiModelSettingsCandidate, await readReleaseSchema(client)), []);
      assert.equal(
        releaseSchemaFingerprint(aiModelSettingsCandidate),
        REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(scannerApplyCandidate),
        REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      for (const publication of [
        scannerApplyCandidate,
        combinedStickerGuestCandidate,
        guestCandidate,
        stickerOnly,
        rebuiltDetailPhotoCandidate,
        pdfCandidate,
        schema,
        legacy,
        reviewedAdditivePublicationFixture(schema),
      ]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: aiModelSettingsCandidate,
        })).mode, "reviewed-additive");
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: aiModelSettingsCandidate,
          transition: REVIEWED_SCANNER_APPLY_JOBS_PUBLICATION_TRANSITION,
        }), error => error.classification === "target-drift", "an explicit older pair cannot authorize the ai_model_settings candidate");
        for (const mutate of mutations) {
          const badSource = structuredClone(publication);
          mutate(badSource);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(badSource), {
            expectedSchema: aiModelSettingsCandidate,
          }), error => error.classification === "target-drift");
        }
      }
      for (const [table, column] of [["ai_model_settings", "scan_model_id"], ["ai_model_settings", "help_chat_model_id"]]) {
        const drifted = structuredClone(aiModelSettingsCandidate);
        drifted.schemaState.columns.find(c => c.table_name === table && c.column_name === column).udt_name = "unreviewed_type";
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(scannerApplyCandidate), {
          expectedSchema: drifted,
        }), error => error.classification === "target-drift");
      }
      await client.query(await readFile(resolve(root, "migrations/0043_session_inventory_files.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(sessionInventoryFilesCandidate, await readReleaseSchema(client)), []);
      // Reapplying the private inventory metadata migration is idempotent.
      await client.query(await readFile(resolve(root, "migrations/0043_session_inventory_files.sql"), "utf8"));
      assert.deepEqual(compareReleaseSchema(sessionInventoryFilesCandidate, await readReleaseSchema(client)), []);
      assert.equal(
        releaseSchemaFingerprint(sessionInventoryFilesCandidate),
        REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(aiModelSettingsCandidate),
        REVIEWED_SESSION_INVENTORY_FILES_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      for (const publication of [
        aiModelSettingsCandidate,
        scannerApplyCandidate,
        combinedStickerGuestCandidate,
        guestCandidate,
        stickerOnly,
        rebuiltDetailPhotoCandidate,
        pdfCandidate,
        schema,
        legacy,
        reviewedAdditivePublicationFixture(schema),
      ]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: sessionInventoryFilesCandidate,
        })).mode, "reviewed-additive");
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: sessionInventoryFilesCandidate,
          transition: REVIEWED_AI_MODEL_SETTINGS_PUBLICATION_TRANSITION,
        }), error => error.classification === "target-drift", "an explicit older pair cannot authorize the session inventory candidate");
        for (const mutate of mutations) {
          const badSource = structuredClone(publication);
          mutate(badSource);
          await assert.rejects(assertPublicationSchema(readOnlySchemaClient(badSource), {
            expectedSchema: sessionInventoryFilesCandidate,
          }), error => error.classification === "target-drift");
        }
      }
      for (const [table, column] of [
        ["session_inventory_files", "object_path"],
        ["session_inventory_files", "file_size"],
      ]) {
        const drifted = structuredClone(sessionInventoryFilesCandidate);
        drifted.schemaState.columns.find(c => c.table_name === table && c.column_name === column).udt_name = "unreviewed_type";
        await assert.rejects(assertPublicationSchema(readOnlySchemaClient(aiModelSettingsCandidate), {
          expectedSchema: drifted,
        }), error => error.classification === "target-drift");
      }
      await client.query(await readFile(resolve(root, "migrations/0044_session_inventory_updater.sql"), "utf8"));
      const sessionInventoryUpdaterCandidate = await readReleaseSchema(client);
      assert.equal(
        releaseSchemaFingerprint(sessionInventoryUpdaterCandidate),
        REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.deepEqual(
        sessionInventoryUpdaterCandidate.schemaState.columns.filter(column =>
          column.table_name === "session_inventory_files" && column.column_name === "updated_by_user_id"),
        [{
          table_name: "session_inventory_files",
          column_name: "updated_by_user_id",
          data_type: "character varying",
          udt_name: "varchar",
          is_nullable: "YES",
          column_default: null,
        }],
      );
      await client.query(await readFile(resolve(root, "migrations/0044_session_inventory_updater.sql"), "utf8"));
      assert.deepEqual(
        compareReleaseSchema(sessionInventoryUpdaterCandidate, await readReleaseSchema(client)),
        [],
        "the updater migration must be safe to reapply",
      );
      assert.equal(
        releaseSchemaFingerprint(sessionInventoryFilesCandidate),
        REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      for (const publication of [sessionInventoryFilesCandidate, aiModelSettingsCandidate, legacy]) {
        assert.equal((await assertPublicationSchema(readOnlySchemaClient(publication), {
          expectedSchema: sessionInventoryUpdaterCandidate,
        })).mode, "reviewed-additive");
      }
      await client.query(await readFile(resolve(root, "migrations/0045_photo_undo_relationships.sql"), "utf8"));
      const photoUndoCandidate = await readReleaseSchema(client);
      await client.query(await readFile(resolve(root, "migrations/0045_photo_undo_relationships.sql"), "utf8"));
      assert.deepEqual(
        compareReleaseSchema(photoUndoCandidate, await readReleaseSchema(client)),
        [],
        "the photo Undo metadata migration must be safe to reapply",
      );
      assert.equal(
        photoUndoCandidate.schemaState.columns.length,
        sessionInventoryUpdaterCandidate.schemaState.columns.length + 1,
        "0045 adds only the server-owned photo Undo metadata column",
      );
      assert.deepEqual(
        photoUndoCandidate.schemaState.columns.filter(column =>
          column.table_name === "upload_intents" && column.column_name === "restore_metadata"),
        [{
          table_name: "upload_intents",
          column_name: "restore_metadata",
          data_type: "jsonb",
          udt_name: "jsonb",
          is_nullable: "YES",
          column_default: null,
        }],
      );
      const exportedPhotoUndoCandidate = structuredClone(exportedLatestCandidate);
      exportedPhotoUndoCandidate.schemaState.columns = exportedPhotoUndoCandidate.schemaState.columns
        .filter(column =>
          !(column.table_name === "pins" && column.column_name === "parent_pin_id") &&
          !(column.table_name === "user_settings" && column.column_name === "auto_link_child_pins") &&
          !(column.table_name === "photos" && column.column_name === "is_alternate_viewpoint")
        );
      exportedPhotoUndoCandidate.schemaState.indexes = exportedPhotoUndoCandidate.schemaState.indexes
        .filter(index => index.indexname !== "pins_parent_pin_id_idx");
      assert.deepEqual(
        compareReleaseSchema(exportedPhotoUndoCandidate, photoUndoCandidate),
        [],
        "Drizzle export without parent-pin metadata and migration 0045 must match",
      );
      assert.deepEqual(photoUndoCandidate.missingColumns, []);
      assert.deepEqual(photoUndoCandidate.missingRoleValues, []);
      assert.deepEqual(photoUndoCandidate.legacyObjects, []);
      assert.equal(
        releaseSchemaFingerprint(photoUndoCandidate),
        REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(sessionInventoryUpdaterCandidate),
        REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.equal((await assertPublicationSchema(
        readOnlySchemaClient(sessionInventoryUpdaterCandidate),
        { expectedSchema: photoUndoCandidate },
      )).mode, "reviewed-additive");
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(sessionInventoryUpdaterCandidate),
        {
          expectedSchema: photoUndoCandidate,
          transition: REVIEWED_SESSION_INVENTORY_UPDATER_PUBLICATION_TRANSITION,
        },
      ), error => error.classification === "target-drift",
      "the prior inventory updater transition cannot authorize photo Undo metadata");
      const driftedPhotoUndoCandidate = structuredClone(photoUndoCandidate);
      driftedPhotoUndoCandidate.schemaState.columns.find(column =>
        column.table_name === "upload_intents" && column.column_name === "restore_metadata").udt_name = "text";
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(sessionInventoryUpdaterCandidate),
        { expectedSchema: driftedPhotoUndoCandidate },
      ), error => error.classification === "target-drift");
      await client.query(await readFile(resolve(root, "migrations/0046_add_pins_parent_pin_id.sql"), "utf8"));
      const parentPinCandidate = await readReleaseSchema(client);
      assert.equal(
        releaseSchemaFingerprint(parentPinCandidate),
        REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(photoUndoCandidate),
        REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.deepEqual(
        parentPinCandidate.schemaState.columns.filter(column =>
          column.table_name === "pins" && column.column_name === "parent_pin_id"),
        [{
          table_name: "pins",
          column_name: "parent_pin_id",
          data_type: "integer",
          udt_name: "int4",
          is_nullable: "YES",
          column_default: null,
        }],
      );
      assert.deepEqual(
        parentPinCandidate.schemaState.indexes.filter(index =>
          index.indexname === "pins_parent_pin_id_idx"),
        [{
          indexname: "pins_parent_pin_id_idx",
          indexdef: "CREATE INDEX pins_parent_pin_id_idx ON public.pins USING btree (parent_pin_id)",
        }],
      );
      const parentPinForeignKey = await client.query(`
        SELECT contype, confdeltype, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint
        WHERE conrelid = 'pins'::regclass
          AND contype = 'f'
          AND pg_get_constraintdef(oid) = 'FOREIGN KEY (parent_pin_id) REFERENCES pins(id) ON DELETE SET NULL'
      `);
      assert.deepEqual(parentPinForeignKey.rows, [{
        contype: "f",
        confdeltype: "n",
        definition: "FOREIGN KEY (parent_pin_id) REFERENCES pins(id) ON DELETE SET NULL",
      }]);
      await client.query(await readFile(resolve(root, "migrations/0046_add_pins_parent_pin_id.sql"), "utf8"));
      assert.deepEqual(
        compareReleaseSchema(parentPinCandidate, await readReleaseSchema(client)),
        [],
        "migration 0046 must be safe to reapply",
      );
      assert.equal((await assertPublicationSchema(
        readOnlySchemaClient(photoUndoCandidate),
        { expectedSchema: parentPinCandidate },
      )).mode, "reviewed-additive");
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(photoUndoCandidate),
        {
          expectedSchema: parentPinCandidate,
          transition: REVIEWED_PHOTO_UNDO_RELATIONSHIPS_PUBLICATION_TRANSITION,
        },
      ), error => error.classification === "target-drift",
      "the prior photo Undo transition cannot authorize parent-pin metadata");
      const driftedParentPinCandidate = structuredClone(parentPinCandidate);
      driftedParentPinCandidate.schemaState.columns.find(column =>
        column.table_name === "pins" && column.column_name === "parent_pin_id").udt_name = "text";
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(photoUndoCandidate),
        { expectedSchema: driftedParentPinCandidate },
      ), error => error.classification === "target-drift");
      await client.query(await readFile(resolve(root, "migrations/0047_add_auto_link_child_pins.sql"), "utf8"));
      const autoLinkChildPinsCandidate = await readReleaseSchema(client);
      assert.equal(
        releaseSchemaFingerprint(autoLinkChildPinsCandidate),
        REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(parentPinCandidate),
        REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.deepEqual(
        autoLinkChildPinsCandidate.schemaState.columns.filter(column =>
          column.table_name === "user_settings" && column.column_name === "auto_link_child_pins"),
        [{
          table_name: "user_settings",
          column_name: "auto_link_child_pins",
          data_type: "boolean",
          udt_name: "bool",
          is_nullable: "NO",
          column_default: "false",
        }],
      );
      await client.query(await readFile(resolve(root, "migrations/0047_add_auto_link_child_pins.sql"), "utf8"));
      assert.deepEqual(
        compareReleaseSchema(autoLinkChildPinsCandidate, await readReleaseSchema(client)),
        [],
        "migration 0047 must be safe to reapply",
      );
      assert.equal((await assertPublicationSchema(
        readOnlySchemaClient(parentPinCandidate),
        { expectedSchema: autoLinkChildPinsCandidate },
      )).mode, "reviewed-additive");
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(parentPinCandidate),
        {
          expectedSchema: autoLinkChildPinsCandidate,
          transition: REVIEWED_PARENT_PIN_PUBLICATION_TRANSITION,
        },
      ), error => error.classification === "target-drift",
      "the prior parent-pin transition cannot authorize auto_link_child_pins");
      await client.query(await readFile(resolve(root, "migrations/0048_add_photo_alternate_viewpoint.sql"), "utf8"));
      const alternateViewpointCandidate = await readReleaseSchema(client);
      assert.deepEqual(
        compareReleaseSchema(exportedLatestCandidate, alternateViewpointCandidate),
        [],
        "Drizzle export and migrations 0045–0048 must produce the same columns and indexes",
      );
      assert.equal(
        releaseSchemaFingerprint(alternateViewpointCandidate),
        REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION.candidateFingerprint,
      );
      assert.equal(
        releaseSchemaFingerprint(autoLinkChildPinsCandidate),
        REVIEWED_ALTERNATE_VIEWPOINT_PUBLICATION_TRANSITION.legacyFingerprint,
      );
      assert.deepEqual(
        alternateViewpointCandidate.schemaState.columns.filter(column =>
          column.table_name === "photos" && column.column_name === "is_alternate_viewpoint"),
        [{
          table_name: "photos",
          column_name: "is_alternate_viewpoint",
          data_type: "boolean",
          udt_name: "bool",
          is_nullable: "NO",
          column_default: "false",
        }],
      );
      await client.query(await readFile(resolve(root, "migrations/0048_add_photo_alternate_viewpoint.sql"), "utf8"));
      assert.deepEqual(
        compareReleaseSchema(alternateViewpointCandidate, await readReleaseSchema(client)),
        [],
        "migration 0048 must be safe to reapply",
      );
      assert.equal((await assertPublicationSchema(
        readOnlySchemaClient(autoLinkChildPinsCandidate),
        { expectedSchema: alternateViewpointCandidate },
      )).mode, "reviewed-additive");
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(autoLinkChildPinsCandidate),
        {
          expectedSchema: alternateViewpointCandidate,
          transition: REVIEWED_AUTO_LINK_CHILD_PINS_PUBLICATION_TRANSITION,
        },
      ), error => error.classification === "target-drift",
      "the prior auto_link_child_pins transition cannot authorize is_alternate_viewpoint");
      const driftedAlternateViewpointCandidate = structuredClone(alternateViewpointCandidate);
      driftedAlternateViewpointCandidate.schemaState.columns.find(column =>
        column.table_name === "photos" && column.column_name === "is_alternate_viewpoint").udt_name = "text";
      await assert.rejects(assertPublicationSchema(
        readOnlySchemaClient(autoLinkChildPinsCandidate),
        { expectedSchema: driftedAlternateViewpointCandidate },
      ), error => error.classification === "target-drift");
      const unreviewedUpdaterSchema = structuredClone(sessionInventoryUpdaterCandidate);
      unreviewedUpdaterSchema.schemaState.columns.find(column =>
        column.table_name === "session_inventory_files" && column.column_name === "updated_by_user_id").udt_name = "text";
      await assert.rejects(assertPublicationSchema(readOnlySchemaClient(sessionInventoryFilesCandidate), {
        expectedSchema: unreviewedUpdaterSchema,
      }), error => error.classification === "target-drift");
    } finally {
      await client.end();
    }
  } finally {
    if (owned) {
      await dropOwnedDatabase(owned, {
        publicationDatabaseUrl: process.env.DATABASE_URL,
      });
      const adminUrl = new URL(process.env.DATABASE_URL);
      adminUrl.pathname = "/postgres";
      const admin = new Client({ connectionString: adminUrl.toString() });
      try {
        await admin.connect();
        assert.equal((await admin.query(
          "SELECT datname FROM pg_database WHERE datname = $1", [owned.databaseName],
        )).rowCount, 0, "the run-owned schema database must be removed");
      } finally {
        await admin.end();
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
});
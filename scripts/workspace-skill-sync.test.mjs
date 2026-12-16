import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as helper from "./workspace-skill-sync.mjs";

const SCRIPT = join(process.cwd(), "scripts/workspace-skill-sync.mjs");
const retired = ["refresh", "validate", "audit", "load"];
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const UNIT_TEST_COMMAND_PREFIX = "node --import tsx/esm --test ";
const REQUIRED_UNIT_TESTS = [
  "client/src/lib/__tests__/inventoryComparison.test.ts",
  "client/src/lib/__tests__/uploadBackoff.test.ts",
  "server/__tests__/invite-email.test.ts",
];
const PROTECTED_SCRIPTS_SHA256 = "4f63dd26af4eee5e9ad238fcf745ac60b9a5e1d40d7ac52a9a63406155867221";
const body = "private fixture instruction\n";
const revision = "private-fixture-revision";
// Independent encoding oracle: path NUL bytes NUL, in locale-sorted path order.
const fingerprint = sha(`references/private.md\0nested private text\n\0SKILL.md\0${body}\0`);

function assertPackageScriptsContract(scripts) {
  const protectedScripts = Object.fromEntries(
    Object.entries(scripts)
      .filter(([name]) => name !== "test:unit")
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
  );
  assert.equal(sha(JSON.stringify(protectedScripts)), PROTECTED_SCRIPTS_SHA256,
    "all scripts except test:unit must remain unchanged");

  const unitCommand = scripts["test:unit"];
  assert.ok(typeof unitCommand === "string" && unitCommand.startsWith(UNIT_TEST_COMMAND_PREFIX),
    "test:unit must retain its required command prefix");
  const registeredTests = new Set(unitCommand.slice(UNIT_TEST_COMMAND_PREFIX.length).trim().split(/\s+/));
  for (const path of REQUIRED_UNIT_TESTS) {
    assert.ok(registeredTests.has(path), `the ${path} test must remain registered in test:unit`);
  }
}

function snapshot(root) {
  const rows = [];
  function walk(path, name) {
    const stat = lstatSync(path);
    const entry = { name, mode: stat.mode, size: stat.size, mtimeMs: stat.mtimeMs };
    if (stat.isSymbolicLink()) rows.push({ ...entry, link: readlinkSync(path) });
    else if (stat.isDirectory()) {
      rows.push(entry);
      for (const child of readdirSync(path).sort()) walk(join(path, child), `${name}/${child}`);
    } else if (stat.isFile()) rows.push({ ...entry, hash: sha(readFileSync(path)) });
    else rows.push(entry);
  }
  walk(root, "");
  return rows;
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "skill-status-private-"));
  const source = join(root, "source");
  const mirror = join(root, "mirror");
  const projection = join(root, "projection");
  mkdirSync(join(source, "safe-skill", "references"), { recursive: true });
  writeFileSync(join(source, ".workspace-revision"), `${revision}\n`);
  writeFileSync(join(source, "safe-skill", "SKILL.md"), body);
  writeFileSync(join(source, "safe-skill", "references", "private.md"), "nested private text\n");
  const overrides = {
    WORKSPACE_SKILLS_SOURCE: source, WORKSPACE_SKILLS_MIRROR_DIR: mirror,
    // These obsolete options must neither be used nor cause a write.
    WORKSPACE_SKILLS_PROJECTION_DIR: projection,
    WORKSPACE_SKILLS_LOCK_FILE: join(root, "uncertain.lock"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const sidecar = join(mirror, "safe-skill", ".workspace-skill-metadata.json");
  function metadata(changes = {}) {
    mkdirSync(join(mirror, "safe-skill"), { recursive: true });
    writeFileSync(sidecar, JSON.stringify({
      format: "workspace-skill-metadata/v1", skillId: "safe-skill",
      sourceRevision: revision, fingerprint, ...changes,
    }));
  }
  function unchanged(action) {
    const before = snapshot(root);
    const result = action();
    assert.deepEqual(snapshot(root), before, "diagnostic must not alter any entry or byte");
    return result;
  }
  return { root, source, mirror, projection, sidecar, metadata, unchanged };
}
function cli(f, args, { npm = false, unsetSource = false } = {}) {
  const env = { ...process.env };
  if (unsetSource) delete env.WORKSPACE_SKILLS_SOURCE;
  const result = f.unchanged(() => spawnSync(
    npm ? "npm" : process.execPath,
    npm ? ["run", "--silent", "workspace-skill:status", "--", ...args] : [SCRIPT, ...args],
    { env, encoding: "utf8", timeout: 10_000, maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"] },
  ));
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const output = `${result.stdout}${result.stderr}`;
  assert.ok(Buffer.byteLength(output) <= 1024);
  for (const privateValue of [f.root, f.source, f.mirror, revision, fingerprint, body.trim(), "nested private text"]) {
    assert.ok(!output.includes(privateValue), "private values must not appear in CLI output");
  }
  return result;
}
test("status has exact outcomes without any projection and never writes", (t) => {
  const f = fixture(t);
  assert.equal(existsSync(f.projection), false);
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "missing-mirror", code: 3 });
  f.metadata();
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "pass", code: 0 });
  // Metadata only: even a different runtime body cannot prove or disprove Agent loading.
  writeFileSync(join(f.mirror, "safe-skill", "SKILL.md"), "not the source body\n");
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "pass", code: 0 });
  f.metadata({ fingerprint: "0".repeat(64) });
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "mismatch", code: 1 });
  delete process.env.WORKSPACE_SKILLS_SOURCE;
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "unavailable-source", code: 2 });
  assert.equal(existsSync(f.projection), false);
});
test("all status outcomes preserve existing projection, backups, staging and uncertain locks", (t) => {
  const f = fixture(t);
  for (const name of ["projection", ".workspace-skill-staging-0123456789abcdef",
    ".workspace-skill-backup-fedcba9876543210"]) {
    mkdirSync(join(f.root, name));
    writeFileSync(join(f.root, name, "private-state"), "preserve\n");
  }
  writeFileSync(join(f.root, "uncertain.lock"), "unknown live owner\n");
  f.metadata();
  for (const args of [["status", "--skill", "safe-skill"], ["status", "--skill", "safe-skill", "--json"]]) {
    assert.equal(cli(f, args).status, 0);
    f.metadata({ extra: "unexpected" });
    assert.equal(cli(f, args).status, 1);
    rmSync(f.sidecar);
    assert.equal(cli(f, args).status, 3);
    assert.equal(cli(f, args, { unsetSource: true }).status, 2);
    f.metadata();
  }
});
test("public npm status has exact text and JSON outcomes with bounded redacted reporting", (t) => {
  const f = fixture(t);
  for (const json of [false, true]) {
    const args = ["--skill", "safe-skill", ...(json ? ["--json"] : [])];
    for (const [outcome, code] of [["missing-mirror", 3], ["pass", 0], ["mismatch", 1], ["unavailable-source", 2]]) {
      if (outcome === "pass") f.metadata();
      if (outcome === "mismatch") f.metadata({ sourceRevision: "wrong" });
      const result = cli(f, args, { npm: true, unsetSource: outcome === "unavailable-source" });
      assert.equal(result.status, code);
      assert.equal(result.stderr, "");
      if (json) assert.deepEqual(JSON.parse(result.stdout), { skill: "safe-skill", outcome });
      else assert.equal(result.stdout, `[workspace-skill] ${outcome}: safe-skill\n`);
    }
    rmSync(f.mirror, { recursive: true });
  }
});
for (const boundary of ["root", "ancestor", "skill", "sidecar"]) {
  test(`status rejects symlinked mirror ${boundary} without mutation`, (t) => {
    const f = fixture(t);
    f.metadata();
    const outside = join(f.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "metadata"), readFileSync(f.sidecar));
    if (boundary === "root") {
      rmSync(f.mirror, { recursive: true });
      symlinkSync(outside, f.mirror);
    } else if (boundary === "ancestor") {
      symlinkSync(outside, join(f.root, "redirect"));
      process.env.WORKSPACE_SKILLS_MIRROR_DIR = join(f.root, "redirect", "missing");
    } else if (boundary === "skill") {
      rmSync(join(f.mirror, "safe-skill"), { recursive: true });
      symlinkSync(outside, join(f.mirror, "safe-skill"));
    } else {
      rmSync(f.sidecar);
      symlinkSync(join(outside, "metadata"), f.sidecar);
    }
    assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "mismatch", code: 1 });
    assert.equal(cli(f, ["status", "--skill", "safe-skill", "--json"]).status, 1);
  });
}
test("invalid slugs, arguments, metadata and missing skills fail closed with no input echo", (t) => {
  const f = fixture(t);
  f.metadata();
  for (const slug of ["../private", "/private", "BadSlug", "a\\b", "x".repeat(4096), "secret\nvalue"]) {
    assert.deepEqual(f.unchanged(() => helper.mirrorStatus(slug)), { outcome: "mismatch", code: 1 });
    const result = cli(f, ["status", "--skill", slug]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "[workspace-skill] FAIL invalid-skill-id.\n");
  }
  for (const args of [[], ["status"], ["status", "--all"], ["status", "--skill", "safe-skill", "--unsafe"],
    ["status", "--skill", "safe-skill", "--skill", "safe-skill"]]) {
    assert.equal(cli(f, args).status, 1);
  }
  for (const bytes of ["{}", "{", "null", "[]", "x".repeat(20_000)]) {
    writeFileSync(f.sidecar, bytes);
    assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "mismatch", code: 1 });
  }
  f.metadata();
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("unknown-skill")), { outcome: "mismatch", code: 1 });
  writeFileSync(join(f.source, "safe-skill", "references", "private.md"), "changed nested bytes\n");
  assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "mismatch", code: 1 });
});
for (const boundary of ["revision", "source", "ancestor", "nested", "special", "missing-entry", "unexpected"]) {
  test(`unsafe or unavailable source (${boundary}) stays unavailable and unchanged`, (t) => {
    const f = fixture(t);
    f.metadata();
    const revisionPath = join(f.source, ".workspace-revision");
    if (boundary === "revision") writeFileSync(revisionPath, "\n");
    if (boundary === "source") {
      process.env.WORKSPACE_SKILLS_SOURCE = join(f.root, "source-link");
      symlinkSync(f.source, process.env.WORKSPACE_SKILLS_SOURCE);
    }
    if (boundary === "ancestor") {
      symlinkSync(f.root, join(f.root, "ancestor-link"));
      process.env.WORKSPACE_SKILLS_SOURCE = join(f.root, "ancestor-link", "source");
    }
    if (boundary === "nested") {
      symlinkSync(revisionPath, join(f.source, "safe-skill", "references", "link"));
    }
    if (boundary === "special") execFileSync("mkfifo", [join(f.source, "safe-skill", "pipe")]);
    if (boundary === "missing-entry") rmSync(join(f.source, "safe-skill", "SKILL.md"));
    if (boundary === "unexpected") writeFileSync(join(f.source, "unexpected"), "private\n");
    assert.deepEqual(f.unchanged(() => helper.mirrorStatus("safe-skill")), { outcome: "unavailable-source", code: 2 });
    assert.equal(cli(f, ["status", "--skill", "safe-skill"]).status, 2);
  });
}
test("retired operations have no aliases or exports and cannot create or clean any state", (t) => {
  const f = fixture(t);
  f.metadata();
  writeFileSync(join(f.root, "uncertain.lock"), "preserve\n");
  const scripts = JSON.parse(readFileSync("package.json")).scripts;
  for (const operation of retired) {
    assert.equal(scripts[`workspace-skill:${operation}`], undefined);
    const result = cli(f, [operation, "--json"]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "[workspace-skill] FAIL invalid-command.\n");
  }
  for (const name of ["refreshProjection", "validateProjection", "loadSkills"]) assert.equal(helper[name], undefined);
  assert.deepEqual(Object.keys(scripts).filter((name) => /^account-skill(?::|$)/.test(name)), []);
  assert.equal(existsSync(f.projection), false);
});
test("active repository callers and instructions do not invoke retired operations", () => {
  const pattern = /workspace-skill:(?:refresh|validate|audit|load)\b|\b(?:refreshProjection|validateProjection|loadSkills)\b/;
  function walk(path) {
    for (const name of readdirSync(path)) {
      const file = join(path, name);
      const stat = lstatSync(file);
      if (stat.isDirectory()) walk(file);
      else if (/\.(?:mjs|[jt]sx?|json|ya?ml|sh)$/.test(name) &&
               file !== "scripts/workspace-skill-sync.test.mjs") {
        assert.doesNotMatch(readFileSync(file, "utf8"), pattern, file);
      }
    }
  }
  for (const path of ["scripts", "client", "server", ".github"]) walk(path);
  for (const path of ["README.md", "replit.md", "AGENTS.md", "docs/skill-mirror-sync.md"]) {
    assert.doesNotMatch(readFileSync(path, "utf8"), pattern, path);
  }
});
test("additive unit-test registrations do not break the package scripts contract", () => {
  const scripts = JSON.parse(readFileSync("package.json")).scripts;
  assert.doesNotThrow(() => assertPackageScriptsContract({
    ...scripts,
    "test:unit": `${scripts["test:unit"]} scripts/__tests__/future-unit-test.test.mjs`,
  }));
});
test("protected script additions, removals, and edits fail the package scripts contract", () => {
  const scripts = JSON.parse(readFileSync("package.json")).scripts;
  const changedValue = { ...scripts, "test:workspace-skill": "node --test changed.test.mjs" };
  const addedScript = { ...scripts, "unexpected:script": "node scripts/unexpected.mjs" };
  const { "workspace-skill:status": _removed, ...removedScript } = scripts;

  for (const fixture of [changedValue, addedScript, removedScript]) {
    assert.throws(() => assertPackageScriptsContract(fixture));
  }
});
test("removing a required unit test fails the package scripts contract", () => {
  const scripts = JSON.parse(readFileSync("package.json")).scripts;
  const removedTest = REQUIRED_UNIT_TESTS[0];
  assert.throws(() => assertPackageScriptsContract({
    ...scripts,
    "test:unit": scripts["test:unit"].replace(removedTest, ""),
  }));
});
test("all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved", () => {
  const scripts = JSON.parse(readFileSync("package.json")).scripts;
  assertPackageScriptsContract(scripts);
  assert.equal(scripts["test:migration-contract"], "node --test scripts/__tests__/migration-contract.test.mjs");
  assert.equal(scripts["test:release-schema-contract"], "node --test scripts/__tests__/release-schema-preflight.test.mjs");
  assert.equal(
    scripts["test:validation-contracts"],
    "node --test scripts/__tests__/follow-up-source-selection.test.mjs scripts/__tests__/legacy-gate-retirement.test.mjs scripts/__tests__/unified-gate-retry.test.mjs scripts/__tests__/unified-gate-summaries.test.mjs scripts/__tests__/validation-contracts-registration.test.mjs",
  );
  assert.equal(scripts["test:unified-gate-contract"], "node --test scripts/__tests__/unified-gate.test.mjs");
  for (const [path, hash] of [
    ["docs/validation/manifest.json", "c012379ed2202cee6acd3d9a326f20975b78869ce14f444dd80a3593d9db507d"],
    ["playwright.config.ts", "db24ec64d59a1f30926e354fd74f538402d750dc5c6b616b04368020e216b39d"],
    ["scripts/run-browser-tests.mjs", "cf239cd9a615ee58cb05561c6a3aa64b1002e132a7ba1cc0ff65b51603e7a0cf"],
    [".gitignore", "abe4bb0a9738623c036d0198917fe7e84f0279e4e2f5770ede339b785913dd8e"],
    [".replitignore", "201ae5654f40fb151fe08baf32dda4d323d8514cdc9e91d8f3fc82a6750b566d"],
  ]) assert.equal(sha(readFileSync(path)), hash, path);
  const steps = JSON.parse(readFileSync("docs/validation/manifest.json")).tiers["test-heavy"];
  assert.equal(steps.priority, 3);
  assert.equal(steps.timeoutMs, 3600000);
  assert.equal(steps.steps.length, 20);
  assert.equal(steps.steps.at(-1).name, "browser-tests");
  const browserConfig = readFileSync("playwright.config.ts", "utf8");
  assert.match(browserConfig, /fullyParallel:\s*true/);
  assert.match(browserConfig, /workers:\s*1/);
  assert.match(browserConfig, /BROWSER_TEST_SHARD_CHILD/);
  assert.match(browserConfig, /reporter:\s*shardChild/);
  assert.match(browserConfig, /actionTimeout:\s*10_000/);
  assert.match(browserConfig, /navigationTimeout:\s*20_000/);
  assert.match(browserConfig, /name:\s*"chromium"/);
  assert.match(browserConfig, /name:\s*"mobile-chromium"/);
  assert.match(browserConfig, /grepInvert:\s*\/@mobile-image-orientation\|@mobile-location-preview-carousel\//);
  assert.match(browserConfig, /grep:\s*\/@mobile-image-orientation\|@mobile-location-preview-carousel\//);
  assert.match(browserConfig, /BROWSER_TEST_LOCAL_IMAGE_DIR/);
  const browserRunner = readFileSync("scripts/run-browser-tests.mjs", "utf8");
  assert.match(browserRunner, /BROWSER_TEST_LOCAL_IMAGE_DIR/);
  assert.match(browserRunner, /await rm\(browserTestImageDir, \{ recursive: true, force: true \}\)/);
  assert.match(browserRunner, /BROWSER_TEST_SHARD_COUNT/);
  assert.match(browserRunner, /--shard=\$\{shard\}\/\$\{shardCount\}/);
  assert.match(browserRunner, /merge-reports/);
  assert.match(browserRunner, /PLAYWRIGHT_JSON_OUTPUT_NAME:\s*"test-results\/failure-gate\/playwright\.json"/);
  const validationJob = readFileSync(".github/workflows/validation.yml", "utf8")
    .split("  validate:")[1].split("  validation-result:")[0];
  const jobMinutes = Number(validationJob.match(/^\s+timeout-minutes:\s+(\d+)\s*$/m)?.[1]);
  assert.equal(jobMinutes, 75);
  assert.ok(jobMinutes * 60_000 > steps.timeoutMs, "CI must allow setup/reporting beyond the heavy budget");
  assert.deepEqual(steps.steps.filter(({ name }) =>
    name === "migration-contract" || name === "release-schema-contract"), [
    { name: "migration-contract", kind: "test", command: ["npm", "run", "test:migration-contract"] },
    { name: "release-schema-contract", kind: "test", command: ["npm", "run", "test:release-schema-contract"] },
  ]);
  assert.deepEqual(steps.steps.filter(({ name }) => name === "workspace-skill-contract"), [
    { name: "workspace-skill-contract", kind: "test", command: ["npm", "run", "test:workspace-skill"] },
  ]);
});
test("gitignore enforces git-workflow exclusions while preserving archive negations and private-state ignores", () => {
  const lines = readFileSync(".gitignore", "utf8").split("\n").filter(Boolean);
  for (const required of [
    "/uploads/",
    "/screenshots/",
    "/backups/",
    "*.[zZ][iI][pP]",
    ".[eE][nN][vV]",
    ".[eE][nN][vV].*",
    "*.[eE][nN][vV]",
    "*.[eE][nN][vV].*",
    ".agents/skills/.workspace-projections/",
    ".agents/skills/.workspace-projections.lock",
    "/.local/failure-gate-unified/",
    "/.local/fgu-migration/",
    "/.local/tasks/",
    "!docs/validation/archive/legacy-failure-gate/.local/",
    "!docs/validation/archive/legacy-failure-gate/.local/**",
    "!docs/validation/archive/legacy-failure-gate/test-results/",
    "!docs/validation/archive/legacy-failure-gate/test-results/**",
  ]) {
    assert.ok(lines.includes(required), `.gitignore must include ${required}`);
  }
  assert.equal(
    lines.filter((line) => line === ".crash_log.json").length,
    1,
    ".gitignore must not duplicate .crash_log.json",
  );
  for (const ignoredPath of [
    "uploads/sample.jpg",
    "screenshots/preview.png",
    "backups/db.sql",
    "archive.zip",
    "archive.ZIP",
    "nested/file.Zip",
    ".env",
    ".ENV",
    ".env.local",
    "app.env",
    "app.env.production",
  ]) {
    const res = spawnSync("git", ["check-ignore", "-q", "--no-index", "--", ignoredPath], { encoding: "utf8" });
    assert.equal(res.status, 0, `${ignoredPath} must be ignored by .gitignore`);
  }
  for (const unignoredPath of [
    "docs/validation/archive/legacy-failure-gate/.local/sample.txt",
    "docs/validation/archive/legacy-failure-gate/test-results/sample.txt",
    "client/src/uploads/component.ts",
  ]) {
    const res = spawnSync("git", ["check-ignore", "-q", "--no-index", "--", unignoredPath], { encoding: "utf8" });
    assert.equal(res.status, 1, `${unignoredPath} must remain unignored`);
  }
});

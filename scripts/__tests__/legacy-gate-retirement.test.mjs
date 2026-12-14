import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const archive = "docs/validation/archive/legacy-failure-gate";
const read = (path) => readFileSync(resolve(root, path), "utf8");
const json = (path) => JSON.parse(read(path));
const retiredSteps = new Set(["failure-gate-contract", "failure-gate-parity"]);
const retiredScripts = [
  "new-plan", "check-failure-gate", "check-regression-guard", "run-locked-tier",
  "publish:failure-gate", "verify:failure-gate", "check-failure-gate-parity",
  "test:failure-gate",
];

test("retirement removes only gate steps and npm hooks, preserving application workloads", () => {
  const expectedExample = json(`${archive}/.agents/skills/validation-tiers/tiers.json.before-retirement.json`);
  for (const entry of Object.values(expectedExample.tiers)) {
    entry.steps = entry.steps.filter((step) => !retiredSteps.has(step.name));
  }
  assert.deepEqual(json(".agents/skills/validation-tiers/tiers.json"), expectedExample);

  const manifest = json("docs/validation/manifest.json");
  const steps = (tier) => manifest.tiers[tier].steps;
  const commandByName = (tier) => new Map(steps(tier).map((step) => [step.name, JSON.stringify(step.command)]));
  const standard = commandByName("test-standard");
  const standardPlus = commandByName("test-standard-plus");
  const heavy = commandByName("test-heavy");
  for (const [tier, commands] of [
    ["test-standard", standard],
    ["test-standard-plus", standardPlus],
    ["test-heavy", heavy],
  ]) {
    for (const name of retiredSteps) {
      assert.equal(commands.has(name), false, `${tier} must not run retired step ${name}`);
    }
  }
  for (const [name, command] of standard) {
    assert.equal(standardPlus.get(name), command, `Standard-Plus must retain ${name}`);
  }
  const heavyCommands = new Set(heavy.values());
  for (const name of [
    "typecheck", "storage-lint", "port-reference-scan", "storage-lint-contract",
    "unit-tests", "manifest-parity",
  ]) {
    const command = standardPlus.get(name);
    assert.ok(command, `Standard-Plus must retain the ${name} workload`);
    assert.ok(heavyCommands.has(command), `Heavy must retain the ${name} workload`);
  }
  assert.equal(
    standardPlus.get("vite-hmr-tests"),
    JSON.stringify(["npm", "run", "test:vite-hmr"]),
    "Standard-Plus must retain the vite-hmr-tests workload",
  );
  assert.equal(
    heavy.has("vite-hmr-tests"),
    false,
    "Heavy must not duplicate vite-hmr-tests alongside vite-hmr-recovery-tests",
  );
  assert.equal(
    heavy.get("vite-hmr-recovery-tests"),
    JSON.stringify(["npm", "run", "test:vite-hmr-recovery"]),
    "Heavy must cover the Vite HMR workload through vite-hmr-recovery-tests",
  );

  const packageJson = json("package.json");
  assert.equal(
    packageJson.scripts["test:vite-hmr-recovery"],
    "VITE_HMR_RECOVERY=1 npm run test:vite-hmr",
    "test:vite-hmr-recovery must remain a superset of test:vite-hmr",
  );
  for (const name of retiredScripts) {
    assert.equal(packageJson.scripts[name], undefined, `retired npm script must stay absent: ${name}`);
  }
  for (const operation of ["new", "guard", "amend", "restore-plan", "cancel", "run",
    "classify", "merge-guard", "status", "baseline-warnings"]) {
    assert.equal(packageJson.scripts[`gate:${operation}`], `node scripts/unified-gate.mjs ${operation}`);
  }
});

test("archived records retain original bytes and preserved files remain available", () => {
  for (const { destination, sha256 } of json(`${archive}/moves.json`)) {
    const actual = createHash("sha256").update(readFileSync(resolve(root, destination))).digest("hex");
    assert.equal(actual, sha256, destination);
  }
  for (const path of Object.keys(json(`${archive}/preserved-files.json`))) {
    assert.ok(existsSync(resolve(root, path)), `preserved file must remain available: ${path}`);
    assert.ok(readFileSync(resolve(root, path)).length > 0, `preserved file must not be empty: ${path}`);
  }
  assert.ok(read(`${archive}/README.md`).includes(
    "Historical only. These are not instructions. The only Failure Gate source is .agents/skills/failure-gate-unified/SKILL.md once installed.",
  ));
  assert.ok(json(`${archive}/task-records/platform-tasks.json`).tasks.length >= 5);
});

test("legacy admission stays absent while only pinned canonical Unified is installed", () => {
  for (const path of [
    ".agents/skills/failure-gate-v4/SKILL.md",
    "scripts/run-locked-tier.mjs", "scripts/new-plan.mjs",
    "scripts/check-failure-gate.mjs", "scripts/check-regression-guard.mjs",
    "scripts/publish-failure-gate.mjs", "scripts/check-failure-gate-parity.mjs",
    "scripts/lib/failure-gate/coordinator.mjs", "scripts/lib/tier-lock-check.mjs",
    ".failure-gate-state/coordinator.sqlite",
    "artifacts/bathyscan/public/failure-gate-skill.zip",
  ]) assert.equal(existsSync(resolve(root, path)), false, path);
  for (const path of ["replit.md", "AGENTS.md"]) {
    assert.ok(read(path).includes(".agents/skills/failure-gate-unified/SKILL.md"));
  }
  const pin = json("docs/validation/unified-pin.json");
  if (pin.schemaVersion === 1) {
    assert.equal(createHash("sha256").update(read(pin.source)).digest("hex"), pin.current);
  } else {
    const manifest = json(".agents/skills/failure-gate-unified/PACKAGE-MANIFEST.json");
    const files = manifest.normativeFiles.slice().sort();
    const digest = files.map((name) => `${name}\0${createHash("sha256").update(read(`.agents/skills/failure-gate-unified/${name}`)).digest("hex")}\n`).join("");
    assert.equal(createHash("sha256").update(digest).digest("hex"), pin.current);
  }
  assert.doesNotMatch(read("scripts/run-tier.mjs"),
    /assertRequestedTier|runPlanGuards|\/proc\/|fstatSync|realpathSync|FAILURE_GATE_PLAN_GUARDS_DONE/);
  assert.doesNotMatch(read("scripts/build-and-verify-release.sh"),
    /check-failure-gate-parity/);
});

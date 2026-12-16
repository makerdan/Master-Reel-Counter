import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync,
  cpSync, symlinkSync, existsSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir, platform } from "node:os";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { emptyRegistry, readRegistry, taskState, pins, hash, TIERS, compareRegistry,
  mergeGuard, withWriter, validateRegistry, git, environmentAvailability, migrateRegistryStorage, digest,
  importLegacyRegistry, append, saveRegistry }
  from "../lib/unified-gate/store.mjs";
import { V2_DIRECTORY, validateV2Store } from "../lib/unified-gate/registry-v2.mjs";
import { provision, amend, guard, restorePlan, cancel, classifyFailure, prepareDraft,
  baselineWarnings } from "../lib/unified-gate/plans.mjs";
import { run, target, classificationLog, proveDead, processesStartedSince } from "../lib/unified-gate/execution.mjs";
import { summaryHistory, eligibility } from "../lib/unified-gate/summaries.mjs";
import { SCALE, populateScale, scaleId, taskDirectory, identityFile } from "./fixtures/registry-scale.mjs";

const project = resolve(import.meta.dirname, "../..");
test("gate Git reads retain complete registries larger than four megabytes", (t) => {
  const root = fixture(t);
  const content = JSON.stringify({ payload: "x".repeat(4_100_000) });
  write(root, "large-registry.json", content);
  git(root, ["add", "large-registry.json"]);
  git(root, ["commit", "-qm", "large registry fixture"]);
  assert.equal(git(root, ["show", "HEAD:large-registry.json"]).stdout, content);
});

test("source snapshot recovers one failed inventory read without trusting partial output", (t) => {
  const root = fixture(t);
  const expected = target(root);
  const original = childProcess.spawnSync;
  const retries = [];
  let inventories = 0;
  childProcess.spawnSync = (command, args, options) => {
    if (command === "git" && args[0] === "ls-files" && args[1] === "--cached") {
      inventories++;
      if (inventories === 1) return { status: null, signal: "SIGTERM",
        error: { code: "ETIMEDOUT" }, stdout: "untrusted-partial-path\0",
        stderr: "DO_NOT_REPORT_RAW_STDERR" };
    }
    return original(command, args, options);
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(target(root, { onGitRetry: (record) => retries.push(record) }), expected);
    assert.equal(inventories, 2);
    assert.equal(retries.length, 1);
    assert.equal(retries[0].errorCode, "ETIMEDOUT");
    assert.equal(retries[0].signal, "SIGTERM");
    assert.equal(JSON.stringify(retries).includes("DO_NOT_REPORT_RAW_STDERR"), false);
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  }
});

function mockSnapshotGit(t, intercept) {
  const original = childProcess.spawnSync;
  childProcess.spawnSync = (command, args, options) => intercept(command, args, options, original);
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  });
}
function snapshotClock(t) {
  let now = 0;
  const descriptor = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  t.after(() => {
    if (descriptor) Object.defineProperty(performance, "now", descriptor);
    else delete performance.now;
  });
  return { advance(ms) { now += ms; } };
}

test("source snapshot keeps the existing per-read caps and total read allowance", (t) => {
  const root = fixture(t);
  const expected = target(root);
  const clock = snapshotClock(t);
  const timeouts = [];
  let inventories = 0;
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git") {
      timeouts.push(options.timeout);
      if (args[0] === "ls-files" && inventories++ === 0) {
        clock.advance(3000);
        return { status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" }, stdout: "" };
      }
      clock.advance(5);
    }
    return original(command, args, options);
  });
  assert.deepEqual(target(root), expected);
  assert.deepEqual(timeouts, [3000, 3000, 2995, 2990]);
});

test("source snapshot blocks after a second inventory failure and reports safe process details", (t) => {
  const root = fixture(t);
  let inventories = 0;
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git" && args[0] === "ls-files") {
      inventories++;
      return { status: 128, signal: null, stdout: "partial\0", stderr: "DO_NOT_REPORT_RAW_STDERR" };
    }
    return original(command, args, options);
  });
  assert.throws(() => target(root), (error) => {
    assert.match(error.message, /git prerequisite failed: ls-files \(status=128, signal=none, error=none\)/);
    assert.equal(error.message.includes("DO_NOT_REPORT_RAW_STDERR"), false);
    return true;
  });
  assert.equal(inventories, 2);
});

test("source snapshot never extends an exhausted read budget", (t) => {
  const root = fixture(t);
  const clock = snapshotClock(t);
  let inventories = 0;
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git") {
      clock.advance(3000);
      if (args[0] === "ls-files") {
        inventories++;
        return { status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" }, stdout: "" };
      }
    }
    return original(command, args, options);
  });
  assert.throws(() => target(root), /git source snapshot read budget exhausted/);
  assert.equal(inventories, 1, "no child is dispatched once the original aggregate allowance is exhausted");
});

test("source snapshot rejects successful commands that finish outside the aggregate budget", (t) => {
  const root = fixture(t);
  const clock = snapshotClock(t);
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git") clock.advance(args[0] === "rev-parse" ? 3000 : 3001);
    return original(command, args, options);
  });
  assert.throws(() => target(root), /git source snapshot read budget exhausted/);
});

test("source snapshot rejects a HEAD change during a recovered inventory read", (t) => {
  const root = fixture(t);
  let heads = 0;
  let inventories = 0;
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git" && args[0] === "rev-parse" && ++heads === 2)
      return { status: 0, signal: null, stdout: "0".repeat(40) + "\n" };
    if (command === "git" && args[0] === "ls-files" && ++inventories === 1)
      return { status: 1, signal: null, stdout: "" };
    return original(command, args, options);
  });
  assert.throws(() => target(root), /git HEAD changed during source snapshot retry/);
});

test("source snapshot retry finalizes a disposable bound run and retains after-read diagnostics", async (t) => {
  const root = fixture(t);
  const state = await provision(root, spec());
  let inventories = 0;
  mockSnapshotGit(t, (command, args, options, original) => {
    if (command === "git" && args[0] === "ls-files" && args[1] === "--cached" && ++inventories === 2)
      return { status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" }, stdout: "partial\0" };
    return original(command, args, options);
  });
  const result = await run(root, ctx(state));
  assert.equal(result.state, "PASS");
  assert.equal(result.cleanupConfirmed, true);
  assert.deepEqual(result.targetAfter, result.target);
  assert.equal(inventories, 3);
  assert.deepEqual(result.gitSnapshotRetries, [
    { phase: "after", command: "ls-files", attempt: 1, status: null, signal: "SIGTERM", errorCode: "ETIMEDOUT" },
  ]);
  const recorded = taskState(readRegistry(root).tasks[state.id]).runs.at(-1);
  assert.deepEqual(recorded.gitSnapshotRetries, result.gitSnapshotRetries);
  assert.equal(recorded.state, "PASS");
});

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");
}
function fixture(t, { timeoutMs = 3000, command = [process.execPath, "-e",
  "require('fs').writeFileSync('.local/executed','yes')"], extra = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "unified-gate-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // A directory-only pattern would not ignore this fixture's dependency symlink.
  write(root, ".gitignore", ".local/\nnode_modules\n");
  const source = "# Setup fixture contract\n";
  const pin = hash(source);
  write(root, ".agents/skills/failure-gate-unified/SKILL.md", source);
  write(root, `docs/validation/unified-revisions/${pin}.txt`, source);
  write(root, "docs/validation/unified-pin.json", { schemaVersion: 1,
    source: ".agents/skills/failure-gate-unified/SKILL.md", current: pin,
    revisions: { [pin]: `docs/validation/unified-revisions/${pin}.txt` } });
  write(root, "docs/validation/unified-registry.json", emptyRegistry());
  write(root, "docs/validation/failure-baseline.json", { schemaVersion: 1, records: [] });
  write(root, "docs/validation/manifest.json", { tiers: Object.fromEntries(TIERS.map((tier) =>
    [tier, { timeoutMs, steps: [{ name: "fixture-probe", kind: "test", command }, ...extra] }])) });
  cpSync(join(project, "scripts/lib/unified-gate"), join(root, "scripts/lib/unified-gate"), { recursive: true });
  for (const name of ["baseline.mjs", "owned-process-group.mjs", "tiers.mjs"]) copyFileSync(join(project, "scripts/lib", name), join(root, "scripts/lib", name));
  copyFileSync(join(project, "scripts/unified-gate.mjs"), join(root, "scripts/unified-gate.mjs"));
  copyFileSync(join(project, "scripts/unified-step.mjs"), join(root, "scripts/unified-step.mjs"));
  copyFileSync(join(project, "scripts/run-tier.mjs"), join(root, "scripts/run-tier.mjs"));
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"), "dir");
  const execute = (args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 3000 });
    assert.equal(result.status, 0, result.stderr);
  };
  execute(["init", "-q"]);
  execute(["config", "user.email", "fixture@example.invalid"]);
  execute(["config", "user.name", "Gate fixture"]);
  execute(["add", "."]); execute(["commit", "-qm", "fixture seed"]);
  return root;
}
function spec(tier = "test-fast") {
  return { title: "Fixture task only", scope: "Exercise only a bounded temporary setup probe.",
    tier, why: "The fixture test verifies the gate contract.",
    coverage: "fixture-probe in the fixture manifest", ignoredBaselines: [], ownedBaselines: [],
    approval: { reference: "fixture-only owner instruction", direction: "Run this temporary setup probe",
      applicability: "This approval covers this fixture specification and its selected tier." },
    assertions: [{ requirement: "Reject unauthorized validation", check: "Bound fixture probe and guard assertions" }] };
}
function modular(root, observed = true) {
  const pinPath = "docs/validation/unified-pin.json";
  const pin = JSON.parse(readFileSync(join(root, pinPath)));
  const packagePath = ".agents/skills/failure-gate-unified";
  cpSync(join(project, packagePath), join(root, packagePath), { recursive: true });
  const current = JSON.parse(readFileSync(join(project, pinPath))).current;
  const directory = `docs/validation/unified-revisions/${current}`;
  cpSync(join(project, packagePath), join(root, directory), { recursive: true });
  write(root, pinPath, { ...pin, schemaVersion: 2, current,
    acceptance: { state: observed ? "OBSERVED" : "NOT_OBSERVED",
      evidence: "Disposable fixture only, not actual host acceptance" },
    revisions: { ...pin.revisions, [current]: { kind: "normative-package", directory } } });
}
function modularSpec() {
  return { ...spec(), claim: "stable-fixture-local-claim",
    regressionGuard: "Normal: changed reference must block admission; contract tamper fixture asserts rejection before workload." };
}
test("selected maintenance package pins every normative file and preserves prior task revisions", () => {
  const directory = join(project, ".agents/skills/failure-gate-unified");
  const manifest = JSON.parse(readFileSync(join(directory, "PACKAGE-MANIFEST.json")));
  const selected = pins(project);
  assert.equal(manifest.normativeContractSha256, selected.current);
  assert.deepEqual(manifest.files.map(({ path }) => path).sort(),
    ["README.md", "REVISION-NOTES.md", "SKILL.md",
      "references/gate-maintenance.md", "references/planning-and-publication.md",
      "references/resumable-validation.md"].sort());
  assert.deepEqual(manifest.normativeFiles.slice().sort(),
    manifest.files.filter(({ role }) => role === "normative").map(({ path }) => path).sort());
  assert.match(manifest.previousNormativeContractSha256, /^[a-f0-9]{64}$/);
  for (const file of manifest.files) {
    const bytes = readFileSync(join(directory, file.path));
    assert.equal(bytes.length, file.bytes, file.path);
    assert.equal(hash(bytes), file.sha256, file.path);
    assert.deepEqual(bytes, readFileSync(join(project,
      selected.revisions[selected.current].directory, file.path)), file.path);
  }
  const priorProjectRevision = "5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b";
  assert.ok(selected.revisions[priorProjectRevision], "prior sealed task revision remains mapped");
  assert.doesNotThrow(() => pins(project, priorProjectRevision));
  const maintenance = readFileSync(join(directory, "references/gate-maintenance.md"), "utf8");
  for (const boundary of [
    "Establish where the failure occurs first",
    "Unrelated development services may remain running",
    "bounded search of accessible recovery sources",
    "stop repeating the restoration request",
    "Future operation after acknowledged state loss is not restoration",
    "Implementation delivered; acceptance deferred; activation disabled",
    "Deferral does not waive a",
    "Do not disable unrelated, already accepted capabilities",
  ]) assert.ok(maintenance.includes(boundary), boundary);
});
test("standing-recovery pin rejects changes to every normative file without trusting its manifest", (t) => {
  const root = fixture(t);
  modular(root);
  const pin = pins(root);
  for (const name of ["SKILL.md", "references/gate-maintenance.md",
    "references/planning-and-publication.md", "references/resumable-validation.md"]) {
    const path = join(root, ".agents/skills/failure-gate-unified", name);
    const bytes = readFileSync(path);
    writeFileSync(path, Buffer.concat([bytes, Buffer.from("\nfixture drift\n")]));
    assert.throws(() => pins(root), /normative contract mismatch/, name);
    writeFileSync(path, bytes);
  }
  const manifest = join(root, ".agents/skills/failure-gate-unified/PACKAGE-MANIFEST.json");
  const declared = JSON.parse(readFileSync(manifest));
  declared.normativeFiles = declared.normativeFiles.filter((name) => !name.includes("resumable"));
  writeFileSync(manifest, JSON.stringify(declared));
  writeFileSync(join(root, ".agents/skills/failure-gate-unified/references/resumable-validation.md"), "drift");
  assert.throws(() => pins(root), /normative contract mismatch/);
  assert.equal(pin.current, JSON.parse(readFileSync(join(root, "docs/validation/unified-pin.json"))).current);
});
function installRegression(root) {
  for (const directory of [".agents/skills/regression-guard", "docs/validation/regression-guard-revisions"]) {
    cpSync(join(project, directory), join(root, directory), { recursive: true });
  }
  copyFileSync(join(project, "docs/validation/regression-guard-pin.json"),
    join(root, "docs/validation/regression-guard-pin.json"));
  const pin = JSON.parse(readFileSync(join(root, "docs/validation/unified-pin.json")));
  pin.regressionGuard = JSON.parse(readFileSync(join(root, "docs/validation/regression-guard-pin.json"))).current;
  write(root, "docs/validation/unified-pin.json", pin);
}
const normalGuard = () => ({ form: "normal", material: true,
  rationale: "Admission validation changes an existing enforcement boundary.",
  covers: "A material repair with an empty guard must not reach execution.",
  testLocation: "scripts/__tests__/unified-gate.test.mjs — rejects incomplete guards",
  assertion: "Reject the candidate and leave the prior sealed plan bytes unchanged." });
test("Regression Guard forms round-trip; invalid amendments preserve seals and historical plans", async (t) => {
  const root = fixture(t);
  const old = await provision(root, spec());
  installRegression(root);
  assert.equal(guard(root, ctx(old)).plan, old.plan);
  const input = { ...spec(), regression: normalGuard() };
  const draft = prepareDraft(root, input);
  assert.match(draft.plan, /\*\*Covers:\*\*/);
  assert.ok(draft.plan.includes(normalGuard().rationale));
  write(root, "guard-spec.json", input);
  const draftRegistry = JSON.stringify(readRegistry(root));
  assert.equal(cli(root, ["draft", "--spec", "guard-spec.json"]).status, 0);
  assert.equal(JSON.stringify(readRegistry(root)), draftRegistry);
  write(root, "duplicate-spec.json", JSON.stringify(input).replace(
    '"form":"normal"', '"form":"normal","form":"normal"'));
  const duplicate = cli(root, ["draft", "--spec", "duplicate-spec.json"]);
  assert.equal(duplicate.status, 2);
  assert.match(duplicate.stderr, /duplicate JSON field/);
  assert.throws(() => prepareDraft(root, { ...input,
    scope: input.scope + "\n## Regression Guard\nAn injected duplicate section." }), /duplicate/);
  const state = await provision(root, input);
  const original = JSON.stringify(readRegistry(root));
  for (const regression of [undefined, {}, { ...normalGuard(), covers: "TODO" },
    { ...normalGuard(), form: "self" }, { ...normalGuard(), extra: "mixed" },
    { form: "deferred", material: true, rationale: "Wait for proposed future tests." },
    { ...normalGuard(), testLocation: "../unsafe.test.js" }]) {
    await assert.rejects(amend(root, state.id, { ...input, regression }, "fixture invalid amendment"), /Regression Guard/);
    assert.equal(JSON.stringify(readRegistry(root)), original);
    assert.equal(readFileSync(join(root, state.planPath), "utf8"), state.plan);
  }
  for (const regression of [
    { form: "self", material: false, rationale: "Only adds the test for otherwise unchanged behavior.",
      testLocation: normalGuard().testLocation, assertion: normalGuard().assertion },
    { form: "excluded", material: false, rationale: "Only changes comments; no executable behavior is modified.", category: "internal" },
    { form: "na", material: true, rationale: "Entire feature is removed without any surviving recurrence path.",
      category: "removed", scenario: "The obsolete read-only information panel is entirely removed.",
      evidence: "No handlers or data side effects remain in the inspected scope.",
      alternatives: "Surviving navigation is separately covered by its existing case.",
      residualRisk: "Manual confirmation of the removed panel remains documented." },
  ]) {
    const next = await amend(root, state.id, { ...input, regression }, "fixture supported form");
    assert.equal(guard(root, ctx(next)).spec.regression.form, regression.form);
  }
});
test("Regression Guard full pin and actual CLI/exported routes reject drift without plan mutation", async (t) => {
  const root = fixture(t); modular(root); installRegression(root);
  const state = await provision(root, { ...modularSpec(), regression: normalGuard() });
  assert.equal(cli(root, ["guard", "--id", state.id, "--tier", state.tier], state).status, 0);
  assert.equal(exportedRunWithoutHostIntegration(root, state).status, 0);
  for (const name of ["SKILL.md", "reference/enforcement-contract.md", "reference/delivery-handoff.md"]) {
    const path = join(root, ".agents/skills/regression-guard", name);
    const bytes = readFileSync(path);
    writeFileSync(path, Buffer.concat([bytes, Buffer.from("drift")]));
    assert.throws(() => prepareDraft(root, { ...spec(), regression: normalGuard() }), /contract drift/);
    assert.equal(cli(root, ["guard", "--id", state.id, "--tier", state.tier], state).status, 2);
    assert.equal(exportedRunWithoutHostIntegration(root, state).status, 2);
    assert.equal(readFileSync(join(root, state.planPath), "utf8"), state.plan);
    writeFileSync(path, bytes);
  }
  const pin = JSON.parse(readFileSync(join(root, "docs/validation/regression-guard-pin.json")));
  const snapshot = join(root, pin.revisions[pin.current], "reference/delivery-handoff.md");
  writeFileSync(snapshot, "changed snapshot");
  assert.throws(() => guard(root, ctx(state)), /contract drift/);
  rmSync(join(root, "docs/validation/regression-guard-pin.json"));
  assert.throws(() => prepareDraft(root, { ...spec(), regression: normalGuard() }), /mapping unavailable/);
});
test("modular draft is read-only; missing approval consumes no ID even without host acceptance", async (t) => {
  const root = fixture(t);
  modular(root, false);
  const before = readFileSync(join(root, "docs/validation/unified-registry.json"), "utf8");
  const input = modularSpec(); delete input.approval;
  const draft = prepareDraft(root, input);
  assert.equal(draft.status, "UNADMITTED_NATIVE_DRAFT");
  assert.match(draft.plan, /Regression Guard/);
  assert.doesNotMatch(draft.plan, /strictly bound|TASK_ID=UNADMITTED/);
  assert.equal(existsSync(join(root, ".local")), false);
  await assert.rejects(provision(root, input), /approval reference/);
  assert.equal(readFileSync(join(root, "docs/validation/unified-registry.json"), "utf8"), before);
  assert.equal(existsSync(join(root, ".local")), false);
});
test("unobserved installation acceptance permits guarded tasks without claiming host readiness", async (t) => {
  const root = fixture(t);
  modular(root, false);
  const pinPath = join(root, "docs/validation/unified-pin.json");
  const beforePin = readFileSync(pinPath, "utf8");
  const state = await provision(root, modularSpec());
  assert.equal(guard(root, ctx(state)).id, state.id);
  assert.equal((await provision(root, modularSpec())).id, state.id);
  for (const tier of TIERS.filter((tier) => tier !== state.tier)) {
    await assert.rejects(run(root, { ...ctx(state), tier }), /wrong tier/);
  }
  const plan = readFileSync(join(root, state.planPath), "utf8");
  writeFileSync(join(root, state.planPath), plan + "\nchanged");
  assert.throws(() => guard(root, ctx(state)), /sealed plan changed/);
  writeFileSync(join(root, state.planPath), plan);
  assert.equal((await run(root, ctx(state))).state, "PASS");
  assert.equal(readFileSync(pinPath, "utf8"), beforePin);
  const status = spawnSync(process.execPath, [join(root, "scripts/unified-gate.mjs"), "status"],
    { cwd: root, encoding: "utf8", timeout: 5000 });
  assert.equal(status.status, 0, status.stderr);
  const report = JSON.parse(status.stdout);
  assert.equal(report.status, "CHECKS_AVAILABLE");
  assert.equal(report.runtimeAcceptance.state, "NOT_OBSERVED");
  assert.equal(report.executionEnvironment.workspaceRestart, "NOT_OBSERVED");
  assert.equal(report.executionEnvironment.taskWorker, "NOT_OBSERVED");
  assert.equal(report.executionEnvironment.restore, "NOT_OBSERVED");
});

test("claimed acceptance cannot hide missing runner/policy or consume a reservation", async (t) => {
  const root = fixture(t);
  modular(root, true); // Deliberately false host-readiness assertion in a fixture.
  const path = join(root, "scripts/unified-step.mjs");
  const step = readFileSync(path);
  const before = readFileSync(join(root, "docs/validation/unified-registry.json"), "utf8");
  rmSync(path);
  assert.throws(() => environmentAvailability(root), /required gate runtime file unavailable/);
  await assert.rejects(provision(root, modularSpec()), /required gate runtime file unavailable/);
  const report = cli(root, ["status"]);
  assert.equal(report.status, 2);
  assert.match(report.stderr, /required gate runtime file unavailable/);
  assert.equal(readFileSync(join(root, "docs/validation/unified-registry.json"), "utf8"), before);
  writeFileSync(path, step);
  installRegression(root);
  write(root, ".agents/skills/regression-guard/reference/enforcement-contract.md", "damaged required policy");
  assert.throws(() => environmentAvailability(root), /Regression Guard: core\/reference contract drift/);
  await assert.rejects(provision(root, modularSpec()), /Regression Guard: core\/reference contract drift/);
  assert.equal(cli(root, ["status"]).status, 2);
  assert.equal(readFileSync(join(root, "docs/validation/unified-registry.json"), "utf8"), before);
});

test("new modular admissions preserve old bindings and task-specific restart obligations", async (t) => {
  const root = fixture(t);
  modular(root, false);
  // Use the project's preserved predecessor, not the package author's upstream
  // predecessor, which need not have been installed by this project.
  const previous = "5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b";
  const projectPin = JSON.parse(readFileSync(join(project, "docs/validation/unified-pin.json")));
  const previousDirectory = projectPin.revisions[previous].directory;
  cpSync(join(project, previousDirectory), join(root, previousDirectory), { recursive: true });
  cpSync(join(project, previousDirectory),
    join(root, ".agents/skills/failure-gate-unified"), { recursive: true });
  const fixturePin = JSON.parse(readFileSync(join(root, "docs/validation/unified-pin.json")));
  fixturePin.current = previous;
  fixturePin.revisions[previous] = { kind: "normative-package", directory: previousDirectory };
  write(root, "docs/validation/unified-pin.json", fixturePin);
  const input = { ...modularSpec(), claim: "prior-modular-scope" };
  input.scope += " Owner-selected workspace restart acceptance remains required for this fixture task.";
  const old = await provision(root, input);
  const before = JSON.stringify(readRegistry(root).tasks[old.id]);
  const policyBefore = pins(root);
  const referencePath = join(root,
    ".agents/skills/failure-gate-unified/references/gate-maintenance.md");
  const oldReference = readFileSync(referencePath);
  // Change only a reference: checking just the core would miss this drift.
  assert.deepEqual(readFileSync(join(root, ".agents/skills/failure-gate-unified/SKILL.md")),
    readFileSync(join(project, previousDirectory, "SKILL.md")));
  try {
    writeFileSync(referencePath, Buffer.concat([oldReference, Buffer.from("\nfixture reference drift\n")]));
    assert.throws(() => guard(root, ctx(old)), /normative contract mismatch/);
    assert.equal(existsSync(join(root, ".local/executed")), false);
    assert.equal(JSON.stringify(readRegistry(root).tasks[old.id]), before);
  } finally {
    writeFileSync(referencePath, oldReference);
  }
  modular(root, false);
  const policyAfter = pins(root);
  assert.deepEqual(policyAfter.acceptance, policyBefore.acceptance);
  for (const [revision, descriptor] of Object.entries(policyBefore.revisions)) {
    assert.deepEqual(policyAfter.revisions[revision], descriptor);
  }
  const next = await provision(root, modularSpec());
  assert.notEqual(next.pin, old.pin);
  assert.equal(guard(root, ctx(old)).pin, old.pin);
  assert.equal(JSON.stringify(readRegistry(root).tasks[old.id]), before);
  assert.match(readFileSync(join(root, old.planPath), "utf8"), /Owner-selected workspace restart acceptance remains required/);
  assert.equal(cli(root, ["guard", "--id", next.id, "--tier", next.tier], old).status, 2);
  assert.equal(readRegistry(root).tasks[old.id].history.at(-1).state.runs.length, 0);
});

test("fresh child processes recover a modular fixture without claiming a host restart", async (t) => {
  const root = fixture(t);
  modular(root, false);
  const input = modularSpec();
  const state = await provision(root, input);
  const plan = readFileSync(join(root, state.planPath), "utf8");
  rmSync(join(root, state.planPath));
  assert.equal(cli(root, ["restore-plan", "--id", state.id]).status, 0);
  assert.equal(readFileSync(join(root, state.planPath), "utf8"), plan);
  assert.equal(cli(root, ["guard", "--tier", state.tier], state).status, 0);
  const result = cli(root, ["run", "--tier", state.tier], state);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(current(root, state.id).runs.at(-1).state, "PASS");
  assert.equal((await provision(root, input)).id, state.id);
  assert.equal(readRegistry(root).tombstones.length, 1);
  const report = JSON.parse(cli(root, ["status"]).stdout);
  assert.equal(report.runtimeAcceptance.state, "NOT_OBSERVED");
  assert.equal(report.executionEnvironment.workspaceRestart, "NOT_OBSERVED");
  assert.equal(report.executionEnvironment.restore, "NOT_OBSERVED");
});
test("full modular pin detects core, each reference, and snapshot tampering; historical seals are unchanged", async (t) => {
  const root = fixture(t);
  const old = await provision(root, spec());
  const original = JSON.stringify(readRegistry(root));
  modular(root);
  assert.equal(guard(root, ctx(old)).planHash, old.planHash);
  assert.equal(JSON.stringify(readRegistry(root)), original);
  const pin = pins(root);
  for (const name of ["SKILL.md", "references/gate-maintenance.md", "references/planning-and-publication.md"]) {
    for (const directory of [".agents/skills/failure-gate-unified", pin.revisions[pin.current].directory]) {
      const path = join(root, directory, name);
      const bytes = readFileSync(path);
      writeFileSync(path, Buffer.concat([bytes, Buffer.from("\nchanged")]));
      assert.throws(() => pins(root), /normative contract mismatch/);
      writeFileSync(path, bytes);
    }
  }
});
test("modular local claims reconcile retries without duplicate IDs and run via CLI and exported API without native evidence", async (t) => {
  const root = fixture(t); modular(root);
  const input = modularSpec();
  const state = await provision(root, input);
  assert.equal((await provision(root, input)).id, state.id);
  await assert.rejects(provision(root, { ...input, scope: "Different local work" }), /different work/);
  assert.equal(readRegistry(root).tombstones.length, 1);
  assert.equal(cli(root, ["run", "--id", state.id, "--tier", state.tier], state).status, 0);
  assert.equal(exportedRunWithoutHostIntegration(root, state).status, 0);
  const denied = exportedRunWithoutHostIntegration(root, state, "test-heavy");
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /wrong tier/);
});
test("modular interrupted and concurrent claim retries preserve exactly one identity", async (t) => {
  const root = fixture(t); modular(root);
  const input = modularSpec();
  // Controlled generation failure after durable reservation.
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/tasks"), "blocks generation");
  await assert.rejects(provision(root, input));
  const reserved = readRegistry(root).tombstones[0];
  rmSync(join(root, ".local/tasks"));
  const resumed = await provision(root, input);
  assert.equal(resumed.id, reserved);
  write(root, "spec.json", input);
  const launch = () => {
    const child = spawn(process.execPath, ["scripts/unified-gate.mjs", "new", "--spec", "spec.json"],
      { cwd: root, env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] });
    return once(child, "exit");
  };
  const results = await Promise.all([launch(), launch()]);
  assert.ok(results.every(([code]) => code === 0));
  assert.equal(readRegistry(root).tombstones.length, 1);
});
const ctx = (s) => ({ id: s.id, tier: s.tier, planFile: s.planPath });
function current(root, id) { return taskState(readRegistry(root).tasks[id]); }
function hostProcessIdentity(pid = process.pid) {
  let startTime = null, bootId = null;
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = raw.lastIndexOf(")");
    startTime = raw.slice(end + 1).trim().split(/\s+/)[19] ?? null;
  } catch {}
  try { bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null; } catch {}
  return { pid, startTime, ...(bootId ? { bootId } : {}) };
}
async function addInterruptedRun(root, state, { owner, supervisor, cleanup = true }) {
  const successful = await run(root, ctx(state));
  const id = randomUUID();
  const supervisionPath = `.local/failure-gate-unified/supervision/${id}.jsonl`;
  const active = { ...structuredClone(successful), id, state: "RUNNING",
    startedAt: new Date(Date.now() - 5_000).toISOString(),
    cleanupDeadline: new Date(Date.now() - 1_000).toISOString(),
    evidencePath: `.local/failure-gate-unified/runs/${id}.jsonl`,
    supervisionPath, observations: [] };
  for (const key of ["finishedAt", "targetAfter", "cleanupConfirmed", "notReached",
    "reason", "recovery", "resume"]) delete active[key];
  if (owner === undefined) delete active.owner;
  else active.owner = owner;
  const stepName = "fixture-probe";
  const supervisorFields = { ...supervisor };
  const rows = [
    { type: "dispatch-intent", stepName },
    { type: "step-supervisor", stepName, ...supervisorFields },
    ...(cleanup ? [{ type: "step-cleanup", stepName, cleanupComplete: true }] : []),
  ];
  write(root, supervisionPath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await withWriter(root, (registry) => {
    const prior = taskState(registry.tasks[state.id]);
    append(registry, { ...prior, runs: [...prior.runs, active] }, "run");
    saveRegistry(root, registry);
  }, { taskId: state.id });
  return { id, active };
}
function cli(root, args, state) {
  return spawnSync(process.execPath, ["scripts/unified-gate.mjs", ...args], {
    cwd: root, encoding: "utf8", timeout: 6000,
    env: { PATH: process.env.PATH, ...(state ? { TASK_ID: state.id, TASK_PLAN_FILE: state.planPath } : {}) },
  });
}
async function interruptBoundRun(root, state, marker = ".local/second-started", resumeRunId) {
  const args = ["scripts/unified-gate.mjs", "run", "--tier", state.tier,
    ...(resumeRunId ? ["--resume", resumeRunId] : [])];
  const child = spawn(process.execPath, args, {
    cwd: root, env: { PATH: process.env.PATH, TASK_ID: state.id, TASK_PLAN_FILE: state.planPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 200 && !existsSync(join(root, marker)); i++) await delay(10);
  assert.ok(existsSync(join(root, marker)), "supervised step did not start");
  child.kill("SIGTERM");
  await once(child, "close");
  return current(root, state.id).runs.at(-1);
}
function exportedRunWithoutHostIntegration(root, state, tier = state.tier) {
  const executionUrl = pathToFileURL(join(root, "scripts/lib/unified-gate/execution.mjs")).href;
  const source = `
    import { run } from ${JSON.stringify(executionUrl)};
    const root = ${JSON.stringify(root)};
    const context = ${JSON.stringify({ id: state.id, tier, planFile: state.planPath })};
    try { console.log(JSON.stringify(await run(root, context))); }
    catch (error) {
      console.error(JSON.stringify({ state: "BLOCKED", reason: error.message }));
      process.exitCode = 2;
    }
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: root, encoding: "utf8", timeout: 6000, env: { PATH: process.env.PATH },
  });
}
function configureDistinctFixtureTiers(root) {
  const manifestPath = join(root, "docs/validation/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.tiers["test-fast"].steps = [{
    name: "fixture-probe", kind: "test",
    command: [process.execPath, "-e", "require('fs').writeFileSync('.local/assigned-tier','ran')"],
  }];
  for (const tier of TIERS.filter((name) => name !== "test-fast")) {
    manifest.tiers[tier].steps = [{
      name: `unassigned-${tier}`, kind: "test",
      command: [process.execPath, "-e", "require('fs').writeFileSync('.local/unassigned-tier','ran')"],
    }];
  }
  write(root, "docs/validation/manifest.json", manifest);
}

test("provisioning creates a UUID, permanent reservation, one binding, exact sections and stubs", async (t) => {
  const root = fixture(t);
  const state = await provision(root, spec());
  assert.match(state.id, /^[a-f0-9-]{36}$/);
  assert.equal(state.revision, 1);
  assert.equal(state.pin, pins(root).current);
  for (const phrase of ["## Pre-existing failures to ignore", "**Flaky-test rule:**",
    "## Validation", "**Command:** `test-fast`", "**Coverage evidence:**", "**Do not switch tiers:**"]) {
    assert.ok(state.plan.includes(phrase), phrase);
  }
  assert.ok(readRegistry(root).tombstones.includes(state.id));
  assert.equal(guard(root, ctx(state)).id, state.id);
  assert.equal(JSON.parse(readFileSync(join(root, `.local/tasks/${state.id}.stubs.json`))).id, state.id);
});

test("wrong tier, unknown ID, context mismatch, changed plan and changed stubs block before workload", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  await assert.rejects(run(root, { ...ctx(state), tier: "test-heavy" }), /wrong tier/);
  await assert.rejects(run(root, { ...ctx(state), id: "922" }), /unprovisioned/);
  await assert.rejects(run(root, { ...ctx(state), planFile: ".local/tasks/other.md" }), /context/);
  write(root, state.planPath, state.plan + "\nchanged");
  await assert.rejects(run(root, ctx(state)), /sealed plan/);
  await restorePlan(root, state.id);
  write(root, `.local/tasks/${state.id}.stubs.json`, "{}");
  await assert.rejects(run(root, ctx(state)), /stubs/);
  assert.equal(existsSync(join(root, ".local/executed")), false);
});

test("CLI and exported runner work without native integration and preserve local plan/tier denials", async (t) => {
  const root = fixture(t);
  configureDistinctFixtureTiers(root);
  const state = await provision(root, spec());
  const status = cli(root, ["status"]);
  assert.equal(status.status, 0, status.stderr);
  assert.match(JSON.parse(status.stdout).enforcement, /local sealed-plan and assigned-tier checks only/);

  const cliResult = cli(root, ["run", "--tier", state.tier], state);
  assert.equal(cliResult.status, 0, cliResult.stderr);
  const cliRun = JSON.parse(cliResult.stdout);
  assert.equal(cliRun.state, "PASS");
  assert.deepEqual(cliRun.observations.map((observation) => observation.name), ["fixture-probe"]);
  assert.equal("failingTests" in cliRun.observations[0], false);
  assert.match(readFileSync(join(root, ".local/assigned-tier"), "utf8"), /ran/);
  assert.equal(existsSync(join(root, ".local/unassigned-tier")), false);
  assert.doesNotMatch(cliResult.stdout, /native.{0,40}(verified|approved|admitted)/i);

  const exportedResult = exportedRunWithoutHostIntegration(root, state);
  assert.equal(exportedResult.status, 0, exportedResult.stderr);
  const exportedRun = JSON.parse(exportedResult.stdout);
  assert.equal(exportedRun.state, "PASS");
  assert.deepEqual(exportedRun.observations.map((observation) => observation.name), ["fixture-probe"]);
  assert.equal(existsSync(join(root, ".local/unassigned-tier")), false);
  assert.doesNotMatch(exportedResult.stdout, /native.{0,40}(verified|approved|admitted)/i);

  const wrongTierCli = cli(root, ["run", "--tier", "test-heavy"], state);
  assert.equal(wrongTierCli.status, 2);
  assert.match(wrongTierCli.stderr, /wrong tier/);
  const wrongTierExport = exportedRunWithoutHostIntegration(root, state, "test-heavy");
  assert.equal(wrongTierExport.status, 2);
  assert.match(wrongTierExport.stderr, /wrong tier/);
  assert.equal(existsSync(join(root, ".local/unassigned-tier")), false);

  write(root, state.planPath, state.plan + "\nchanged");
  const stalePlanCli = cli(root, ["run", "--tier", state.tier], state);
  assert.equal(stalePlanCli.status, 2);
  assert.match(stalePlanCli.stderr, /sealed plan changed or stale/);
  const stalePlanExport = exportedRunWithoutHostIntegration(root, state);
  assert.equal(stalePlanExport.status, 2);
  assert.match(stalePlanExport.stderr, /sealed plan changed or stale/);
  assert.equal(existsSync(join(root, ".local/unassigned-tier")), false);
});

test("invalid or unavailable baseline is never an empty catalog; malformed declarations cannot publish", async (t) => {
  const root = fixture(t);
  write(root, "docs/validation/failure-baseline.json", "{broken");
  await assert.rejects(provision(root, spec()), /baseline/);
  assert.equal(Object.keys(readRegistry(root).tasks).length, 0);
  write(root, "docs/validation/failure-baseline.json", { schemaVersion: 1, records: [] });
  const invalid = spec(); invalid.coverage = "invented workload";
  await assert.rejects(provision(root, invalid), /real selected-tier step/);
});

test("failed generation keeps the reservation and same-work retry completes it", async (t) => {
  const root = fixture(t);
  // Block the plan parent only after specification validation.
  write(root, ".local/tasks", "not a directory");
  await assert.rejects(provision(root, spec()), /ENOTDIR|EEXIST/);
  const registry = readRegistry(root), id = Object.keys(registry.tasks)[0];
  assert.equal(registry.tombstones.length, 1);
  assert.equal(current(root, id).status, "reserved");
  const changed = spec(); changed.scope = "Different fixture scope";
  await assert.rejects(provision(root, changed, id), /different work/);
  rmSync(join(root, ".local/tasks"));
  assert.equal((await provision(root, spec(), id)).id, id);
});

test("supported amendments re-seal changed bindings/workloads, record rationale and reject stale contexts", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  const updated = await amend(root, state.id, spec("test-heavy"), "Fixture needs broader workload coverage");
  assert.equal(updated.id, state.id); assert.equal(updated.revision, 2);
  assert.throws(() => guard(root, ctx(state)), /wrong tier/);
  assert.equal(guard(root, ctx(updated)).tier, "test-heavy");
  const manifest = JSON.parse(readFileSync(join(root, "docs/validation/manifest.json")));
  manifest.tiers["test-heavy"].timeoutMs++;
  write(root, "docs/validation/manifest.json", manifest);
  assert.throws(() => guard(root, ctx(updated)), /workload changed/);
  const priorHistory = structuredClone(readRegistry(root).tasks[state.id].history);
  const reconciled = await amend(root, state.id, spec("test-heavy"), "Accept the fixture manifest deadline change");
  assert.equal(reconciled.id, state.id);
  assert.equal(reconciled.revision, 3);
  assert.notEqual(reconciled.workloadHash, updated.workloadHash);
  assert.deepEqual(readRegistry(root).tasks[state.id].history.slice(0, priorHistory.length), priorHistory);
  assert.equal(guard(root, ctx(reconciled)).workloadHash, reconciled.workloadHash);
});

test("current-pin mismatch stops all operations; old sealed revisions survive legitimate pin updates", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  write(root, ".agents/skills/failure-gate-unified/SKILL.md", "new fixture contract\n");
  assert.throws(() => guard(root, ctx(state)), /current pin/);
  assert.equal(cli(root, ["status"]).status, 2);
  const pin = JSON.parse(readFileSync(join(root, "docs/validation/unified-pin.json")));
  const content = readFileSync(join(root, pin.source), "utf8"), newPin = hash(content);
  pin.current = newPin; pin.revisions[newPin] = `docs/validation/unified-revisions/${newPin}.txt`;
  write(root, pin.revisions[newPin], content); write(root, "docs/validation/unified-pin.json", pin);
  assert.equal(guard(root, ctx(state)).pin, state.pin);
  assert.equal((await provision(root, spec())).pin, newPin);
  write(root, pin.revisions[state.pin], "damaged historical bytes");
  assert.throws(() => guard(root, ctx(state)), /historical/);
});

test("fresh process and simulated filesystem restore preserve a fixture without machine receipts", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  assert.equal(cli(root, ["guard", "--tier", state.tier], state).status, 0);
  const other = fixture(t);
  // Fixture sources/manifests/pins are deliberately identical; copy only the portable ledger.
  write(other, "docs/validation/unified-registry.json", readRegistry(root));
  assert.equal(cli(other, ["restore-plan", "--id", state.id]).status, 0);
  assert.equal(cli(other, ["guard", "--tier", state.tier], state).status, 0);
  assert.equal(cli(other, ["run", "--tier", state.tier], state).status, 0);
  assert.equal(current(other, state.id).runs.at(-1).state, "PASS");
});

test("full bound workload PASS has plan/pin/workload/target evidence; diagnostics never establish PASS", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  const result = await run(root, ctx(state));
  assert.equal(result.state, "PASS"); assert.equal(result.planHash, state.planHash);
  assert.equal(result.workloadHash, state.workloadHash); assert.ok(result.target.head);
  assert.equal(result.owner.pid, process.pid);
  assert.ok(Object.hasOwn(result.owner, "startTime"));
  const currentIdentity = hostProcessIdentity();
  assert.equal(result.owner.bootId ?? null, currentIdentity.bootId ?? null);
  const rows = readFileSync(join(root, result.supervisionPath), "utf8")
    .trimEnd().split("\n").map((line) => JSON.parse(line));
  const supervisor = rows.find((row) => row.type === "step-supervisor");
  assert.ok(supervisor);
  assert.ok(Object.hasOwn(supervisor, "startTime"));
  assert.equal(supervisor.bootId ?? null, currentIdentity.bootId ?? null);
  const diagnostic = await run(root, ctx(state), { stepName: "fixture-probe" });
  assert.equal(diagnostic.state, "INCOMPLETE"); assert.equal(diagnostic.purpose, "diagnostic");
});

test("retry selectors cannot silently become whole-step or full-tier runs through either entry point", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  await assert.rejects(run(root, ctx(state), { file: "unrecognized-option.mjs" }), /unknown run option/);
  await assert.rejects(run(root, ctx(state), { selector: { file: "probe.mjs" } }), /requires a diagnostic step/);
  for (const args of [
    ["run", "--tier", state.tier, "--unknown-filter", "probe"],
    ["run", "--tier", state.tier, "--step", "fixture-probe", "--file"],
    ["run", "--tier", state.tier, "--case", "probe"],
  ]) assert.equal(cli(root, args, state).status, 2);
  assert.equal(existsSync(join(root, ".local/executed")), false);
  assert.equal(current(root, state.id).runs.length, 0);
});

test("failure and skipped later steps are not PASS", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e", "process.exit(3)"],
    extra: [{ name: "must-not-run", kind: "test", command: [process.execPath, "-e", "process.exit(0)"] }] });
  const state = await provision(root, spec()), result = await run(root, ctx(state));
  assert.equal(result.state, "FAIL"); assert.deepEqual(result.notReached, ["must-not-run"]);
  assert.equal("failingTests" in result.observations[0], false, "non-TAP failures remain unchanged");
});

test("failed TAP steps retain early nested test names after large passing output", async (t) => {
  const passing = Array.from({ length: 500 }, (_, index) => `ok ${index + 1} - later passing test`).join("\n");
  const tap = [
    "TAP version 13",
    "# Subtest: /tmp/unit.test.mjs",
    "    # Subtest: nested suite",
    "        not ok 1 - early failure",
    "        1..1",
    "    not ok 1 - nested suite",
    "not ok 1 - /tmp/unit.test.mjs",
    passing,
    "1..501",
  ].join("\n");
  const root = fixture(t, { command: [process.execPath, "-e",
    `process.stdout.write(${JSON.stringify(tap)}); process.exitCode = 1;`] });
  const state = await provision(root, spec());
  const command = cli(root, ["run", "--tier", state.tier], state);
  assert.equal(command.status, 1, command.stderr);
  assert.match(command.stdout, /nested suite > early failure/);
  const result = JSON.parse(command.stdout);
  const observation = result.observations[0];
  assert.equal(result.state, "FAIL");
  assert.doesNotMatch(observation.outputExcerpt, /early failure/);
  assert.deepEqual(observation.failingTests, { names: ["nested suite > early failure"], omittedCount: 0 });
  const persisted = readFileSync(join(root, result.evidencePath), "utf8");
  assert.match(persisted, /nested suite > early failure/);
});

test("failed TAP names redact secrets and enforce count and per-name bounds", async (t) => {
  const cases = [
    "not ok 1 - secret=sk_live_1234567890abcdef",
    `not ok 2 - ${"long-name-".repeat(40)}`,
    ...Array.from({ length: 21 }, (_, index) => `not ok ${index + 3} - failure ${index + 3}`),
  ];
  const tap = ["TAP version 13", ...cases, `1..${cases.length}`].join("\n");
  const root = fixture(t, { command: [process.execPath, "-e",
    `process.stdout.write(${JSON.stringify(tap)}); process.exitCode = 1;`] });
  const state = await provision(root, spec());
  const result = await run(root, ctx(state));
  const observed = JSON.stringify(result.observations[0].failingTests);
  assert.equal(result.state, "FAIL");
  assert.equal(result.observations[0].failingTests.names.length, 20);
  assert.equal(result.observations[0].failingTests.omittedCount, 3);
  assert.ok(result.observations[0].failingTests.names.every((name) => name.length <= 240));
  assert.match(observed, /secret=\[REDACTED\]/);
  assert.doesNotMatch(observed + result.observations[0].outputExcerpt,
    /sk_live_1234567890abcdef/);
});

test("timeout cleans stubborn children, reports INCOMPLETE and releases single-flight lock", async (t) => {
  const code = `const fs=require('fs'); process.on('SIGTERM',()=>{});
    fs.writeFileSync('.local/child.pid',String(process.pid)); setInterval(()=>{},100);`;
  const root = fixture(t, { timeoutMs: 250, command: [process.execPath, "-e", code] });
  const state = await provision(root, spec()), result = await run(root, ctx(state));
  assert.equal(result.state, "INCOMPLETE"); assert.equal(result.observations[0].timedOut, true);
  const pid = Number(readFileSync(join(root, ".local/child.pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.equal(guard(root, ctx(state)).id, state.id);
  await withWriter(root, () => {});
});

test("task-bound heavy deadline follows doubled manifest budget and still stops over-budget owned work",
  { timeout: 20000 }, async (t) => {
    const code = `const fs=require('fs'); fs.writeFileSync('.local/budget.pid',String(process.pid));
      process.on('SIGTERM',()=>{});
      if(fs.existsSync('.local/hang')) setInterval(()=>{},100);
      else setTimeout(()=>process.exit(0),1500);`;
    const root = fixture(t, { timeoutMs: 1200, command: [process.execPath, "-e", code] });
    const state = await provision(root, spec("test-heavy"));
    const short = await run(root, ctx(state));
    assert.equal(short.state, "INCOMPLETE");
    assert.equal(short.observations[0].timedOut, true);
    assert.equal(short.cleanupConfirmed, true);
    assert.throws(() => process.kill(Number(readFileSync(join(root, ".local/budget.pid"))), 0), /ESRCH/);
    const manifest = JSON.parse(readFileSync(join(root, "docs/validation/manifest.json")));
    manifest.tiers["test-heavy"].timeoutMs = 2400;
    write(root, "docs/validation/manifest.json", manifest);
    await assert.rejects(run(root, ctx(state)), /workload changed/);
    const revised = await amend(root, state.id, spec("test-heavy"), "Double only the fixture heavy deadline");
    const pass = await run(root, ctx(revised));
    assert.equal(pass.state, "PASS", JSON.stringify(pass.observations));
    assert.equal(pass.cleanupConfirmed, true);
    assert.ok(pass.observations[0].durationMs > 1200, "work must outlast the former budget");
    assert.ok(Math.abs(Date.parse(pass.cleanupDeadline) - Date.parse(pass.startedAt) - 5400) < 100);
    write(root, ".local/hang", "");
    const stopped = await run(root, ctx(revised));
    assert.equal(stopped.state, "INCOMPLETE");
    assert.equal(stopped.observations[0].timedOut, true);
    assert.equal(stopped.cleanupConfirmed, true);
    assert.throws(() => process.kill(Number(readFileSync(join(root, ".local/budget.pid"))), 0), /ESRCH/);
  });

test("independent heavy runner propagates manifest deadlines and cancels over-budget work with incomplete reporting",
  { timeout: 20000 }, (t) => {
    const code = `const fs=require('fs'); fs.writeFileSync('.local/budget.pid',String(process.pid));
      if(fs.existsSync('.local/hang')) setInterval(()=>{},100);
      else setTimeout(()=>process.exit(0),1500);`;
    const root = fixture(t, { timeoutMs: 1200, command: [process.execPath, "-e", code],
      extra: [{ name: "later", kind: "test", command: [process.execPath, "-e", "process.exit(0)"] }] });
    mkdirSync(join(root, ".local"), { recursive: true });
    for (const file of ["validation-lock.mjs", "runtime-environment.mjs", "host-capabilities.mjs"]) {
      copyFileSync(join(project, "scripts", file), join(root, "scripts", file));
    }
    const manifestPath = join(root, "docs/validation/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath));
    manifest.version = 1;
    const launch = (budget) => {
      manifest.tiers["test-heavy"].timeoutMs = budget;
      write(root, "docs/validation/manifest.json", manifest);
      return spawnSync(process.execPath, ["scripts/run-tier.mjs", "test-heavy"], {
        cwd: root, encoding: "utf8", timeout: 10000,
        env: { PATH: process.env.PATH,
          VALIDATION_LOCK_FILE: join(root, ".local/budget.lock"),
          VALIDATION_LOCK_WAITERS_DIR: join(root, ".local/budget-waiters"),
          VALIDATION_LOCK_TIMEOUT_MS: "5000",
          VALIDATION_LOCK_POLL_MS: "50",
          VALIDATION_LOCK_STOP_GRACE_MS: "250",
          VALIDATION_LOCK_STOP_KILL_MS: "500" },
      });
    };
    const assertStopped = (result, budget) => {
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /"reason":"execution-budget"/);
      assert.match(result.stdout, new RegExp(`budget ${budget}ms starts after lock acquisition`));
      assert.match(result.stderr, /INCOMPLETE: fixture-probe/);
      assert.match(result.stderr, /NOT REACHED: later/);
      assert.equal(existsSync(join(root, ".local/budget.lock")), false, "owned lock must be released");
      const pid = Number(readFileSync(join(root, ".local/budget.pid")));
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        assert.match(status, /^State:\s+[ZX]/m, "owned workload must no longer be running");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    };
    assertStopped(launch(1200), 1200);
    const pass = launch(3500);
    assert.ifError(pass.error);
    assert.equal(pass.status, 0, pass.stdout + pass.stderr);
    assert.match(pass.stdout, /budget 3500ms starts after lock acquisition/);
    assert.match(pass.stdout, /PASS: test-heavy completed/);
    write(root, ".local/hang", "");
    assertStopped(launch(2000), 2000);
  });

test("single flight rejects another run and amendment while the first is supervised", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e",
    "require('fs').writeFileSync('.local/started','yes'); setTimeout(()=>{},1800)"] });
  const state = await provision(root, spec());
  const first = run(root, ctx(state));
  for (let i = 0; i < 50 && !existsSync(join(root, ".local/started")); i++) await delay(10);
  await assert.rejects(run(root, ctx(state)), /single flight/);
  await assert.rejects(amend(root, state.id, spec("test-heavy"), "Concurrent amendment is not safe"), /single flight/);
  assert.equal((await first).state, "PASS");
});

test("owner-direction closure preserves identity/history and cannot become PASS or execute", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  const closed = await cancel(root, state.id, { completionMode: "owner_direction",
    reason: "Retire this fixture", direction: "Owner instructs administrative closure", reference: "fixture conversation" });
  assert.equal(closed.closure.state, "INCOMPLETE"); assert.equal(closed.status, "closed");
  assert.equal(closed.closure.completionMode, "owner_direction");
  await assert.rejects(run(root, ctx(state)), /eligible/);
  assert.ok(readRegistry(root).tombstones.includes(state.id));
  await assert.rejects(amend(root, state.id, spec(), "Cannot reopen fixture"), /quiescent/);
});

test("large committed and staged registries preserve history beyond the Git stdout buffer", async (t) => {
  const root = fixture(t);
  const state = await provision(root, {
    ...spec(), scope: "Large history setup fixture. " + "x".repeat(4_050_000),
  });
  const path = "docs/validation/unified-registry.json";
  assert.ok(readFileSync(join(root, path)).length > 4_000_000);
  git(root, ["add", path]);
  git(root, ["commit", "-qm", "large fixture history"]);
  const registry = readRegistry(root);
  mergeGuard(root, registry);
  mergeGuard(root, registry, true);
  const missing = structuredClone(registry);
  delete missing.tasks[state.id];
  assert.throws(() => mergeGuard(root, missing), /task ID disappeared/);
  const rewritten = structuredClone(registry);
  rewritten.tasks[state.id].history[0].state.tier = "test-heavy";
  write(root, path, rewritten);
  git(root, ["add", path]);
  assert.throws(() => mergeGuard(root, registry, true), /changed event chain/);
});

test("merge guard reads only a locally cached, size- and hash-verified LFS registry", (t) => {
  const root = fixture(t);
  const path = "docs/validation/unified-registry.json";
  const content = `${JSON.stringify(emptyRegistry(), null, 2)}\n`;
  const oid = hash(content);
  const lfsDirectory = git(root, ["rev-parse", "--git-path", "lfs/objects"]).stdout.trim();
  const objectPath = resolve(root, lfsDirectory, oid.slice(0, 2), oid.slice(2, 4), oid);
  mkdirSync(dirname(objectPath), { recursive: true });
  writeFileSync(objectPath, content);
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${Buffer.byteLength(content)}\n`;
  const blob = spawnSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: root, encoding: "utf8", input: pointer, timeout: 3000,
  });
  assert.equal(blob.status, 0, blob.stderr);
  git(root, ["update-index", "--add", "--cacheinfo",
    `100644,${blob.stdout.trim()},${path}`]);
  git(root, ["commit", "-qm", "fixture LFS registry"]);

  const registry = readRegistry(root);
  assert.deepEqual(mergeGuard(root, registry), registry);
  const corrupt = Buffer.from(content);
  corrupt[0] = corrupt[0] === 0x20 ? 0x21 : 0x20;
  writeFileSync(objectPath, corrupt);
  assert.throws(() => mergeGuard(root, registry), /Git LFS registry object digest mismatch/);
  rmSync(objectPath);
  assert.throws(() => mergeGuard(root, registry), /local Git LFS registry object unavailable/);
});

test("merge guard preserves IDs/tombstones and permits only append-only supported transitions", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  git(root, ["add", "docs/validation/unified-registry.json"]);
  git(root, ["commit", "-qm", "fixture task record"]);
  const base = readRegistry(root);
  const noTask = structuredClone(base); delete noTask.tasks[state.id];
  assert.throws(() => compareRegistry(base, noTask), /disappeared/);
  const noStone = structuredClone(base); noStone.tombstones = [];
  assert.throws(() => compareRegistry(base, noStone), /tombstone/);
  const corrupt = structuredClone(base); corrupt.tasks[state.id].history[0].state.tier = "test-heavy";
  assert.throws(() => validateRegistry(corrupt), /event chain/);
  await amend(root, state.id, spec("test-standard"), "Fixture coverage update");
  mergeGuard(root, readRegistry(root));
  git(root, ["rm", "--cached", "docs/validation/unified-registry.json"]);
  assert.throws(() => mergeGuard(root, readRegistry(root), true), /Git index/);
});

test("large committed and staged registries preserve admission and history checks", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  const base = readRegistry(root);
  // Valid JSON whitespace makes the actual Git blob exceed the old fixed
  // buffer without fabricating events or spending time minting live identities.
  write(root, "docs/validation/unified-registry.json",
    JSON.stringify(base) + "\n" + " ".repeat(4_100_000));
  git(root, ["add", "docs/validation/unified-registry.json"]);
  mergeGuard(root, base, true);
  git(root, ["commit", "-qm", "large fixture registry"]);
  mergeGuard(root, base);
  const missing = structuredClone(base);
  delete missing.tasks[state.id];
  assert.throws(() => mergeGuard(root, missing), /task ID disappeared/);
  const rewritten = structuredClone(base);
  rewritten.tasks[state.id].history.at(-1).state.spec.scope = "Changed historical scope";
  assert.throws(() => mergeGuard(root, rewritten), /changed event chain|history rewritten/);
  const next = await provision(root, spec());
  assert.notEqual(next.id, state.id);
  assert.deepEqual(readRegistry(root).tasks[state.id], base.tasks[state.id]);
  assert.equal(guard(root, ctx(next)).id, next.id);
});

test("exact baseline identity, warning-only maintenance and explicit classification logs", async (t) => {
  const root = fixture(t);
  const record = { id: "fixture-baseline", suite: "fixture-suite", test: "fixture test",
    signature: "exact assertion", status: "active", owner: "fixture",
    observedOn: "2020-01-01", verifiedOn: "2020-01-01", reviewBy: "2099-12-31" };
  write(root, "docs/validation/failure-baseline.json", { schemaVersion: 1, records: [record] });
  const input = spec(); input.ignoredBaselines = [record.id];
  const state = await provision(root, input);
  assert.equal(classifyFailure(root, state, record).classification, "IGNORED_BASELINE");
  assert.equal(classifyFailure(root, state, { ...record, signature: "different" }).classification, "POTENTIAL_REGRESSION");
  assert.throws(() => classifyFailure(root, state, { ...record, signature: "new" },
    { kind: "passing-retry", note: "the retry passed in isolation" }), /provenance/);
  const logged = await classificationLog(root, ctx(state), { ...record, signature: "new" },
    { kind: "documented-pattern", note: "Fixture report from before this change records the same assertion." });
  assert.equal(logged.state, "INCOMPLETE");
  assert.match(logged.classification.log, /^\[SELF-CLASSIFIED PRE-EXISTING\]/);
  record.reviewBy = "2020-02-01";
  write(root, "docs/validation/failure-baseline.json", { schemaVersion: 1, records: [record] });
  assert.ok(baselineWarnings(root).length > 0);
  assert.equal(guard(root, ctx(state)).id, state.id);
  assert.equal(classifyFailure(root, state, record).classification, "POTENTIAL_REGRESSION");
});

test("concurrent processes reserve distinct UUIDs without losing tasks or tombstones", async (t) => {
  const root = fixture(t);
  write(root, ".local/spec.json", spec());
  const allocate = async () => {
    const child = spawn(process.execPath, ["scripts/unified-gate.mjs", "new", "--spec", ".local/spec.json"],
      { cwd: root, env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", (v) => output += v); child.stderr.on("data", (v) => errors += v);
    const [code] = await once(child, "close"); assert.equal(code, 0, errors);
    return JSON.parse(output).id;
  };
  const ids = await Promise.all([allocate(), allocate()]);
  assert.equal(new Set(ids).size, 2);
  assert.equal(Object.keys(readRegistry(root).tasks).length, 2);
  assert.deepEqual(new Set(readRegistry(root).tombstones), new Set(ids));
});

test("abrupt runner loss leaves bounded supervision; recovery waits, records INCOMPLETE and preserves the seal", async (t) => {
  const root = fixture(t, { timeoutMs: 600, command: [process.execPath, "-e",
    "require('fs').writeFileSync('.local/orphan.pid',String(process.pid)); process.on('SIGTERM',()=>{});setInterval(()=>{},50)"] });
  const state = await provision(root, spec());
  const child = spawn(process.execPath, ["scripts/unified-gate.mjs", "run", "--tier", state.tier], {
    cwd: root, env: { PATH: process.env.PATH, TASK_ID: state.id, TASK_PLAN_FILE: state.planPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume(); child.stderr.resume();
  t.after(() => { if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); });
  for (let i = 0; i < 100 && !existsSync(join(root, ".local/orphan.pid")); i++) await delay(10);
  assert.ok(existsSync(join(root, ".local/orphan.pid")));
  child.kill("SIGKILL"); await once(child, "exit");
  assert.equal(summaryHistory(root).records.length, 0, "hard kill must not fabricate a terminal summary");
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /deadline/);
  assert.throws(() => guard(root, ctx(state)), /unresolved/);
  await delay(3700);
  const pid = Number(readFileSync(join(root, ".local/orphan.pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  const runningEntry = current(root, state.id).runs.at(-1);
  const supervisionFile = join(root, runningEntry.supervisionPath);
  const supervision = readFileSync(supervisionFile, "utf8");
  const supervisionRows = supervision.trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(supervisionRows.filter((row) => row.type === "step-cleanup").length, 1);
  writeFileSync(supervisionFile, supervisionRows
    .map((row) => JSON.stringify(row.type === "step-cleanup" ? { ...row, cleanupComplete: false } : row))
    .join("\n") + "\n");
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
  await assert.rejects(run(root, ctx(state)), /previous run unresolved/);
  assert.equal(current(root, state.id).runs.at(-1).state, "RUNNING");
  writeFileSync(supervisionFile, supervision);
  const recovered = await run(root, ctx(state), { recoverOnly: true });
  assert.equal(recovered.state, "INCOMPLETE");
  assert.equal(recovered.cleanupConfirmed, true);
  const summary = summaryHistory(root).records[0];
  assert.equal(summary.recovered, true);
  assert.equal(summary.interrupted, true);
  assert.equal(summary.steps[0].outcome, "NOT_REACHED", "uncommitted observations stay unknown");
  assert.notEqual(eligibility(summary), null);
  assert.equal(guard(root, ctx(state)).planHash, state.planHash);
  const resumed = await run(root, ctx(state), { resumeRunId: recovered.id });
  assert.equal(resumed.state, "INCOMPLETE");
  assert.deepEqual(resumed.resume.reusedSteps, []);
  assert.match(resumed.resume.decisionReason, /source target differs/);
});

test("killed supervisor with a surviving sanitized-environment descendant blocks recovery until it stops", async (t) => {
  if (platform() !== "linux") return t.skip("process start-time scan requires Linux /proc");
  const root = fixture(t), state = await provision(root, spec());
  // A real supervisor stand-in launches a detached workload child with an empty
  // environment (no task marker, new session), then is SIGKILLed.
  const supervisorProcess = spawn(process.execPath, ["-e", `
    const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},50)"],
      { env: {}, detached: true, stdio: "ignore" });
    process.stdout.write(String(c.pid) + "\\n"); setInterval(()=>{},50);`],
    { env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "ignore"] });
  let survivorPid;
  t.after(() => {
    if (supervisorProcess.exitCode === null) supervisorProcess.kill("SIGKILL");
    if (survivorPid) try { process.kill(survivorPid, "SIGKILL"); } catch {}
  });
  const [line] = await once(supervisorProcess.stdout, "data");
  survivorPid = Number(String(line).trim());
  const supervisorIdentity = hostProcessIdentity(supervisorProcess.pid);
  supervisorProcess.kill("SIGKILL"); await once(supervisorProcess, "exit");
  assert.equal(proveDead(supervisorIdentity), true);
  const { id, active } = await addInterruptedRun(root, state, { owner: undefined, supervisor: supervisorIdentity });
  const supervisionFile = join(root, active.supervisionPath);
  writeFileSync(supervisionFile, readFileSync(supervisionFile, "utf8").trimEnd().split("\n")
    .filter((line) => JSON.parse(line).type !== "step-cleanup").join("\n") + "\n");
  assert.ok(processesStartedSince(supervisorIdentity.startTime).includes(survivorPid));
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(root, state.id).runs.at(-1).state, "RUNNING");
  process.kill(survivorPid, "SIGKILL");
  const survivorStopped = () => {
    try { return /\)\s+[ZX]\s/.test(readFileSync(`/proc/${survivorPid}/stat`, "utf8")); }
    catch { return true; }
  };
  for (let i = 0; i < 300 && !survivorStopped(); i++) await delay(10);
  assert.ok(survivorStopped());
  const newer = processesStartedSince(supervisorIdentity.startTime);
  assert.ok(Array.isArray(newer) && !newer.includes(survivorPid));
  if (newer.length) {
    // Unrelated newer same-user processes (for example parallel test files) keep
    // the over-approximation fail-closed.
    await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
    return;
  }
  const recovered = await run(root, ctx(state), { recoverOnly: true });
  assert.equal(recovered.id, id);
  assert.equal(recovered.state, "INCOMPLETE");
  assert.equal(recovered.recovery.cleanupRecordMissing, true);
  assert.match(recovered.recovery.method, /no live same-user process started after it/);
});

test("missing cleanup for an earlier step stays unresolved", async (t) => {
  const currentIdentity = hostProcessIdentity();
  const deadSupervisor = { pid: currentIdentity.pid,
    startTime: currentIdentity.startTime === "0" ? "1" : "0", bootId: currentIdentity.bootId };
  const root = fixture(t), state = await provision(root, spec());
  const { active } = await addInterruptedRun(root, state, { owner: undefined, supervisor: deadSupervisor });
  const rows = [
    { type: "dispatch-intent", stepName: "first" },
    { type: "step-supervisor", stepName: "first", ...deadSupervisor },
    { type: "dispatch-intent", stepName: "second" },
    { type: "step-supervisor", stepName: "second", ...deadSupervisor },
    { type: "step-cleanup", stepName: "second", cleanupComplete: true },
  ];
  writeFileSync(join(root, active.supervisionPath), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(root, state.id).runs.at(-1).state, "RUNNING");
});

test("previous-boot Gate owners recover without a cleanup row only to INCOMPLETE", async (t) => {
  const currentIdentity = hostProcessIdentity();
  if (!currentIdentity.bootId) return t.skip("host does not expose a boot ID");
  const root = fixture(t), state = await provision(root, spec());
  const previousBootOwner = { ...currentIdentity, bootId: "00000000-0000-0000-0000-000000000000" };
  const { id } = await addInterruptedRun(root, state, {
    owner: previousBootOwner, supervisor: previousBootOwner, cleanup: false,
  });
  const recovered = await run(root, ctx(state), { recoverOnly: true });
  assert.equal(recovered.id, id);
  assert.equal(recovered.state, "INCOMPLETE");
  assert.equal(recovered.recovery.cleanupConfirmed, true);
  assert.equal(current(root, state.id).runs.at(-1).state, "INCOMPLETE");
});

test("a matching prior-boot owner and supervisor can recover a missing cleanup record", async (t) => {
  const currentIdentity = hostProcessIdentity();
  if (!currentIdentity.bootId) return t.skip("host does not expose a boot ID");
  const root = fixture(t), state = await provision(root, spec());
  const previousBootOwner = { ...currentIdentity, bootId: "00000000-0000-0000-0000-000000000000" };
  const { id } = await addInterruptedRun(root, state, {
    owner: previousBootOwner, supervisor: previousBootOwner, cleanup: false,
  });
  const recovered = await run(root, ctx(state), { recoverOnly: true });
  assert.equal(recovered.id, id);
  assert.equal(recovered.state, "INCOMPLETE");
  assert.equal(recovered.recovery.cleanupConfirmed, true);
  assert.match(recovered.recovery.method, /matching run owner and supervisor are from a prior boot/);
  assert.equal(current(root, state.id).runs.at(-1).state, "INCOMPLETE");

  const mismatchRoot = fixture(t), mismatchState = await provision(mismatchRoot, spec());
  const otherPriorBootOwner = { ...previousBootOwner,
    bootId: "11111111-1111-1111-1111-111111111111" };
  await addInterruptedRun(mismatchRoot, mismatchState, {
    owner: otherPriorBootOwner, supervisor: previousBootOwner, cleanup: false,
  });
  await assert.rejects(run(mismatchRoot, ctx(mismatchState), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(mismatchRoot, mismatchState.id).runs.at(-1).state, "RUNNING");

  const ownerlessRoot = fixture(t), ownerlessState = await provision(ownerlessRoot, spec());
  await addInterruptedRun(ownerlessRoot, ownerlessState, {
    owner: undefined, supervisor: previousBootOwner, cleanup: false,
  });
  await assert.rejects(run(ownerlessRoot, ctx(ownerlessState), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(ownerlessRoot, ownerlessState.id).runs.at(-1).state, "RUNNING");
});

test("same-boot live Gate run owner blocks recovery", async (t) => {
  const currentIdentity = hostProcessIdentity();
  const root = fixture(t), state = await provision(root, spec());
  const { id } = await addInterruptedRun(root, state, {
    owner: currentIdentity, supervisor: currentIdentity,
  });
  assert.equal(proveDead(currentIdentity), false);
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(root, state.id).runs.at(-1).id, id);
  assert.equal(current(root, state.id).runs.at(-1).state, "RUNNING");
});

test("legacy Gate owner records without bootId keep PID/start-time recovery behavior", async (t) => {
  const currentIdentity = hostProcessIdentity();
  const root = fixture(t), state = await provision(root, spec());
  await addInterruptedRun(root, state, {
    owner: undefined,
    supervisor: { pid: currentIdentity.pid, startTime: currentIdentity.startTime },
  });
  assert.equal(proveDead({ pid: currentIdentity.pid, startTime: currentIdentity.startTime }), false);
  await assert.rejects(run(root, ctx(state), { recoverOnly: true }), /cleanup is uncertain/);
  assert.equal(current(root, state.id).runs.at(-1).state, "RUNNING");

  const staleRoot = fixture(t), staleState = await provision(staleRoot, spec());
  const staleStartTime = currentIdentity.startTime === "0" ? "1" : "0";
  await addInterruptedRun(staleRoot, staleState, {
    owner: undefined,
    supervisor: { pid: currentIdentity.pid, startTime: staleStartTime },
  });
  const recovered = await run(staleRoot, ctx(staleState), { recoverOnly: true });
  assert.equal(recovered.state, "INCOMPLETE");
  assert.equal(recovered.recovery.cleanupConfirmed, true);
});

test("explicit resume reuses only verified passing checkpoints and reruns the interrupted suffix", async (t) => {
  const first = [process.execPath, "-e",
    "const f=require('fs');f.appendFileSync('.local/first-runs','x\\n')"];
  const second = [process.execPath, "-e",
    "const f=require('fs');f.appendFileSync('.local/second-runs','x\\n');if(f.existsSync('.local/hold-second')){f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)}"];
  const third = [process.execPath, "-e",
    "require('fs').appendFileSync('.local/third-runs','x\\n')"];
  const root = fixture(t, { timeoutMs: 5000, command: first, extra: [
    { name: "second", kind: "test", command: second },
    { name: "third", kind: "test", command: third },
  ] });
  const state = await provision(root, spec());
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/hold-second"), "hold");
  const interrupted = await interruptBoundRun(root, state);
  assert.equal(interrupted.state, "INCOMPLETE");
  assert.equal(interrupted.cleanupConfirmed, true);
  assert.equal(interrupted.observations[0].result, "PASS");
  assert.equal(interrupted.observations[1].result, "INCOMPLETE");
  rmSync(join(root, ".local/hold-second"));

  assert.equal(cli(root, ["run", "--tier", state.tier, "--resume", "not-a-run-id"], state).status, 2);
  assert.equal(cli(root, ["run", "--tier", state.tier, "--resume", interrupted.id,
    "--step", "fixture-probe"], state).status, 2);
  const resumed = cli(root, ["run", "--tier", state.tier, "--resume", interrupted.id], state);
  assert.equal(resumed.status, 0, resumed.stderr);
  const result = JSON.parse(resumed.stdout);
  assert.equal(result.state, "PASS");
  assert.equal(result.resume.fullTierCompletionState, "PASS");
  assert.equal(result.resume.sourceRunId, interrupted.id);
  assert.deepEqual(result.resume.reusedSteps.map((item) => item.name), ["fixture-probe"]);
  assert.deepEqual(result.resume.rerunSteps, ["second", "third"]);
  assert.deepEqual(result.resume.plannedReusedSteps.map((item) => item.name), ["fixture-probe"]);
  assert.deepEqual(result.resume.plannedRerunSteps, ["second", "third"]);
  assert.match(result.resume.reusedSteps[0].reason, /evidence log/);
  const summary = summaryHistory(root, { runId: result.id }).records[0];
  assert.equal(summary.resume.sourceRunId, interrupted.id);
  assert.deepEqual(summary.resume.reusedSteps.map((item) => item.label), ["fixture-probe"]);
  assert.deepEqual(summary.resume.rerunSteps.map((item) => item.label), ["second", "third"]);
  assert.equal(summary.steps[0].execution, "REUSED");
  assert.equal(summary.steps[0].durationMs, null);
  assert.deepEqual(summary.resume.fullTierCompletionState, "PASS");
  assert.equal(readFileSync(join(root, ".local/first-runs"), "utf8"), "x\n");
  assert.equal(readFileSync(join(root, ".local/second-runs"), "utf8"), "x\nx\n");
  assert.equal(readFileSync(join(root, ".local/third-runs"), "utf8"), "x\n");
  assert.deepEqual(result.observations.map((item) => item.name), ["fixture-probe", "second", "third"]);
  await assert.rejects(run(root, ctx(state), { resumeRunId: result.id }), /only an incomplete run/);
});

test("resumed run lists only steps actually rerun after a fail-fast result", async (t) => {
  const root = fixture(t, { timeoutMs: 5000, command: [process.execPath, "-e",
    "require('fs').appendFileSync('.local/first-runs','x\\n')"],
  extra: [
    { name: "second", kind: "test", command: [process.execPath, "-e",
      "const f=require('fs');f.appendFileSync('.local/second-runs','x\\n');if(f.existsSync('.local/hold-second')){f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)}if(f.existsSync('.local/fail-second'))process.exit(3)"] },
    { name: "third", kind: "test", command: [process.execPath, "-e",
      "require('fs').appendFileSync('.local/third-runs','x\\n')"] },
  ] });
  const state = await provision(root, spec());
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/hold-second"), "hold");
  const interrupted = await interruptBoundRun(root, state);
  rmSync(join(root, ".local/hold-second"));
  writeFileSync(join(root, ".local/fail-second"), "fail");

  const resumed = await run(root, ctx(state), { resumeRunId: interrupted.id });
  assert.equal(resumed.state, "FAIL");
  assert.deepEqual(resumed.resume.reusedSteps.map((item) => item.name), ["fixture-probe"]);
  assert.deepEqual(resumed.resume.plannedRerunSteps, ["second", "third"]);
  assert.deepEqual(resumed.resume.rerunSteps, ["second"]);
  assert.equal(resumed.notReached[0], "third");
  const summary = summaryHistory(root, { runId: resumed.id }).records[0];
  assert.deepEqual(summary.resume.rerunSteps.map((step) => step.label), ["second"]);
  assert.equal(readFileSync(join(root, ".local/first-runs"), "utf8"), "x\n");
  assert.equal(readFileSync(join(root, ".local/second-runs"), "utf8"), "x\nx\n");
  assert.equal(existsSync(join(root, ".local/third-runs")), false);
});

test("repeated resume preserves checkpoint lineage across another interrupted attempt", async (t) => {
  const root = fixture(t, { timeoutMs: 5000, command: [process.execPath, "-e",
    "require('fs').appendFileSync('.local/first-runs','x\\n')"],
  extra: [{ name: "second", kind: "test", command: [process.execPath, "-e",
    "const f=require('fs');f.appendFileSync('.local/second-runs','x\\n');if(f.existsSync('.local/hold-second')){f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)}"] }] });
  const state = await provision(root, spec());
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/hold-second"), "hold");
  const first = await interruptBoundRun(root, state);
  rmSync(join(root, ".local/second-started"));
  const second = await interruptBoundRun(root, state, ".local/second-started", first.id);
  assert.equal(second.state, "INCOMPLETE");
  assert.equal(second.resume.sourceRunId, first.id);
  assert.deepEqual(second.resume.reusedSteps.map((item) => item.name), ["fixture-probe"]);
  assert.equal(second.observations[0].reusedFromRunId, first.id);
  assert.equal(second.observations[1].result, "INCOMPLETE");

  rmSync(join(root, ".local/hold-second"));
  const third = await run(root, ctx(state), { resumeRunId: second.id });
  assert.equal(third.state, "PASS");
  assert.deepEqual(third.resume.reusedSteps.map((item) => item.name), ["fixture-probe"]);
  assert.equal(third.resume.reusedSteps[0].sourceRunId, second.id);
  assert.equal(third.observations[0].reusedFromRunId, second.id);
  assert.equal(third.observations[1].result, "PASS");
  assert.equal(readFileSync(join(root, ".local/first-runs"), "utf8"), "x\n");
  assert.equal(readFileSync(join(root, ".local/second-runs"), "utf8"), "x\nx\nx\n");
});

test("resume refuses uncertain cleanup and restarts from step one when checkpoint evidence is corrupt", async (t) => {
  const command = [process.execPath, "-e",
    "require('fs').appendFileSync('.local/checkpoint-runs','x\\n')"];
  const root = fixture(t, { command, extra: [{ name: "second", kind: "test",
    command: [process.execPath, "-e", "const f=require('fs');f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)"] }] });
  const state = await provision(root, spec());
  const interrupted = await interruptBoundRun(root, state);

  const registryPath = join(root, "docs/validation/unified-registry.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const event = registry.tasks[state.id].history.at(-1);
  event.state.runs.at(-1).cleanupConfirmed = false;
  delete event.digest;
  event.digest = digest(event);
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
  await assert.rejects(run(root, ctx(state), { resumeRunId: interrupted.id }), /cleanup is not confirmed/);
  assert.equal(readFileSync(join(root, ".local/checkpoint-runs"), "utf8"), "x\n");

  event.state.runs.at(-1).cleanupConfirmed = true;
  delete event.digest;
  event.digest = digest(event);
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
  const evidence = join(root, interrupted.evidencePath);
  writeFileSync(evidence, readFileSync(evidence, "utf8").replace('"result":"PASS"', '"result":"FAIL"'));
  const resumed = await run(root, ctx(state), { resumeRunId: interrupted.id });
  assert.equal(resumed.state, "INCOMPLETE");
  assert.deepEqual(resumed.resume.reusedSteps, []);
  assert.deepEqual(resumed.resume.rerunSteps, ["fixture-probe", "second"]);
  assert.match(resumed.resume.decisionReason, /no complete trustworthy successful step/);
  assert.equal(readFileSync(join(root, ".local/checkpoint-runs"), "utf8"), "x\nx\n");
});

test("resume records target and plan mismatches without reusing earlier outcomes", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e",
    "const f=require('fs');f.appendFileSync('.local/mismatch-runs','x\\n');f.appendFileSync('created-during-run','x')"] });
  const state = await provision(root, spec());
  const first = await run(root, ctx(state));
  assert.equal(first.state, "INCOMPLETE");
  const targetResume = await run(root, ctx(state), { resumeRunId: first.id });
  assert.equal(targetResume.state, "INCOMPLETE");
  assert.deepEqual(targetResume.resume.reusedSteps, []);
  assert.match(targetResume.resume.decisionReason, /source target differs/);
  assert.equal(readFileSync(join(root, ".local/mismatch-runs"), "utf8"), "x\nx\n");

  const nextState = await amend(root, state.id, { ...spec(), scope: "A new sealed revision for resume applicability." },
    "Fixture plan revision for resume mismatch coverage");
  const planMismatch = await run(root, ctx(nextState), { resumeRunId: targetResume.id });
  assert.equal(planMismatch.state, "INCOMPLETE");
  assert.deepEqual(planMismatch.resume.reusedSteps, []);
  assert.match(planMismatch.resume.decisionReason, /sealed plan revision or hash differs/);
  assert.equal(readFileSync(join(root, ".local/mismatch-runs"), "utf8"), "x\nx\nx\n");
});

test("resume rejects an unknown runtime profile and reruns the complete tier", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e",
    "require('fs').appendFileSync('.local/runtime-runs','x\\n')"], extra: [
    { name: "second", kind: "test", command: [process.execPath, "-e",
      "const f=require('fs');if(f.existsSync('.local/hold-second')){f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)}"] },
  ] });
  const state = await provision(root, spec());
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/hold-second"), "hold");
  const interrupted = await interruptBoundRun(root, state);
  rmSync(join(root, ".local/hold-second"));

  const registryPath = join(root, "docs/validation/unified-registry.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const event = registry.tasks[state.id].history.at(-1);
  event.state.runs.at(-1).reportingContext.runtime.node = "21.0.0";
  delete event.digest;
  event.digest = digest(event);
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);

  const resumed = await run(root, ctx(state), { resumeRunId: interrupted.id });
  assert.equal(resumed.state, "PASS");
  assert.deepEqual(resumed.resume.reusedSteps, []);
  assert.deepEqual(resumed.resume.rerunSteps, ["fixture-probe", "second"]);
  assert.match(resumed.resume.decisionReason, /runtime\/environment applicability/);
  assert.equal(readFileSync(join(root, ".local/runtime-runs"), "utf8"), "x\nx\n");
});

test("a supported workload amendment invalidates old checkpoints but allows a guarded full rerun", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e",
    "require('fs').appendFileSync('.local/workload-runs','old\\n')"], extra: [
    { name: "second", kind: "test", command: [process.execPath, "-e",
      "const f=require('fs');if(f.existsSync('.local/hold-second')){f.writeFileSync('.local/second-started','yes');setInterval(()=>{},50)}"] },
  ] });
  const state = await provision(root, spec());
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(join(root, ".local/hold-second"), "hold");
  const interrupted = await interruptBoundRun(root, state);
  rmSync(join(root, ".local/hold-second"));

  const manifestPath = "docs/validation/manifest.json";
  const manifest = JSON.parse(readFileSync(join(root, manifestPath), "utf8"));
  manifest.tiers[state.tier].steps[0].command = [process.execPath, "-e",
    "require('fs').appendFileSync('.local/workload-runs','new\\n')"];
  write(root, manifestPath, manifest);
  const amended = await amend(root, state.id, spec(), "Bind the updated fixture workload before resuming");
  const resumed = await run(root, ctx(amended), { resumeRunId: interrupted.id });
  assert.equal(resumed.state, "PASS");
  assert.deepEqual(resumed.resume.reusedSteps, []);
  assert.deepEqual(resumed.resume.rerunSteps, ["fixture-probe", "second"]);
  assert.match(resumed.resume.decisionReason, /tier or workload definition differs/);
  assert.equal(readFileSync(join(root, ".local/workload-runs"), "utf8"), "old\nnew\n");
});

test("registry migration preserves the exact v1 source and recovers interrupted staging fail-closed", async (t) => {
  const root = fixture(t);
  const state = await provision(root, spec());
  const source = readFileSync(join(root, "docs/validation/unified-registry.json"));
  const original = readRegistry(root).tasks[state.id];
  await assert.rejects(migrateRegistryStorage(root, {
    beforeSwitch() { throw new Error("fixture interruption before active-manifest switch"); },
  }), /fixture interruption/);
  assert.deepEqual(readFileSync(join(root, "docs/validation/unified-registry.json")), source);
  assert.deepEqual(readFileSync(join(root, "docs/validation/unified-registry.json.v1.json")), source);
  await assert.rejects(withWriter(root, () => {}), /migration is incomplete/);

  const result = await migrateRegistryStorage(root);
  assert.equal(result.status, "MIGRATED");
  assert.match(result.check, /maintenance migration/);
  assert.deepEqual(readFileSync(join(root, "docs/validation/unified-registry.json.v1.json")), source);
  assert.deepEqual(readRegistry(root, { taskId: state.id }).tasks[state.id], original);
  assert.deepEqual(
    readRegistry(root, { taskId: state.id }).tasks[state.id].history.map((event) => event.digest),
    original.history.map((event) => event.digest),
  );
  assert.equal(guard(root, ctx(state)).planHash, state.planHash);
  assert.deepEqual(validateV2Store(root), { tasks: 1, tombstones: 1, objects: 0 });
});

test("legacy history import preserves both identities, original events and immutable main source", async (t) => {
  const root = fixture(t), sourceRoot = fixture(t);
  const main = await provision(root, spec());
  const incoming = await provision(sourceRoot, spec());
  const original = readRegistry(root);
  const source = readFileSync(join(sourceRoot, "docs/validation/unified-registry.json"));
  write(root, ".local/legacy.json", source.toString());
  await migrateRegistryStorage(root);
  const paths = ["docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", `${V2_DIRECTORY}/manifest.json`];
  const before = paths.map((p) => readFileSync(join(root, p), "utf8"));
  const result = await importLegacyRegistry(root, ".local/legacy.json", hash(source));
  assert.equal(result.imported, 1);
  const merged = readRegistry(root);
  compareRegistry(original, merged);
  compareRegistry(readRegistry(sourceRoot), merged);
  assert.ok(merged.tasks[main.id] && merged.tasks[incoming.id]);
  assert.deepEqual(paths.map((p) => readFileSync(join(root, p), "utf8")), before);
  assert.equal((await importLegacyRegistry(root, ".local/legacy.json", hash(source))).status, "UNCHANGED");
  await amend(sourceRoot, incoming.id, { ...spec(), scope: "A valid longer source chain." }, "fixture amendment");
  const longer = readFileSync(join(sourceRoot, "docs/validation/unified-registry.json"));
  write(root, ".local/longer.json", longer.toString());
  await assert.rejects(importLegacyRegistry(root, ".local/longer.json", hash(longer)), /existing task history/);
  assert.deepEqual(readRegistry(root), merged, "extension rejection must not rewrite imported seals");
});

test("legacy history import rejects invalid source and colliding claims before mutation", async (t) => {
  const root = fixture(t), sourceRoot = fixture(t);
  await provision(root, { ...spec(), claim: "same-claim" });
  await provision(sourceRoot, { ...spec(), claim: "same-claim" });
  await migrateRegistryStorage(root);
  const source = readFileSync(join(sourceRoot, "docs/validation/unified-registry.json"));
  write(root, ".local/legacy.json", source.toString());
  const before = readRegistry(root);
  await assert.rejects(importLegacyRegistry(root, ".local/legacy.json", "0".repeat(64)), /digest mismatch/);
  await assert.rejects(importLegacyRegistry(root, ".local/legacy.json", hash(source)), /file collision/);
  const corrupt = JSON.parse(source);
  Object.values(corrupt.tasks)[0].history[0].digest = "0".repeat(64);
  const bad = JSON.stringify(corrupt);
  write(root, ".local/bad.json", bad);
  await assert.rejects(importLegacyRegistry(root, ".local/bad.json", hash(bad)), /event|digest|history/i);
  symlinkSync(join(root, ".local/legacy.json"), join(root, ".local/link.json"));
  await assert.rejects(importLegacyRegistry(root, ".local/link.json", hash(source)), /symlink/);
  assert.deepEqual(readRegistry(root), before);
  assert.equal(existsSync(join(root, `${V2_DIRECTORY}.stage`)), false);
});

test("legacy history import blocks partial stores and recovers only exact same-source bytes", async (t) => {
  const root = fixture(t), sourceRoot = fixture(t);
  await provision(root, spec());
  const incoming = await provision(sourceRoot, spec());
  await migrateRegistryStorage(root);
  const source = readFileSync(join(sourceRoot, "docs/validation/unified-registry.json"));
  write(root, ".local/legacy.json", source.toString());
  await assert.rejects(importLegacyRegistry(root, ".local/legacy.json", hash(source), {
    afterFile() { throw new Error("interrupted import"); },
  }), /interrupted import/);
  await assert.rejects(withWriter(root, () => {}), /incomplete registry migration/);
  const path = join(root, `${V2_DIRECTORY}/tasks/${incoming.id.slice(0, 2)}/${incoming.id}/events/00000000.json`);
  const expected = readFileSync(path);
  writeFileSync(path, "{}");
  await assert.rejects(importLegacyRegistry(root, ".local/legacy.json", hash(source)), /file collision/);
  assert.equal(readFileSync(path, "utf8"), "{}", "recovery must not overwrite corruption");
  writeFileSync(path, expected);
  assert.equal((await importLegacyRegistry(root, ".local/legacy.json", hash(source))).imported, 1);
  assert.equal(existsSync(join(root, `${V2_DIRECTORY}.stage`)), false);
  assert.ok(readRegistry(root).tasks[incoming.id]);
  assert.equal(validateV2Store(root).tasks, 2);
});

test("corrupt v1 input cannot activate a partial partitioned migration", async (t) => {
  const root = fixture(t);
  const state = await provision(root, spec());
  const registryPath = join(root, "docs/validation/unified-registry.json");
  const corrupted = JSON.parse(readFileSync(registryPath, "utf8"));
  corrupted.tasks[state.id].history[0].state.planHash = "0".repeat(64);
  writeFileSync(registryPath, `${JSON.stringify(corrupted, null, 2)}\n`);
  const source = readFileSync(registryPath);
  await assert.rejects(migrateRegistryStorage(root), /digest|event|history/i);
  assert.deepEqual(readFileSync(registryPath), source);
  assert.deepEqual(readFileSync(join(root, "docs/validation/unified-registry.json.v1.json")), source);
  assert.throws(() => readRegistry(root), /digest|event|history/i);
  await assert.rejects(withWriter(root, () => {}), /migration is incomplete/);
});

test("partitioned writes keep task operations scoped and store plan/evidence once by verified digest", async (t) => {
  const root = fixture(t);
  const source = readFileSync(join(root, "docs/validation/unified-registry.json"));
  await migrateRegistryStorage(root);
  const input = { ...spec(), claim: "stable-v2-fixture-claim" };
  const state = await provision(root, input);
  const first = readRegistry(root, { taskId: state.id }).tasks[state.id].history.at(-1);
  const wirePath = join(root, V2_DIRECTORY, "tasks", state.id.slice(0, 2), state.id,
    "events", "00000001.json");
  const wire = JSON.parse(readFileSync(wirePath, "utf8"));
  assert.equal(wire.format, 2);
  assert.ok(wire.objectRefs.spec);
  assert.ok(wire.objectRefs.plan);
  assert.deepEqual(wire.state.runs, undefined);
  for (const key of [wire.objectRefs.spec, wire.objectRefs.plan]) {
    const objectPath = join(root, V2_DIRECTORY, "objects", key.slice(0, 2), `${key}.json`);
    const bytes = readFileSync(objectPath);
    assert.equal(hash(bytes), key);
  }
  assert.equal(first.digest, wire.digest);
  assert.deepEqual(readFileSync(join(root, "docs/validation/unified-registry.json.v1.json")), source);

  const completed = await run(root, ctx(state));
  assert.equal(completed.state, "PASS");
  const finishedWire = JSON.parse(readFileSync(join(root, V2_DIRECTORY, "tasks",
    state.id.slice(0, 2), state.id, "events", "00000003.json"), "utf8"));
  assert.equal(finishedWire.state.runs, undefined);
  assert.equal(finishedWire.objectRefs.runs.length, 1);
  for (const key of finishedWire.objectRefs.runs) {
    const evidencePath = join(root, V2_DIRECTORY, "objects", key.slice(0, 2), `${key}.json`);
    assert.equal(hash(readFileSync(evidencePath)), key);
  }
  const scoped = readRegistry(root, { taskId: state.id });
  assert.deepEqual(Object.keys(scoped.tasks), [state.id]);
  assert.equal(taskState(scoped.tasks[state.id]).runs.at(-1).state, "PASS");
  assert.ok(validateV2Store(root).objects >= 4);
  assert.equal((await provision(root, input)).id, state.id);

  const unrelated = await provision(root, { ...spec(), claim: "unrelated-v2-fixture-claim" });
  const unrelatedWire = JSON.parse(readFileSync(join(root, V2_DIRECTORY, "tasks",
    unrelated.id.slice(0, 2), unrelated.id, "events", "00000001.json"), "utf8"));
  assert.equal(unrelatedWire.objectRefs.spec, wire.objectRefs.spec);
  const unrelatedEvent = join(root, V2_DIRECTORY, "tasks", unrelated.id.slice(0, 2), unrelated.id,
    "events", "00000000.json");
  writeFileSync(unrelatedEvent, `${readFileSync(unrelatedEvent, "utf8")}tampered`);
  const next = await provision(root, { ...spec(), claim: "next-v2-fixture-claim" });
  assert.notEqual(next.id, state.id);
  await amend(root, state.id, { ...input, scope: "A scoped write ignores unrelated task history." },
    "Confirm target-only registry access");
  assert.throws(() => validateV2Store(root), /changed partitioned event chain|JSON/);
});

test("partitioned merge guard rejects changed events, tombstones, objects and staged deletions", async (t) => {
  const root = fixture(t);
  await migrateRegistryStorage(root);
  const state = await provision(root, { ...spec(), claim: "stable-tamper-fixture-claim" });
  git(root, ["add", "docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY]);
  git(root, ["commit", "-qm", "partitioned integrity base"]);
  assert.equal(mergeGuard(root).tasks, 1);

  const eventPath = join(root, V2_DIRECTORY, "tasks", state.id.slice(0, 2), state.id,
    "events", "00000001.json");
  const eventBytes = readFileSync(eventPath);
  const event = JSON.parse(eventBytes);
  event.state.tier = "test-heavy";
  writeFileSync(eventPath, JSON.stringify(event) + "\n");
  assert.throws(() => mergeGuard(root), /changed partitioned event chain/);
  writeFileSync(eventPath, eventBytes);

  const planObject = JSON.parse(eventBytes).objectRefs.plan;
  const objectPath = join(root, V2_DIRECTORY, "objects", planObject.slice(0, 2), `${planObject}.json`);
  const objectBytes = readFileSync(objectPath);
  writeFileSync(objectPath, "rewritten immutable object\n");
  assert.throws(() => mergeGuard(root), /immutable object hash mismatch/);
  writeFileSync(objectPath, objectBytes);

  const stonePath = join(root, V2_DIRECTORY, "identities", state.id.slice(0, 2), `${state.id}.json`);
  const stoneBytes = readFileSync(stonePath);
  rmSync(stonePath);
  assert.throws(() => mergeGuard(root), /permanent tombstone missing/);
  writeFileSync(stonePath, stoneBytes);

  const manifestPath = join(root, V2_DIRECTORY, "manifest.json");
  const manifestBytes = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBytes);
  manifest.migratedAt = "2000-01-01T00:00:00.000Z";
  writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  assert.throws(() => mergeGuard(root), /partitioned migration manifest changed/);
  writeFileSync(manifestPath, manifestBytes);

  git(root, ["add", "docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY]);
  assert.equal(mergeGuard(root, undefined, true).tasks, 1);
  git(root, ["rm", "--cached", "-r",
    `docs/validation/unified-registry-v2/tasks/${state.id.slice(0, 2)}/${state.id}`]);
  assert.throws(() => mergeGuard(root, undefined, true), /disappeared|missing|catalog mismatch/);
});

test("partitioned merge guard rejects unsupported staged and merge-parent Git entries before extraction",
  { timeout: 60_000 }, async (t) => {
  for (const location of ["staged", "merge-parent"]) {
    for (const kind of ["event", "object"]) {
      for (const mode of ["120000", "160000"]) {
        await t.test(`${location} ${kind} ${mode}`, async (t) => {
          const root = fixture(t);
          const outside = mkdtempSync(join(tmpdir(), "unified-gate-sentinel-"));
          t.after(() => rmSync(outside, { recursive: true, force: true }));
          const sentinel = join(outside, "sentinel.json");
          const sentinelBytes = "outside registry: do not read as registry data or overwrite\n";
          writeFileSync(sentinel, sentinelBytes);
          await migrateRegistryStorage(root);
          const state = await provision(root, spec());
          git(root, ["add", "docs/validation"]);
          git(root, ["commit", "-qm", "regular partitioned registry"]);
          const eventPath = `${V2_DIRECTORY}/tasks/${state.id.slice(0, 2)}/${state.id}/events/00000001.json`;
          const event = JSON.parse(readFileSync(join(root, eventPath)));
          const digest = event.objectRefs.plan;
          const path = kind === "event" ? eventPath
            : `${V2_DIRECTORY}/objects/${digest.slice(0, 2)}/${digest}.json`;
          const bytes = readFileSync(join(root, path));
          const regular = mergeGuard(root);
          assert.equal(regular.tasks, 1);
          assert.deepEqual(mergeGuard(root, undefined, true), regular);

          if (mode === "120000") {
            rmSync(join(root, path));
            symlinkSync(sentinel, join(root, path));
            git(root, ["add", "--", path]);
            rmSync(join(root, path));
            writeFileSync(join(root, path), bytes);
          } else {
            // A gitlink is a commit entry, not a blob. Keep valid working bytes.
            const commit = git(root, ["rev-parse", "HEAD"]).stdout.trim();
            git(root, ["update-index", "--add", "--cacheinfo", mode, commit, path]);
          }
          const unsafeTree = git(root, ["write-tree"]).stdout.trim();
          assert.match(git(root, ["ls-tree", unsafeTree, "--", path]).stdout,
            new RegExp(`^${mode} ${mode === "120000" ? "blob" : "commit"} `));
          assert.deepEqual(readFileSync(join(root, path)), bytes);

          let unsafeParent;
          if (location === "merge-parent") {
            // Make a real divergent merge, then repair only the candidate.
            unsafeParent = git(root, ["commit-tree", unsafeTree, "-p", "HEAD",
              "-m", "unsupported registry parent"]).stdout.trim();
            git(root, ["branch", "unsafe-registry-parent", unsafeParent]);
            git(root, ["restore", "--staged", "--", path]);
            write(root, "left-branch.txt", "independent left commit\n");
            git(root, ["add", "left-branch.txt"]);
            git(root, ["commit", "-qm", "safe left parent"]);
            git(root, ["merge", "--no-commit", "--no-ff", "unsafe-registry-parent"]);
            assert.equal(git(root, ["rev-parse", "MERGE_HEAD"]).stdout.trim(), unsafeParent);
            rmSync(join(root, path), { recursive: true, force: true });
            writeFileSync(join(root, path), bytes);
            git(root, ["add", "--", path]);
            assert.match(git(root, ["ls-files", "--stage", "--", path]).stdout, /^100644 /);
            assert.deepEqual(validateV2Store(root), regular);
          } else {
            // Working-tree validation must not be mistaken for staged validation.
            assert.deepEqual(mergeGuard(root), regular);
          }

          const reject = (staged) => {
            const archives = [], extractions = [];
            const original = childProcess.spawnSync;
            childProcess.spawnSync = (command, args, options) => {
              if (options?.cwd === root && command === "git" && args[0] === "archive") {
                const ref = args[2];
                // Fail loudly if extraction is ever attempted for the unsafe tree.
                assert.notEqual(ref, unsafeParent ?? unsafeTree, "unsafe tree reached git archive");
                archives.push(ref);
              }
              if (options?.cwd === root && command === "tar") extractions.push(args);
              return original(command, args, options);
            };
            syncBuiltinESMExports();
            try {
              assert.throws(() => mergeGuard(root, undefined, staged), (error) => {
                assert.equal(error.message, `unsupported Git registry entry: ${path}`);
                return true;
              });
            } finally {
              childProcess.spawnSync = original;
              syncBuiltinESMExports();
            }
            // A staged candidate is scanned first; a clean candidate and HEAD
            // may be extracted, but MERGE_HEAD must be scanned before archiving.
            const expected = location === "staged" ? []
              : staged ? [git(root, ["write-tree"]).stdout.trim(), "HEAD"] : ["HEAD"];
            assert.deepEqual(archives, expected);
            assert.equal(extractions.length, expected.length);
            assert.equal(readFileSync(sentinel, "utf8"), sentinelBytes);
            assert.deepEqual(readFileSync(join(root, path)), bytes);
          };
          reject(true);
          if (location === "merge-parent") {
            reject(false);
            git(root, ["merge", "--abort"]);
          } else {
            git(root, ["restore", "--staged", "--", path]);
          }
          assert.deepEqual(mergeGuard(root), regular);
          assert.deepEqual(mergeGuard(root, undefined, true), regular);
          assert.equal(readFileSync(sentinel, "utf8"), sentinelBytes);
        });
      }
    }
  }
});

test("failed registry snapshots remove only their owned directory", { timeout: 60_000 }, async (t) => {
  const root = fixture(t);
  await migrateRegistryStorage(root);
  const paths = ["docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY];
  git(root, ["add", ...paths]);
  git(root, ["commit", "-qm", "snapshot cleanup base"]);
  const base = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const unsupported = `${V2_DIRECTORY}/unsupported-link`;
  symlinkSync("manifest.json", join(root, unsupported));
  git(root, ["add", unsupported]);

  // Fresh child processes keep boundary injection out of the other gate tests.
  const probe = (mode, staged, expected) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import childProcess from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      import { join } from "node:path";
      const root = ${JSON.stringify(root)};
      const mode = ${JSON.stringify(mode)};
      const prefix = "unified-registry-parent-";
      const local = join(root, ".local");
      const snapshots = () => fs.readdirSync(local).filter(n => n.startsWith(prefix)).sort();
      const unrelated = fs.mkdtempSync(join(local, prefix + "unrelated-"));
      const sentinel = join(unrelated, "tree.tar");
      fs.writeFileSync(sentinel, "another check owns this archive");
      const before = snapshots();
      const originalSpawn = childProcess.spawnSync;
      const originalOpen = fs.openSync;
      const injected = new Error("injected snapshot failure: " + mode);
      let hits = 0;
      fs.openSync = function(path, ...args) {
        if (mode === "open" && String(path).endsWith("/tree.tar")) {
          hits++;
          throw injected;
        }
        return originalOpen.call(this, path, ...args);
      };
      childProcess.spawnSync = function(command, args, options) {
        const boundary = mode.startsWith("archive") ? command === "git" && args[0] === "archive"
          : mode.startsWith("extract") ? command === "tar"
          : mode === "scan" ? command === "git" && args[0] === "ls-tree" && args.includes("-r")
          : false;
        if (!boundary) return originalSpawn(command, args, options);
        hits++;
        assert.equal(options.timeout, 30_000);
        if (command === "tar") {
          fs.mkdirSync(join(args[3], "partial"), { recursive: true });
          fs.writeFileSync(join(args[3], "partial", "registry"), "partially extracted data");
        } else {
          fs.writeSync(options.stdio[1], "partial archive or listing");
        }
        if (mode.endsWith("-throw")) throw injected;
        return { status: mode.endsWith("-timeout") ? null : 2,
          error: mode.endsWith("-timeout") ? Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) : undefined };
      };
      syncBuiltinESMExports();
      const { mergeGuard } = await import(${JSON.stringify(pathToFileURL(join(project, "scripts/lib/unified-gate/store.mjs")).href)});
      try {
        let caught;
        try { mergeGuard(root, undefined, ${staged}); } catch (failure) { caught = failure; }
        assert.ok(caught, "injected failure must remain visible");
        assert.match(caught.message, new RegExp(${JSON.stringify(expected)}));
        if (mode === "open" || mode.endsWith("-throw")) assert.equal(caught, injected);
        assert.equal(hits, mode === "unsupported" ? 0 : 1);
        assert.deepEqual(snapshots(), before, "failed snapshot leaked an owned directory");
        assert.equal(fs.readFileSync(sentinel, "utf8"), "another check owns this archive");
        assert.deepEqual(fs.readdirSync(unrelated), ["tree.tar"]);
      } finally { fs.rmSync(unrelated, { recursive: true, force: true }); }
    `], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 0, `${mode} staged=${staged}\n${result.stderr}`);
  };
  probe("unsupported", true, "unsupported Git registry entry");
  git(root, ["commit", "-qm", "unsupported parent entry"]);
  rmSync(join(root, unsupported));
  probe("unsupported", false, "unsupported Git registry entry");
  git(root, ["reset", "--hard", base]);
  for (const staged of [false, true]) {
    probe("open", staged, "injected snapshot failure");
    probe("scan", staged, "Git registry tree scan failed");
    for (const boundary of ["archive", "extract"]) {
      for (const failure of ["status", "timeout", "throw"]) {
        probe(`${boundary}-${failure}`, staged, failure === "throw"
          ? "injected snapshot failure" : boundary === "archive"
            ? "git registry archive failed" : "registry archive extraction failed");
      }
    }
  }
});

test("partitioned merge protection checks both parents and accepts independent task identities", async (t) => {
  const root = fixture(t);
  await migrateRegistryStorage(root);
  git(root, ["add", "docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY]);
  git(root, ["commit", "-qm", "partitioned fixture base"]);
  const base = git(root, ["rev-parse", "HEAD"]).stdout.trim();

  git(root, ["checkout", "-qb", "partition-left"]);
  const left = await provision(root, spec());
  git(root, ["add", "docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY]);
  git(root, ["commit", "-qm", "left independent identity"]);
  const leftBranch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();

  git(root, ["checkout", "-q", base]);
  git(root, ["checkout", "-qb", "partition-right"]);
  const right = await provision(root, spec());
  assert.notEqual(left.id, right.id);
  git(root, ["add", "docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY]);
  git(root, ["commit", "-qm", "right independent identity"]);
  git(root, ["checkout", "-q", leftBranch]);
  const merge = git(root, ["merge", "--no-commit", "--no-ff", "partition-right"], true);
  assert.equal(merge.status, 0, merge.stderr);

  const report = mergeGuard(root);
  assert.equal(report.tasks, 2);
  assert.equal(report.tombstones, 2);
  assert.deepEqual(mergeGuard(root, undefined, true), report);
  assert.ok(readRegistry(root, { taskId: left.id }).tasks[left.id]);
  assert.ok(readRegistry(root, { taskId: right.id }).tasks[right.id]);
  assert.deepEqual(validateV2Store(root), report);
  assert.deepEqual(readdirSync(join(root, ".local"))
    .filter(name => name.startsWith("unified-registry-parent-")), [],
  "successful working and staged checks must clean up both parent snapshots");
});

test("scaled partitioned registries bound memory and preserve both parents and staged history",
  { timeout: 180_000 }, async (t) => {
  const root = fixture(t);
  await migrateRegistryStorage(root);
  const pin = pins(root).current;
  const paths = ["docs/validation/unified-registry.json",
    "docs/validation/unified-registry.json.v1.json", V2_DIRECTORY];
  const execute = (args) => {
    const result = spawnSync("git", args, {
      cwd: root, encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const check = (mode, expected) => {
    // Do not inherit Node's nested-test context or arbitrary NODE_OPTIONS.
    const result = spawnSync(process.execPath, [
      `--max-old-space-size=${SCALE.oldSpaceMiB}`,
      join(project, "scripts/__tests__/fixtures/registry-scale.mjs"), root, mode, ...(expected ? [expected] : []),
    ], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8",
      timeout: SCALE.timeoutMs, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
    assert.equal(result.status, 0,
      `${mode} probe failed (${result.signal ?? result.error ?? result.status}): ${result.stderr}`);
    const report = JSON.parse(result.stdout);
    t.diagnostic(JSON.stringify(report));
    return report;
  };
  execute(["add", ...paths]);
  execute(["commit", "-qm", "empty partitioned scale base"]);
  const base = execute(["rev-parse", "HEAD"]);
  execute(["checkout", "-qb", "scale-left"]);
  populateScale(root, pin, 0, SCALE.tasks / 2);
  execute(["add", ...paths]);
  execute(["commit", "-qm", "left scale histories"]);
  execute(["checkout", "-qb", "scale-right", base]);
  const right = populateScale(root, pin, SCALE.tasks / 2, SCALE.tasks);
  execute(["add", ...paths]);
  execute(["commit", "-qm", "right scale histories"]);
  execute(["checkout", "-q", "scale-left"]);
  execute(["merge", "--no-commit", "--no-ff", "scale-right"]);

  check("task");
  const working = check("working").result;
  assert.deepEqual(check("staged").result, working);

  // Delete a whole valid identity, not just a malformed partial shard. The
  // candidate still validates on its own; each parent's preservation must fail.
  for (const index of [0, SCALE.tasks / 2]) {
    rmSync(join(root, taskDirectory(index)), { recursive: true });
    rmSync(join(root, identityFile(index)));
    check("working", "task ID disappeared");
    execute(["checkout", "--", taskDirectory(index), identityFile(index)]);
  }
  execute(["rm", "--cached", "-r", taskDirectory(SCALE.tasks - 1)]);
  check("staged", "catalog mismatch|disappeared|missing");
  // The working tree still contains this history; staged checks must not use it.
  assert.ok(existsSync(join(root, taskDirectory(SCALE.tasks - 1), "manifest.json")));
  execute(["add", taskDirectory(SCALE.tasks - 1)]);

  execute(["rm", "--cached", right.orphan]);
  check("staged", "immutable object disappeared");
  assert.ok(existsSync(join(root, right.orphan)));
  execute(["add", right.orphan]);
  const bytes = readFileSync(join(root, right.orphan));
  writeFileSync(join(root, right.orphan), "changed preserved object\n");
  execute(["add", right.orphan]);
  writeFileSync(join(root, right.orphan), bytes);
  check("staged", "immutable object hash mismatch");

  const inlineIndex = SCALE.tasks;
  const inlineId = scaleId(inlineIndex);
  const inlineAt = "2026-01-01T00:00:00.000Z";
  let priorDigest = null;
  let eventIndex = 0;
  const appendInline = (op, state) => {
    const event = { op, at: inlineAt, previous: priorDigest, state };
    event.digest = digest(event);
    write(root, `${taskDirectory(inlineIndex)}/events/${String(eventIndex++).padStart(8, "0")}.json`,
      event);
    priorDigest = event.digest;
  };
  const inlineState = {
    id: inlineId, createdAt: inlineAt, status: "reserved", revision: 0,
    tier: "test-fast", pin, runs: [],
  };
  appendInline("provision", inlineState);
  const sealedInlineState = { ...inlineState, status: "sealed", revision: 1 };
  appendInline("amend", sealedInlineState);
  let inlineRuns = [];
  for (let index = 0; index < 15; index++) {
    const run = { id: `inline-run-${index}`, state: "RUNNING", payload: "r".repeat(16 * 1024) };
    inlineRuns = [...inlineRuns, run];
    appendInline("run", { ...sealedInlineState, runs: inlineRuns });
    inlineRuns = inlineRuns.map((item) => item.id === run.id ? { ...item, state: "PASS" } : item);
    appendInline("run", { ...sealedInlineState, runs: inlineRuns });
  }
  assert.equal(eventIndex, 32);
  write(root, `${taskDirectory(inlineIndex)}/manifest.json`, {
    schemaVersion: 2, id: inlineId, tombstone: true, eventCount: eventIndex, headDigest: priorDigest,
  });
  write(root, identityFile(inlineIndex), { schemaVersion: 2, id: inlineId, tombstone: true });

  const status = check("status").result;
  assert.equal(status.tasks, SCALE.tasks + 1);
  assert.equal(status.blockers, SCALE.tasks + 1);
  assert.ok(status.elapsedMs < 30_000);
});

test("SIGTERM is propagated, cleans the child and never reports PASS", async (t) => {
  const root = fixture(t, { command: [process.execPath, "-e",
    "require('fs').writeFileSync('.local/signal.pid',String(process.pid));setInterval(()=>{},100)"] });
  const state = await provision(root, spec());
  const child = spawn(process.execPath, ["scripts/unified-gate.mjs", "run", "--tier", state.tier], {
    cwd: root, env: { PATH: process.env.PATH, TASK_ID: state.id, TASK_PLAN_FILE: state.planPath },
    stdio: "ignore",
  });
  for (let i = 0; i < 100 && !existsSync(join(root, ".local/signal.pid")); i++) await delay(10);
  assert.ok(existsSync(join(root, ".local/signal.pid")));
  child.kill("SIGTERM");
  const [code] = await once(child, "close");
  assert.equal(code, 1);
  assert.equal(current(root, state.id).runs.at(-1).state, "INCOMPLETE");
  assert.equal(summaryHistory(root).records[0].interrupted, true);
  assert.throws(() => process.kill(Number(readFileSync(join(root, ".local/signal.pid"))), 0), /ESRCH/);
});

test("merge guard compares both merge parents and accepts unioned independent identities", async (t) => {
  const root = fixture(t);
  const branch = git(root, ["branch", "--show-current"]).stdout.trim();
  const seed = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  await provision(root, spec());
  git(root, ["add", "docs/validation/unified-registry.json"]); git(root, ["commit", "-qm", "first fixture"]);
  const first = readRegistry(root);
  git(root, ["checkout", "-qb", "other", seed]);
  await provision(root, spec());
  git(root, ["add", "docs/validation/unified-registry.json"]); git(root, ["commit", "-qm", "second fixture"]);
  const second = readRegistry(root);
  git(root, ["checkout", "-q", branch]);
  assert.equal(git(root, ["merge", "--no-commit", "other"], true).status, 1);
  write(root, "docs/validation/unified-registry.json", first);
  assert.throws(() => mergeGuard(root, first), /tombstone disappeared/);
  const union = { schemaVersion: 1, tasks: { ...first.tasks, ...second.tasks },
    tombstones: [...first.tombstones, ...second.tombstones] };
  write(root, "docs/validation/unified-registry.json", union);
  git(root, ["add", "docs/validation/unified-registry.json"]);
  mergeGuard(root, union, true);
});

async function multiParentFixture(t, format) {
  const root = fixture(t);
  const paths = format === "v2"
    ? ["docs/validation"]
    : ["docs/validation/unified-registry.json"];
  if (format === "v2") await migrateRegistryStorage(root);
  git(root, ["add", ...paths]);
  git(root, ["commit", "--allow-empty", "-qm", "multi-parent base"]);
  const base = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const snapshots = [];

  const branch = async (name, scope, amendHistory = false) => {
    git(root, ["checkout", "-qb", name, base]);
    const state = await provision(root, { ...spec(), scope });
    let before;
    if (amendHistory) {
      before = { registry: readRegistry(root) };
      if (format === "v2") {
        before.tree = mkdtempSync(join(tmpdir(), "unified-multi-parent-before-"));
        t.after(() => rmSync(before.tree, { recursive: true, force: true }));
        cpSync(join(root, V2_DIRECTORY), join(before.tree, V2_DIRECTORY), { recursive: true });
      }
      await amend(root, state.id, { ...spec(), scope: `${scope} with an appended event` },
        "Create a later-parent history fixture");
    }
    git(root, ["add", ...paths]);
    git(root, ["commit", "-qm", `${name} history`]);
    const snapshot = {
      name,
      id: state.id,
      oid: git(root, ["rev-parse", "HEAD"]).stdout.trim(),
      registry: readRegistry(root),
      before,
    };
    if (format === "v2") {
      snapshot.tree = mkdtempSync(join(tmpdir(), "unified-multi-parent-tree-"));
      t.after(() => rmSync(snapshot.tree, { recursive: true, force: true }));
      cpSync(join(root, V2_DIRECTORY), join(snapshot.tree, V2_DIRECTORY), { recursive: true });
    }
    snapshots.push(snapshot);
    return snapshot;
  };

  const head = await branch("multi-parent-head", "HEAD-only identity");
  const first = await branch("multi-parent-first", "First incoming identity");
  const later = await branch("multi-parent-later", "Later incoming history", true);
  git(root, ["checkout", "-q", head.name]);

  const writeUnion = () => {
    if (format === "v2") {
      for (const snapshot of snapshots) {
        cpSync(join(snapshot.tree, V2_DIRECTORY), join(root, V2_DIRECTORY),
          { recursive: true, force: true });
      }
    } else {
      const union = { schemaVersion: 1, tasks: {}, tombstones: [] };
      for (const snapshot of snapshots) {
        Object.assign(union.tasks, snapshot.registry.tasks);
        union.tombstones.push(...snapshot.registry.tombstones);
      }
      union.tombstones = [...new Set(union.tombstones)];
      write(root, "docs/validation/unified-registry.json", union);
    }
    const mergeHead = git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]).stdout.trim();
    writeFileSync(resolve(root, mergeHead), `${first.oid}\n${later.oid}\n`);
  };

  const stage = () => git(root, ["add", ...paths]);
  const assertGuard = (staged) => format === "v2"
    ? mergeGuard(root, undefined, staged)
    : mergeGuard(root, staged ? undefined : readRegistry(root), staged);
  const removeLaterIdentity = () => {
    if (format === "v2") {
      rmSync(join(root, V2_DIRECTORY, "tasks", later.id.slice(0, 2), later.id),
        { recursive: true, force: true });
      rmSync(join(root, V2_DIRECTORY, "identities", later.id.slice(0, 2),
        `${later.id}.json`), { force: true });
    } else {
      const candidate = readRegistry(root);
      delete candidate.tasks[later.id];
      candidate.tombstones = candidate.tombstones.filter((id) => id !== later.id);
      write(root, "docs/validation/unified-registry.json", candidate);
    }
  };
  const shortenLaterHistory = () => {
    if (format === "v2") {
      const task = `tasks/${later.id.slice(0, 2)}/${later.id}`;
      rmSync(join(root, V2_DIRECTORY, task), { recursive: true, force: true });
      cpSync(join(later.before.tree, V2_DIRECTORY, task),
        join(root, V2_DIRECTORY, task), { recursive: true });
    } else {
      const candidate = readRegistry(root);
      candidate.tasks[later.id] = later.before.registry.tasks[later.id];
      write(root, "docs/validation/unified-registry.json", candidate);
    }
  };

  return { root, format, head, first, later, writeUnion, stage, assertGuard,
    removeLaterIdentity, shortenLaterHistory };
}

test("every merge parent protects later-only identities and history in staged and working guards",
  { timeout: 120_000 }, async (t) => {
  for (const format of ["v1", "v2"]) {
    await t.test(`${format} merge parents`, async (t) => {
      const fixtureState = await multiParentFixture(t, format);
      const { writeUnion, stage, assertGuard, removeLaterIdentity, shortenLaterHistory, later } = fixtureState;

      for (const staged of [false, true]) {
        writeUnion();
        stage();
        const preserved = assertGuard(staged);
        assert.ok(format === "v2" ? preserved.tasks >= 3
          : Object.hasOwn(preserved.tasks, later.id),
        "a candidate preserving every parent must pass");

        writeUnion();
        removeLaterIdentity();
        stage();
        assert.throws(() => assertGuard(staged),
          new RegExp(`(?:task ID|tombstone) disappeared: ${later.id}`),
          `${format} ${staged ? "staged" : "working"} guard rejects later-parent identity loss`);

        writeUnion();
        shortenLaterHistory();
        stage();
        assert.throws(() => assertGuard(staged),
          new RegExp(`committed task history rewritten: ${later.id}|history`),
          `${format} ${staged ? "staged" : "working"} guard rejects later-parent history loss`);
      }
    });
  }
});

test("merge-parent discovery fails closed for malformed state and permits ordinary commits",
  { timeout: 60_000 }, async (t) => {
  for (const format of ["v1", "v2"]) {
    await t.test(`${format} parent-state boundary`, async (t) => {
      const root = fixture(t);
      if (format === "v2") await migrateRegistryStorage(root);
      git(root, ["add", "docs/validation"]);
      git(root, ["commit", "--allow-empty", "-qm", "ordinary commit control"]);
      for (const staged of [false, true]) {
        const ordinary = format === "v2"
          ? mergeGuard(root, undefined, staged)
          : mergeGuard(root, readRegistry(root), staged);
        assert.ok(ordinary, "missing MERGE_HEAD is normal outside a merge");
      }

      const mergeHead = git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]).stdout.trim();
      const path = resolve(root, mergeHead);
      for (const staged of [false, true]) {
        writeFileSync(path, "not-a-commit-id\n");
        const check = () => format === "v2"
          ? mergeGuard(root, undefined, staged)
          : mergeGuard(root, readRegistry(root), staged);
        assert.throws(check, /malformed Git merge-parent state/,
          `${format} ${staged ? "staged" : "working"} guard rejects malformed state`);

        rmSync(path);
        mkdirSync(path);
        assert.throws(check, /MERGE_HEAD is not a regular file/,
          `${format} ${staged ? "staged" : "working"} guard rejects unreadable state`);
        rmSync(path, { recursive: true });
      }
    });
  }
});

test("staged Git hook rejects later-parent loss and accepts the complete three-parent merge",
  { timeout: 60_000 }, async (t) => {
  const state = await multiParentFixture(t, "v1");
  const { root, writeUnion, stage, removeLaterIdentity, later } = state;
  cpSync(join(project, ".githooks"), join(root, ".githooks"), { recursive: true });
  for (const hook of ["pre-commit", "pre-merge-commit"]) chmodSync(join(root, ".githooks", hook), 0o755);
  git(root, ["config", "core.hooksPath", ".githooks"]);

  writeUnion();
  removeLaterIdentity();
  stage();
  const rejected = git(root, ["commit", "-qm", "must retain every parent"], true);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stdout + rejected.stderr,
    new RegExp(`(?:task ID|tombstone) disappeared: ${later.id}`));
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), state.head.oid,
    "the hook must reject before creating the merge commit");

  writeUnion();
  stage();
  git(root, ["commit", "-qm", "preserve all merge parents"]);
  const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).stdout.trim().split(/\s+/);
  assert.deepEqual(parents.slice(1), [state.head.oid, state.first.oid, state.later.oid]);
  assert.deepEqual(mergeGuard(root, readRegistry(root)), readRegistry(root));
});

test("existing npm-tier entry cannot bypass task guards using execute/no-plan flags or manifest overrides", async (t) => {
  const root = fixture(t), state = await provision(root, spec());
  for (const args of [["test-heavy", "--allow-no-plan"], ["--execute", "test-heavy"]]) {
    const result = spawnSync(process.execPath, ["scripts/run-tier.mjs", ...args], {
      cwd: root, encoding: "utf8", timeout: 4000,
      env: { PATH: process.env.PATH, TASK_ID: state.id, TASK_PLAN_FILE: state.planPath,
        VALIDATION_MANIFEST_PATH: "missing-manifest.json", CI_SMOKE_TEST: "1" },
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /wrong tier/);
  }
  assert.equal(existsSync(join(root, ".local/executed")), false);
});

test("missing tools block; truncated output and source changes cannot produce PASS", async (t) => {
  const missing = fixture(t, { command: ["nonexistent-unified-setup-command"] });
  const state = await provision(missing, spec());
  assert.equal((await run(missing, ctx(state))).state, "BLOCKED");
  const noisy = fixture(t, { command: [process.execPath, "-e", "process.stdout.write('x'.repeat(1100000))"] });
  const noisyState = await provision(noisy, spec());
  assert.equal((await run(noisy, ctx(noisyState))).state, "INCOMPLETE");
  const changing = fixture(t, { command: [process.execPath, "-e",
    "require('fs').writeFileSync('new-source.txt','changed during the run')"] });
  const changingState = await provision(changing, spec());
  assert.equal((await run(changing, ctx(changingState))).state, "INCOMPLETE");
  const planChange = fixture(t, { command: [process.execPath, "-e",
    "require('fs').appendFileSync(process.env.UNIFIED_TASK_PLAN_FILE,'tampered')"] });
  const planState = await provision(planChange, spec());
  assert.equal((await run(planChange, ctx(planState))).state, "BLOCKED");
});

test("installed Git hook checks the actual staged registry and blocks dropping it", async (t) => {
  const root = fixture(t);
  await provision(root, spec());
  cpSync(join(project, ".githooks"), join(root, ".githooks"), { recursive: true });
  for (const hook of ["pre-commit", "pre-merge-commit"]) chmodSync(join(root, ".githooks", hook), 0o755);
  git(root, ["config", "core.hooksPath", ".githooks"]);
  git(root, ["add", "docs/validation/unified-registry.json"]);
  const committed = git(root, ["commit", "-qm", "fixture guarded commit"]);
  // Git relays hook stdout through its stderr stream.
  assert.match(committed.stdout + committed.stderr, /preservation/);
  git(root, ["rm", "--cached", "docs/validation/unified-registry.json"]);
  const refused = git(root, ["commit", "-qm", "must not lose fixture identity"], true);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /registry absent from proposed Git index/);
});

// Explicit, read-only archival verification. Never imports or starts the archived runtime.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, relative } from "node:path";
import { compareRegistry, stable } from "../../../scripts/lib/unified-gate/store.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const directory = fileURLToPath(new URL("./", import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(directory, "manifest.json")));
const git = (...args) => execFileSync("git", args, {
  cwd: root, maxBuffer: 130_000_000, timeout: 30_000,
});
const text = (...args) => git(...args).toString("utf8").trim();
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const at = (ref, path) => git("show", `${ref}:${path}`);
const registries = ref => JSON.parse(at(ref, "docs/validation/unified-registry.json"));
const local = path => resolve(root, path);
const allowed = path => path.startsWith("docs/validation/startup-safety-preservation/")
  || path === "docs/validation/startup-safety-handoff.md"
  || path === "docs/validation/unified-registry.json"
  || path === ".agents/memory/bounded-diagnostic-reporters.md";
const names = output => output ? output.split("\n") : [];

assert.equal(manifest.kind, "INACTIVE_REFERENCE_ONLY");
assert.equal(text("rev-parse", `${manifest.sourceCommit}^{tree}`), manifest.sourceTree);
assert.equal(hash(git("diff", "--binary", manifest.baseCommit, manifest.sourceCommit)),
  manifest.originalFullPatchSha256);
for (const file of manifest.files) {
  const bytes = readFileSync(resolve(directory, file.path));
  assert.equal(bytes.length, file.bytes, file.path);
  assert.equal(hash(bytes), file.sha256, file.path);
  if (file.original && existsSync(local(file.original))) {
    assert.equal(hash(readFileSync(local(file.original))), file.sha256,
      `Archived evidence differs from available original: ${file.path}`);
  }
}

const patch = readFileSync(resolve(directory, "runtime-changes.patch"), "utf8");
assert.equal(patch, git("diff", "--binary", "--full-index",
  manifest.baseCommit, manifest.sourceCommit, "--",
  ...manifest.sourceFiles.map(file => file.path)).toString("utf8"));

// Apply text hunks only in memory: no checkout, index, process or runtime side effects.
function reconstruct(original, section) {
  const old = original ? original.split("\n") : [];
  if (original.endsWith("\n")) old.pop();
  const output = [];
  let cursor = 0;
  let noFinalNewline = original !== "" && !original.endsWith("\n");
  const lines = section.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
    if (!hunk) continue;
    const oldCount = Number(hunk[2] ?? 1);
    const newCount = Number(hunk[4] ?? 1);
    const start = Number(hunk[1]) - (oldCount ? 1 : 0);
    assert(start >= cursor, "Out-of-order hunk");
    output.push(...old.slice(cursor, start));
    cursor = start;
    assert.equal(output.length, Number(hunk[3]) - (newCount ? 1 : 0));
    let removed = 0;
    let added = 0;
    let previous = "";
    for (i++; i < lines.length && !lines[i].startsWith("@@ "); i++) {
      const line = lines[i];
      if (line === "" && i === lines.length - 1) break;
      if (line === "\\ No newline at end of file") {
        if (previous === "+" || previous === " ") noFinalNewline = true;
        continue;
      }
      const tag = line[0];
      assert([" ", "+", "-"].includes(tag), `Unexpected patch line ${i}`);
      if (tag !== "+") {
        assert.equal(old[cursor++], line.slice(1), `Old content mismatch at ${cursor}`);
        removed++;
      }
      if (tag !== "-") {
        output.push(line.slice(1));
        added++;
        noFinalNewline = false;
      }
      previous = tag;
    }
    assert.equal(removed, oldCount);
    assert.equal(added, newCount);
    i--;
  }
  const unchangedTail = old.slice(cursor);
  output.push(...unchangedTail);
  if (unchangedTail.length) noFinalNewline = !original.endsWith("\n");
  return output.join("\n") + (output.length && !noFinalNewline ? "\n" : "");
}

const sections = patch.split(/^diff --git /m).slice(1);
assert.equal(sections.length, manifest.sourceFiles.length);
for (const file of manifest.sourceFiles) {
  const section = sections.find(value => value.startsWith(`a/${file.path} b/${file.path}\n`));
  assert(section, `Missing patch section: ${file.path}`);
  const original = file.base ? at(manifest.baseCommit, file.path) : Buffer.from("");
  const source = at(manifest.sourceCommit, file.path);
  if (file.base) assert.equal(hash(original), file.base.sha256);
  assert.equal(hash(source), file.source.sha256);
  assert.equal(hash(Buffer.from(reconstruct(original.toString("utf8"), section))), hash(source),
    `Archive does not reconstruct ${file.path}`);
}

// Compare the task's contribution, not unrelated changes that only main contains.
const mainRef = text("rev-parse", "main-repl/main");
const common = text("merge-base", "HEAD", mainRef);
const unexpected = names(text("diff", "--name-only", common, "--")).filter(path => {
  if (allowed(path)) return false;
  return text("diff", "--name-only", mainRef, "--", path) !== "";
});
assert.deepEqual(unexpected, [], "Task contributes active changes to main");
for (const file of manifest.sourceFiles) {
  assert.equal(text("diff", "--name-only", mainRef, "--", file.path), "",
    `Active file differs from main: ${file.path}`);
}
for (const path of names(text("ls-files", "--others", "--exclude-standard"))) {
  assert(allowed(path), `Unexpected untracked delivery file: ${path}`);
}
const references = spawnSync("git", ["grep", "-n", "-E",
  "startup-safety-preservation|runtime-changes\\.patch", "--",
  "scripts", "server", "client", "shared", "package.json", ".replit",
  "playwright.config.ts", "vite.config.ts"], { cwd: root, encoding: "utf8", timeout: 30_000 });
assert.equal(references.status, 1, "Active source references the inactive archive");

const sourceRegistry = registries(manifest.sourceCommit);
const mainRegistry = registries(mainRef);
const deliveredRegistry = JSON.parse(readFileSync(local("docs/validation/unified-registry.json")));
compareRegistry(sourceRegistry, deliveredRegistry);
compareRegistry(mainRegistry, deliveredRegistry);
const original = sourceRegistry.tasks[manifest.taskId].history.at(-1).state;
const current = deliveredRegistry.tasks[manifest.taskId].history.at(-1).state;
assert.equal(stable(current.runs), stable(original.runs), "Historical diagnostics changed");
assert.equal(current.tier, "test-heavy");
assert.equal(current.workloadHash, manifest.originalWorkloadHash);
assert.equal(hash(readFileSync(resolve(directory, "original-plan.md"))), original.planHash);
assert.equal(original.planHash, manifest.originalPlanHash);
assert.equal(current.revision, 2);
assert(current.status === "sealed" || current.status === "closed");
if (current.status === "closed") {
  assert.equal(current.closure.completionMode, "owner_direction");
  assert.equal(current.closure.state, "INCOMPLETE");
}
for (const run of current.runs) {
  assert.equal(run.state, "FAIL");
  for (const observation of run.observations) {
    assert.equal(observation.code, 1);
    assert.equal(observation.signal, null);
    assert.equal(observation.cleanupComplete, true);
  }
}
const units = readFileSync(resolve(directory,
  "evidence/4b1dceb6-082f-46b9-8563-7cfea3248c51.jsonl"), "utf8");
assert.match(units, /pass.{0,8}332/);
assert.match(units, /fail.{0,8}1/);
assert.match(readFileSync(resolve(directory,
  "evidence/441383a3-92a5-4089-a77f-7919c2ac3047.jsonl"), "utf8"), /PROHIBITED/);
assert.deepEqual(manifest.unitDiagnostic, { passed: 332, failed: 1 });
assert.equal(manifest.positiveLifecycleAcceptanceRuns, 0);
assert.equal(manifest.runtimeActivation, "NOT_ESTABLISHED");
console.log(JSON.stringify({
  kind: "preservation-only-checks", result: "PASS",
  archive: relative(root, directory), sourceCommit: manifest.sourceCommit,
  comparedMain: mainRef, reconstructedFiles: manifest.sourceFiles.length,
  bytePreservedArtifacts: manifest.files.length,
  preservedHistories: Object.keys(deliveredRegistry.tasks).length,
  planRevision: current.revision, localStatus: current.status,
  originalUnitDiagnostic: manifest.unitDiagnostic,
  lifecycleAcceptance: "UNAVAILABLE", runtimeActivation: "NOT_ESTABLISHED",
  fullTierRun: "NOT_RUN", administrativeClosure: "NOT_A_TEST_PASS",
}, null, 2));

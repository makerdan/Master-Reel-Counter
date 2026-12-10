import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readdirSync,
  readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { platform } from "node:os";
import { runOwnedProcessGroup } from "../owned-process-group.mjs";
import { guard, baselineWarnings, classifyFailure } from "./plans.mjs";
import { invariant, digest, hash, git, gitSourceSnapshot, tierDefinition, safePath, taskState,
  append, saveRegistry, withWriter } from "./store.mjs";
import { retryOptions, retryAdapter, retryCommand, readRetryEvidence } from "./retry.mjs";
import { reportingContext, reportRun } from "./summaries.mjs";

// Hash source bytes/changes, not host identity. Exclude only gate-owned evidence
// and environment-local outputs. Ignored build/test outputs do not change it.
export function target(root, options) {
  const { head, paths: inventory } = gitSourceSnapshot(root, options);
  const registryPath = (path) => path === "docs/validation/unified-registry.json" ||
    path === "docs/validation/unified-registry.json.v1.json" ||
    path.startsWith("docs/validation/unified-registry-v2/");
  const paths = [...new Set(inventory.filter((p) => !registryPath(p)))].sort();
  const files = paths.map((path) => {
    const file = safePath(root, path);
    return { path, hash: existsSync(file) ? hash(readFileSync(file)) : "deleted" };
  });
  return { head, filesHash: digest(files) };
}
const HEX = /^[a-f0-9]{64}$/;
const MAX_FAILING_TEST_NAMES = 20;
const MAX_FAILING_TEST_NAME_LENGTH = 240;
const redactOutput = (output) => output
  .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
  .replace(/((?:api[_-]?key|access[_-]?token|password|secret)\s*["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]")
  .replace(/\b(?:sk|pk)_(?:live_|test_|proj-)?[A-Za-z0-9_-]{12,}/g, "[REDACTED]")
  .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/g, "$1[REDACTED]@");

function parseFailingTestNames(output) {
  if (!/^TAP version \d+\s*$/m.test(output)) return null;
  const stack = [];
  const subtestPaths = new Set();
  const failures = [];
  for (const line of output.split(/\r?\n/)) {
    const subtest = line.match(/^(\s*)# Subtest:\s?(.*)\s*$/);
    if (subtest) {
      const indent = subtest[1].length;
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      const name = subtest[2].trim();
      const path = [...stack.map((item) => item.name), name];
      stack.push({ indent, name });
      subtestPaths.add(JSON.stringify(path));
      continue;
    }
    const failure = line.match(/^(\s*)not ok \d+(?:\s+-\s+(.*?))?(?:\s+#\s*(?:TODO|SKIP)\b.*)?\s*$/);
    if (!failure) continue;
    const indent = failure[1].length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const name = failure[2]?.trim() || "(unnamed test)";
    failures.push({ context: stack.map((item) => item.name), name });
  }
  if (!failures.length) return null;

  // Parent subtest results repeat child failures. Keep the leaves, while retaining
  // meaningful suite names in their paths. Node also adds a synthetic test-file
  // subtest around each test file; omit that wrapper when leaf failures exist.
  const paths = failures.map(({ context, name }) => [...context, name]);
  const wrappers = new Set();
  for (let index = 0; index < failures.length; index++) {
    const path = paths[index];
    if (!subtestPaths.has(JSON.stringify(path))) continue;
    if (paths.some((candidate, other) => other !== index && candidate.length > path.length &&
      path.every((part, i) => candidate[i] === part))) wrappers.add(JSON.stringify(path));
  }
  const isFileWrapper = (name) => /^(?:file:\/\/)?(?:[A-Za-z]:)?(?:[./\\]|.*[\\/])?[^\\/]+\.(?:[cm]?[jt]sx?)$/i.test(name);
  const fileWrappers = new Set([...wrappers].filter((path) => isFileWrapper(JSON.parse(path).at(-1))));
  const names = [];
  for (let index = 0; index < failures.length; index++) {
    const path = paths[index];
    if (wrappers.has(JSON.stringify(path))) continue;
    const context = failures[index].context.filter((name, depth) =>
      !fileWrappers.has(JSON.stringify(failures[index].context.slice(0, depth + 1))));
    const fullName = [...context, failures[index].name].join(" > ");
    names.push(fullName.slice(0, MAX_FAILING_TEST_NAME_LENGTH));
  }
  const omittedCount = Math.max(0, names.length - MAX_FAILING_TEST_NAMES);
  return { names: names.slice(0, MAX_FAILING_TEST_NAMES), omittedCount };
}

function appendSupervision(root, relativePath, record) {
  const file = safePath(root, relativePath);
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    writeFileSync(fd, JSON.stringify(record) + "\n");
    fsyncSync(fd);
  } finally { closeSync(fd); }
}
function processStartTime(pid) {
  if (platform() !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    const fields = stat.slice(end + 1).trim().split(/\s+/);
    return fields[19] || null;
  } catch { return null; }
}
function currentBootId() {
  if (platform() !== "linux") return null;
  try {
    const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id : null;
  } catch { return null; }
}
function processInstanceGone(pid, startTime) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (platform() === "linux") {
    if (typeof startTime !== "string" || !/^\d+$/.test(startTime)) return null;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const end = stat.lastIndexOf(")");
      if (end < 0) return null;
      const fields = stat.slice(end + 1).trim().split(/\s+/);
      if (fields[19] !== startTime) return true;
      return fields[0] === "Z" || fields[0] === "X";
    } catch (error) {
      return error.code === "ENOENT" ? true : null;
    }
  }
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === "ESRCH" ? true : null; }
}
export function proveDead(owner) {
  if (!owner || typeof owner !== "object") return false;
  const bootId = currentBootId();
  if (typeof owner.bootId === "string" && owner.bootId && bootId &&
      owner.bootId !== bootId) return true;
  return processInstanceGone(owner.pid, owner.startTime);
}
function processOwner(pid) {
  const bootId = currentBootId();
  return { pid, startTime: processStartTime(pid), ...(bootId ? { bootId } : {}) };
}
// A step supervisor killed without warning (for example SIGKILL of the whole
// shell session) cannot append its step-cleanup row. Environment markers are
// not proof of containment: workloads may launch children with a sanitized
// environment or a new session. Every workload descendant, however, started
// after its supervisor. So on the same boot, report every live same-user
// process that started at or after the lost supervisor, excluding only this
// recovery process and its ancestor chain. Recovery requires an empty list; an
// unreadable same-user process returns null (uncertain). This over-approximates
// and fails closed when unrelated newer processes exist.
export function processesStartedSince(startTime) {
  if (platform() !== "linux" || typeof process.getuid !== "function" ||
    typeof startTime !== "string" || !/^\d+$/.test(startTime)) return null;
  const since = BigInt(startTime);
  const uid = process.getuid();
  const read = (pid) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
    return { state: fields[0], parentPid: Number(fields[1]), startTime: fields[19] };
  };
  const ancestors = new Set();
  try {
    for (let pid = process.pid; pid > 1 && !ancestors.has(pid);) {
      ancestors.add(pid);
      pid = read(pid).parentPid;
    }
  } catch { return null; }
  let entries;
  try { entries = readdirSync("/proc"); } catch { return null; }
  const newer = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (ancestors.has(pid)) continue;
    try {
      if (statSync(`/proc/${name}`).uid !== uid) continue;
      const info = read(pid);
      if (info.state === "Z" || info.state === "X") continue;
      if (!/^\d+$/.test(info.startTime ?? "")) return null;
      if (BigInt(info.startTime) >= since) newer.push(pid);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ESRCH") continue;
      return null;
    }
  }
  return newer;
}
function recoveredCleanupConfirmed(root, entry) {
  try {
    if (entry.owner !== undefined) {
      invariant(proveDead(entry.owner) === true,
        "gate run owner may still be active or its identity is uncertain");
    }
    const expectedPath = `.local/failure-gate-unified/supervision/${entry.id}.jsonl`;
    invariant(entry.supervisionPath === expectedPath, "supervision path mismatch");
    const path = safePath(root, expectedPath);
    const stat = statSync(path);
    invariant(stat.isFile() && stat.size <= 1_000_000, "supervision journal missing or oversized");
    const text = readFileSync(path, "utf8");
    invariant(!text || text.endsWith("\n"), "supervision journal is incomplete");
    const rows = text ? text.trimEnd().split("\n").map((line) => JSON.parse(line)) : [];
    const intents = rows.filter((row) => row.type === "dispatch-intent");
    invariant(new Set(intents.map((row) => row.stepName)).size === intents.length,
      "duplicate dispatch intent");
    const allowed = new Set(["dispatch-intent", "step-supervisor", "step-cleanup"]);
    invariant(rows.every((row) => row && typeof row === "object" &&
      allowed.has(row.type) && typeof row.stepName === "string"), "invalid supervision journal row");
    let method = "recorded";
    for (const intent of intents) {
      const supervisors = rows.filter((row) => row.type === "step-supervisor" &&
        row.stepName === intent.stepName);
      const cleanups = rows.filter((row) => row.type === "step-cleanup" &&
        row.stepName === intent.stepName);
      invariant(supervisors.length === 1 && cleanups.length <= 1, "step cleanup is unverified");
      invariant(Number.isInteger(supervisors[0].pid) &&
        typeof supervisors[0].startTime === "string", "supervisor identity unavailable");
      invariant(proveDead(supervisors[0]) === true,
        "step supervisor may still be active or its identity is uncertain");
      if (cleanups.length === 1) {
        invariant(cleanups[0].cleanupComplete === true, "step cleanup is unverified");
        continue;
      }
      // Supervisor lost before it could record cleanup: only the final dispatched
      // step may lack the row, and no possible descendant may still be alive.
      invariant(intent === intents.at(-1), "step cleanup is unverified");
      const bootId = currentBootId();
      const supervisorBootId = supervisors[0].bootId;
      const ownerBootId = entry.owner?.bootId;
      if (typeof ownerBootId === "string" && typeof supervisorBootId === "string") {
        invariant(ownerBootId === supervisorBootId,
          "prior-boot run owner and step supervisor do not match");
      }
      const bootChanged = typeof supervisorBootId === "string" &&
        bootId !== null && supervisorBootId !== bootId;
      if (bootChanged) {
        invariant(typeof ownerBootId === "string" && ownerBootId === supervisorBootId,
          "prior-boot run owner and step supervisor do not match");
      }
      if (!bootChanged) {
        const newer = processesStartedSince(supervisors[0].startTime);
        invariant(Array.isArray(newer) && newer.length === 0, "abandoned workload may still be active");
      }
      method = bootChanged ? "prior-boot-owner-and-supervisor" : "no-newer-process";
    }
    invariant(rows.every((row) => intents.some((intent) => intent.stepName === row.stepName)),
      "supervision journal contains an unclaimed record");
    return method;
  } catch {
    return false;
  }
}
function evidenceObservations(root, entry) {
  try {
    invariant(entry.evidencePath === `.local/failure-gate-unified/runs/${entry.id}.jsonl`,
      "evidence path mismatch");
    const path = safePath(root, entry.evidencePath);
    const stat = statSync(path);
    invariant(stat.isFile() && stat.size > 0 && stat.size <= 4_000_000,
      "evidence file missing, empty or oversized");
    const text = readFileSync(path, "utf8");
    invariant(text.endsWith("\n"), "evidence file is incomplete");
    const records = text.trimEnd().split("\n").map((line) => JSON.parse(line));
    invariant(records.every((record) => record && typeof record === "object" && !Array.isArray(record)),
      "evidence record malformed");
    return records;
  } catch {
    return null;
  }
}
function trustworthyPass(root, runs, entry, step, observation, seen = new Set()) {
  if (!observation || observation.name !== step.name || observation.kind !== step.kind ||
    JSON.stringify(observation.command) !== JSON.stringify(step.command) ||
    observation.result !== "PASS" || observation.code !== 0 ||
    observation.cleanupComplete !== true || observation.timedOut !== false ||
    observation.interrupted !== false || observation.truncated !== false ||
    observation.error !== undefined || observation.dispatched === false ||
    !Number.isSafeInteger(observation.durationMs) || observation.durationMs < 0 ||
    !Number.isSafeInteger(observation.outputBytes) || observation.outputBytes < 0 ||
    !HEX.test(observation.outputHash ?? "") || observation.purpose !== "bound-tier" ||
    seen.has(entry.id)) return false;
  const records = evidenceObservations(root, entry);
  if (!records || records.filter((record) => digest(record) === digest(observation)).length !== 1) return false;
  if (observation.reusedFromRunId === undefined) return true;
  if (!entry.resume || entry.resume.sourceRunId !== observation.reusedFromRunId ||
    entry.resume.sourceRunId === entry.id ||
    !entry.resume.reusedSteps?.some((item) => item.name === step.name &&
      item.sourceRunId === observation.reusedFromRunId)) return false;
  const origin = runs.find((run) => run.id === observation.reusedFromRunId);
  if (!origin || origin.state !== "INCOMPLETE" ||
    (!origin.cleanupConfirmed && origin.recovery?.cleanupConfirmed !== true) ||
    origin.taskId !== entry.taskId || origin.revision !== entry.revision ||
    origin.planHash !== entry.planHash || origin.pin !== entry.pin ||
    origin.tier !== entry.tier || origin.workloadHash !== entry.workloadHash ||
    digest(origin.target) !== digest(origin.targetAfter) ||
    digest(origin.targetAfter) !== digest(entry.target) ||
    origin.reportingContext?.dirty !== false || entry.reportingContext?.dirty !== false ||
    digest(origin.reportingContext?.runtime) !== digest(entry.reportingContext?.runtime)) return false;
  const original = origin.observations?.find((item) => item.name === step.name);
  if (!original) return false;
  const withoutReuseOrigin = (item) => Object.fromEntries(Object.entries(item)
    .filter(([key]) => key !== "reusedFromRunId"));
  if (digest(withoutReuseOrigin(observation)) !== digest(withoutReuseOrigin(original))) return false;
  const nextSeen = new Set(seen);
  nextSeen.add(entry.id);
  return trustworthyPass(root, runs, origin, step, original, nextSeen);
}
function resumeCheckpoints(root, state, source, definition, currentTarget, currentReport) {
  const reject = (reason) => ({ checkpoints: new Map(), reason });
  if (source.taskId !== state.id) return reject("task identity differs");
  if (source.purpose !== "bound-tier") return reject("source run is not a full bound-tier workload");
  if (source.tier !== state.tier || source.workloadHash !== state.workloadHash)
    return reject("assigned tier or workload definition differs");
  if (source.revision !== state.revision || source.planHash !== state.planHash)
    return reject("sealed plan revision or hash differs");
  if (source.pin !== state.pin) return reject("gate contract differs");
  if (!source.cleanupConfirmed && source.recovery?.cleanupConfirmed !== true)
    return reject("supervised workload cleanup is not confirmed");
  if (!source.targetAfter || digest(source.target) !== digest(source.targetAfter) ||
    digest(source.targetAfter) !== digest(currentTarget))
    return reject("source target differs or changed during the prior run");
  if (!source.reportingContext || !currentReport ||
    digest(source.reportingContext.runtime) !== digest(currentReport.runtime))
    return reject("runtime/environment applicability is unavailable or differs");
  if (source.reportingContext.dirty !== false || currentReport.dirty !== false)
    return reject("source applicability includes untracked or otherwise dirty files");
  if (digest(source.reportingContext.steps) !== digest(currentReport.steps) ||
    source.reportingContext.omittedSteps !== currentReport.omittedSteps)
    return reject("registered ordered workload steps differ");
  const checkpoints = new Map();
  for (const step of definition.steps) {
    const observations = source.observations?.filter((item) => item.name === step.name) ?? [];
    if (observations.length !== 1) continue;
    const observation = observations[0];
    if (trustworthyPass(root, state.runs, source, step, observation))
      checkpoints.set(step.name, { observation, sourceRunId: source.id });
  }
  return { checkpoints, reason: checkpoints.size
    ? "applicability matches; only complete successful steps with matching evidence are reusable"
    : "no complete trustworthy successful step evidence is eligible" };
}
async function boundedStep(root, step, timeoutMs, outerSignal, logPath, context, supervisionPath) {
  const started = Date.now();
  const controller = new AbortController();
  let timeout = false;
  const timer = setTimeout(() => { timeout = true; controller.abort(); }, timeoutMs);
  const abort = () => controller.abort();
  outerSignal.addEventListener("abort", abort, { once: true });
  const output = [];
  let bytes = 0, truncated = false;
  const capture = (buffer) => {
    bytes += buffer.length;
    if (bytes <= 1_000_000) output.push(buffer);
    else truncated = true;
  };
  let result;
  let supervisionError;
  try {
    if (outerSignal.aborted) controller.abort();
    appendSupervision(root, supervisionPath, { type: "dispatch-intent", stepName: step.name });
    // The detached step supervisor keeps its own deadline/cleanup monitor even
    // if the top-level runner is killed. It cannot admit tasks or publish PASS.
    const owned = await runOwnedProcessGroup(process.execPath,
      [resolve(root, "scripts/unified-step.mjs"), String(timeoutMs), JSON.stringify(step.command)], {
      cwd: root, env: { ...process.env, TASK_PLAN_FILE: "", TASK_ID: "",
        UNIFIED_TASK_ID: context.id, UNIFIED_TASK_PLAN_FILE: context.planPath,
        UNIFIED_PLAN_REVISION: String(context.revision),
        UNIFIED_STEP_CLEANUP_PATH: supervisionPath, UNIFIED_STEP_NAME: step.name },
      signal: controller.signal, terminationGraceMs: 250, terminationWaitMs: 1500,
      onOutput: capture,
      onSpawn: (child) => {
        try {
          appendSupervision(root, supervisionPath, { type: "step-supervisor",
            stepName: step.name, ...processOwner(child.pid) });
        } catch (error) {
          supervisionError = error;
          controller.abort();
        }
      },
    });
    if (owned.status === 124) timeout = true;
    result = { code: owned.status, signal: owned.childSignal,
      cleanupComplete: owned.groupGone && !supervisionError };
  } catch (error) {
    result = { code: null, error: error.message, cleanupComplete: false };
  } finally {
    clearTimeout(timer);
    outerSignal.removeEventListener("abort", abort);
  }
  // Keep bounded, pattern-redacted diagnostics, never read secret env values.
  const captured = Buffer.concat(output);
  const redactedOutput = redactOutput(captured.toString("utf8"));
  const excerpt = redactedOutput.slice(-8000);
  const resultState = result.error || !result.cleanupComplete || timeout || outerSignal.aborted || truncated ? "INCOMPLETE"
    : result.code === 125 ? "BLOCKED"
    : result.code === 0 ? "PASS" : "FAIL";
  const failingTests = resultState === "FAIL" && step.kind === "test"
    ? parseFailingTestNames(redactedOutput) : null;
  const observation = { name: step.name, kind: step.kind, command: step.command,
    purpose: context.purpose ?? "bound-tier", ...(step.selector ? { selector: step.selector } : {}),
    ...result, durationMs: Date.now() - started, timedOut: timeout,
    interrupted: outerSignal.aborted, truncated, outputBytes: bytes, outputHash: hash(captured), outputExcerpt: excerpt,
    result: resultState, ...(failingTests ? { failingTests } : {}) };
  appendFileSync(logPath, JSON.stringify(observation) + "\n");
  return observation;
}
export async function run(root, context, options = {}) {
  const selector = retryOptions(options);
  const { stepName, recoverOnly = false, resumeRunId } = options;
  return withWriter(root, async (registry) => {
    let state = guard(root, context, registry, { allowUnresolvedRun: true }); // Before any workload.
    if (state.runs.at(-1)?.state === "RUNNING") {
      invariant(recoverOnly, "previous run unresolved; use --recover after its bounded deadline");
      invariant(Date.now() > Date.parse(state.runs.at(-1).cleanupDeadline),
        "previous supervised workload may still be stopping; bounded deadline has not elapsed");
      const cleanupMethod = recoveredCleanupConfirmed(root, state.runs.at(-1));
      invariant(cleanupMethod,
        "previous supervised workload cleanup is uncertain; run remains unresolved");
      // Exclusive writer lock + elapsed independent step-supervisor deadline.
      // No workspace receipt or copied PID is used as task authority.
      const runs = structuredClone(state.runs);
      runs.at(-1).state = "INCOMPLETE";
      runs.at(-1).reason = "previous runner stopped without a trustworthy terminal result";
      runs.at(-1).finishedAt = new Date().toISOString();
      runs.at(-1).cleanupConfirmed = true;
      runs.at(-1).recovery = { cleanupConfirmed: true,
        method: cleanupMethod === "recorded"
          ? "step cleanup records verified and all recorded supervisors confirmed stopped after their bounded deadline"
          : cleanupMethod === "prior-boot-owner-and-supervisor"
            ? "final step supervisor lost before recording cleanup; matching run owner and supervisor are from a prior boot"
            : "final step supervisor lost before recording cleanup; confirmed stopped and no live same-user process started after it",
        ...(cleanupMethod !== "recorded" ? { cleanupRecordMissing: true } : {}),
        confirmedAt: runs.at(-1).finishedAt };
      append(registry, { ...state, runs }, "run"); saveRegistry(root, registry);
      reportRun(root, runs.at(-1), { recovered: true });
      return runs.at(-1);
    }
    invariant(!recoverOnly, "no unresolved run to recover");
    const source = resumeRunId
      ? state.runs.at(-1)?.id === resumeRunId ? state.runs.at(-1) : undefined
      : undefined;
    if (resumeRunId) {
      invariant(source, "resume source must be the latest recorded run");
      invariant(source.state === "INCOMPLETE", "only an incomplete run can be resumed; completed PASS runs cannot be reopened");
      invariant(source.purpose === "bound-tier", "diagnostic or filtered runs cannot be resumed as full-tier validation");
      invariant(source.cleanupConfirmed === true || source.recovery?.cleanupConfirmed === true,
        "resume blocked: prior supervised workload cleanup is not confirmed");
    }
    const definition = tierDefinition(root, state.tier);
    const steps = stepName ? definition.steps.filter((s) => s.name === stepName && s.kind === "test") : definition.steps;
    invariant(steps.length > 0, "diagnostic step is not a registered test in the bound tier");
    const adapter = selector ? retryAdapter(root, steps[0], selector) : undefined;
    const runId = randomUUID(); // Run identity, not a task ID.
    const evidencePath = `.local/failure-gate-unified/runs/${runId}.jsonl`;
    const path = safePath(root, evidencePath); mkdirSync(dirname(path), { recursive: true });
    const supervisionPath = `.local/failure-gate-unified/supervision/${runId}.jsonl`;
    const supervisionFile = safePath(root, supervisionPath);
    mkdirSync(dirname(supervisionFile), { recursive: true });
    const supervisionFd = openSync(supervisionFile,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { fsyncSync(supervisionFd); } finally { closeSync(supervisionFd); }
    const gitSnapshotRetries = [];
    const snapshot = (phase) => target(root, {
      onGitRetry: (failure) => gitSnapshotRetries.push({ phase, ...failure }),
    });
    const before = snapshot("before");
    let currentReporting;
    try { currentReporting = reportingContext(root, definition); } catch { /* resume decision records unavailable applicability */ }
    const resume = source ? resumeCheckpoints(root, state, source, definition, before, currentReporting) : undefined;
    const checkpoints = resume?.checkpoints ?? new Map();
    const entry = { id: runId, taskId: state.id, purpose: stepName ? "diagnostic" : "bound-tier",
      nativeAuthorizationObservation: "NOT_OBSERVED",
      state: "RUNNING", revision: state.revision, pin: state.pin, tier: state.tier,
      planHash: state.planHash, workloadHash: state.workloadHash, target: before,
      owner: processOwner(process.pid),
      startedAt: new Date().toISOString(),
      cleanupDeadline: new Date(Date.now() + definition.timeoutMs + 3000).toISOString(),
      evidencePath, supervisionPath, observations: [] };
    if (source) entry.resume = { sourceRunId: source.id,
      plannedReusedSteps: [...checkpoints.keys()].map((name) => ({ name,
        sourceRunId: checkpoints.get(name).sourceRunId,
        reason: "complete successful observation, matching run applicability, and intact evidence log" })),
      plannedRerunSteps: steps.filter((step) => !checkpoints.has(step.name)).map((step) => step.name),
      reusedSteps: [], rerunSteps: [],
      decisionReason: resume.reason };
    try { entry.reportingContext = reportingContext(root, { ...definition, steps }); }
    catch { console.warn("[validation reporting warning] Runtime applicability unavailable; summary reporting may be unavailable. Validation is unchanged."); }
    if (stepName) console.log("[DIAGNOSTIC ONLY] Retry evidence cannot satisfy required full-tier validation or establish pre-existing provenance.");
    if (adapter) {
      entry.selector = selector;
      entry.runner = adapter.runner;
      entry.registeredCommand = adapter.registeredCommand;
      entry.executionEvidencePath = `.local/failure-gate-unified/runs/${runId}.tests.json`;
    }
    append(registry, { ...state, runs: [...state.runs, entry] }, "run"); saveRegistry(root, registry);
    const controller = new AbortController();
    const onSignal = () => controller.abort();
    process.once("SIGTERM", onSignal); process.once("SIGINT", onSignal);
    const start = Date.now();
    let final;
    try {
      for (const warning of baselineWarnings(root)) console.warn("[baseline warning]", JSON.stringify(warning));
      for (const step of steps) {
        const checkpoint = checkpoints.get(step.name);
        if (checkpoint) {
          const reused = { ...structuredClone(checkpoint.observation), reusedFromRunId: checkpoint.sourceRunId };
          appendFileSync(path, JSON.stringify(reused) + "\n");
          entry.observations.push(reused);
          entry.resume.reusedSteps.push({ name: step.name, sourceRunId: checkpoint.sourceRunId,
            reason: "complete successful observation, matching run applicability, and intact evidence log" });
          continue;
        }
        if (adapter?.unsupported) {
          const observation = { name: step.name, kind: step.kind, command: step.command,
            purpose: "diagnostic", selector, runner: adapter.runner, result: "BLOCKED", diagnosticOutcome: "UNSUPPORTED",
            dispatched: false, reason: adapter.unsupported };
          entry.observations.push(observation);
          appendFileSync(path, JSON.stringify(observation) + "\n");
          entry.diagnostic = { outcome: "UNSUPPORTED", reason: adapter.unsupported };
          break;
        }
        const left = definition.timeoutMs - (Date.now() - start);
        if (left <= 0 || controller.signal.aborted) break;
        const selectedStep = adapter ? { ...step, selector, command: retryCommand(root, adapter,
          safePath(root, entry.executionEvidencePath)) } : step;
        if (adapter) entry.actualCommand = JSON.parse(selectedStep.command.at(-1)).command;
        const result = await boundedStep(root, selectedStep, left, controller.signal, path,
          { ...state, purpose: entry.purpose }, supervisionPath);
        if (adapter) {
          entry.diagnostic = readRetryEvidence(root, entry.executionEvidencePath, adapter);
          // Runner evidence is necessary, not sufficient: timeout, nonzero exit,
          // cleanup failure, truncation and cancellation retain their meanings.
          if (result.result === "INCOMPLETE") entry.diagnostic.outcome = "INTERRUPTED";
          else if (result.result !== "PASS" && entry.diagnostic.outcome === "SUCCEEDED")
            entry.diagnostic.outcome = "FAILED";
          else if (result.result === "PASS" && entry.diagnostic.outcome !== "SUCCEEDED") result.result = "INCOMPLETE";
          result.diagnostic = entry.diagnostic;
          appendFileSync(path, JSON.stringify({ purpose: "diagnostic", selector,
            runner: adapter.runner, execution: entry.diagnostic }) + "\n");
        }
        entry.observations.push(result);
        if (result.result !== "PASS") break;
      }
      const names = new Set(entry.observations.map((r) => r.name));
      entry.notReached = steps.filter((s) => !names.has(s.name)).map((s) => s.name);
      const after = snapshot("after");
      guard(root, context, registry, { allowUnresolvedRun: true });
      const changed = before.filesHash !== after.filesHash || before.head !== after.head;
      const incomplete = changed || controller.signal.aborted || entry.notReached.length > 0 ||
        entry.observations.some((r) => r.result === "INCOMPLETE");
      // A raw failure is not silently baseline-waived. Aggregate test output
      // does not establish exact suite/test/signature identity.
      const failed = entry.observations.some((r) => r.result === "FAIL");
      const blocked = entry.observations.some((r) => r.result === "BLOCKED");
      final = changed || entry.observations.some((r) => r.result === "INCOMPLETE") || controller.signal.aborted
        ? "INCOMPLETE" : blocked ? "BLOCKED" : failed ? "FAIL" : incomplete || stepName ? "INCOMPLETE" : "PASS";
      entry.targetAfter = after;
      entry.cleanupConfirmed = entry.observations.every((observation) =>
        observation.cleanupComplete === true || observation.dispatched === false);
      entry.reason = changed ? "tested source changed during execution"
        : stepName ? "filtered diagnostic cannot satisfy full-tier completion; a passing retry establishes intermittency only, not pre-existing provenance"
        : undefined;
      if (changed && adapter) entry.diagnostic = { ...entry.diagnostic, outcome: "INCOMPLETE" };
      if (entry.reason === undefined) delete entry.reason;
    } catch (error) {
      final = "BLOCKED"; entry.reason = error.message;
    } finally {
      if (gitSnapshotRetries.length > 0) entry.gitSnapshotRetries = gitSnapshotRetries;
      process.removeListener("SIGTERM", onSignal); process.removeListener("SIGINT", onSignal);
    }
    if (entry.resume) {
      entry.resume.rerunSteps = entry.observations
        .filter((observation) => observation.reusedFromRunId === undefined &&
          observation.result !== undefined)
        .map((observation) => observation.name);
      entry.resume.fullTierCompletionState = final;
    }
    entry.state = final; entry.finishedAt = new Date().toISOString();
    entry.interrupted = controller.signal.aborted;
    append(registry, { ...state, runs: [...state.runs, entry] }, "run"); saveRegistry(root, registry);
    reportRun(root, entry);
    return entry;
  }, { taskId: context.id, timeout: 500 });
}
export async function classificationLog(root, context, observation, evidence) {
  return withWriter(root, (registry) => {
    const state = guard(root, context, registry);
    const result = classifyFailure(root, state, observation, evidence);
    const entry = { id: randomUUID(), purpose: "classification", state: "RUNNING",
      revision: state.revision, pin: state.pin, tier: state.tier, planHash: state.planHash,
      workloadHash: state.workloadHash, observation };
    append(registry, { ...state, runs: [...state.runs, entry] }, "run"); saveRegistry(root, registry);
    const finished = { ...entry, state: "INCOMPLETE", classification: result,
      reason: "classification is not required-tier validation or proof of PASS" };
    append(registry, { ...state, runs: [...state.runs, finished] }, "run"); saveRegistry(root, registry);
    if (result.log) console.log(result.log);
    return finished;
  }, { taskId: context.id });
}

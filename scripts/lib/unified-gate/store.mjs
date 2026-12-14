import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, openSync, writeFileSync,
  fsyncSync, closeSync, renameSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, relative } from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { verifyContract } from "./contract.mjs";
import { contract as regressionContract } from "./regression.mjs";
import {
  appendV2, findClaim, hasIdentity, isV2, mergeV2Guard, migrateV1, readV2Registry,
  saveV2Registry, importLegacyTasks,
} from "./registry-v2.mjs";
import { mergeParentCommits } from "./merge-parents.mjs";

export const REGISTRY = "docs/validation/unified-registry.json";
export const PIN = "docs/validation/unified-pin.json";
export const SOURCE = ".agents/skills/failure-gate-unified/SKILL.md";
export const MANIFEST = "docs/validation/manifest.json";
export const TIERS = ["test-fast", "test-standard", "test-standard-plus", "test-heavy"];
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const emptyRegistry = () => ({ schemaVersion: 1, tasks: {}, tombstones: [] });
export const stable = (v) => JSON.stringify(v && typeof v === "object"
  ? Array.isArray(v) ? v.map((x) => JSON.parse(stable(x)))
    : Object.fromEntries(Object.keys(v).sort().map((k) => [k, JSON.parse(stable(v[k]))]))
  : v);
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const digest = (value) => hash(stable(value));
export const readJson = (root, path) => JSON.parse(readFileSync(safePath(root, path), "utf8"));
export function invariant(ok, message) { if (!ok) throw new Error(message); }

// Path confinement is input safety, not a workspace/machine identity receipt.
export function safePath(root, path) {
  const abs = resolve(root, path);
  invariant(abs !== resolve(root) && !relative(resolve(root), abs).startsWith(".."),
    "path must stay inside the project");
  let current = abs;
  while (current !== resolve(root)) {
    if (existsSync(current)) invariant(!lstatSync(current).isSymbolicLink(), "symlink path rejected");
    current = dirname(current);
  }
  return abs;
}
export function atomicWrite(root, path, bytes) {
  const target = safePath(root, path);
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, target);
  const directory = openSync(dirname(target), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

export function pins(root, sealedPin, verificationCache) {
  const pin = readJson(root, PIN);
  invariant([1, 2].includes(pin.schemaVersion) && pin.source === SOURCE &&
    /^[a-f0-9]{64}$/.test(pin.current), "invalid skill pin");
  const verifiedContracts = verificationCache?.contracts;
  const verify = (directory, expected) => {
    const key = `${resolve(root)}\0${directory}\0${expected}`;
    if (verifiedContracts?.has(key)) return verifiedContracts.get(key);
    const result = verifyContract(root, directory, expected, safePath);
    verifiedContracts?.set(key, result);
    return result;
  };
  if (pin.schemaVersion === 2) {
    verify(dirname(SOURCE), pin.current);
  } else {
    invariant(hash(readFileSync(safePath(root, SOURCE))) === pin.current,
      "canonical skill does not match current pin; stop for owner-directed gate repair");
  }
  for (const required of new Set([pin.current, sealedPin].filter(Boolean))) {
    const revision = pin.revisions?.[required];
    if (revision?.kind === "normative-package") {
      verify(revision.directory, required);
    } else {
      invariant(typeof revision === "string", "sealed skill revision unavailable");
      invariant(hash(readFileSync(safePath(root, revision))) === required,
        "historical sealed skill revision hash mismatch");
    }
  }
  return pin;
}
export function admissionReady(root) {
  // Host installation acceptance is a reporting boundary, not task admission.
  // Keep contract integrity mandatory; callers still enforce provisioning,
  // seals, tier binding, authorization declarations and bounded execution.
  const pin = pins(root);
  environmentAvailability(root);
  return pin;
}

// Read-only operational probe of THIS checkout/process, not a host identity,
// readiness waiver, native authorization service or workspace-restart receipt.
export function environmentAvailability(root) {
  const policy = pins(root);
  if (policy.regressionGuard) {
    invariant(regressionContract(root, safePath) === policy.regressionGuard,
      "adopted Regression Guard policy mismatch or unavailable");
  }
  const files = [
    "scripts/unified-gate.mjs", "scripts/unified-step.mjs", "scripts/run-tier.mjs",
    "scripts/lib/baseline.mjs", "scripts/lib/tiers.mjs", "scripts/lib/owned-process-group.mjs",
    ...["store", "contract", "plans", "execution", "regression", "retry",
      "retry-dispatch", "retry-node-reporter", "retry-browser-reporter", "summaries",
      "registry-v2"]
      .map((name) => `scripts/lib/unified-gate/${name}.mjs`),
  ].map((path) => {
    const file = safePath(root, path);
    invariant(existsSync(file) && lstatSync(file).isFile(),
      `required gate runtime file unavailable: ${path}`);
    return { path, sha256: hash(readFileSync(file)) };
  });
  // Exercise the native dependency output, not just require.resolve(). No local
  // lock/ledger is opened; in-memory connection is always closed.
  const db = new Database(":memory:");
  try {
    invariant(db.prepare("SELECT 1 AS available").get().available === 1,
      "gate SQLite dependency probe failed");
  } finally { db.close(); }
  const gitProbe = git(root, ["--version"]);
  return {
    status: "CHECKS_AVAILABLE",
    scope: "this checkout and current process only; not task admission or lifecycle acceptance",
    selectedContract: policy.current,
    adoptedRegressionGuard: policy.regressionGuard ?? null,
    runnerFiles: files,
    dependencies: { node: process.version, sqlite: "in-memory query succeeded",
      git: gitProbe.stdout.trim() },
    workspaceRestart: "NOT_OBSERVED", taskWorker: "NOT_OBSERVED", restore: "NOT_OBSERVED",
  };
}
export function tierDefinition(root, tier) {
  invariant(TIERS.includes(tier), "unregistered tier");
  const definition = readJson(root, MANIFEST).tiers?.[tier];
  invariant(definition && Number.isInteger(definition.timeoutMs) && definition.timeoutMs > 0 &&
    definition.steps?.length > 0, "tier has no bounded meaningful workload");
  const names = new Set();
  for (const step of definition.steps) {
    invariant(typeof step.name === "string" && !names.has(step.name) &&
      ["test", "typecheck", "lint", "audit", "smoke", "harness"].includes(step.kind) &&
      Array.isArray(step.command) && step.command.length &&
      step.command.every((s) => typeof s === "string" && s.length > 0), "invalid tier step");
    names.add(step.name);
  }
  return definition;
}
export function taskState(record) { return record.history.at(-1).state; }
const without = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
function sameField(left, right, key) {
  const leftReference = left._wire?.objectRefs?.[key];
  const rightReference = right._wire?.objectRefs?.[key];
  if (key === "runs" && Array.isArray(left._runFingerprints) &&
    Array.isArray(right._runFingerprints)) {
    return left._runFingerprints.length === right._runFingerprints.length &&
      left._runFingerprints.every((fingerprint, index) =>
        fingerprint === right._runFingerprints[index]);
  }
  if (key === "runs" && Array.isArray(leftReference) && Array.isArray(rightReference)) {
    return leftReference.length === rightReference.length &&
      leftReference.every((reference, index) => reference === rightReference[index]);
  }
  if (typeof leftReference === "string" && typeof rightReference === "string") {
    return leftReference === rightReference;
  }
  return stable(left.state[key]) === stable(right.state[key]);
}
function sameRunPrefix(left, right, length) {
  if (Array.isArray(left._runFingerprints) && Array.isArray(right._runFingerprints)) {
    return left._runFingerprints.length >= length && right._runFingerprints.length >= length &&
      left._runFingerprints.slice(0, length).every((fingerprint, index) =>
        fingerprint === right._runFingerprints[index]);
  }
  const leftReferences = left._wire?.objectRefs?.runs;
  const rightReferences = right._wire?.objectRefs?.runs;
  if (Array.isArray(leftReferences) && Array.isArray(rightReferences)) {
    return leftReferences.length >= length && rightReferences.length >= length &&
      leftReferences.slice(0, length).every((reference, index) =>
        reference === rightReferences[index]);
  }
  return stable(left.state.runs.slice(0, length)) === stable(right.state.runs.slice(0, length));
}
function sameStateExcept(left, right, ignored = []) {
  const referenceFields = ["spec", "plan", "runs"];
  if (stable(without(left.state, [...referenceFields, ...ignored])) !==
    stable(without(right.state, [...referenceFields, ...ignored]))) return false;
  return referenceFields.filter((key) => !ignored.includes(key))
    .every((key) => sameField(left, right, key));
}

export function validateRegistry(registry) {
  invariant(registry?.schemaVersion === 1 && registry.tasks &&
    typeof registry.tasks === "object" && !Array.isArray(registry.tasks) &&
    Array.isArray(registry.tombstones), "invalid task registry");
  const stones = new Set(registry.tombstones);
  invariant(stones.size === registry.tombstones.length &&
    [...stones].every((id) => UUID.test(id)), "invalid/duplicate permanent tombstone");
  for (const [id, record] of Object.entries(registry.tasks)) {
    invariant(UUID.test(id) && stones.has(id) && record.history?.length, "missing task identity/tombstone");
    let prev;
    for (const event of record.history) {
      const state = event.state;
      invariant(event.digest === (event._wire
        ? digest(without(event._wire, ["digest"]))
        : digest(without(event, ["digest"]))) &&
        event.previous === (prev?.digest ?? null), "changed event chain");
      invariant(state.id === id && TIERS.includes(state.tier) &&
        /^[a-f0-9]{64}$/.test(state.pin), "invalid task binding");
      if (!prev) {
        invariant(event.op === "provision" && state.status === "reserved" &&
          state.revision === 0 && state.runs.length === 0, "task must start with a reservation");
      } else {
        const prior = prev.state;
        invariant(event.op !== "provision" && ["amend", "cancel", "run"].includes(event.op),
          "record may change only through amend, cancel or run");
        invariant(!["cancelled", "closed"].includes(prior.status), "terminal task cannot be reopened");
        invariant(state.id === prior.id && state.createdAt === prior.createdAt, "immutable task identity changed");
        if (event.op === "amend") {
          invariant(state.status === "sealed" && state.revision === prior.revision + 1 &&
            sameField(prev, event, "runs"), "invalid amendment");
          invariant(prior.runs.at(-1)?.state !== "RUNNING", "cannot amend a running task");
        } else if (event.op === "cancel") {
          invariant(["cancelled", "closed"].includes(state.status) &&
            sameStateExcept(prev, event, ["status", "closure"]),
            "cancellation cannot rewrite bindings or evidence");
          invariant(prior.runs.at(-1)?.state !== "RUNNING", "recover a stopped run before closure");
          invariant(state.closure?.reason?.trim(), "closure reason required");
          if (state.status === "closed") invariant(state.closure.completionMode === "owner_direction" &&
            state.closure.direction?.trim() && state.closure.reference?.trim() &&
            state.closure.state === "INCOMPLETE", "administrative closure is not PASS");
        } else {
          invariant(prior.status === "sealed" && state.status === "sealed" &&
            sameStateExcept(prev, event, ["runs"]),
            "run cannot rewrite plan or binding");
          const a = prior.runs, b = state.runs;
          invariant(b.length === a.length || b.length === a.length + 1, "run evidence dropped");
          invariant(sameRunPrefix(prev, event, Math.max(0, a.length - 1)),
            "earlier runs rewritten");
          if (b.length > a.length) {
            invariant(sameRunPrefix(prev, event, a.length) &&
              a.at(-1)?.state !== "RUNNING" && b.at(-1).state === "RUNNING", "invalid run start");
          } else {
            invariant(a.at(-1)?.state === "RUNNING" &&
              ["PASS", "FAIL", "BLOCKED", "INCOMPLETE"].includes(b.at(-1)?.state) &&
              a.at(-1).id === b.at(-1).id, "invalid run finish");
          }
        }
      }
      prev = event;
    }
    const state = taskState(record);
    invariant(["reserved", "sealed", "cancelled", "closed"].includes(state.status), "invalid lifecycle");
  }
  return registry;
}
export function readRegistry(root, { taskId, taskScoped = taskId !== undefined } = {}) {
  if (isV2(root)) return readV2Registry(root, taskId, taskScoped);
  const registry = validateRegistry(readJson(root, REGISTRY));
  if (taskId) {
    const record = registry.tasks[taskId];
    return { schemaVersion: 1, tasks: record ? { [taskId]: record } : {},
      tombstones: registry.tombstones.includes(taskId) ? [taskId] : [] };
  }
  return registry;
}
export function append(registry, state, op) {
  if (registry?._storage?.kind === "v2") return appendV2(registry, state, op);
  const history = registry.tasks[state.id]?.history ?? [];
  const event = { op, at: new Date().toISOString(), previous: history.at(-1)?.digest ?? null,
    state: structuredClone(state) };
  event.digest = digest(event);
  registry.tasks[state.id] = { history: [...history, event] };
  if (!registry.tombstones.includes(state.id)) registry.tombstones.push(state.id);
  validateRegistry(registry);
}
export function hasTombstone(root, registry, id) {
  return registry?._storage?.kind === "v2"
    ? hasIdentity(root, id)
    : registry.tombstones.includes(id);
}
export function compareRegistry(base, candidate) {
  validateRegistry(base); validateRegistry(candidate);
  for (const id of base.tombstones) invariant(candidate.tombstones.includes(id), `tombstone disappeared: ${id}`);
  for (const [id, record] of Object.entries(base.tasks)) {
    invariant(candidate.tasks[id], `task ID disappeared: ${id}`);
    invariant(stable(candidate.tasks[id].history.slice(0, record.history.length)) === stable(record.history),
      `committed task history rewritten: ${id}`);
  }
}
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_BUFFER = 32_000_000;
function gitFailure(args, result) {
  // Keep process outcomes, not raw stderr (which can contain private paths or URLs).
  return `git prerequisite failed: ${args[0]} (status=${result.status ?? "none"}, ` +
    `signal=${result.signal ?? "none"}, error=${result.error?.code ?? "none"})`;
}
export function git(root, args, allowedFailure = false, maxBuffer = GIT_MAX_BUFFER) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: GIT_TIMEOUT_MS, maxBuffer });
  if (!allowedFailure) invariant(result.status === 0, gitFailure(args, result));
  return result;
}

export function gitSourceSnapshot(root, { onGitRetry } = {}) {
  // The original snapshot made two Git reads, each capped at 3 seconds. A
  // retry may borrow unused time from that same 6-second aggregate allowance;
  // it never increases the per-command cap or the aggregate read budget.
  const deadline = performance.now() + 2 * GIT_TIMEOUT_MS;
  const read = (args) => {
    const remaining = Math.floor(deadline - performance.now());
    invariant(remaining > 0, "git source snapshot read budget exhausted");
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8",
      timeout: Math.min(GIT_TIMEOUT_MS, remaining), maxBuffer: GIT_MAX_BUFFER });
    invariant(performance.now() <= deadline, "git source snapshot read budget exhausted");
    return result;
  };
  const succeeded = (result) => result.status === 0 && !result.signal && !result.error;
  const headResult = read(["rev-parse", "HEAD"]);
  invariant(succeeded(headResult), gitFailure(["rev-parse"], headResult));
  const head = headResult.stdout.trim();
  const args = ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
  let inventory = read(args);
  if (!succeeded(inventory)) {
    invariant(Math.floor(deadline - performance.now()) > 0, "git source snapshot read budget exhausted");
    const failure = { command: "ls-files", attempt: 1, status: inventory.status ?? null,
      signal: inventory.signal ?? null, errorCode: inventory.error?.code ?? null };
    onGitRetry?.(failure);
    console.warn("[gate Git snapshot] retrying inventory within existing read budget", JSON.stringify(failure));
    // Only read-only snapshot collection retries, never an arbitrary Git
    // command or a test. Discard every byte of the failed inventory.
    inventory = read(args);
    invariant(succeeded(inventory), gitFailure(args, inventory));
    const checkedHead = read(["rev-parse", "HEAD"]);
    invariant(succeeded(checkedHead), gitFailure(["rev-parse"], checkedHead));
    invariant(checkedHead.stdout.trim() === head, "git HEAD changed during source snapshot retry");
  }
  return { head, paths: inventory.stdout.split("\0").filter(Boolean) };
}
function resolveLfsRegistryPointer(root, pointer) {
  if (!pointer.startsWith("version https://git-lfs.github.com/spec/v1")) return pointer;
  const match = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\noid sha256:([a-f0-9]{64})\r?\nsize ([0-9]+)\r?\n?$/.exec(pointer);
  invariant(match, "invalid Git LFS pointer in committed registry");
  const oid = match[1];
  const size = Number(match[2]);
  invariant(Number.isSafeInteger(size) && size > 0, "invalid Git LFS registry object size");
  const lfsDirectory = git(root, ["rev-parse", "--git-path", "lfs/objects"]).stdout.trim();
  invariant(lfsDirectory, "Git LFS object store path unavailable");
  const objectPath = resolve(root, lfsDirectory, oid.slice(0, 2), oid.slice(2, 4), oid);
  invariant(existsSync(objectPath), "local Git LFS registry object unavailable");
  invariant(lstatSync(objectPath).isFile(), "local Git LFS registry object is not a regular file");
  const object = readFileSync(objectPath);
  invariant(object.length === size, "Git LFS registry object size mismatch");
  invariant(hash(object) === oid, "Git LFS registry object digest mismatch");
  return object.toString("utf8");
}
function gitRegistry(root, ref) {
  // Resolve once so sizing and reading use the same immutable Git object, even
  // if HEAD or the index changes. Spool this known JSON object rather than
  // imposing a fixed stdout buffer limit on append-only history.
  const object = git(root, ["rev-parse", "--verify", `${ref}:${REGISTRY}`]).stdout.trim();
  const size = Number(git(root, ["cat-file", "-s", object]).stdout.trim());
  invariant(Number.isSafeInteger(size) && size > 0 && size <= Number.MAX_SAFE_INTEGER - 65536,
    "invalid registry Git object size");
  // Keep Git's timeout and bounded stderr, and never accept a partial/failed
  // read as a registry. The private spool is removed even on invalid JSON.
  const directory = mkdtempSync(resolve(tmpdir(), "unified-registry-read-"));
  const path = resolve(directory, "registry.json");
  const fd = openSync(path, "wx", 0o600);
  try {
    const result = spawnSync("git", ["show", object], {
      cwd: root, encoding: "utf8", timeout: 3000, maxBuffer: 4_000_000,
      stdio: ["ignore", fd, "pipe"],
    });
    invariant(result.status === 0, "git prerequisite failed: show");
    return JSON.parse(resolveLfsRegistryPointer(root, readFileSync(path, "utf8")));
  } finally {
    closeSync(fd);
    rmSync(directory, { recursive: true, force: true });
  }
}
function committedRegistry(root, ref) {
  const listing = git(root, ["ls-tree", ref, "--", REGISTRY]).stdout.trim();
  return listing ? gitRegistry(root, ref) : emptyRegistry();
}
export function mergeGuard(root, candidate, staged = false,
  { verificationCache, objectCache, onTask } = {}) {
  if (isV2(root)) {
    return mergeV2Guard(root, staged, { verificationCache, objectCache, onTask });
  }
  git(root, ["rev-parse", "--verify", "HEAD"]);
  if (staged) {
    const indexed = git(root, ["ls-files", "--stage", "--", REGISTRY]).stdout.trim();
    invariant(indexed, "registry absent from proposed Git index");
    candidate = gitRegistry(root, "");
  }
  compareRegistry(committedRegistry(root, "HEAD"), candidate);
  for (const parent of mergeParentCommits(root, git, invariant)) {
    compareRegistry(committedRegistry(root, parent), candidate);
  }
  for (const record of Object.values(candidate.tasks)) {
    for (const event of record.history) {
      pins(root, event.state.pin, verificationCache);
      if (event.state.spec?.guardContract) regressionContract(root, safePath, event.state.spec.guardContract);
    }
  }
  return candidate;
}
export function saveRegistry(root, registry) {
  if (registry?._storage?.kind === "v2") return saveV2Registry(root, registry);
  mergeGuard(root, registry);
  atomicWrite(root, REGISTRY, `${JSON.stringify(registry, null, 2)}\n`);
}

// SQLite is ONLY a local mutual-exclusion primitive. The portable JSON registry
// is authoritative. OS transaction locks release on process death/restart.
// No PID/host/workspace receipt is part of task admission.
export async function withWriter(root, work, {
  taskId, claim, timeout = 10_000,
} = {}) {
  const directory = safePath(root, ".local/failure-gate-unified");
  mkdirSync(directory, { recursive: true });
  const lockPath = safePath(root, ".local/failure-gate-unified/writer.sqlite");
  // Concurrent CLI mutations can spend a few seconds starting up before they
  // contend for this short-lived transaction. Wait for the active writer rather
  // than reporting an ordinary allocation race as a blocked single flight.
  const db = new Database(lockPath, { timeout });
  try {
    db.exec("BEGIN IMMEDIATE");
    pins(root);
    if (existsSync(safePath(root, `${REGISTRY}.stage`)) ||
      existsSync(safePath(root, "docs/validation/unified-registry-v2.stage")) ||
      existsSync(safePath(root, "docs/validation/unified-registry-v2"))) {
      invariant(isV2(root), "BLOCKED: registry migration is incomplete; v1 remains authoritative");
    }
    const registry = isV2(root)
      ? readV2Registry(root, taskId, true)
      : readRegistry(root);
    if (isV2(root)) {
      if (claim) {
        const found = findClaim(root, claim);
        if (found) {
          registry.tasks[found.id] = found.record;
          if (!registry.tombstones.includes(found.id)) registry.tombstones.push(found.id);
          registry._storage.loaded.set(found.id, found.record.history.length);
        }
      }
    } else mergeGuard(root, registry);
    return await work(registry);
  } catch (error) {
    if (error.code === "SQLITE_BUSY") throw new Error("BLOCKED: gate writer/run already active (single flight)");
    throw error;
  } finally {
    if (db.inTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

export async function migrateRegistryStorage(root, options) {
  return storageMaintenance(root, () => migrateV1(root, options));
}

export async function importLegacyRegistry(root, source, sourceHash, options) {
  return storageMaintenance(root, () => importLegacyTasks(root, source, sourceHash, options));
}

async function storageMaintenance(root, work) {
  const directory = safePath(root, ".local/failure-gate-unified");
  mkdirSync(directory, { recursive: true });
  const lockPath = safePath(root, ".local/failure-gate-unified/writer.sqlite");
  const db = new Database(lockPath, { timeout: 500 });
  try {
    db.exec("BEGIN IMMEDIATE");
    pins(root);
    return work();
  } catch (error) {
    if (error.code === "SQLITE_BUSY") throw new Error("BLOCKED: gate writer/run already active (single flight)");
    throw error;
  } finally {
    if (db.inTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

import { createHash } from "node:crypto";
import {
  closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, opendirSync,
  readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { contract as regressionContract } from "./regression.mjs";
import {
  REGISTRY, invariant, stable, digest, hash, safePath, atomicWrite, validateRegistry,
  pins, taskState, git,
} from "./store.mjs";
import { mergeParentCommits } from "./merge-parents.mjs";

export const V1_SOURCE = "docs/validation/unified-registry.json.v1.json";
export const V2_DIRECTORY = "docs/validation/unified-registry-v2";
export const V2_STAGE = `${V2_DIRECTORY}.stage`;
const ACTIVE_VERSION = 2;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[a-f0-9]{64}$/;
const OBJECT_CACHE_LIMIT = 16 * 1024 * 1024;
const pad = (n) => String(n).padStart(8, "0");
const own = (value) => Object.prototype.hasOwnProperty.call(value, "objectRefs");

export function createObjectCache() {
  return { entries: new Map(), bytes: 0, limit: OBJECT_CACHE_LIMIT, shareValues: true };
}

function activeDescriptor(root) {
  const path = safePath(root, REGISTRY);
  if (statSync(path).size > 64 * 1024) return null;
  const value = JSON.parse(readFileSync(path, "utf8"));
  return value?.schemaVersion === ACTIVE_VERSION && value.format === "partitioned"
    ? value : null;
}
export function isV2(root) { return !!activeDescriptor(root); }

function dir(root, path) { return safePath(root, `${V2_DIRECTORY}/${path}`); }
function objectPath(root, key) { return dir(root, `objects/${key.slice(0, 2)}/${key}.json`); }
function taskBase(id) { return `tasks/${id.slice(0, 2)}/${id}`; }
function taskPath(root, id, name) { return dir(root, `${taskBase(id)}/${name}`); }
function identityPath(root, id) { return dir(root, `identities/${id.slice(0, 2)}/${id}.json`); }
function claimPath(root, key) { return dir(root, `claims/${key.slice(0, 2)}/${key}.json`); }

function immutableObject(root, value) {
  const bytes = `${stable(value)}\n`;
  const key = hash(bytes);
  const path = objectPath(root, key);
  if (existsSync(path)) {
    invariant(hash(readFileSync(path)) === key, `immutable object changed: ${key}`);
  } else atomicWrite(root, `${V2_DIRECTORY}/objects/${key.slice(0, 2)}/${key}.json`, bytes);
  return key;
}
function getObject(root, key, objectCache) {
  invariant(HEX.test(key), "invalid immutable object reference");
  const cacheKey = `${resolve(root)}\0${key}`;
  const cached = objectCache?.entries.get(cacheKey);
  if (cached) {
    objectCache.entries.delete(cacheKey);
    objectCache.entries.set(cacheKey, cached);
    return objectCache.shareValues ? cached.value : structuredClone(cached.value);
  }
  const bytes = readFileSync(objectPath(root, key));
  invariant(hash(bytes) === key, `immutable object hash mismatch: ${key}`);
  const value = JSON.parse(bytes.toString("utf8"));
  if (objectCache && bytes.length <= objectCache.limit) {
    while (objectCache.bytes + bytes.length > objectCache.limit && objectCache.entries.size) {
      const [oldestKey, oldest] = objectCache.entries.entries().next().value;
      objectCache.entries.delete(oldestKey);
      objectCache.bytes -= oldest.bytes;
    }
    objectCache.entries.set(cacheKey, { value, bytes: bytes.length });
    objectCache.bytes += bytes.length;
  }
  return value;
}

function encodeEvent(root, event) {
  const state = structuredClone(event.state);
  const refs = {};
  for (const key of ["spec", "plan"]) {
    if (Object.hasOwn(state, key)) {
      refs[key] = immutableObject(root, state[key]);
      delete state[key];
    }
  }
  if (Array.isArray(state.runs)) {
    refs.runs = state.runs.map((run) => immutableObject(root, run));
    delete state.runs;
  }
  const wire = { op: event.op, at: event.at, previous: event.previous, format: 2, state, objectRefs: refs };
  wire.digest = digest(wire);
  return wire;
}
function decodeEvent(root, wire, objectCache) {
  if (!own(wire)) {
    const event = structuredClone(wire);
    if (objectCache && Array.isArray(event.state?.runs)) {
      Object.defineProperty(event, "_runFingerprints", {
        value: event.state.runs.map((run) => digest(run)),
      });
    }
    return event;
  }
  const expected = digest(Object.fromEntries(Object.entries(wire).filter(([key]) => key !== "digest")));
  invariant(wire.format === 2 && wire.digest === expected &&
    wire.objectRefs && typeof wire.objectRefs === "object" && !Array.isArray(wire.objectRefs),
  "changed partitioned event chain");
  const state = structuredClone(wire.state);
  for (const key of ["spec", "plan"]) {
    if (Object.hasOwn(wire.objectRefs, key))
      state[key] = getObject(root, wire.objectRefs[key], objectCache);
  }
  if (Object.hasOwn(wire.objectRefs, "runs")) {
    invariant(Array.isArray(wire.objectRefs.runs), "invalid evidence references");
    state.runs = wire.objectRefs.runs.map((key) => getObject(root, key, objectCache));
  } else state.runs ??= [];
  const event = { op: wire.op, at: wire.at, previous: wire.previous, state, digest: wire.digest };
  Object.defineProperty(event, "_wire", { value: wire, enumerable: false });
  return event;
}

function readTask(root, id, objectCache) {
  invariant(ID.test(id ?? ""), "invalid task identity");
  const metaPath = taskPath(root, id, "manifest.json");
  if (!existsSync(metaPath)) {
    const taskDir = safePath(root, `${V2_DIRECTORY}/${taskBase(id)}`);
    invariant(!existsSync(taskDir) && !hasIdentity(root, id),
      `task history manifest missing: ${id}`);
    return null;
  }
  const metaBytes = readFileSync(metaPath);
  const meta = JSON.parse(metaBytes.toString("utf8"));
  invariant(meta.schemaVersion === ACTIVE_VERSION && meta.id === id &&
    meta.tombstone === true && Number.isSafeInteger(meta.eventCount) && meta.eventCount > 0 &&
    HEX.test(meta.headDigest), `invalid task manifest: ${id}`);
  const stonePath = identityPath(root, id);
  invariant(existsSync(stonePath), `permanent tombstone missing: ${id}`);
  const stoneBytes = readFileSync(stonePath);
  const stone = JSON.parse(stoneBytes.toString("utf8"));
  invariant(stone.schemaVersion === ACTIVE_VERSION && stone.id === id && stone.tombstone === true,
    `invalid permanent tombstone: ${id}`);
  const history = [];
  let prior = null;
  for (let index = 0; index < meta.eventCount; index++) {
    const bytes = readFileSync(taskPath(root, id, `events/${pad(index)}.json`));
    const wire = JSON.parse(bytes.toString("utf8"));
    const event = decodeEvent(root, wire, objectCache);
    invariant(event.previous === (prior?.digest ?? null), `changed event chain: ${id}`);
    prior = event;
    history.push(event);
  }
  invariant(prior?.digest === meta.headDigest, `task head mismatch: ${id}`);
  let eventFiles = 0;
  visitNames(taskPath(root, id, "events"), (entry) => {
    invariant(entry.isFile() && /^\d{8}\.json$/.test(entry.name), `invalid task event path: ${id}`);
    eventFiles++;
  });
  invariant(eventFiles === meta.eventCount, `unreferenced or missing task event: ${id}`);
  const record = { history };
  validateRegistry({ schemaVersion: 1, tasks: { [id]: record }, tombstones: [id] });
  if (meta.claimHash) {
    invariant(HEX.test(meta.claimHash) && taskState(record).claim &&
      hash(taskState(record).claim) === meta.claimHash, `task claim mismatch: ${id}`);
    const claimBytes = readFileSync(claimPath(root, meta.claimHash));
    const claim = JSON.parse(claimBytes.toString("utf8"));
    invariant(claim.schemaVersion === 1 && claim.id === id && claim.claimHash === meta.claimHash,
      `task claim index missing or changed: ${id}`);
  } else invariant(!taskState(record).claim, `task claim index missing: ${id}`);
  return { id, meta, record };
}

function visitNames(path, visit) {
  let listing;
  try { listing = opendirSync(path); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  try {
    for (;;) {
      const entry = listing.readSync();
      if (!entry) break;
      visit(entry);
    }
  } finally { listing.closeSync(); }
}
function visitSharded(root, category, validateName, visit) {
  let count = 0;
  visitNames(dir(root, category), (bucket) => {
    invariant(bucket.isDirectory() && /^[a-f0-9]{2}$/.test(bucket.name),
      `invalid ${category} shard`);
    visitNames(dir(root, `${category}/${bucket.name}`), (entry) => {
      invariant(entry.isFile() && validateName(entry.name) &&
        entry.name.slice(0, 2) === bucket.name, `invalid ${category} entry`);
      count++;
      visit(entry.name, bucket.name);
    });
  });
  return count;
}
export function forEachTask(root, visit, objectCache) {
  let count = 0;
  visitNames(dir(root, "tasks"), (bucket) => {
    invariant(bucket.isDirectory() && /^[a-f0-9]{2}$/.test(bucket.name), "invalid task shard");
    visitNames(dir(root, `tasks/${bucket.name}`), (entry) => {
      invariant(entry.isDirectory() && ID.test(entry.name) && entry.name.slice(0, 2) === bucket.name,
        "unexpected task entry");
      const task = readTask(root, entry.name, objectCache);
      invariant(task, `task manifest missing: ${entry.name}`);
      count++;
      visit(task);
    });
  });
  return count;
}

export function readV2Registry(root, taskId, taskScoped = taskId !== undefined) {
  invariant(!existsSync(safePath(root, V2_STAGE)),
    "BLOCKED: incomplete registry migration requires recovery");
  const descriptor = activeDescriptor(root);
  invariant(descriptor && descriptor.manifest === `${V2_DIRECTORY}/manifest.json`,
    "invalid active registry manifest");
  const internal = JSON.parse(readFileSync(safePath(root, descriptor.manifest), "utf8"));
  invariant(internal.schemaVersion === ACTIVE_VERSION && internal.format === "partitioned" &&
    internal.shardScheme === "two-hex-prefix" && internal.source?.path === V1_SOURCE &&
    HEX.test(internal.source?.sha256) &&
    Number.isSafeInteger(internal.source?.bytes) && internal.source.bytes > 0,
  "invalid partitioned registry manifest");
  const tasks = {};
  const tombstones = [];
  if (taskScoped) {
    if (taskId !== undefined) {
      const task = readTask(root, taskId);
      if (task) {
        tasks[taskId] = task.record;
        tombstones.push(taskId);
      } else invariant(!hasIdentity(root, taskId), `permanent tombstone has no task history: ${taskId}`);
    }
  } else {
    forEachTask(root, ({ id, record }) => {
      tasks[id] = record;
      tombstones.push(id);
    });
  }
  const registry = { schemaVersion: 1, tasks, tombstones };
  Object.defineProperty(registry, "_storage", { value: {
    kind: "v2", root: resolve(root), descriptor, loaded: new Map(
      Object.entries(tasks).map(([id, record]) => [id, record.history.length])),
    pending: new Map(),
  }, enumerable: false });
  return registry;
}

export function appendV2(registry, state, op) {
  const storage = registry?._storage;
  invariant(storage?.kind === "v2", "partitioned writer context unavailable");
  const history = registry.tasks[state.id]?.history ?? [];
  invariant(history.length === (storage.loaded.get(state.id) ?? 0),
    "task history changed during writer transaction");
  const event = { op, at: new Date().toISOString(), previous: history.at(-1)?.digest ?? null,
    state: structuredClone(state) };
  const wire = encodeEvent(storage.root, event);
  event.digest = wire.digest;
  Object.defineProperty(event, "_wire", { value: wire, enumerable: false });
  const next = [...history, event];
  const subset = { schemaVersion: 1, tasks: { [state.id]: { history: next } }, tombstones: [state.id] };
  validateRegistry(subset);
  registry.tasks[state.id] = { history: next };
  if (!registry.tombstones.includes(state.id)) registry.tombstones.push(state.id);
  storage.pending.set(state.id, event);
}

export function saveV2Registry(root, registry) {
  const storage = registry?._storage;
  invariant(storage?.kind === "v2" && storage.root === resolve(root),
    "partitioned writer context unavailable");
  invariant(!existsSync(safePath(root, V2_STAGE)), "BLOCKED: incomplete registry migration requires recovery");
  for (const [id, event] of storage.pending) {
    const history = registry.tasks[id].history;
    const priorCount = storage.loaded.get(id) ?? 0;
    invariant(history.length === priorCount + 1 && history.at(-1) === event,
      "partitioned write is not a single append");
    const old = readTask(root, id);
    invariant((old?.record.history.length ?? 0) === priorCount,
      "task history changed during writer transaction");
    const priorDigest = old?.meta.headDigest ?? null;
    invariant(event.previous === priorDigest, "partitioned append does not extend stored history");
    const wire = event._wire;
    invariant(wire && wire.digest === event.digest, "partitioned event encoding unavailable");
    const claim = taskState(registry.tasks[id]).claim;
    const claimHash = claim === undefined ? undefined : hash(claim);
    let hasClaimIndex = false;
    if (claimHash) {
      const indexPath = claimPath(root, claimHash);
      if (existsSync(indexPath)) {
        const existing = JSON.parse(readFileSync(indexPath, "utf8"));
        invariant(existing.id === id && existing.claimHash === claimHash,
          "local retry claim already belongs to another task");
        hasClaimIndex = true;
      }
    }
    const eventPath = `${V2_DIRECTORY}/${taskBase(id)}/events/${pad(priorCount)}.json`;
    invariant(!existsSync(safePath(root, eventPath)), "partitioned event slot already exists");
    atomicWrite(root, eventPath, `${JSON.stringify(wire)}\n`);
    if (claimHash && !hasClaimIndex) {
      atomicWrite(root, `${V2_DIRECTORY}/claims/${claimHash.slice(0, 2)}/${claimHash}.json`,
        `${JSON.stringify({ schemaVersion: 1, id, claimHash })}\n`);
    }
    const meta = { schemaVersion: ACTIVE_VERSION, id, tombstone: true,
      eventCount: priorCount + 1, headDigest: event.digest, ...(claimHash ? { claimHash } : {}) };
    const stonePath = identityPath(root, id);
    const stone = `${JSON.stringify({ schemaVersion: ACTIVE_VERSION, id, tombstone: true })}\n`;
    if (existsSync(stonePath)) invariant(readFileSync(stonePath, "utf8") === stone,
      `permanent tombstone changed: ${id}`);
    else atomicWrite(root, `${V2_DIRECTORY}/identities/${id.slice(0, 2)}/${id}.json`, stone);
    atomicWrite(root, `${V2_DIRECTORY}/${taskBase(id)}/manifest.json`, `${JSON.stringify(meta)}\n`);
    storage.loaded.set(id, priorCount + 1);
    storage.pending.delete(id);
  }
}

export function findClaim(root, claim) {
  const claimHash = hash(claim);
  const path = claimPath(root, claimHash);
  if (!existsSync(path)) return null;
  const index = JSON.parse(readFileSync(path, "utf8"));
  invariant(index.schemaVersion === 1 && index.claimHash === claimHash && ID.test(index.id),
    "invalid local retry claim index");
  const task = readTask(root, index.id);
  invariant(task && task.meta.claimHash === claimHash && taskState(task.record).claim === claim,
    "local retry claim index points to inconsistent task");
  return task;
}
export function hasIdentity(root, id) {
  const path = identityPath(root, id);
  if (!existsSync(path)) return false;
  const stone = JSON.parse(readFileSync(path, "utf8"));
  invariant(stone.schemaVersion === ACTIVE_VERSION && stone.id === id && stone.tombstone === true,
    `invalid permanent tombstone: ${id}`);
  return true;
}
export function validateV2Task(root, id) {
  const task = readTask(root, id);
  if (!task) {
    invariant(!hasIdentity(root, id), `permanent tombstone has no task history: ${id}`);
    return null;
  }
  const stone = JSON.parse(readFileSync(identityPath(root, id), "utf8"));
  invariant(stone.id === id && stone.tombstone === true,
    `invalid permanent tombstone: ${id}`);
  return task;
}

function fileHash(path) {
  const fd = openSync(path, "r");
  const chunk = Buffer.allocUnsafe(64 * 1024);
  const hashState = createHash("sha256");
  let bytes = 0;
  try {
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      bytes += count;
      hashState.update(chunk.subarray(0, count));
    }
  } finally { closeSync(fd); }
  return { sha256: hashState.digest("hex"), bytes };
}

class JsonReader {
  constructor(path) {
    this.fd = openSync(path, "r");
    this.buf = Buffer.allocUnsafe(64 * 1024);
    this.offset = 0;
    this.length = 0;
    this.eof = false;
  }
  char() {
    if (this.offset >= this.length) {
      if (this.eof) return "";
      this.length = readSync(this.fd, this.buf, 0, this.buf.length, null);
      this.offset = 0;
      if (!this.length) { this.eof = true; return ""; }
    }
    return String.fromCharCode(this.buf[this.offset++]);
  }
  ws() { let c; do { c = this.char(); } while (c && /\s/.test(c)); return c; }
  string(first = '"') {
    invariant(first === '"', "invalid JSON object key");
    let raw = '"', escaped = false;
    for (;;) {
      const c = this.char();
      invariant(c, "truncated JSON string");
      raw += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') break;
    }
    return JSON.parse(Buffer.from(raw, "latin1").toString("utf8"));
  }
  rawValue(first) {
    let raw = first;
    if (first === '"') {
      let escaped = false;
      for (;;) {
        const c = this.char(); invariant(c, "truncated JSON string"); raw += c;
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') return Buffer.from(raw, "latin1").toString("utf8");
      }
    }
    if (first === "{" || first === "[") {
      let depth = 1, inString = false, escaped = false;
      while (depth) {
        const c = this.char(); invariant(c, "truncated JSON value"); raw += c;
        if (inString) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === "{" || c === "[") depth++;
        else if (c === "}" || c === "]") depth--;
      }
      return Buffer.from(raw, "latin1").toString("utf8");
    }
    for (;;) {
      const c = this.char();
      if (!c || c === "," || c === "}" || c === "]") {
        this.offset--; // return the delimiter to the structural reader
        break;
      }
      raw += c;
    }
    return Buffer.from(raw.trimEnd(), "latin1").toString("utf8");
  }
  close() { closeSync(this.fd); }
}

function streamLegacy(root, { tasks = () => {}, tombstones = () => {} } = {}) {
  const path = safePath(root, REGISTRY);
  const reader = new JsonReader(path);
  try {
    invariant(reader.ws() === "{", "invalid v1 registry root");
    let first = true, version, sawTasks = false, sawTombstones = false;
    for (;;) {
      const c = reader.ws();
      if (c === "}") break;
      if (!first) invariant(c === ",", "invalid v1 registry separator");
      else invariant(c === '"', "invalid v1 registry property");
      first = false;
      const key = reader.string(c === '"' ? c : reader.ws());
      invariant(reader.ws() === ":", "invalid v1 registry property separator");
      const valueStart = reader.ws();
      if (key === "tasks") {
        sawTasks = true; invariant(valueStart === "{", "invalid v1 tasks object");
        let taskFirst = true;
        for (;;) {
          const next = reader.ws();
          if (next === "}") break;
          let keyStart = next;
          if (!taskFirst) {
            invariant(next === ",", "invalid v1 task separator");
            keyStart = reader.ws();
          }
          invariant(keyStart === '"', "invalid v1 task key");
          taskFirst = false;
          const id = reader.string(keyStart);
          invariant(reader.ws() === ":", "invalid v1 task value separator");
          const raw = reader.rawValue(reader.ws());
          tasks(id, JSON.parse(raw));
        }
      } else if (key === "tombstones") {
        sawTombstones = true; invariant(valueStart === "[", "invalid v1 tombstone array");
        let itemFirst = true;
        for (;;) {
          const next = reader.ws();
          if (next === "]") break;
          let valueStart = next;
          if (!itemFirst) {
            invariant(next === ",", "invalid v1 tombstone separator");
            valueStart = reader.ws();
          }
          itemFirst = false;
          const id = JSON.parse(reader.rawValue(valueStart));
          tombstones(id);
        }
      } else {
        const value = JSON.parse(reader.rawValue(valueStart));
        if (key === "schemaVersion") version = value;
      }
    }
    invariant(sawTasks && sawTombstones && version === 1 && !reader.ws(),
      "invalid or incomplete v1 registry");
  } finally { reader.close(); }
}

function writeLegacyTask(stageRoot, id, record) {
  invariant(ID.test(id) && record?.history?.length, "invalid v1 task record");
  validateRegistry({ schemaVersion: 1, tasks: { [id]: record }, tombstones: [id] });
  const eventsDir = join(stageRoot, V2_DIRECTORY, taskBase(id), "events");
  mkdirSync(eventsDir, { recursive: true });
  record.history.forEach((event, index) =>
    writeFileSync(join(eventsDir, `${pad(index)}.json`), `${JSON.stringify(event)}\n`, { flag: "wx", mode: 0o600 }));
  const last = record.history.at(-1).state;
  const claimHash = last.claim === undefined ? undefined : hash(last.claim);
  const meta = { schemaVersion: ACTIVE_VERSION, id, tombstone: true,
    eventCount: record.history.length, headDigest: record.history.at(-1).digest,
    ...(claimHash ? { claimHash } : {}) };
  writeFileSync(join(stageRoot, V2_DIRECTORY, taskBase(id), "manifest.json"),
    `${JSON.stringify(meta)}\n`, { flag: "wx", mode: 0o600 });
  invariant(existsSync(join(stageRoot, V2_DIRECTORY, "identities", id.slice(0, 2), `${id}.json`)),
    `v1 task has no identity tombstone: ${id}`);
  if (claimHash) {
    const claimsDir = join(stageRoot, V2_DIRECTORY, "claims");
    mkdirSync(claimsDir, { recursive: true });
    const claimShard = join(claimsDir, claimHash.slice(0, 2));
    mkdirSync(claimShard, { recursive: true });
    const claimIndex = join(claimShard, `${claimHash}.json`);
    invariant(!existsSync(claimIndex), "duplicate local retry claim in v1 source");
    writeFileSync(claimIndex, `${JSON.stringify({ schemaVersion: 1, id, claimHash })}\n`,
      { flag: "wx", mode: 0o600 });
  }
}

export function migrateV1(root, { beforeSwitch } = {}) {
  invariant(!isV2(root), "registry is already partitioned");
  const sourcePath = safePath(root, REGISTRY);
  const source = fileHash(sourcePath);
  invariant(source.bytes > 0, "v1 source is empty");
  const archivePath = safePath(root, V1_SOURCE);
  if (existsSync(archivePath)) {
    const archive = fileHash(archivePath);
    invariant(archive.sha256 === source.sha256 && archive.bytes === source.bytes,
      "immutable v1 archive differs from active source");
  } else {
    const archiveStage = safePath(root, `${V1_SOURCE}.stage`);
    if (existsSync(archiveStage)) rmSync(archiveStage, { force: true });
    copyFileSync(sourcePath, archiveStage, 0);
    const stagedArchive = fileHash(archiveStage);
    invariant(stagedArchive.sha256 === source.sha256 && stagedArchive.bytes === source.bytes &&
      fileHash(sourcePath).sha256 === source.sha256,
    "v1 source changed while creating its immutable archive");
    renameSync(archiveStage, archivePath);
  }

  const stagePath = safePath(root, V2_STAGE);
  if (existsSync(stagePath)) rmSync(stagePath, { recursive: true, force: true });
  const finalPath = safePath(root, V2_DIRECTORY);
  if (existsSync(finalPath)) {
    const prior = JSON.parse(readFileSync(join(finalPath, "manifest.json"), "utf8"));
    invariant(prior.schemaVersion === ACTIVE_VERSION && prior.format === "partitioned" &&
      prior.source?.sha256 === source.sha256 && prior.source?.bytes === source.bytes,
    "incomplete registry migration has ambiguous staged data");
    rmSync(finalPath, { recursive: true, force: true });
  }
  mkdirSync(join(stagePath, V2_DIRECTORY, "tasks"), { recursive: true });
  mkdirSync(join(stagePath, V2_DIRECTORY, "identities"), { recursive: true });
  mkdirSync(join(stagePath, V2_DIRECTORY, "objects"), { recursive: true });
  mkdirSync(join(stagePath, V2_DIRECTORY, "claims"), { recursive: true });

  let tombstoneCount = 0;
  streamLegacy(root, { tombstones: (id) => {
    invariant(ID.test(id), "invalid v1 permanent tombstone");
    const tombstoneDir = join(stagePath, V2_DIRECTORY, "identities", id.slice(0, 2));
    mkdirSync(tombstoneDir, { recursive: true });
    const tombstone = join(tombstoneDir, `${id}.json`);
    invariant(!existsSync(tombstone), "duplicate v1 permanent tombstone");
    writeFileSync(tombstone, `${JSON.stringify({ schemaVersion: ACTIVE_VERSION, id, tombstone: true })}\n`,
      { flag: "wx", mode: 0o600 });
    tombstoneCount++;
  } });
  let taskCount = 0;
  streamLegacy(root, { tasks: (id, record) => {
    invariant(existsSync(join(stagePath, V2_DIRECTORY, "identities", id.slice(0, 2), `${id}.json`)),
      `v1 task has no permanent tombstone: ${id}`);
    writeLegacyTask(stagePath, id, record);
    taskCount++;
  } });
  invariant(taskCount === tombstoneCount, "v1 identities and tombstones differ");
  const manifest = { schemaVersion: ACTIVE_VERSION, format: "partitioned",
    shardScheme: "two-hex-prefix",
    source: { path: V1_SOURCE, sha256: source.sha256, bytes: source.bytes },
    taskCount, tombstoneCount, migratedAt: new Date().toISOString() };
  writeFileSync(join(stagePath, V2_DIRECTORY, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: "wx", mode: 0o600 });

  const stageRoot = stagePath;
  let checked = 0;
  streamLegacy(root, { tasks: (id, record) => {
    const task = readTask(stageRoot, id);
    invariant(task && stable(task.record) === stable(record),
      `migrated task history differs from v1 source: ${id}`);
    checked++;
  } });
  invariant(checked === taskCount, "migration verification was incomplete");
  invariant(fileHash(archivePath).sha256 === source.sha256 &&
    fileHash(archivePath).bytes === source.bytes, "immutable v1 archive verification failed");
  if (beforeSwitch) beforeSwitch({ root, stage: stageRoot, taskCount, tombstoneCount, source });

  renameSync(join(stagePath, V2_DIRECTORY), finalPath);
  rmSync(stagePath, { recursive: true, force: true });
  atomicWrite(root, REGISTRY, `${JSON.stringify({
    schemaVersion: ACTIVE_VERSION, format: "partitioned",
    manifest: `${V2_DIRECTORY}/manifest.json`, source,
  }, null, 2)}\n`);
  return { status: "MIGRATED", tasks: taskCount, tombstones: tombstoneCount,
    sourceSha256: source.sha256, sourceBytes: source.bytes, check: "maintenance migration; not a task-tier PASS" };
}

// Owner-directed reconciliation, not task admission. Only absent identities may
// be imported; an existing identity must already contain the complete source
// chain. Never rewrite a seal, event, binding, archive, or migration descriptor.
export function importLegacyTasks(root, sourcePath, expectedHash, { afterFile } = {}) {
  invariant(isV2(root), "legacy import requires partitioned destination storage");
  invariant(HEX.test(expectedHash ?? ""), "explicit legacy source SHA-256 required");
  const source = safePath(root, sourcePath);
  invariant(statSync(source).isFile() && statSync(source).size <= 256 * 1024 * 1024,
    "legacy import source must be a regular file at most 256 MiB");
  const bytes = readFileSync(source);
  invariant(hash(bytes) === expectedHash, "legacy import source digest mismatch");
  const legacy = validateRegistry(JSON.parse(bytes.toString("utf8")));
  const stage = safePath(root, V2_STAGE);
  const journalPath = safePath(root, `${V2_STAGE}/legacy-import.json`);
  const pending = existsSync(stage)
    ? JSON.parse(readFileSync(journalPath, "utf8")) : null;
  invariant(!pending || (pending.kind === "legacy-history-import" &&
    pending.sourceHash === expectedHash && Array.isArray(pending.ids) &&
    pending.ids.every((id) => ID.test(id) && legacy.tasks[id])),
  "different or invalid registry import pending");
  if (!pending) validateV2Store(root);
  const ids = pending ? [...pending.ids] : [];
  for (const [id, record] of Object.entries(legacy.tasks)) {
    for (const event of record.history) {
      pins(root, event.state.pin);
      if (event.state.spec?.guardContract)
        regressionContract(root, safePath, event.state.spec.guardContract);
    }
    if (pending?.ids.includes(id)) continue;
    const prior = readTask(root, id);
    if (prior) {
      invariant(record.history.length <= prior.record.history.length &&
        stable(record.history) === stable(prior.record.history.slice(0, record.history.length)),
      `legacy import conflicts with existing task history: ${id}`);
    } else {
      invariant(!pending, "legacy import plan changed during recovery");
      ids.push(id);
    }
  }
  const files = new Map();
  for (const id of ids) {
    const record = legacy.tasks[id];
    const last = record.history.at(-1).state;
    const claimHash = last.claim === undefined ? undefined : hash(last.claim);
    record.history.forEach((event, index) => files.set(
      `${taskBase(id)}/events/${pad(index)}.json`, `${JSON.stringify(event)}\n`));
    files.set(`${taskBase(id)}/manifest.json`, `${JSON.stringify({
      schemaVersion: ACTIVE_VERSION, id, tombstone: true, eventCount: record.history.length,
      headDigest: record.history.at(-1).digest, ...(claimHash ? { claimHash } : {}),
    })}\n`);
    files.set(`identities/${id.slice(0, 2)}/${id}.json`,
      `${JSON.stringify({ schemaVersion: ACTIVE_VERSION, id, tombstone: true })}\n`);
    if (claimHash) {
      const path = `claims/${claimHash.slice(0, 2)}/${claimHash}.json`;
      invariant(!files.has(path), "duplicate legacy import claim");
      files.set(path, `${JSON.stringify({ schemaVersion: 1, id, claimHash })}\n`);
    }
  }
  // Check every collision before writing anything. On recovery, only exact
  // source-derived bytes are accepted, including any partially copied files.
  for (const [path, content] of files) {
    const target = dir(root, path);
    if (existsSync(target)) invariant(statSync(target).isFile() &&
      readFileSync(target, "utf8") === content, `legacy import file collision: ${path}`);
  }
  if (ids.length === 0 && !pending)
    return { status: "UNCHANGED", imported: 0, sourceHash: expectedHash };
  if (!pending) atomicWrite(root, `${V2_STAGE}/legacy-import.json`,
    `${JSON.stringify({ kind: "legacy-history-import", sourceHash: expectedHash, ids })}\n`);
  let copied = 0;
  for (const [path, content] of files) {
    const target = dir(root, path);
    if (!existsSync(target)) atomicWrite(root, `${V2_DIRECTORY}/${path}`, content);
    afterFile?.(++copied);
  }
  validateV2Store(root);
  for (const id of ids) invariant(
    stable(readTask(root, id).record) === stable(legacy.tasks[id]),
    `legacy import verification failed: ${id}`);
  rmSync(stage, { recursive: true });
  return { status: "IMPORTED", imported: ids.length, ids, sourceHash: expectedHash,
    check: "history preservation maintenance; not a task-tier PASS" };
}

function compareTaskHistory(base, candidates, id) {
  const candidate = candidates.get(id);
  invariant(candidate, `task ID disappeared: ${id}`);
  invariant(candidate.digests.length >= base.digests.length,
    `task history shortened: ${id}`);
  for (let i = 0; i < base.digests.length; i++) {
    invariant(candidate.digests[i] === base.digests[i],
      `committed task history rewritten: ${id}`);
  }
  invariant(candidate.claimHash === base.claimHash, `task binding/claim changed: ${id}`);
}
function objectNames(root) {
  return visitSharded(root, "objects", (name) => /^[a-f0-9]{64}\.json$/.test(name), () => {});
}
function compareObjectSets(baseRoot, candidateRoot) {
  visitSharded(baseRoot, "objects", (name) => /^[a-f0-9]{64}\.json$/.test(name), (name, bucket) => {
    const key = name.slice(0, -5);
    const before = fileHash(dir(baseRoot, `objects/${bucket}/${name}`));
    const afterPath = dir(candidateRoot, `objects/${bucket}/${name}`);
    invariant(existsSync(afterPath), `immutable object disappeared: ${key}`);
    const after = fileHash(afterPath);
    invariant(before.sha256 === after.sha256 && after.sha256 === key,
      `immutable object changed: ${key}`);
  });
}

export function validateV2Store(root, {
  verifySource = true, verifyPins = true, policyRoot = root,
  verifyGuardContracts = false, verificationCache, objectCache, onTask,
} = {}) {
  const descriptor = activeDescriptor(root);
  invariant(descriptor, "active registry is not partitioned");
  const internalPath = safePath(root, descriptor.manifest);
  const internal = JSON.parse(readFileSync(internalPath, "utf8"));
  invariant(internal.schemaVersion === ACTIVE_VERSION && internal.format === "partitioned" &&
    internal.shardScheme === "two-hex-prefix" && internal.source?.path === V1_SOURCE &&
    internal.source.sha256 === descriptor.source?.sha256 &&
    internal.source.bytes === descriptor.source?.bytes &&
    descriptor.manifest === `${V2_DIRECTORY}/manifest.json`,
  "active registry source manifest mismatch");
  let tasks = 0, tombstones = 0;
  const taskClaims = new Map();
  forEachTask(root, (task) => {
    const state = taskState(task.record);
    tasks++;
    if (task.meta.claimHash) taskClaims.set(task.id, task.meta.claimHash);
    for (const event of task.record.history) {
      if (verifyPins || policyRoot !== root) pins(policyRoot, event.state.pin, verificationCache);
      if (event.state.spec?.guardContract) {
        // The normal merge guard verifies the adopted policy contract through pins.
        invariant(HEX.test(event.state.spec.guardContract), "invalid historical Regression Guard binding");
        if (verifyGuardContracts) {
          const cache = verificationCache?.regressionContracts;
          const key = `${resolve(policyRoot)}\0${event.state.spec.guardContract}`;
          if (!cache?.has(key)) {
            const verified = regressionContract(policyRoot, safePath, event.state.spec.guardContract);
            cache?.set(key, verified);
          }
        }
      }
    }
    onTask?.({ id: task.id, state, meta: task.meta, record: task.record });
  }, objectCache);
  tombstones = visitSharded(root, "identities",
    (name) => ID.test(name.slice(0, -5)) && name.endsWith(".json"), () => {});
  invariant(tasks >= internal.taskCount && tombstones === tasks &&
    internal.tombstoneCount === internal.taskCount,
  "partitioned identity/tombstone catalog mismatch");
  visitSharded(root, "objects", (name) => /^[a-f0-9]{64}\.json$/.test(name), (name, bucket) => {
    const key = name.slice(0, -5);
    invariant(fileHash(dir(root, `objects/${bucket}/${name}`)).sha256 === key,
      `immutable object hash mismatch: ${key}`);
  });
  visitSharded(root, "claims", (name) => HEX.test(name.slice(0, -5)) && name.endsWith(".json"),
    (name, bucket) => {
    const key = name.slice(0, -5);
    const index = JSON.parse(readFileSync(claimPath(root, key), "utf8"));
    invariant(index.schemaVersion === 1 && index.claimHash === key && taskClaims.get(index.id) === key,
      "claim index is inconsistent");
  });
  if (verifySource) {
    const source = fileHash(safePath(root, V1_SOURCE));
    invariant(source.sha256 === internal.source.sha256 && source.bytes === internal.source.bytes,
      "immutable v1 source fingerprint mismatch");
  }
  return { tasks, tombstones, objects: objectNames(root) };
}

function archiveTree(root, ref) {
  mkdirSync(resolve(root, ".local"), { recursive: true });
  const directory = mkdtempSync(resolve(root, ".local/unified-registry-parent-"));
  try {
    const archive = join(directory, "tree.tar");
    const fd = openSync(archive, "wx", 0o600);
    try {
      const paths = [REGISTRY, V1_SOURCE, V2_DIRECTORY]
        .filter((path) => git(root, ["ls-tree", ref, "--", path], true).stdout.trim());
      invariant(paths.includes(REGISTRY), "registry missing from merge parent");
      assertRegularGitFiles(root, ref, directory, paths);
      const result = spawnSync("git", ["archive", "--format=tar", ref, ...paths],
        { cwd: root, timeout: 30_000, stdio: ["ignore", fd, "pipe"] });
      invariant(result.status === 0, `git registry archive failed for ${ref}`);
      const extracted = spawnSync("tar", ["-xf", archive, "-C", directory], {
        cwd: root, timeout: 30_000, encoding: "utf8", maxBuffer: 1_000_000,
      });
      invariant(extracted.status === 0, `registry archive extraction failed for ${ref}`);
    } finally { closeSync(fd); }
    return directory;
  } catch (error) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], error.message, { cause: error });
    }
    throw error;
  }
}

function compareLegacyParent(parentRoot, candidateRoot) {
  const historical = fileHash(safePath(parentRoot, REGISTRY));
  const archive = fileHash(safePath(candidateRoot, V1_SOURCE));
  const descriptor = activeDescriptor(candidateRoot);
  invariant(archive.sha256 === historical.sha256 && archive.bytes === historical.bytes &&
    descriptor?.source?.sha256 === historical.sha256 && descriptor.source.bytes === historical.bytes,
  "immutable v1 source changed during registry migration");
  const candidateStone = (id) => existsSync(identityPath(candidateRoot, id));
  streamLegacy(parentRoot, { tombstones: (id) => {
    invariant(candidateStone(id), `tombstone disappeared: ${id}`);
  } });
  let count = 0;
  streamLegacy(parentRoot, { tasks: (id, record) => {
    invariant(candidateStone(id), `task ID/tombstone disappeared: ${id}`);
    const candidate = readTask(candidateRoot, id);
    invariant(candidate, `task ID disappeared: ${id}`);
    invariant(candidate.record.history.length >= record.history.length,
      `task history shortened: ${id}`);
    for (let i = 0; i < record.history.length; i++) {
      invariant(stable(candidate.record.history[i]) === stable(record.history[i]),
        `committed task history rewritten: ${id}`);
    }
    count++;
  } });
  invariant(count > 0 || JSON.parse(readFileSync(safePath(parentRoot, REGISTRY), "utf8")).tasks,
    "invalid legacy parent");
}

function compareV2Metadata(parentRoot, candidateRoot) {
  const priorDescriptor = activeDescriptor(parentRoot);
  const candidateDescriptor = activeDescriptor(candidateRoot);
  invariant(priorDescriptor && candidateDescriptor &&
    stable(priorDescriptor) === stable(candidateDescriptor),
  "partitioned registry descriptor or historical source binding changed");
  const priorManifest = JSON.parse(readFileSync(safePath(parentRoot, priorDescriptor.manifest), "utf8"));
  const candidateManifest = JSON.parse(readFileSync(safePath(candidateRoot, candidateDescriptor.manifest), "utf8"));
  invariant(stable(priorManifest) === stable(candidateManifest),
    "partitioned migration manifest changed");
}

function assertRegularGitFiles(root, ref, directory, paths) {
  const listing = join(directory, "tree.entries");
  const fd = openSync(listing, "wx", 0o600);
  try {
    const result = spawnSync("git", ["ls-tree", "-r", "-z", ref, "--", ...paths], {
      cwd: root, timeout: 30_000, stdio: ["ignore", fd, "pipe"],
    });
    invariant(result.status === 0, `Git registry tree scan failed for ${ref}`);
  } finally { closeSync(fd); }
  const input = openSync(listing, "r");
  const chunk = Buffer.allocUnsafe(64 * 1024);
  let carry = Buffer.alloc(0);
  try {
    for (;;) {
      const size = readSync(input, chunk, 0, chunk.length, null);
      if (!size) break;
      const data = carry.length ? Buffer.concat([carry, chunk.subarray(0, size)]) : chunk.subarray(0, size);
      let start = 0, boundary;
      while ((boundary = data.indexOf(0, start)) >= 0) {
        const record = data.subarray(start, boundary);
        const tab = record.indexOf(9);
        invariant(tab > 0, "invalid Git registry tree entry");
        const [mode, type, oid] = record.subarray(0, tab).toString("ascii").split(" ");
        const path = record.subarray(tab + 1).toString("utf8");
        invariant(type === "blob" && ["100644", "100755"].includes(mode) &&
          /^[a-f0-9]{40,64}$/.test(oid) &&
          (path === REGISTRY || path === V1_SOURCE || path.startsWith(`${V2_DIRECTORY}/`)) &&
          !path.startsWith("/") && !path.split("/").includes(".."),
        `unsupported Git registry entry: ${path}`);
        start = boundary + 1;
      }
      carry = Buffer.from(data.subarray(start));
    }
    invariant(carry.length === 0, "truncated Git registry tree listing");
  } finally {
    closeSync(input);
    rmSync(listing, { force: true });
  }
}

function compareParent(root, ref, candidateRoot, objectCache, candidateTasks) {
  const parentRoot = archiveTree(root, ref);
  try {
    if (isV2(parentRoot)) {
      const parentTasks = new Map();
      validateV2Store(parentRoot, {
        verifyPins: false, objectCache,
        onTask: ({ id, meta, record }) => parentTasks.set(id, {
          claimHash: meta.claimHash, digests: record.history.map((event) => event.digest),
        }),
      });
      compareV2Metadata(parentRoot, candidateRoot);
      for (const [id, base] of parentTasks) compareTaskHistory(base, candidateTasks, id);
      compareObjectSets(parentRoot, candidateRoot);
    } else {
      compareLegacyParent(parentRoot, candidateRoot);
    }
  } finally { rmSync(parentRoot, { recursive: true, force: true }); }
}

function stagedRoot(root) {
  const tree = git(root, ["write-tree"]).stdout.trim();
  invariant(/^[a-f0-9]{40,64}$/.test(tree), "Git index tree could not be resolved");
  return archiveTree(root, tree);
}

export function mergeV2Guard(root, staged = false, { verificationCache, objectCache, onTask } = {}) {
  invariant(!existsSync(safePath(root, V2_STAGE)),
    "BLOCKED: incomplete registry migration requires recovery");
  let candidateRoot = resolve(root);
  if (staged) {
    const indexed = git(root, ["ls-files", "--stage", "--", REGISTRY]).stdout.trim();
    invariant(indexed, "registry absent from proposed Git index");
    candidateRoot = stagedRoot(root);
  }
  try {
    const candidateTasks = new Map();
    const report = validateV2Store(candidateRoot, {
      verifyPins: true, policyRoot: root, verifyGuardContracts: true,
      verificationCache, objectCache,
      onTask: (task) => {
        candidateTasks.set(task.id, {
          claimHash: task.meta.claimHash,
          digests: task.record.history.map((event) => event.digest),
        });
        onTask?.(task);
      },
    });
    compareParent(root, "HEAD", candidateRoot, objectCache, candidateTasks);
    for (const parent of mergeParentCommits(root, git, invariant)) {
      compareParent(root, parent, candidateRoot, objectCache, candidateTasks);
    }
    return report;
  } finally {
    if (staged) rmSync(candidateRoot, { recursive: true, force: true });
  }
}

export function immutableSourceInfo(root) {
  const source = fileHash(safePath(root, V1_SOURCE));
  return { sha256: source.sha256, bytes: source.bytes };
}

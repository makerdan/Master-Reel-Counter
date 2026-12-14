// Generated data lives only in the calling test's disposable Git repository.
import assert from "node:assert/strict";
import fs from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { digest, hash, stable } from "../../lib/unified-gate/store.mjs";
import { V2_DIRECTORY } from "../../lib/unified-gate/registry-v2.mjs";

export const SCALE = Object.freeze({
  tasks: 320, events: 32, longEvents: 256, objects: 256,
  oldSpaceMiB: 64, rssMiB: 192, timeoutMs: 90_000,
});
const at = "2026-01-01T00:00:00.000Z";
export const scaleId = (index) =>
  `${(index % 256).toString(16).padStart(2, "0")}000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
export const taskDirectory = (index) =>
  `${V2_DIRECTORY}/tasks/${scaleId(index).slice(0, 2)}/${scaleId(index)}`;
export const identityFile = (index) =>
  `${V2_DIRECTORY}/identities/${scaleId(index).slice(0, 2)}/${scaleId(index)}.json`;
const objectFile = (key) => `${V2_DIRECTORY}/objects/${key.slice(0, 2)}/${key}.json`;
function write(root, path, bytes) {
  fs.mkdirSync(dirname(join(root, path)), { recursive: true });
  fs.writeFileSync(join(root, path), bytes);
}
function object(root, value) {
  const bytes = `${stable(value)}\n`;
  const key = hash(bytes);
  write(root, objectFile(key), bytes);
  return key;
}

export function populateScale(root, pin, start, end) {
  // All tasks share this pool. Hydrating every event at once expands to over
  // 240 MiB, although the physical immutable object pool is only about 4 MiB.
  const pool = Array.from({ length: SCALE.objects }, (_, index) =>
    object(root, { fixture: index, payload: "s".repeat(16 * 1024) }));
  const plan = object(root, "p".repeat(8 * 1024));
  // Unreferenced objects must survive too, including objects from MERGE_HEAD.
  const orphan = object(root, { preservedEvenWithoutReferences: start });
  for (let index = start; index < end; index++) {
    const id = scaleId(index);
    const count = index === 0 ? SCALE.longEvents : SCALE.events;
    let previous = null;
    for (let event = 0; event < count; event++) {
      const wire = {
        op: event === 0 ? "provision" : "amend", at, previous, format: 2,
        state: { id, tier: "test-fast", pin, createdAt: at,
          status: event === 0 ? "reserved" : "sealed", revision: event },
        objectRefs: { spec: pool[(index + event) % pool.length], plan, runs: [] },
      };
      wire.digest = digest(wire);
      write(root, `${taskDirectory(index)}/events/${String(event).padStart(8, "0")}.json`,
        `${JSON.stringify(wire)}\n`);
      previous = wire.digest;
    }
    write(root, `${taskDirectory(index)}/manifest.json`, `${JSON.stringify({
      schemaVersion: 2, id, tombstone: true, eventCount: count, headDigest: previous,
    })}\n`);
    write(root, identityFile(index), `${JSON.stringify({ schemaVersion: 2, id, tombstone: true })}\n`);
  }
  return { orphan: objectFile(orphan) };
}

async function probe(root, mode, expected) {
  const originalRead = fs.readFileSync;
  const originalSpawn = childProcess.spawnSync;
  let reads = 0, streamedListings = 0;
  const store = resolve(root, V2_DIRECTORY);
  fs.readFileSync = function(path, ...args) {
    if (mode === "task" && typeof path === "string" && resolve(path).startsWith(`${store}/`)) {
      const relative = resolve(path).slice(store.length + 1);
      assert.ok(relative === "manifest.json" || relative.startsWith("objects/") ||
        relative.startsWith(`tasks/${scaleId(0).slice(0, 2)}/${scaleId(0)}/`) ||
        relative === `identities/${scaleId(0).slice(0, 2)}/${scaleId(0)}.json`,
      `task read touched unrelated shard: ${relative}`);
      reads++;
    }
    return originalRead.call(this, path, ...args);
  };
  childProcess.spawnSync = function(command, args, options) {
    if (command === "git" && args[0] === "ls-tree" && args.includes("-r")) {
      assert.equal(typeof options?.stdio?.[1], "number",
        "recursive Git path lists must stream to a file, not accumulate in stdout");
      streamedListings++;
    }
    return originalSpawn.call(this, command, args, options);
  };
  // Update named builtin imports before loading the implementation under test.
  syncBuiltinESMExports();
  const { readRegistry, mergeGuard } = await import("../../lib/unified-gate/store.mjs");
  let result, error;
  try {
    if (mode === "task") {
      result = readRegistry(root, { taskId: scaleId(0) });
      assert.deepEqual(Object.keys(result.tasks), [scaleId(0)]);
      assert.equal(result.tasks[scaleId(0)].history.length, SCALE.longEvents);
      assert.equal(result.tasks[scaleId(0)].history.at(-1).state.spec.payload.length, 16 * 1024);
      assert.ok(reads > SCALE.longEvents && reads < SCALE.longEvents * 4 + 10, `unexpected reads: ${reads}`);
      result = { tasks: 1, events: SCALE.longEvents };
    } else if (mode === "status") {
      const started = performance.now();
      const status = originalSpawn(process.execPath, [
        `--max-old-space-size=${SCALE.oldSpaceMiB}`,
        join(root, "scripts/unified-gate.mjs"), "status",
      ], { cwd: root, encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024 });
      const elapsedMs = performance.now() - started;
      assert.equal(status.status, 2, status.stderr);
      const report = JSON.parse(status.stdout);
      assert.equal(report.status, "BLOCKED");
      assert.equal(report.tasks, SCALE.tasks + 1);
      assert.equal(report.historicalBlockers.length, SCALE.tasks + 1);
      assert.deepEqual(Object.keys(report).sort(), [
        "baselines", "check", "enforcement", "executionEnvironment", "historicalBlockerScope",
        "historicalBlockers", "localHooks", "nativeAuthorizationObservation", "pin",
        "runtimeAcceptance", "status", "tasks", "warnings",
      ].sort(), "status JSON fields must remain stable");
      assert.ok(report.historicalBlockers.some((blocker) => blocker.id === scaleId(0)),
        "status must retain a blocker from the scaled sealed-task history");
      assert.ok(report.historicalBlockers.some((blocker) => blocker.id === scaleId(SCALE.tasks)),
        "status must retain a blocker from inline legacy history");
      assert.ok(elapsedMs < 30_000, `status exceeded 30 seconds (${elapsedMs.toFixed(0)} ms)`);
      result = { tasks: report.tasks, blockers: report.historicalBlockers.length,
        elapsedMs: Math.round(elapsedMs) };
    } else result = mergeGuard(root, undefined, mode === "staged");
  } catch (caught) { error = caught.message; }
  if (expected) assert.match(error ?? "", new RegExp(expected));
  else {
    assert.equal(error, undefined);
    if (mode !== "task" && mode !== "status") {
      assert.equal(result.tasks, SCALE.tasks);
      assert.equal(result.tombstones, SCALE.tasks);
      assert.equal(result.objects, SCALE.objects + 3);
      assert.ok(streamedListings >= (mode === "staged" ? 3 : 2));
    }
  }
  const rssMiB = process.resourceUsage().maxRSS / 1024;
  assert.ok(rssMiB < SCALE.rssMiB, `peak RSS ${rssMiB.toFixed(1)} MiB exceeds ${SCALE.rssMiB} MiB`);
  console.log(JSON.stringify({ mode, result, error, reads, streamedListings,
    rssMiB, oldSpaceMiB: SCALE.oldSpaceMiB }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await probe(...process.argv.slice(2));
}

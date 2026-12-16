/**
 * ci-serial-lock.test.ts — Behavioral tests for the canonical Port Authority
 * version-2 validation lease (scripts/validation-lock.mjs) and standing
 * quiescent recovery (scripts/recover-lock.mjs).
 *
 * Run with:
 *   npx tsx server/__tests__/ci-serial-lock.test.ts
 */

import assert from "assert/strict";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCK_SCRIPT = resolve(__dirname, "../../scripts/validation-lock.mjs");
const RECOVER_SCRIPT = resolve(__dirname, "../../scripts/recover-lock.mjs");
const COLLISION_SCRIPT = resolve(__dirname, "../../scripts/ci-collision-test.mjs");

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err: unknown) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
    failed++;
    failures.push(name);
  }
}

function makeFixtureDir(prefix = "pa-lock-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key === "NODE_ENV" ||
      key === "REPLIT_DEPLOYMENT" ||
      key.startsWith("VALIDATION_LOCK_") ||
      key.startsWith("SERIAL_LOCK_")
    ) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function runScript(
  scriptPath: string,
  args: string[],
  extraEnv: Record<string, string> = {},
) {
  const proc = spawn(process.execPath, [scriptPath, ...args], {
    env: cleanEnv(extraEnv),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  proc.stdout!.on("data", (d: Buffer) => { stdout += d.toString(); });
  proc.stderr!.on("data", (d: Buffer) => { stderr += d.toString(); });
  const done = new Promise<{ code: number; stdout: string; stderr: string }>((resolvePromise) => {
    proc.on("close", (code: number | null) => resolvePromise({ code: code ?? 1, stdout, stderr }));
  });
  return { proc, done, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

function runLocked(
  lockPath: string,
  innerCmd: string[],
  options: {
    advanced?: boolean;
    resource?: string;
    priority?: number;
    timeoutMs?: number;
    maxHoldMs?: number;
    waitersDir?: string;
    extraEnv?: Record<string, string>;
  } = {},
) {
  const args: string[] = [];
  if (options.advanced) {
    args.push("--advanced");
    if (options.resource) args.push("--resource", options.resource);
    if (options.priority !== undefined) args.push("--priority", String(options.priority));
  }
  args.push("--", ...innerCmd);

  const env: Record<string, string> = {
    VALIDATION_LOCK_FILE: lockPath,
    VALIDATION_LOCK_POLL_MS: "50",
    VALIDATION_LOCK_HEARTBEAT_MS: "200",
    VALIDATION_LOCK_STALE_HEARTBEAT_MS: "1000",
    VALIDATION_LOCK_STOP_GRACE_MS: "300",
    VALIDATION_LOCK_STOP_KILL_MS: "600",
    VALIDATION_LOCK_PRIORITY_GRACE_MS: "150",
    VALIDATION_LOCK_TIMEOUT_MS: String(options.timeoutMs ?? 5000),
    VALIDATION_LOCK_MAX_HOLD_MS: String(options.maxHoldMs ?? 10000),
    ...(options.waitersDir ? { VALIDATION_LOCK_WAITERS_DIR: options.waitersDir } : {}),
    ...(options.extraEnv ?? {}),
  };
  return runScript(LOCK_SCRIPT, args, env);
}

function sleep(ms: number) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const state = status.match(/^State:\s+([A-Z])/m)?.[1];
    return state !== "Z" && state !== "X";
  } catch {
    return false;
  }
}

console.log("\nRunning Port Authority version-2 validation lease & standing recovery tests:\n");

await test("core lease acquires, records v2 metadata, releases cleanly, and forwards exit codes", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "core.lock");
  try {
    const ok = await runLocked(lockPath, [process.execPath, "-e", "console.log('hello-v2')"]).done;
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /"state":"ACQUIRED"/);
    assert.match(ok.stdout, /hello-v2/);
    assert.match(ok.stdout, /"state":"FINISHED"/);
    assert.equal(existsSync(lockPath), false, "lease file must be unlinked after healthy release");

    const fail = await runLocked(lockPath, [process.execPath, "-e", "process.exit(42)"]).done;
    assert.equal(fail.code, 42, "child exit code must be propagated");
    assert.match(fail.stdout, /"rawExitCode":42/);
    assert.equal(existsSync(lockPath), false, "lease must still release cleanly on normal nonzero child exit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("core lease rejects missing limits, advanced options, and production indicators", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "guards.lock");
  try {
    const missingLimits = await runScript(
      LOCK_SCRIPT,
      ["--", process.execPath, "-e", "process.exit(0)"],
      { VALIDATION_LOCK_FILE: lockPath },
    ).done;
    assert.equal(missingLimits.code, 2, "missing TIMEOUT_MS / MAX_HOLD_MS must fail with exit 2");

    const coreResource = await runScript(
      LOCK_SCRIPT,
      ["--resource", "validation", "--", process.execPath, "-e", "process.exit(0)"],
      {
        VALIDATION_LOCK_FILE: lockPath,
        VALIDATION_LOCK_TIMEOUT_MS: "2000",
        VALIDATION_LOCK_MAX_HOLD_MS: "2000",
      },
    ).done;
    assert.equal(coreResource.code, 2, "core mode must reject --resource without --advanced");

    const prodNodeEnv = await runLocked(
      lockPath,
      [process.execPath, "-e", "process.exit(0)"],
      { extraEnv: { NODE_ENV: "production" } },
    ).done;
    assert.equal(prodNodeEnv.code, 2, "NODE_ENV=production must be rejected");

    const prodDeployment = await runLocked(
      lockPath,
      [process.execPath, "-e", "process.exit(0)"],
      { extraEnv: { REPLIT_DEPLOYMENT: "1" } },
    ).done;
    assert.equal(prodDeployment.code, 2, "REPLIT_DEPLOYMENT=1 must be rejected");

    const platformMarker = await runLocked(
      lockPath,
      [process.execPath, "-e", "process.exit(0)"],
      { extraEnv: { REPLIT_ENVIRONMENT: "production" } },
    ).done;
    assert.equal(platformMarker.code, 0, "REPLIT_ENVIRONMENT=production must be admitted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("same-file exclusion queues contender until release and queue timeout exits 3", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "serial.lock");
  const waitersDir = join(dir, "waiters");
  const releaseFile = join(dir, "release");
  try {
    const holder = runLocked(
      lockPath,
      [
        process.execPath,
        "-e",
        `const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(t);process.exit(0);}},25);`,
      ],
      { waitersDir, timeoutMs: 5000, maxHoldMs: 10000 },
    );
    await waitFor(() => holder.stdout.includes('"state":"ACQUIRED"'), 5000, "holder acquire");

    // Short queue timeout contender must exit 3 without stealing the live lease.
    const timedOutWaiter = await runLocked(
      lockPath,
      [process.execPath, "-e", "console.log('SHOULD_NOT_RUN')"],
      { waitersDir, timeoutMs: 250, maxHoldMs: 5000 },
    ).done;
    assert.equal(timedOutWaiter.code, 3, "queue timeout must exit 3");
    assert.doesNotMatch(timedOutWaiter.stdout, /SHOULD_NOT_RUN/);

    // Patient waiter queues and acquires once holder finishes.
    const waiter = runLocked(
      lockPath,
      [process.execPath, "-e", "console.log('WAITER_RAN')"],
      { waitersDir, timeoutMs: 5000, maxHoldMs: 5000 },
    );
    await waitFor(
      () => existsSync(waitersDir) && readdirSync(waitersDir).some((f) => f.endsWith(".json")),
      3000,
      "waiter manifest",
    );
    assert.equal(waiter.stdout.includes('"state":"ACQUIRED"'), false, "waiter must not acquire while held");

    writeFileSync(releaseFile, "go");
    const [holderRes, waiterRes] = await Promise.all([holder.done, waiter.done]);
    assert.equal(holderRes.code, 0);
    assert.equal(waiterRes.code, 0);
    assert.match(waiterRes.stdout, /WAITER_RAN/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("execution budget stops over-budget command and detached descendant before releasing", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "budget.lock");
  const childPidFile = join(dir, "descendant.pid");
  try {
    const res = await runLocked(
      lockPath,
      [
        process.execPath,
        "-e",
        `const {spawn}=require('child_process');const fs=require('fs');` +
          `const d=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});` +
          `fs.writeFileSync(${JSON.stringify(childPidFile)},String(d.pid));` +
          `process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`,
      ],
      { timeoutMs: 3000, maxHoldMs: 500 },
    ).done;
    assert.equal(res.code, 1, "execution-budget stop must exit nonzero");
    assert.match(res.stdout, /"reason":"execution-budget"/);
    assert.equal(existsSync(lockPath), false, "lease must release after verified descendant cleanup");
    const descendantPid = Number(readFileSync(childPidFile, "utf8").trim());
    assert.equal(processAlive(descendantPid), false, "detached SIGTERM-ignoring descendant must be killed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("SIGTERM escalates to SIGKILL for signal-ignoring children and releases lease", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "sigterm.lock");
  const childPidFile = join(dir, "child.pid");
  try {
    const holder = runLocked(
      lockPath,
      [
        process.execPath,
        "-e",
        `const fs=require('fs');fs.writeFileSync(${JSON.stringify(childPidFile)},String(process.pid));` +
          `process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`,
      ],
      { timeoutMs: 3000, maxHoldMs: 10000 },
    );
    await waitFor(() => existsSync(childPidFile), 5000, "child pid file");
    const childPid = Number(readFileSync(childPidFile, "utf8").trim());
    holder.proc.kill("SIGTERM");
    const res = await holder.done;
    assert.equal(res.code, 1, "SIGTERM-cancelled lease must exit nonzero");
    assert.equal(processAlive(childPid), false, "SIGTERM-ignoring child must be SIGKILLed");
    assert.equal(existsSync(lockPath), false, "lease must release cleanly after verified cancellation");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("advanced profile runs distinct named resources concurrently and honors advisory priority", async () => {
  const dir = makeFixtureDir();
  const lockA = join(dir, "res-a.lock");
  const lockB = join(dir, "res-b.lock");
  const overlapFile = join(dir, "overlap.log");
  try {
    // 1. Distinct resources run concurrently.
    const a = runLocked(
      lockA,
      [process.execPath, "-e", `setTimeout(() => process.exit(0), 250)`],
      { advanced: true, resource: "res-a", priority: 2 },
    );
    const b = runLocked(
      lockB,
      [process.execPath, "-e", `setTimeout(() => process.exit(0), 250)`],
      { advanced: true, resource: "res-b", priority: 2 },
    );
    const [resA, resB] = await Promise.all([a.done, b.done]);
    assert.equal(resA.code, 0);
    assert.equal(resB.code, 0);

    // 2. Priority ordering: hold shared lock, enqueue low (9) and high (1),
    // wait past priority grace (150ms), then release holder.
    const sharedLock = join(dir, "prio.lock");
    const waitersDir = join(dir, "prio-waiters");
    const releaseFile = join(dir, "prio-release");
    const holder = runLocked(
      sharedLock,
      [
        process.execPath,
        "-e",
        `const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(t);process.exit(0);}},25);`,
      ],
      { advanced: true, resource: "validation", priority: 1, waitersDir },
    );
    await waitFor(() => holder.stdout.includes('"state":"ACQUIRED"'), 5000, "priority holder acquire");

    const low = runLocked(
      sharedLock,
      [process.execPath, "-e", `require('fs').appendFileSync(${JSON.stringify(overlapFile)},'low\\n')`],
      { advanced: true, resource: "validation", priority: 9, waitersDir, timeoutMs: 8000 },
    );
    const high = runLocked(
      sharedLock,
      [process.execPath, "-e", `require('fs').appendFileSync(${JSON.stringify(overlapFile)},'high\\n')`],
      { advanced: true, resource: "validation", priority: 1, waitersDir, timeoutMs: 8000 },
    );
    await waitFor(
      () => existsSync(waitersDir) && readdirSync(waitersDir).filter((f) => f.endsWith(".json")).length >= 2,
      4000,
      "both priority waiters registered",
    );
    await sleep(250); // exceed PRIORITY_GRACE_MS (150ms)
    writeFileSync(releaseFile, "go");

    const [hRes, lRes, hiRes] = await Promise.all([holder.done, low.done, high.done]);
    assert.equal(hRes.code, 0);
    assert.equal(lRes.code, 0);
    assert.equal(hiRes.code, 0);
    const order = readFileSync(overlapFile, "utf8").trim().split("\n");
    assert.deepEqual(order, ["high", "low"], `expected priority 1 before priority 9, got ${JSON.stringify(order)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("advanced profile supports verified ancestor reentry and rejects legacy/forged reentry", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "reentry.lock");
  try {
    // Verified nested reentry: outer spawns inner validation-lock with inherited VALIDATION_LOCK_CONTEXT_*.
    const nested = await runLocked(
      lockPath,
      [
        process.execPath,
        LOCK_SCRIPT,
        "--advanced",
        "--resource",
        "validation",
        "--priority",
        "1",
        "--",
        process.execPath,
        "-e",
        "console.log('NESTED_OK')",
      ],
      { advanced: true, resource: "validation", priority: 3, timeoutMs: 5000, maxHoldMs: 10000 },
    ).done;
    assert.equal(nested.code, 0, nested.stdout + nested.stderr);
    assert.match(nested.stdout, /"nested":false/);
    assert.match(nested.stdout, /"nested":true/);
    assert.match(nested.stdout, /NESTED_OK/);

    // Legacy PID-only reentry marker must be rejected.
    const legacy = await runLocked(
      lockPath,
      [process.execPath, "-e", "console.log('SHOULD_NOT_RUN')"],
      {
        advanced: true,
        resource: "validation",
        extraEnv: { VALIDATION_LOCK_HELD_PID_VALIDATION: String(process.pid) },
      },
    ).done;
    assert.equal(legacy.code, 4, "legacy PID-only reentry must be rejected");
    assert.match(legacy.stderr, /legacy PID-only reentry rejected/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("retained unfinalized leases block automatic takeover and recover cleanly via recover-lock.mjs", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "retained.lock");
  const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  try {
    // 1. Write a dead-owner, unfinalized (recoveryRequired: true) v2 lease.
    const deadLease = {
      version: 2,
      bootId,
      token: randomUUID(),
      owner: { pid: 999999, startTime: "1" },
      baseFile: lockPath,
      resource: "global",
      acquiredAt: Date.now() - 60_000,
      heartbeatAt: Date.now() - 60_000,
      phase: "running",
      group: 999999,
      observed: [{ pid: 999999, startTime: "1" }],
      recoveryRequired: true,
    };
    writeFileSync(lockPath, JSON.stringify(deadLease), { mode: 0o600 });

    // validation-lock must refuse to age-delete or steal it.
    const blocked = await runLocked(
      lockPath,
      [process.execPath, "-e", "console.log('SHOULD_NOT_RUN')"],
      { timeoutMs: 300, maxHoldMs: 5000 },
    ).done;
    assert.equal(blocked.code, 4, "unfinalized retained lease must block with exit 4");
    assert.equal(existsSync(lockPath), true, "retained lease must remain in place");

    // Standing recovery dry-run reports WOULD_RECOVER.
    const dryRun = await runScript(RECOVER_SCRIPT, ["--lock", lockPath, "--dry-run"]).done;
    assert.equal(dryRun.code, 0, dryRun.stdout + dryRun.stderr);
    assert.match(dryRun.stdout, /"state":"WOULD_RECOVER"/);
    assert.match(dryRun.stdout, /"proof":"same-boot-owner-and-workload-dead"/);
    assert.equal(existsSync(lockPath), true, "dry-run must not move the lease");

    // Standing recovery quarantines the lease and writes recovery.json.
    const recovered = await runScript(RECOVER_SCRIPT, [
      "--lock",
      lockPath,
      "--reason",
      "Port Authority standing recovery: test dead owner lease",
    ]).done;
    assert.equal(recovered.code, 0, recovered.stdout + recovered.stderr);
    const recJson = JSON.parse(recovered.stdout.trim());
    assert.equal(recJson.state, "RECOVERED");
    assert.equal(existsSync(lockPath), false, "original lease path must be cleared after quarantine");
    assert.equal(existsSync(join(recJson.quarantine, "lease.json")), true, "quarantined lease.json must exist");
    assert.equal(existsSync(join(recJson.quarantine, "recovery.json")), true, "quarantined recovery.json must exist");

    // Subsequent validation-lock run succeeds.
    const after = await runLocked(lockPath, [process.execPath, "-e", "console.log('AFTER_RECOVERY')"]).done;
    assert.equal(after.code, 0, after.stdout + after.stderr);
    assert.match(after.stdout, /AFTER_RECOVERY/);

    // 2. Previous-boot lease is also recoverable.
    const prevBootLease = { ...deadLease, bootId: "00000000-0000-0000-0000-000000000000", token: randomUUID() };
    writeFileSync(lockPath, JSON.stringify(prevBootLease), { mode: 0o600 });
    const prevBootDry = await runScript(RECOVER_SCRIPT, ["--lock", lockPath, "--dry-run"]).done;
    assert.equal(prevBootDry.code, 0);
    assert.match(prevBootDry.stdout, /"proof":"previous-boot"/);

    // 3. Corrupt lease blocks recovery (exit 4).
    writeFileSync(lockPath, "{not valid json", { mode: 0o600 });
    const corrupt = await runScript(RECOVER_SCRIPT, ["--lock", lockPath, "--dry-run"]).done;
    assert.equal(corrupt.code, 4, "corrupt lease must block standing recovery");
    assert.match(corrupt.stdout, /"state":"BLOCKED"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("recover-lock.mjs blocks when lease owner is still alive", async () => {
  const dir = makeFixtureDir();
  const lockPath = join(dir, "live.lock");
  const releaseFile = join(dir, "release");
  try {
    const holder = runLocked(
      lockPath,
      [
        process.execPath,
        "-e",
        `const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(t);process.exit(0);}},25);`,
      ],
      { timeoutMs: 5000, maxHoldMs: 10000 },
    );
    await waitFor(() => holder.stdout.includes('"state":"ACQUIRED"'), 5000, "live holder acquire");

    const blocked = await runScript(RECOVER_SCRIPT, [
      "--lock",
      lockPath,
      "--reason",
      "Port Authority standing recovery: should block on live holder",
    ]).done;
    assert.equal(blocked.code, 4, "recover-lock must block on a live lease");
    assert.match(blocked.stdout, /"state":"BLOCKED"/);

    writeFileSync(releaseFile, "go");
    const holderRes = await holder.done;
    assert.equal(holderRes.code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("collision harness removes its isolated fixture after SIGTERM", async () => {
  const proc = spawn(process.execPath, [COLLISION_SCRIPT], {
    env: cleanEnv({ CI_COLLISION_TEST_HOLD_MS: "5000" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout!.on("data", (d: Buffer) => { output += d.toString(); });
  proc.stderr!.on("data", (d: Buffer) => { output += d.toString(); });

  await waitFor(
    () => /Temporary fixture: (\/tmp\/repl-collision-test-[^\s]+)/.test(output) &&
      output.includes("Waiting for every route to register"),
    10000,
    "collision harness fixture creation",
  );
  const match = output.match(/Temporary fixture: (\/tmp\/repl-collision-test-[^\s]+)/);
  assert.ok(match, "fixture path must be logged");
  const fixtureDir = match[1];

  proc.kill("SIGTERM");
  const code = await new Promise<number>((resolvePromise) => {
    proc.on("close", (exitCode: number | null) => resolvePromise(exitCode ?? 1));
  });
  assert.equal(code, 143, `expected SIGTERM exit 143, got ${code}: ${output}`);
  assert.equal(existsSync(fixtureDir), false, "collision harness must remove its temporary fixture on SIGTERM");
});

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  console.error("Failed tests:", failures);
  process.exit(1);
}
console.log("All version-2 validation lease and standing recovery tests passed.");

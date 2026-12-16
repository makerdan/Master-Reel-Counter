#!/usr/bin/env node
/**
 * Deterministic smoke checks for canonical Port Authority read-only inventory,
 * production guards, and source port-reference scanning.
 * Uses only isolated ephemeral ports and child processes.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  findHardcodedPortReferences,
  scanExecutableSource,
} from "./port-reference-scan.mjs";

const root = resolve(import.meta.dirname, "..");
const inventoryScript = resolve(root, "scripts/free-ports.mjs");

// 1. Source scan: project executable sources must not pin service ports.
const projectScan = scanExecutableSource(root);
assert.deepEqual(projectScan.findings, [], "project executable sources must not pin service ports");

assert.deepEqual(
  findHardcodedPortReferences(
    "server.listen(5000); server.listen('5001'); fetch('http://0.0.0.0:5002/api/healthz')",
  ),
  ["listen(5000", "listen('5001'", "0.0.0.0:5002"],
);
assert.deepEqual(
  findHardcodedPortReferences(
    "server.listen(Number(process.env.PORT)); server.listen(0); fetch(`http://localhost:${port}`)",
  ),
  [],
);

function run(command, args, env = {}) {
  return new Promise((resolvePromise) => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_ENV;
    delete cleanEnv.REPLIT_DEPLOYMENT;
    delete cleanEnv.FREE_PORTS_DISABLE;
    delete cleanEnv.FREE_PORTS_RUNNING;
    const child = spawn(command, args, {
      cwd: root,
      env: { ...cleanEnv, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("close", (code) => {
      let json = null;
      for (const line of stdout.trim().split("\n").reverse()) {
        try {
          json = JSON.parse(line);
          break;
        } catch {
          // Ignore non-JSON lines.
        }
      }
      resolvePromise({ code: code ?? 1, stdout, stderr, output: stdout + stderr, json });
    });
  });
}

function canConnect(port) {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolvePromise(true);
    });
    socket.once("error", () => resolvePromise(false));
  });
}

// 2. Argument validation and default read-only guardrails.
const missing = await run(process.execPath, [inventoryScript]);
assert.equal(missing.code, 2, "missing port must be rejected");
assert.equal(missing.json?.state, "INVALID");

const invalid = await run(process.execPath, [inventoryScript, "not-a-port"]);
assert.equal(invalid.code, 2, "invalid port must be rejected");
assert.equal(invalid.json?.state, "INVALID");

const outOfRange = await run(process.execPath, [inventoryScript, "65536"]);
assert.equal(outOfRange.code, 2, "out-of-range port must be rejected");
assert.equal(outOfRange.json?.state, "INVALID");

const unauthorizedAction = await run(process.execPath, [inventoryScript, "--authorized-cleanup", "9"]);
assert.equal(unauthorizedAction.code, 2, "core inventory must reject reclaim options");
assert.equal(unauthorizedAction.json?.state, "INVALID");

// 3. Production guards and REPLIT_ENVIRONMENT=production admission.
const prodNodeEnv = await run(process.execPath, [inventoryScript, "--dry-run", "9"], {
  NODE_ENV: "production",
});
assert.equal(prodNodeEnv.code, 2, "NODE_ENV=production must be prohibited");
assert.equal(prodNodeEnv.json?.state, "PROHIBITED");

const prodDeployment = await run(process.execPath, [inventoryScript, "--dry-run", "9"], {
  REPLIT_DEPLOYMENT: "1",
});
assert.equal(prodDeployment.code, 2, "REPLIT_DEPLOYMENT=1 must be prohibited");
assert.equal(prodDeployment.json?.state, "PROHIBITED");

const devWorkspacePlatformMarker = await run(process.execPath, [inventoryScript, "--dry-run", "9"], {
  REPLIT_ENVIRONMENT: "production",
});
assert.equal(
  devWorkspacePlatformMarker.code,
  0,
  `REPLIT_ENVIRONMENT=production must be admitted on this host: ${devWorkspacePlatformMarker.output}`,
);
assert.equal(devWorkspacePlatformMarker.json?.state, "FREE");

// 4. Disabled/recursive invocation must return SKIPPED (exit 3), never FREE.
const disabled = await run(process.execPath, [inventoryScript, "--dry-run", "9"], {
  FREE_PORTS_DISABLE: "1",
});
assert.equal(disabled.code, 3, "FREE_PORTS_DISABLE=1 must return SKIPPED");
assert.equal(disabled.json?.state, "SKIPPED");

const recursive = await run(process.execPath, [inventoryScript, "--dry-run", "9"], {
  FREE_PORTS_RUNNING: "1",
});
assert.equal(recursive.code, 3, "FREE_PORTS_RUNNING=1 must return SKIPPED");
assert.equal(recursive.json?.state, "SKIPPED");

// 5. Read-only inventory on an occupied port must return PROTECTED_BUSY (exit 3)
//    without signaling the pre-existing listener, and live reclaim must stay
//    blocked because host-capabilities.mjs is deliberately unavailable.
const listenerCode = [
  "const net=require('node:net');",
  "const s=net.createServer((socket)=>{socket.on('error',()=>{});socket.end('ok');});",
  "s.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({pid:process.pid,port:s.address().port})));",
  "setInterval(()=>{},1000);",
].join("");
const listener = spawn(process.execPath, ["-e", listenerCode], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
});
let listenerOutput = "";
listener.stdout.on("data", (data) => { listenerOutput += data; });

const fixtureDir = mkdtempSync(join(tmpdir(), "pa-inventory-test-"));
try {
  const { pid, port } = await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error("listener did not bind")), 5000);
    listener.stdout.on("data", () => {
      for (const line of listenerOutput.split("\n")) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.pid && parsed.port) {
            clearTimeout(timer);
            resolvePromise(parsed);
            return;
          }
        } catch {
          // Wait for complete JSON line.
        }
      }
    });
  });

  const busy = await run(process.execPath, [inventoryScript, "--dry-run", String(port)]);
  assert.equal(busy.code, 3, `occupied port must return PROTECTED_BUSY (exit 3): ${busy.output}`);
  assert.equal(busy.json?.state, "PROTECTED_BUSY");
  assert.ok(
    Array.isArray(busy.json?.holders) && busy.json.holders.some((h) => h.pid === pid),
    "PROTECTED_BUSY must report the exact listener PID",
  );
  assert.equal(listener.exitCode, null, "read-only inventory must never signal pre-existing listeners");
  assert.equal(await canConnect(port), true, "pre-existing listener must remain connectable");

  // Attempt live reclaim via --advanced --authorized-cleanup: must fail closed
  // because host-capabilities.mjs is deliberately unavailable.
  const statRaw = readFileSync(`/proc/${pid}/stat`, "utf8");
  const startTime = statRaw.slice(statRaw.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
  const bootId = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  const manifestPath = join(fixtureDir, "manifest.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 2,
      bootId,
      expiresAt: Date.now() + 60_000,
      authorizationReference: "test-only-unconfigured",
      ports: [port],
      processes: [{ pid, startTime }],
      runBinding: {
        taskId: "fixture-task",
        approvedPlanBinding: "fixture-plan",
        runId: "fixture-run",
      },
      allowOwnTree: true,
    }),
    { mode: 0o600 },
  );

  const blockedReclaim = await run(process.execPath, [
    inventoryScript,
    "--advanced",
    "--authorized-cleanup",
    "--include-own-tree",
    "--ownership-manifest",
    manifestPath,
    String(port),
  ]);
  assert.equal(
    blockedReclaim.code,
    4,
    `unconfigured live reclaim must fail closed with UNKNOWN (exit 4): ${blockedReclaim.output}`,
  );
  assert.equal(blockedReclaim.json?.state, "UNKNOWN");
  assert.match(blockedReclaim.output, /HOST_ATTESTATION_UNAVAILABLE/);
  assert.equal(listener.exitCode, null, "blocked reclaim must not signal the listener");
  assert.equal(await canConnect(port), true, "listener must survive blocked reclaim");
} finally {
  if (listener.exitCode === null) {
    listener.kill("SIGTERM");
    await new Promise((resolvePromise) => listener.once("close", resolvePromise));
  }
  rmSync(fixtureDir, { recursive: true, force: true });
}

console.log(
  "[port-authority-test] PASS: read-only inventory, production guards, unavailable live reclaim, and source-scan guards verified.",
);

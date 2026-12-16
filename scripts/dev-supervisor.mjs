#!/usr/bin/env node

import { spawn } from "node:child_process";
import http from "node:http";
import { resolve } from "node:path";

const portValue = process.env.PORT;
const port =
  portValue && /^\d+$/.test(portValue) ? Number(portValue) : Number.NaN;
const startupTimeoutMs = Number.parseInt(
  process.env.DEV_STARTUP_TIMEOUT_MS ?? "30000",
  10,
);
const stopGraceMs = Number.parseInt(
  process.env.DEV_STOP_GRACE_MS ?? "3000",
  10,
);
const stopKillMs = Number.parseInt(
  process.env.DEV_STOP_KILL_MS ?? "5000",
  10,
);
const healthPath = process.env.DEV_HEALTH_PATH ?? "/api/healthz";
const testEntry =
  process.env.NODE_ENV === "test" ? process.env.DEV_SUPERVISOR_ENTRY : undefined;
const entry = testEntry ? resolve(testEntry) : resolve("server/index.ts");
const tsxCli = resolve("node_modules", "tsx", "dist", "cli.mjs");

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("[dev-supervisor] PORT must be set to an integer from 1 to 65535.");
  process.exit(2);
}

if (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1000) {
  console.error("[dev-supervisor] DEV_STARTUP_TIMEOUT_MS must be at least 1000.");
  process.exit(2);
}

if (!Number.isInteger(stopGraceMs) || stopGraceMs < 100) {
  console.error("[dev-supervisor] DEV_STOP_GRACE_MS must be at least 100.");
  process.exit(2);
}

if (!Number.isInteger(stopKillMs) || stopKillMs < 100) {
  console.error("[dev-supervisor] DEV_STOP_KILL_MS must be at least 100.");
  process.exit(2);
}

let child;
let childGroupId = null;
let stopping = false;
let stopPromise = null;
const recentCrashes = [];

function wait(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function runInventory() {
  return new Promise((resolvePromise, reject) => {
    const processHandle = spawn(
      process.execPath,
      [resolve("scripts/free-ports.mjs"), "--dry-run", String(port)],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      },
    );
    let stdout = "";
    let stderr = "";
    processHandle.stdout.on("data", (chunk) => { stdout += chunk; });
    processHandle.stderr.on("data", (chunk) => { stderr += chunk; });
    processHandle.once("error", reject);
    processHandle.once("exit", (code, signal) => {
      let parsed = null;
      for (const line of stdout.trim().split("\n").reverse()) {
        try {
          parsed = JSON.parse(line);
          break;
        } catch {
          // Ignore non-JSON lines.
        }
      }
      resolvePromise({ code: code ?? 1, signal, stdout, stderr, parsed });
    });
  });
}

function probe() {
  return new Promise((resolvePromise) => {
    const request = http.get(
      {
        host: "127.0.0.1",
        port,
        path: healthPath,
        timeout: 1000,
        headers: { accept: "application/json" },
      },
      (response) => {
        const statusCode = response.statusCode ?? 0;
        const contentType = String(response.headers["content-type"] ?? "").toLowerCase();
        if (statusCode !== 200) {
          response.resume();
          resolvePromise(false);
          return;
        }
        if (healthPath === "/api/healthz" && !contentType.includes("application/json")) {
          response.resume();
          resolvePromise(false);
          return;
        }
        const chunks = [];
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes <= 65536) chunks.push(chunk);
        });
        response.on("end", () => {
          if (bytes > 65536) {
            resolvePromise(false);
            return;
          }
          if (healthPath === "/api/healthz") {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              resolvePromise(body?.ok === true);
            } catch {
              resolvePromise(false);
            }
            return;
          }
          resolvePromise(true);
        });
        response.once("error", () => resolvePromise(false));
      },
    );
    request.once("timeout", () => {
      request.destroy();
      resolvePromise(false);
    });
    request.once("error", () => resolvePromise(false));
  });
}

async function waitUntilReady(processHandle) {
  const deadline = Date.now() + startupTimeoutMs;
  while (!stopping && processHandle.exitCode === null && Date.now() < deadline) {
    if (await probe()) return true;
    await wait(250);
  }
  return false;
}

function restartDelay() {
  const cutoff = Date.now() - 60_000;
  while (recentCrashes[0] < cutoff) recentCrashes.shift();
  recentCrashes.push(Date.now());
  return Math.min(500 * 2 ** (recentCrashes.length - 1), 10_000);
}

function processGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(process.platform !== "win32" ? -pgid : pgid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function signalOwnedGroup(pgid, signal) {
  if (!Number.isInteger(pgid) || pgid <= 0) return;
  try {
    process.kill(process.platform !== "win32" ? -pgid : pgid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") {
      try {
        child?.kill(signal);
      } catch {
        // Child may already have exited.
      }
    }
  }
}

async function stopChild(signal = "SIGTERM") {
  if (stopPromise) return stopPromise;
  const targetChild = child;
  const targetGroup = childGroupId;
  if (!targetChild && !targetGroup) return;

  stopPromise = (async () => {
    if (targetGroup) {
      signalOwnedGroup(targetGroup, signal);
    } else if (targetChild && targetChild.exitCode === null) {
      try {
        targetChild.kill(signal);
      } catch {
        // Child may already have exited.
      }
    }

    const graceDeadline = Date.now() + stopGraceMs;
    while (
      Date.now() < graceDeadline &&
      ((targetChild && targetChild.exitCode === null) ||
        (targetGroup && processGroupAlive(targetGroup)))
    ) {
      await wait(50);
    }

    const stillRunning =
      (targetChild && targetChild.exitCode === null) ||
      (targetGroup && processGroupAlive(targetGroup));
    if (stillRunning) {
      console.error(
        `[dev-supervisor] Owned server process group ${targetGroup ?? targetChild?.pid ?? "unknown"} survived ${signal}; sending SIGKILL.`,
      );
      if (targetGroup) {
        signalOwnedGroup(targetGroup, "SIGKILL");
      } else if (targetChild && targetChild.exitCode === null) {
        try {
          targetChild.kill("SIGKILL");
        } catch {
          // Child may already have exited.
        }
      }
      const killDeadline = Date.now() + stopKillMs;
      while (
        Date.now() < killDeadline &&
        ((targetChild && targetChild.exitCode === null) ||
          (targetGroup && processGroupAlive(targetGroup)))
      ) {
        await wait(50);
      }
    }
  })();

  try {
    await stopPromise;
  } finally {
    stopPromise = null;
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[dev-supervisor] ${signal} received; stopping owned server process group.`);
    void stopChild(signal);
  });
}

async function main() {
  while (!stopping) {
    const inventory = await runInventory();
    if (inventory.code === 2) {
      const reason = inventory.parsed?.reason ?? (inventory.stderr.trim() || "prohibited or invalid runtime context");
      console.error(`[dev-supervisor] Refusing to start: ${reason}`);
      process.exit(2);
    }
    if (inventory.code !== 0) {
      const state = inventory.parsed?.state ?? `exit ${inventory.code}`;
      const reason = inventory.parsed?.reason ?? "port unavailable";
      const delay = restartDelay();
      console.error(
        `[dev-supervisor] Port ${port} read-only inventory returned ${state} (${reason}); pre-existing listeners are not signaled. Retrying in ${delay}ms.`,
      );
      await wait(delay);
      continue;
    }

    console.log(`[dev-supervisor] Starting development server on port ${port}.`);
    child = spawn(process.execPath, [tsxCli, entry], {
      stdio: "inherit",
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        NODE_ENV: testEntry ? "test" : "development",
        PORT: String(port),
      },
    });
    childGroupId = child.pid ?? null;

    const exit = new Promise((resolvePromise) => {
      child.once("error", (error) => resolvePromise({ error }));
      child.once("exit", (code, signal) => resolvePromise({ code, signal }));
    });

    const ready = await waitUntilReady(child);
    if (!ready && !stopping && child.exitCode === null) {
      console.error(
        `[dev-supervisor] Server did not pass health check (${healthPath}) within ${startupTimeoutMs}ms; stopping owned server process group.`,
      );
      await stopChild("SIGTERM");
    } else if (ready) {
      console.log(`[dev-supervisor] Server ready on port ${port}.`);
    }

    const result = await exit;
    if (childGroupId && processGroupAlive(childGroupId)) {
      await stopChild("SIGTERM");
    }
    child = undefined;
    childGroupId = null;
    if (stopping) break;

    const delay = restartDelay();
    const reason =
      "error" in result
        ? result.error.message
        : `exit ${result.code ?? "null"}${result.signal ? ` (${result.signal})` : ""}`;
    console.error(
      `[dev-supervisor] Server stopped unexpectedly: ${reason}; restarting in ${delay}ms.`,
    );
    await wait(delay);
  }
}

main().catch((error) => {
  console.error("[dev-supervisor] Fatal supervisor error:", error);
  process.exitCode = 1;
});

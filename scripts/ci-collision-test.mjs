#!/usr/bin/env node
/**
 * ci-collision-test.mjs — Concurrent-trigger smoke test for the version-2 validation lock.
 *
 * Validates the CI route and lock contract:
 *
 * Part 1 — Route contract:
 *   Requires exact package-script chains for CI, every tier, and e2e, plus an
 *   exact compatibility route for scripts/ci.sh.
 *
 * Part 2 — Held-lock route test:
 *   Holds fixture-owned version-2 locks while every supported entry route starts,
 *   verifies each route registers a waiter manifest behind the held lock without
 *   prematurely acquiring, then releases the holders and verifies every route
 *   acquires and exits 0.
 *
 * Run:  node scripts/ci-collision-test.mjs
 *       node scripts/ci-collision-test.mjs --non-smoke
 */

import { spawn, spawnSync } from "child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const PKG_PATH = resolve(ROOT, "package.json");
const LOCK_SCRIPT = resolve(ROOT, "scripts/validation-lock.mjs");

function isolatedValidationEnvironment(base = process.env) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    if (
      key === "TASK_PLAN_FILE" ||
      key === "TASK_ID" ||
      key === "VALIDATION_MANIFEST_PATH" ||
      key === "CI_SMOKE_TEST" ||
      key === "CI_COLLISION_TEST_HOLD_MS" ||
      key === "NODE_ENV" ||
      key === "REPLIT_DEPLOYMENT" ||
      key.startsWith("SERIAL_LOCK_") ||
      key.startsWith("VALIDATION_LOCK_")
    ) {
      delete env[key];
    }
  }
  return env;
}

function parseJsonLines(output) {
  const records = [];
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return records;
}

function countWaiters(dir) {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

async function runNonSmokeReentrancyRegression() {
  console.log("[ci-collision-test] Non-smoke mode: reaching a manifest step through a nested tier…");

  const fixtureDir = mkdtempSync("/tmp/repl-validation-reentrancy-");
  const manifestPath = join(fixtureDir, "manifest.json");
  const probeCommand = [
    process.execPath,
    "-e",
    "console.log('[validation-regression] nested manifest probe reached');",
  ];
  writeFileSync(manifestPath, JSON.stringify({
    version: 1,
    tiers: {
      "test-fast": {
        packageScript: "npm run test-fast",
        resource: "validation",
        priority: 1,
        timeoutMs: 30_000,
        steps: [{ name: "nested-manifest-probe", command: probeCommand }],
      },
      "test-heavy": {
        packageScript: "npm run test-heavy",
        resource: "validation",
        priority: 3,
        timeoutMs: 30_000,
        // This tier is intentionally nested under the outer test-heavy lock,
        // but it is not a second task-plan execution. Keep the verified v2
        // lock context so validation-lock can take its nested sibling slot
        // while clearing the inherited plan so the nested test-fast request
        // cannot mismatch the outer tier.
        steps: [{
          name: "nested-tier",
          command: ["env", "-u", "TASK_PLAN_FILE", "-u", "TASK_ID", "npm", "run", "test-fast"],
        }],
      },
    },
  }, null, 2));

  const fixtureEnv = {
    ...isolatedValidationEnvironment(),
    VALIDATION_MANIFEST_PATH: manifestPath,
    VALIDATION_LOCK_FILE: join(fixtureDir, "validation.lock"),
    VALIDATION_LOCK_WAITERS_DIR: join(fixtureDir, "waiters"),
    VALIDATION_LOCK_POLL_MS: "50",
    VALIDATION_LOCK_TIMEOUT_MS: "10000",
    CI_SMOKE_TEST: "",
  };

  const result = spawnSync(
    process.execPath,
    [resolve(ROOT, "scripts/run-tier.mjs"), "test-heavy", "--allow-no-plan"],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: fixtureEnv,
    },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const acquired = parseJsonLines(output).filter(
    (event) => event.tool === "validation-lock" && event.state === "ACQUIRED",
  );
  const checks = [
    [result.status === 0, `nested validation exited 0 (got ${result.status})`],
    [output.includes("[validation] Step: nested-tier"), "outer run reached its manifest step"],
    [output.includes("[validation] Step: nested-manifest-probe"), "nested tier reached its manifest step"],
    [output.includes("no task plan is in force"), "nested tier did not inherit the outer task plan"],
    [acquired.some((event) => event.resource === "validation" && event.nested === false), "outer tier acquired the root validation lease"],
    [acquired.some((event) => event.resource === "validation" && event.nested === true), "nested tier used the verified v2 ancestor reentry path"],
    [output.match(/\[validation\] Step: nested-manifest-probe/g)?.length === 1, "nested manifest step ran exactly once"],
  ];
  for (const [passed, message] of checks) {
    if (!passed) {
      console.error(`  FAIL: ${message}`);
      console.error(output);
      rmSync(fixtureDir, { recursive: true, force: true });
      process.exit(1);
    }
    console.log(`  PASS: ${message}`);
  }
  rmSync(fixtureDir, { recursive: true, force: true });
  console.log("[ci-collision-test] Non-smoke reentrancy regression passed.");
}

if (process.argv.includes("--non-smoke")) {
  await runNonSmokeReentrancyRegression();
  process.exit(0);
}

// ── Part 1: Integration check ─────────────────────────────────────────────────

console.log(
  "[ci-collision-test] Part 1: Verifying validation entrypoints match their exact lock contract…"
);

const pkg = JSON.parse(readFileSync(PKG_PATH, "utf8"));
const scripts = pkg.scripts ?? {};
const tierRegistryPath = resolve(ROOT, ".agents/skills/validation-tiers/tiers.json");
const tierRegistry = JSON.parse(readFileSync(tierRegistryPath, "utf8"));
const tierNames = Object.keys(tierRegistry.tiers ?? {});
let integrationOk = true;

const expectedRoutes = {
  ci: "npm run test-heavy",
  ...Object.fromEntries(
    tierNames.map((tier) => [
      tier,
      `node scripts/run-tier.mjs ${tier} --allow-no-plan`,
    ]),
  ),
  "test:e2e": "VALIDATION_LOCK_TIMEOUT_MS=${VALIDATION_LOCK_TIMEOUT_MS:-600000} VALIDATION_LOCK_MAX_HOLD_MS=${VALIDATION_LOCK_MAX_HOLD_MS:-900000} node scripts/validation-lock.mjs --advanced --resource e2e-port --priority 3 -- node scripts/run-typechecked-playwright.mjs",
};
for (const [name, expected] of Object.entries(expectedRoutes)) {
  const script = scripts[name] ?? "";
  if (script !== expected) {
    console.error(
      `  FAIL: npm run ${name} must be exactly "${expected}" (got: "${script}")`
    );
    integrationOk = false;
  } else {
    console.log(`  PASS: npm run ${name} → ${expected}`);
  }
}

const ciShell = readFileSync(resolve(ROOT, "scripts/ci.sh"), "utf8");
const ciShellCommands = ciShell
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
if (
  ciShellCommands.length !== 2 ||
  ciShellCommands[0] !== "set -euo pipefail" ||
  ciShellCommands[1] !== "exec npm run test-heavy"
) {
  console.error(
    `  FAIL: scripts/ci.sh must only enable strict shell mode and exec the canonical test-heavy route (got: ${JSON.stringify(ciShellCommands)})`,
  );
  integrationOk = false;
} else {
  console.log("  PASS: scripts/ci.sh → execs the canonical test-heavy route");
}

if (!integrationOk) {
  console.error("\n[ci-collision-test] Part 1 FAILED. Aborting.");
  process.exit(1);
}

// ── Part 2: Exercise each route behind isolated held version-2 locks ──────────

console.log(
  "\n[ci-collision-test] Part 2: Holding fixture locks while every supported route queues…"
);

let FIXTURE_DIR = null;
const children = [];
let interruptedSignal = null;
let resolveInterruption;
const interruption = new Promise((resolvePromise) => {
  resolveInterruption = resolvePromise;
});

function cleanupFixture() {
  if (!FIXTURE_DIR) return;
  try {
    rmSync(FIXTURE_DIR, { recursive: true, force: true });
  } catch (error) {
    console.error(
      `[ci-collision-test] WARNING: unable to remove temporary fixture: ${error.message}`,
    );
  }
}

function signalExitCode(signal) {
  return 128 + ({ SIGINT: 2, SIGTERM: 15 }[signal] ?? 1);
}

function signalChild(proc, signal) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (process.platform !== "win32" && proc.pid) {
      process.kill(-proc.pid, signal);
    } else {
      proc.kill(signal);
    }
  } catch {
    // The child may have exited between the state check and the signal.
  }
}

const handleInterruption = (signal) => {
  if (interruptedSignal) return;
  interruptedSignal = signal;
  resolveInterruption(signal);
  for (const child of children) signalChild(child, signal);
};
const handleSigint = () => handleInterruption("SIGINT");
const handleSigterm = () => handleInterruption("SIGTERM");
process.once("SIGINT", handleSigint);
process.once("SIGTERM", handleSigterm);

FIXTURE_DIR = mkdtempSync("/tmp/repl-collision-test-");
const VALIDATION_LOCK_PATH = join(FIXTURE_DIR, "validation.lock");
const VALIDATION_WAITERS_DIR = join(FIXTURE_DIR, "validation-waiters");
const E2E_LOCK_PATH = join(FIXTURE_DIR, "e2e-port.lock");
const E2E_WAITERS_DIR = join(FIXTURE_DIR, "e2e-waiters");
console.log(`[ci-collision-test] Temporary fixture: ${FIXTURE_DIR}`);

const baseEnv = isolatedValidationEnvironment();
const validationEnv = {
  ...baseEnv,
  VALIDATION_LOCK_FILE: VALIDATION_LOCK_PATH,
  VALIDATION_LOCK_WAITERS_DIR: VALIDATION_WAITERS_DIR,
  VALIDATION_LOCK_POLL_MS: "50",
  VALIDATION_LOCK_TIMEOUT_MS: "60000",
  VALIDATION_LOCK_MAX_HOLD_MS: "60000",
  CI_SMOKE_TEST: "1",
};
const e2eEnv = {
  ...baseEnv,
  VALIDATION_LOCK_FILE: E2E_LOCK_PATH,
  VALIDATION_LOCK_WAITERS_DIR: E2E_WAITERS_DIR,
  VALIDATION_LOCK_POLL_MS: "50",
  VALIDATION_LOCK_TIMEOUT_MS: "60000",
  VALIDATION_LOCK_MAX_HOLD_MS: "120000",
};

function capture(proc) {
  let out = "";
  proc.stdout?.on("data", (d) => { out += d.toString(); });
  proc.stderr?.on("data", (d) => { out += d.toString(); });
  const done = new Promise((res) =>
    proc.on("close", (code, signal) =>
      res({ code: code ?? signalExitCode(signal), signal })
    )
  );
  return {
    done,
    get output() {
      return out;
    },
  };
}

const holdMs = Number.parseInt(process.env.CI_COLLISION_TEST_HOLD_MS ?? "0", 10);
const releaseHolderPath = join(FIXTURE_DIR, "release-holder");
const holderWaitScript =
  `const fs=require("node:fs");const started=Date.now();` +
  `const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseHolderPath)})||Date.now()-started>15000)clearInterval(timer)},25);`;

function spawnHolder(resource, env) {
  const proc = spawn(
    process.execPath,
    [
      LOCK_SCRIPT,
      "--advanced",
      "--resource", resource,
      "--priority", "1",
      "--",
      process.execPath,
      "-e",
      holderWaitScript,
    ],
    {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  children.push(proc);
  return { proc, capture: capture(proc) };
}

const validationHolder = spawnHolder("validation", validationEnv);
const e2eHolder = spawnHolder("e2e-port", e2eEnv);

const validationRoutes = [
  ...tierNames.map((tier) => ({
    name: `npm run ${tier}`,
    command: "npm",
    args: ["run", tier],
    env: validationEnv,
  })),
  { name: "npm run ci", command: "npm", args: ["run", "ci"], env: validationEnv },
  { name: "scripts/ci.sh", command: "bash", args: ["scripts/ci.sh"], env: validationEnv },
];
const e2eRoutes = [
  {
    name: "npm run test:e2e",
    command: "npm",
    args: ["run", "test:e2e", "--", "--help"],
    env: e2eEnv,
  },
];
const routes = [...validationRoutes, ...e2eRoutes];
const routeCaptures = [];
let holdersAcquired = false;
let allRoutesWaited = false;
let prematureAcquire = false;
let exitCode = 0;

try {
  holdersAcquired = await Promise.race([
    new Promise((resolvePromise) => {
      const deadline = Date.now() + 8000;
      const poll = setInterval(() => {
        const valReady = validationHolder.capture.output.includes('"state":"ACQUIRED"');
        const e2eReady = e2eHolder.capture.output.includes('"state":"ACQUIRED"');
        if (valReady && e2eReady) {
          clearInterval(poll);
          resolvePromise(true);
        } else if (
          Date.now() >= deadline ||
          validationHolder.proc.exitCode !== null ||
          e2eHolder.proc.exitCode !== null
        ) {
          clearInterval(poll);
          resolvePromise(false);
        }
      }, 20);
    }),
    interruption.then(() => false),
  ]);

  for (const route of routes) {
    const proc = spawn(route.command, route.args, {
      cwd: ROOT,
      env: route.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    children.push(proc);
    routeCaptures.push({ ...route, proc, capture: capture(proc) });
    if (interruptedSignal) signalChild(proc, interruptedSignal);
  }

  console.log("[ci-collision-test] All validation entry routes spawned.");
  console.log("[ci-collision-test] Waiting for every route to register in its waiter queue…");
  allRoutesWaited = await Promise.race([
    new Promise((resolvePromise) => {
      const deadline = Date.now() + 10000;
      const poll = setInterval(() => {
        const valQueued = countWaiters(VALIDATION_WAITERS_DIR) >= validationRoutes.length;
        const e2eQueued = countWaiters(E2E_WAITERS_DIR) >= e2eRoutes.length;
        if (routeCaptures.some(({ capture: captured }) => captured.output.includes('"state":"ACQUIRED"'))) {
          prematureAcquire = true;
          clearInterval(poll);
          resolvePromise(false);
          return;
        }
        if (valQueued && e2eQueued) {
          clearInterval(poll);
          resolvePromise(true);
        } else if (
          Date.now() >= deadline ||
          routeCaptures.some(({ proc }) => proc.exitCode !== null)
        ) {
          clearInterval(poll);
          resolvePromise(false);
        }
      }, 25);
    }),
    interruption.then(() => false),
  ]);

  if (holdMs > 0 && !interruptedSignal) {
    await Promise.race([
      new Promise((resolvePromise) => setTimeout(resolvePromise, holdMs)),
      interruption,
    ]);
  }

  if (!interruptedSignal) writeFileSync(releaseHolderPath, "release\n");
  const routeResults = await Promise.all(routeCaptures.map(({ capture: captured }) => captured.done));
  const [valHolderResult, e2eHolderResult] = await Promise.all([
    validationHolder.capture.done,
    e2eHolder.capture.done,
  ]);

  if (!interruptedSignal) {
    let allPassed = true;

    function check(condition, message) {
      if (!condition) {
        allPassed = false;
        console.error(`  FAIL: ${message}`);
      } else {
        console.log(`  PASS: ${message}`);
      }
    }

    check(holdersAcquired, "fixture-owned holders acquired both isolated locks first");
    check(valHolderResult.code === 0, `validation fixture holder exited 0 (got ${valHolderResult.code})`);
    check(e2eHolderResult.code === 0, `e2e-port fixture holder exited 0 (got ${e2eHolderResult.code})`);
    check(!prematureAcquire, "no route acquired its lock before the fixture holder released");
    check(allRoutesWaited, "every supported entry route queued in its isolated waiter directory");
    for (const [index, route] of routeCaptures.entries()) {
      const { code } = routeResults[index];
      const output = route.capture.output;
      check(code === 0, `${route.name} exited 0 after the fixture lock was released (got ${code})`);
      check(
        output.includes('"state":"ACQUIRED"'),
        `${route.name} confirmed it acquired the canonical version-2 fixture lock`,
      );
      check(
        output.includes('"state":"FINISHED"'),
        `${route.name} confirmed clean version-2 lease release`,
      );
    }

    if (!allPassed) {
      console.error("\n[ci-collision-test] FAILED. Captured output:");
      console.error("\n--- validation holder output ---");
      console.error(validationHolder.capture.output || "(empty)");
      console.error("\n--- e2e-port holder output ---");
      console.error(e2eHolder.capture.output || "(empty)");
      for (const route of routeCaptures) {
        console.error(`\n--- ${route.name} output ---`);
        console.error(route.capture.output || "(empty)");
      }
      exitCode = 1;
    }
  }
} finally {
  if (FIXTURE_DIR && !interruptedSignal) {
    try {
      writeFileSync(releaseHolderPath, "release\n");
    } catch {
      // Fixture cleanup or an early startup failure may already have removed it.
    }
  }
  cleanupFixture();
  process.removeListener("SIGINT", handleSigint);
  process.removeListener("SIGTERM", handleSigterm);
}

if (interruptedSignal) {
  console.error(`[ci-collision-test] Interrupted by ${interruptedSignal}.`);
  process.exit(signalExitCode(interruptedSignal));
}
if (exitCode !== 0) process.exit(exitCode);

console.log(
  "\n[ci-collision-test] All assertions passed. Version-2 validation lease collision prevention is working correctly."
);

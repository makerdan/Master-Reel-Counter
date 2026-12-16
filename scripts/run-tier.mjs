#!/usr/bin/env node
/**
 * Execute a registered validation tier.
 *
 * This is an ungated workload runner, retained for application CI.
 * Explicit independent CI workloads are not task-validation evidence.
 * Task context routes through the Unified runner; it cannot use --execute
 * or --allow-no-plan to evade admission.
 */

import { readFileSync } from "fs";
import { spawn, spawnSync } from "child_process";
import { resolve } from "path";
import { loadTiers } from "./lib/tiers.mjs";

const root = resolve(import.meta.dirname, "..");
const executeOnly = process.argv.includes("--execute");
const executeIndex = process.argv.indexOf("--execute");
const requested = executeOnly ? process.argv[executeIndex + 1] : process.argv[2];
if (process.env.TASK_PLAN_FILE || process.env.TASK_ID) {
  const gate = spawnSync(process.execPath, [
    resolve(root, "scripts/unified-gate.mjs"), "run", "--tier", requested ?? "",
    ...(process.env.TASK_ID ? ["--id", process.env.TASK_ID] : []),
  ], { cwd: root, stdio: "inherit", env: process.env });
  process.exit(gate.status ?? 2);
}
const manifestPath = process.env.VALIDATION_MANIFEST_PATH ??
  resolve(root, "docs/validation/manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const localTiers = loadTiers();
const manifestEntry = manifest.tiers[requested];
const localEntry = localTiers[requested];
const entry = manifestEntry ?? (localEntry ? {
  packageScript: `npm run ${requested}`,
  resource: "validation",
  priority: localEntry.serial ? 2 : 1,
  timeoutMs: localEntry.serial ? 300000 : 180000,
  steps: localEntry.steps.map((step) => ({
    name: step.name,
    kind: step.kind,
    command: step.command,
  })),
} : undefined);

if (!entry) {
  console.error(`[validation] ERROR: unknown tier '${requested ?? ""}'.`);
  process.exit(2);
}

function requireIndependentWorkload() {
  if (process.env.TASK_PLAN_FILE) {
    console.error("[validation] Task context must use the Unified bound-tier runner.");
    process.exit(2);
  } else {
    console.log("[validation] independent workload; no task plan is in force");
  }
}

if (!executeOnly) {
  try {
    requireIndependentWorkload();
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const resourceName = entry.resource ?? "validation";
  const executionBudgetMs = String(entry.timeoutMs ?? 300000);
  const queueBudgetMs = process.env.VALIDATION_LOCK_TIMEOUT_MS ?? "600000";
  const lockFile = process.env.VALIDATION_LOCK_FILE ??
    resolve(root, ".local", `validation-lock-${resourceName}.lock`);
  const lockArgs = [
    resolve(root, "scripts/validation-lock.mjs"),
    "--advanced",
    "--resource", resourceName,
    "--priority", String(entry.priority ?? 2),
    "--",
    process.execPath,
    resolve(root, "scripts/run-tier.mjs"),
    "--execute",
    requested,
  ];
  const child = spawnSync(process.execPath, lockArgs, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      VALIDATION_LOCK_FILE: lockFile,
      VALIDATION_LOCK_TIMEOUT_MS: queueBudgetMs,
      VALIDATION_LOCK_MAX_HOLD_MS: executionBudgetMs,
    },
  });
  process.exit(child.status ?? 1);
}

console.log(`[validation] Running ${requested} (budget ${entry.timeoutMs ?? "unbounded"}ms starts after lock acquisition).`);
if (process.env.CI_SMOKE_TEST === "1") {
  console.log("[validation] CI_SMOKE_TEST=1 — lock acquisition smoke mode; steps intentionally skipped.");
  process.exit(0);
}

// A manifest step may intentionally invoke another registered tier (for
// example, the CI alias). The outer validation-lock process owns the resource
// and places a verified v2 context key for its canonical lock path in the
// environment. Keep only that context key for child steps: validation-lock.mjs
// verifies the ancestor lease chain before taking the nested reentry path.
// Contexts for other resources and legacy PID-only markers must not cross the
// manifest boundary.
const stepEnv = { ...process.env };
const resourceName = String(entry.resource ?? "validation");
for (const key of Object.keys(stepEnv)) {
  if (
    key === "SERIAL_LOCK_HOLDER_PID" ||
    key === "VALIDATION_LOCK_HELD_PID" ||
    key.startsWith("VALIDATION_LOCK_HELD_PID_")
  ) {
    delete stepEnv[key];
  } else if (key.startsWith("VALIDATION_LOCK_CONTEXT_")) {
    try {
      const parsed = JSON.parse(stepEnv[key] ?? "");
      if (parsed?.resource !== resourceName) delete stepEnv[key];
    } catch {
      delete stepEnv[key];
    }
  }
}

let activeStepIndex = -1;
let interruptionReported = false;
function reportInterruption(signal) {
  if (interruptionReported) return;
  interruptionReported = true;
  if (activeStepIndex >= 0) {
    console.error(`[validation] INCOMPLETE: ${entry.steps[activeStepIndex].name} ended with signal ${signal}.`);
    for (const pending of entry.steps.slice(activeStepIndex + 1)) {
      console.error(`[validation] NOT REACHED: ${pending.name}.`);
    }
  } else {
    for (const pending of entry.steps) {
      console.error(`[validation] NOT REACHED: ${pending.name}.`);
    }
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    reportInterruption(signal);
    process.exit(128 + (signal === "SIGINT" ? 2 : 15));
  });
}

for (const [stepIndex, step] of entry.steps.entries()) {
  activeStepIndex = stepIndex;
  const started = Date.now();
  console.log(`\n[validation] Step: ${step.name}\n[validation] Command: ${step.command.join(" ")}`);
  const child = await new Promise((resolveChild) => {
    const processChild = spawn(step.command[0], step.command.slice(1), {
      cwd: root,
      stdio: "inherit",
      env: stepEnv,
      shell: false,
    });
    processChild.once("error", (error) => resolveChild({ status: null, signal: null, error }));
    processChild.once("close", (status, signal) => resolveChild({ status, signal, error: null }));
  });
  const durationMs = Date.now() - started;
  if (child.status !== 0) {
    const incomplete = child.status === null || Boolean(child.error);
    const outcome = incomplete ? "INCOMPLETE" : "FAIL";
    const reason = child.error?.message ?? (child.signal ? `signal ${child.signal}` : `exit ${child.status}`);
    console.error(`[validation] ${outcome}: ${step.name} ended with ${reason} after ${durationMs}ms.`);
    for (const pending of entry.steps.slice(stepIndex + 1)) {
      console.error(`[validation] NOT REACHED: ${pending.name}.`);
    }
    process.exit(child.status ?? 1);
  }
  console.log(`[validation] PASS: ${step.name} (${durationMs}ms).`);
}
activeStepIndex = -1;
console.log(`\n[validation] PASS: ${requested} completed.`);
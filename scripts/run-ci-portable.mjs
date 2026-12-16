#!/usr/bin/env node
/**
 * Secret-free portable GitHub Actions validation runner.
 *
 * Reads docs/validation/manifest.json directly, runs every portable step from
 * test-heavy (excluding only Clerk-backed local-only `browser-tests`), and adds
 * `clerk-release-contract` from `test-standard` so PR CI covers 100% of
 * portable checks without exposing live Clerk secrets or weakening local tiers.
 */

import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(import.meta.dirname, "..");

export const LOCAL_ONLY_EXCLUDED_STEPS = Object.freeze(["browser-tests"]);
export const EXTRA_PORTABLE_STANDARD_STEPS = Object.freeze(["clerk-release-contract"]);

export function resolvePortableCiPlan(manifest) {
  const heavyTier = manifest?.tiers?.["test-heavy"];
  if (!heavyTier || !Array.isArray(heavyTier.steps) || heavyTier.steps.length === 0) {
    throw new Error("[ci-portable] manifest is missing tiers['test-heavy'].steps");
  }

  const standardTier = manifest?.tiers?.["test-standard"];
  if (!standardTier || !Array.isArray(standardTier.steps) || standardTier.steps.length === 0) {
    throw new Error("[ci-portable] manifest is missing tiers['test-standard'].steps");
  }

  const excludedSet = new Set(LOCAL_ONLY_EXCLUDED_STEPS);
  const matchedExcluded = new Set();
  const portableSteps = [];

  for (const step of heavyTier.steps) {
    if (!step?.name || !Array.isArray(step.command) || step.command.length === 0) {
      throw new Error("[ci-portable] test-heavy contains a malformed step entry");
    }
    if (excludedSet.has(step.name)) {
      matchedExcluded.add(step.name);
      continue;
    }
    portableSteps.push({
      name: step.name,
      kind: step.kind,
      command: [...step.command],
      sourceTier: "test-heavy",
    });
  }

  for (const excludedName of LOCAL_ONLY_EXCLUDED_STEPS) {
    if (!matchedExcluded.has(excludedName)) {
      throw new Error(
        `[ci-portable] expected local-only step '${excludedName}' was not found in test-heavy`,
      );
    }
  }

  const existingNames = new Set(portableSteps.map((step) => step.name));
  for (const extraName of EXTRA_PORTABLE_STANDARD_STEPS) {
    const extraStep = standardTier.steps.find((step) => step?.name === extraName);
    if (!extraStep || !Array.isArray(extraStep.command) || extraStep.command.length === 0) {
      throw new Error(
        `[ci-portable] expected portable step '${extraName}' was not found in test-standard`,
      );
    }
    if (!existingNames.has(extraStep.name)) {
      portableSteps.push({
        name: extraStep.name,
        kind: extraStep.kind,
        command: [...extraStep.command],
        sourceTier: "test-standard",
      });
      existingNames.add(extraStep.name);
    }
  }

  return {
    excludedSteps: [...LOCAL_ONLY_EXCLUDED_STEPS],
    steps: portableSteps,
  };
}

function buildStepEnvironment(baseEnv = process.env) {
  const stepEnv = { ...baseEnv };
  for (const key of Object.keys(stepEnv)) {
    if (
      key === "SERIAL_LOCK_HOLDER_PID" ||
      key === "VALIDATION_LOCK_HELD_PID" ||
      key.startsWith("VALIDATION_LOCK_HELD_PID_") ||
      key.startsWith("VALIDATION_LOCK_CONTEXT_")
    ) {
      delete stepEnv[key];
    }
  }
  return stepEnv;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const manifestPath =
    process.env.VALIDATION_MANIFEST_PATH ?? resolve(root, "docs/validation/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const plan = resolvePortableCiPlan(manifest);

  console.log(
    `[ci-portable] Resolved ${plan.steps.length} portable steps (local-only excluded: ${plan.excludedSteps.join(", ")}).`,
  );

  if (dryRun) {
    for (const [index, step] of plan.steps.entries()) {
      console.log(
        `[ci-portable] ${index + 1}. ${step.name} (${step.sourceTier}): ${step.command.join(" ")}`,
      );
    }
    return;
  }

  const stepEnv = buildStepEnvironment();
  let activeStepIndex = -1;
  let interruptionReported = false;

  function reportInterruption(signal) {
    if (interruptionReported) return;
    interruptionReported = true;
    if (activeStepIndex >= 0) {
      console.error(
        `[ci-portable] INCOMPLETE: ${plan.steps[activeStepIndex].name} ended with signal ${signal}.`,
      );
      for (const pending of plan.steps.slice(activeStepIndex + 1)) {
        console.error(`[ci-portable] NOT REACHED: ${pending.name}.`);
      }
    } else {
      for (const pending of plan.steps) {
        console.error(`[ci-portable] NOT REACHED: ${pending.name}.`);
      }
    }
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      reportInterruption(signal);
      process.exit(128 + (signal === "SIGINT" ? 2 : 15));
    });
  }

  for (const [stepIndex, step] of plan.steps.entries()) {
    activeStepIndex = stepIndex;
    const started = Date.now();
    console.log(
      `\n[ci-portable] Step ${stepIndex + 1}/${plan.steps.length}: ${step.name}\n[ci-portable] Command: ${step.command.join(" ")}`,
    );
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
      const reason =
        child.error?.message ?? (child.signal ? `signal ${child.signal}` : `exit ${child.status}`);
      console.error(
        `[ci-portable] ${outcome}: ${step.name} ended with ${reason} after ${durationMs}ms.`,
      );
      for (const pending of plan.steps.slice(stepIndex + 1)) {
        console.error(`[ci-portable] NOT REACHED: ${pending.name}.`);
      }
      process.exit(child.status ?? 1);
    }
    console.log(`[ci-portable] PASS: ${step.name} (${durationMs}ms).`);
  }

  activeStepIndex = -1;
  console.log(`\n[ci-portable] PASS: all ${plan.steps.length} portable validation steps completed.`);
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

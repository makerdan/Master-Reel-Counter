#!/usr/bin/env node
// Bounded workload primitive, NOT task admission or task completion.
// Its independent monitor survives loss of the top-level gate runner.
import { runOwnedProcessGroup } from "./lib/owned-process-group.mjs";
import { closeSync, constants, fsyncSync, openSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});
const controller = new AbortController();
let timeout = false;
const budget = Number(process.argv[2]);
const command = JSON.parse(process.argv[3]);
const cleanupPath = process.env.UNIFIED_STEP_CLEANUP_PATH;
const stepName = process.env.UNIFIED_STEP_NAME;
const validCleanupPath = typeof cleanupPath === "string" &&
  /^\.local\/failure-gate-unified\/supervision\/[0-9a-f-]{36}\.jsonl$/.test(cleanupPath);
function recordCleanup(cleanupComplete) {
  if (!validCleanupPath || typeof stepName !== "string" || !stepName) throw new Error("cleanup record unavailable");
  const fd = openSync(resolve(process.cwd(), cleanupPath),
    constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    writeFileSync(fd, JSON.stringify({ type: "step-cleanup", stepName, cleanupComplete }) + "\n");
    fsyncSync(fd);
  } finally { closeSync(fd); }
}
if (!Number.isInteger(budget) || budget <= 0 || !Array.isArray(command) ||
  !command.length || !command.every((s) => typeof s === "string" && s) || !validCleanupPath) process.exit(125);
const timer = setTimeout(() => { timeout = true; controller.abort(); }, budget);
const onSignal = () => controller.abort();
process.once("SIGTERM", onSignal); process.once("SIGINT", onSignal);
let cleanupComplete = false;
try {
  const env = { ...process.env };
  delete env.UNIFIED_STEP_CLEANUP_PATH;
  delete env.UNIFIED_STEP_NAME;
  const result = await runOwnedProcessGroup(command[0], command.slice(1), {
    cwd: process.cwd(), env, signal: controller.signal,
    terminationGraceMs: 250, terminationWaitMs: 1500,
  });
  cleanupComplete = result.groupGone;
  process.exitCode = timeout ? 124 : !result.groupGone ? 125 : result.status;
} catch {
  process.exitCode = 125;
} finally {
  clearTimeout(timer);
  process.removeListener("SIGTERM", onSignal); process.removeListener("SIGINT", onSignal);
  try { recordCleanup(cleanupComplete); }
  catch { process.exitCode = 125; }
}

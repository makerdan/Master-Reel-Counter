import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { retryAdapter } from "../lib/unified-gate/retry.mjs";

const root = resolve(import.meta.dirname, "../..");

test("every scripts/__tests__ suite is registered in package.json, validation manifest, or CI workflows", async () => {
  const [testEntries, workflowEntries, packageText, manifestText] = await Promise.all([
    readdir(resolve(root, "scripts/__tests__")),
    readdir(resolve(root, ".github/workflows")),
    readFile(resolve(root, "package.json"), "utf8"),
    readFile(resolve(root, "docs/validation/manifest.json"), "utf8"),
  ]);
  const workflowTexts = await Promise.all(
    workflowEntries
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .map((name) => readFile(resolve(root, ".github/workflows", name), "utf8")),
  );
  const registrationCorpus = [packageText, manifestText, ...workflowTexts].join("\n");
  const testFiles = testEntries
    .filter((name) => /\.test\.(?:mjs|cjs|js|ts)$/.test(name))
    .sort();

  assert.ok(testFiles.length > 0, "expected scripts/__tests__ suites to exist");
  const unregistered = testFiles.filter((name) => !registrationCorpus.includes(name));
  assert.deepEqual(
    unregistered,
    [],
    `unregistered scripts/__tests__ suites: ${unregistered.join(", ")}`,
  );
});

test("routine validation tiers register the standalone contract suites with retry compatibility", async () => {
  const [packageText, manifestText] = await Promise.all([
    readFile(resolve(root, "package.json"), "utf8"),
    readFile(resolve(root, "docs/validation/manifest.json"), "utf8"),
  ]);
  const packageJson = JSON.parse(packageText);
  const manifest = JSON.parse(manifestText);

  const unitScript = packageJson.scripts["test:unit"];
  assert.equal(typeof unitScript, "string");
  assert.ok(
    unitScript.includes("scripts/__tests__/github-actions-workflow.test.mjs"),
    "test:unit must include scripts/__tests__/github-actions-workflow.test.mjs",
  );

  const fastScript = packageJson.scripts["test:validation-contracts"];
  const heavyGateScript = packageJson.scripts["test:unified-gate-contract"];
  assert.equal(typeof fastScript, "string");
  assert.equal(typeof heavyGateScript, "string");

  for (const suite of [
    "scripts/__tests__/follow-up-source-selection.test.mjs",
    "scripts/__tests__/legacy-gate-retirement.test.mjs",
    "scripts/__tests__/unified-gate-retry.test.mjs",
    "scripts/__tests__/unified-gate-summaries.test.mjs",
    "scripts/__tests__/validation-contracts-registration.test.mjs",
  ]) {
    assert.ok(fastScript.includes(suite), `test:validation-contracts must include ${suite}`);
  }
  assert.ok(
    heavyGateScript.includes("scripts/__tests__/unified-gate.test.mjs"),
    "test:unified-gate-contract must include scripts/__tests__/unified-gate.test.mjs",
  );

  for (const tier of ["test-standard", "test-standard-plus", "test-heavy"]) {
    const step = manifest.tiers[tier].steps.find((entry) => entry.name === "validation-contracts");
    assert.deepEqual(
      step,
      { name: "validation-contracts", kind: "test", command: ["npm", "run", "test:validation-contracts"] },
      `${tier} must register validation-contracts`,
    );
  }

  assert.equal(
    manifest.tiers["test-standard"].steps.some((entry) => entry.name === "unified-gate-contract"),
    false,
    "test-standard must not include the ~4-minute unified-gate-contract suite",
  );
  const heavyGateStep = manifest.tiers["test-heavy"].steps.find(
    (entry) => entry.name === "unified-gate-contract",
  );
  assert.deepEqual(
    heavyGateStep,
    { name: "unified-gate-contract", kind: "test", command: ["npm", "run", "test:unified-gate-contract"] },
    "test-heavy must register unified-gate-contract",
  );

  const fastStep = manifest.tiers["test-standard"].steps.find(
    (entry) => entry.name === "validation-contracts",
  );
  const fastAdapter = retryAdapter(root, fastStep, {
    file: "scripts/__tests__/legacy-gate-retirement.test.mjs",
  });
  assert.equal(fastAdapter.runner, "node");
  const heavyAdapter = retryAdapter(root, heavyGateStep, {
    file: "scripts/__tests__/unified-gate.test.mjs",
  });
  assert.equal(heavyAdapter.runner, "node");
});

test("routine validation executes validation-contracts and reports failures", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "validation-contracts-runner-"));
  const manifestPath = resolve(directory, "manifest.json");
  try {
    await writeFile(manifestPath, JSON.stringify({
      tiers: {
        "test-standard": {
          packageScript: "npm run test-standard",
          resource: "validation",
          priority: 2,
          timeoutMs: 10000,
          steps: [{
            name: "validation-contracts",
            kind: "test",
            command: [
              process.execPath,
              "-e",
              "console.error('fixture validation-contracts failure'); process.exitCode = 1",
            ],
          }],
        },
      },
    }));
    const result = spawnSync(process.execPath, ["scripts/run-tier.mjs", "--execute", "test-standard"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        VALIDATION_MANIFEST_PATH: manifestPath,
        CI_SMOKE_TEST: "",
      },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /\[validation\] Step: validation-contracts/);
    assert.match(result.stderr, /fixture validation-contracts failure/);
    assert.match(result.stderr, /\[validation\] FAIL: validation-contracts ended with exit 1/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

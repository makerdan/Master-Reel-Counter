import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  parseSyntheticClerkPublishableKey,
  SUPPORTED_POSTGRES_IMAGE,
  SUPPORTED_POSTGRES_MAJOR_VERSION,
  SYNTHETIC_CI_CLERK_FRONTEND_API_HOST,
  SYNTHETIC_CI_CLERK_PUBLISHABLE_KEY,
  SYNTHETIC_CI_CLERK_SECRET_KEY,
} from "../lib/github-actions-validation-contract.mjs";
import { parseWorkflowYaml } from "../lib/workflow-yaml.mjs";
import {
  EXTRA_PORTABLE_STANDARD_STEPS,
  LOCAL_ONLY_EXCLUDED_STEPS,
  resolvePortableCiPlan,
} from "../run-ci-portable.mjs";

const root = resolve(import.meta.dirname, "../..");
const workflowPath = resolve(root, ".github/workflows/validation.yml");
const workflow = readFileSync(workflowPath, "utf8");
const dependencyAuditWorkflowPath = resolve(root, ".github/workflows/dependency-audit.yml");
const dependencyAuditWorkflow = readFileSync(dependencyAuditWorkflowPath, "utf8");
const managedClerkReleaseWorkflowPath = resolve(root, ".github/workflows/managed-clerk-release.yml");
const managedClerkReleaseWorkflow = readFileSync(managedClerkReleaseWorkflowPath, "utf8");
const validationManifest = JSON.parse(
  readFileSync(resolve(root, "docs/validation/manifest.json"), "utf8"),
);
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const dependabotPath = resolve(root, ".github/dependabot.yml");
const dependabot = readFileSync(dependabotPath, "utf8");
const lockfile = readFileSync(resolve(root, "package-lock.json"), "utf8");
const schema = readFileSync(resolve(root, "shared/schema.ts"), "utf8");
const startupSmokePath = resolve(root, "scripts/startup-smoke.sh");
const startupSmoke = readFileSync(startupSmokePath, "utf8");

function assertPortableTarballs(packages) {
  for (const [name, metadata] of Object.entries(packages)) {
    if (!metadata.resolved) continue;
    let url;
    try {
      url = new URL(metadata.resolved);
    } catch {
      assert.fail(`${name} has an invalid resolved tarball URL: ${metadata.resolved}`);
    }
    assert.equal(
      url.protocol,
      "https:",
      `${name} must use an HTTPS public npm tarball URL`,
    );
    assert.equal(
      url.hostname,
      "registry.npmjs.org",
      `${name} must resolve through the public npm registry, not ${url.hostname}`,
    );
    assert.equal(url.port, "", `${name} must not use a custom registry port`);
    assert.equal(url.username, "", `${name} must not embed registry credentials`);
    assert.equal(url.password, "", `${name} must not embed registry credentials`);
  }
}

function sectionBetween(start, end, source = workflow) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `workflow is missing ${start}`);
  const endIndex = end ? source.indexOf(end, startIndex + start.length) : source.length;
  assert.notEqual(endIndex, -1, `workflow is missing section boundary ${end}`);
  return source.slice(startIndex, endIndex);
}

function permissionBlocks(source = workflow) {
  const lines = source.split("\n");
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)permissions:\s*$/);
    if (!match) continue;
    const parentIndent = match[1].length;
    const entries = [];
    for (let child = index + 1; child < lines.length; child += 1) {
      const line = lines[child];
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      const indent = line.match(/^\s*/)[0].length;
      if (indent <= parentIndent) break;
      const entry = line.trim().match(/^([a-z-]+):\s*(\S+)$/);
      assert.ok(entry, `invalid permissions entry: ${line.trim()}`);
      entries.push([entry[1], entry[2]]);
    }
    blocks.push(entries);
  }
  return blocks;
}

test("dependency audit has PR, merge-queue, weekly, and manual triggers", () => {
  const auditTriggers = sectionBetween(
    "on:\n",
    "\n\npermissions:",
    dependencyAuditWorkflow,
  );
  assert.match(auditTriggers, /pull_request:/);
  assert.match(auditTriggers, /merge_group:/);
  assert.match(auditTriggers, /schedule:\s+- cron:\s+"17 8 \* \* 1"/);
  assert.match(auditTriggers, /workflow_dispatch:/);
  assert.doesNotMatch(auditTriggers, /push:/, "scheduled and PR runs must not be duplicated by push-to-main");
});

test("dependency audit is read-only, bounded, and uses pinned Node 20 actions", () => {
  const blocks = permissionBlocks(dependencyAuditWorkflow);
  assert.equal(blocks.length, 2, "expected workflow and audit job to declare permissions");
  for (const entries of blocks) {
    assert.deepEqual(entries, [["contents", "read"]]);
  }
  assert.match(dependencyAuditWorkflow, /timeout-minutes:\s+10/);
  assert.match(dependencyAuditWorkflow, /node-version:\s+"20"/);
  const actionUses = [...dependencyAuditWorkflow.matchAll(/^\s+uses:\s+([^\s#]+)@([^\s#]+)/gm)];
  assert.equal(actionUses.length, 2, "expected checkout and setup-node only");
  for (const [, action, ref] of actionUses) {
    assert.match(ref, /^[0-9a-f]{40}$/, `${action} must use a 40-character commit SHA`);
  }
  assert.doesNotMatch(dependencyAuditWorkflow, /\bsecrets\b/i);
  assert.doesNotMatch(dependencyAuditWorkflow, /\bnpm\s+(?:ci|install|i)\b/i);
  assert.doesNotMatch(dependencyAuditWorkflow, /\b(?:preinstall|postinstall|prepare)\b/i);
});

test("dependency audit runs the exact high-severity npm audit command", () => {
  assert.match(
    dependencyAuditWorkflow,
    /^\s+run:\s+npm audit --audit-level=high\s*$/m,
  );
  assert.equal(
    [...dependencyAuditWorkflow.matchAll(/\bnpm\s+audit\b/g)].length,
    1,
    "the standalone workflow must run exactly one npm audit command",
  );
});

test("validation manifest does not duplicate dependency auditing", () => {
  for (const [tierName, tier] of Object.entries(validationManifest.tiers)) {
    assert.ok(
      !tier.steps.some((step) =>
        step.kind === "audit" || /\bnpm\s+audit\b/i.test(step.command.join(" ")),
      ),
      `${tierName} must not run dependency auditing from the validation manifest`,
    );
  }
  assert.ok(
    !validationManifest.tiers["test-heavy"].steps.some((step) => step.name === "security-audit"),
    "test-heavy must not contain a security-audit step",
  );
});

test("workflow covers every required GitHub event", () => {
  const triggers = sectionBetween("on:\n", "\n\n# This workflow");
  assert.match(triggers, /pull_request:/);
  assert.match(triggers, /push:\s+branches:\s+- main/s);
  assert.match(triggers, /merge_group:/);
  assert.match(triggers, /workflow_dispatch:/);
});

test("workflow configures the application port through its environment", () => {
  const validationEnvironment = sectionBetween("    env:\n", "\n\n    steps:");
  assert.match(validationEnvironment, /^\s+PORT:\s+"?\d+"?\s*$/m);
});

test("Dependabot covers npm and github-actions with independent security patches and grouped weekly updates", () => {
  const dependabotDoc = parseWorkflowYaml(dependabot, ".github/dependabot.yml");
  assert.equal(dependabotDoc.version, 2);
  assert.ok(Array.isArray(dependabotDoc.updates), "Dependabot must declare updates as a sequence");

  const targets = dependabotDoc.updates.map((u) => `${u["package-ecosystem"]}:${u.directory}`);
  assert.equal(
    new Set(targets).size,
    targets.length,
    "Dependabot update blocks must not overlap on ecosystem and directory",
  );
  assert.deepEqual(
    targets,
    ["npm:/", "npm:/artifacts/mockup-sandbox", "github-actions:/"],
    "Dependabot must cover root npm, nested mockup-sandbox npm, and github-actions",
  );

  for (const update of dependabotDoc.updates) {
    assert.deepEqual(update.schedule, {
      interval: "weekly",
      day: "monday",
      time: "09:00",
      timezone: "America/Chicago",
    });
    assert.equal(update["open-pull-requests-limit"], 10);

    const groups = update.groups;
    assert.ok(groups && typeof groups === "object", `${update["package-ecosystem"]}:${update.directory} must define groups`);

    assert.deepEqual(groups["weekly-compatible"], {
      "applies-to": "version-updates",
      patterns: ["*"],
      "update-types": ["minor", "patch"],
    });
    assert.deepEqual(groups["weekly-majors"], {
      "applies-to": "version-updates",
      patterns: ["*"],
      "update-types": ["major"],
    });

    if (update["package-ecosystem"] === "npm") {
      assert.deepEqual(groups["security-patches"], {
        "applies-to": "security-updates",
        patterns: ["*"],
        "update-types": ["patch"],
      });
    }
  }
});

test("Dependabot pull requests run the canonical validation command", () => {
  const triggers = sectionBetween("on:\n", "\n\n# This workflow");
  assert.match(triggers, /pull_request:/);
  assert.doesNotMatch(triggers, /paths(?:-ignore)?:/);
});

test("workflow is read-only and cancels only superseded pull_request runs", () => {
  const blocks = permissionBlocks();
  assert.equal(blocks.length, 3, "expected workflow and both jobs to declare permissions");
  for (const entries of blocks) {
    assert.deepEqual(entries, [["contents", "read"]]);
  }
  const concurrency = sectionBetween("concurrency:\n", "\n\njobs:");
  assert.match(
    concurrency,
    /^\s+group:\s+canonical-validation-\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.event_name\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number \|\| github\.ref\s*\}\}\s*$/m,
    "canonical validation concurrency group must isolate event classes and PR/ref targets",
  );
  assert.match(
    concurrency,
    /^\s+cancel-in-progress:\s+\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}\s*$/m,
    "canonical validation must cancel only superseded pull_request runs",
  );
  assert.doesNotMatch(
    concurrency,
    /cancel-in-progress:\s+true\b/,
    "canonical validation must never unconditionally cancel protected, queue, or manual runs",
  );
});

test("dependency audit uses event-scoped PR-only concurrency cancellation", () => {
  const concurrency = sectionBetween("concurrency:\n", "\n\njobs:", dependencyAuditWorkflow);
  assert.match(
    concurrency,
    /^\s+group:\s+dependency-audit-\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.event_name\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number \|\| github\.ref\s*\}\}\s*$/m,
    "dependency audit concurrency group must isolate event classes and PR/ref targets",
  );
  assert.match(
    concurrency,
    /^\s+cancel-in-progress:\s+\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}\s*$/m,
    "dependency audit must cancel only superseded pull_request runs",
  );
  assert.doesNotMatch(
    concurrency,
    /cancel-in-progress:\s+true\b/,
    "dependency audit must never unconditionally cancel merge_group, scheduled, or manual runs",
  );
});

test("managed Clerk production release workflow remains non-cancellable", () => {
  const concurrency = sectionBetween("concurrency:\n", "\n\njobs:", managedClerkReleaseWorkflow);
  assert.match(concurrency, /^\s+group:\s+managed-clerk-production-release\s*$/m);
  assert.match(concurrency, /^\s+cancel-in-progress:\s+false\s*$/m);
});

test("workflow executes non-publishing production build and verifies fresh dist artifacts", () => {
  const buildStep = sectionBetween(
    "      - name: Build production bundle and verify fresh artifacts",
    "      - name: Cache Playwright browser engines",
  );
  assert.match(buildStep, /^\s+NODE_ENV:\s+production\s*$/m);
  assert.match(buildStep, /^\s+rm -rf dist\s*$/m);
  assert.match(buildStep, /^\s+NODE_ENV=production npm run build\s*$/m);
  assert.match(buildStep, /^\s+test -s dist\/index\.cjs\s*$/m);
  assert.match(buildStep, /^\s+test -s dist\/public\/index\.html\s*$/m);
  assert.match(buildStep, /^\s+test -d dist\/public\/assets\s*$/m);
  assert.match(
    buildStep,
    /find dist\/public\/assets -maxdepth 2 -type f -size \+0c -print -quit/,
    "build step must verify at least one non-empty built client asset",
  );
  assert.doesNotMatch(buildStep, /\bsecrets\./i, "PR production build must not use production secrets");
  assert.doesNotMatch(buildStep, /\brelease:build\b/, "PR CI must not run production-only release:build");

  const frozenInstall = workflow.indexOf("name: Install frozen dependencies");
  const verifyClerk = workflow.indexOf("name: Verify installed Clerk runtime package");
  const productionBuild = workflow.indexOf("name: Build production bundle and verify fresh artifacts");
  const canonicalValidation = workflow.indexOf("name: Run canonical validation");
  assert.ok(
    frozenInstall >= 0 && verifyClerk > frozenInstall && productionBuild > verifyClerk && canonicalValidation > productionBuild,
    "production build must run after frozen dependency install and Clerk verification, before canonical validation",
  );
});

test("all third-party actions use immutable commit pins", () => {
  const actionUses = [...workflow.matchAll(/^\s+uses:\s+([^\s#]+)@([^\s#]+)/gm)];
  assert.ok(actionUses.length >= 3, "expected checkout, setup-node, and upload-artifact");
  for (const [, action, ref] of actionUses) {
    assert.match(ref, /^[0-9a-f]{40}$/, `${action} must use a 40-character commit SHA`);
  }
});

test("workflow installs the declared runtime with frozen dependencies", () => {
  assert.match(workflow, /actions\/setup-node@[0-9a-f]{40}/);
  assert.match(workflow, /node-version:\s+"20"/);
  assert.match(workflow, /npm ci(?:\s|$)/);
  assert.match(workflow, /for attempt in \{1\.\.3\}/);
  assert.match(workflow, /node_modules\/@clerk\/express\/package\.json/);
  assert.match(workflow, /run: node --test scripts\/__tests__\/github-actions-workflow\.test\.mjs/);
  assert.match(workflow, /npm ci --ignore-scripts --no-audit --no-fund/);
});

test("every locked tarball resolves from the public npm registry", () => {
  const packages = JSON.parse(lockfile).packages;
  assert.ok(Object.keys(packages).length > 0);
  assertPortableTarballs(packages);
  assert.throws(
    () => assertPortableTarballs({
      "node_modules/private": {
        resolved: "http://package-firewall.replit.internal/npm/private/-/private-1.0.0.tgz",
      },
    }),
    /public npm tarball URL/,
  );
  assert.throws(
    () => assertPortableTarballs({
      "node_modules/intranet": {
        resolved: "https://registry.npmjs.org.internal/package.tgz",
      },
    }),
    /public npm registry/,
  );
});

test("workflow provisions and checks the test prerequisites", () => {
  assert.match(
    schema,
    /export \{\s*accountRoleEnum,\s*users\s*\} from "\.\/models\/auth";/,
    "Drizzle schema entrypoint must expose the account role enum used by users.role",
  );
  assert.match(
    workflow,
    new RegExp(`image:\\s+${SUPPORTED_POSTGRES_IMAGE.replace(":", "\\:")}\\b`),
    `PostgreSQL service image drifted from the validation contract (expected ${SUPPORTED_POSTGRES_IMAGE}); update scripts/lib/github-actions-validation-contract.mjs only when intentionally upgrading the test harness`,
  );
  assert.equal(
    [...workflow.matchAll(/image:\s+postgres:\d+\b/g)].length,
    1,
    "workflow must declare exactly one PostgreSQL service image",
  );
  assert.match(workflow, /POSTGRES_DB:\s+master_reel_counter_test/);
  assert.match(workflow, /pg_isready/);
  assert.match(workflow, /psql "\$DATABASE_URL"/);
  assert.match(workflow, /drizzle-kit push --force/);
  assert.match(workflow, /github-actions-owner/);
  assert.match(
    workflow,
    /INSERT INTO users \(id, email, first_name, approved, rejected, role\)/,
    "synthetic owner seeding must use the current persisted account-role schema",
  );
  assert.match(workflow, /'Admin'/);
  assert.doesNotMatch(
    workflow,
    /\bis_tester\b|TEST_TESTER_PASSWORD/,
    "removed tester-account columns and credentials must not return to CI",
  );
  assert.match(workflow, /REPL_ID:\s+github-actions-validation/);
  assert.match(
    workflow,
    new RegExp(`CLERK_PUBLISHABLE_KEY:\\s+${SYNTHETIC_CI_CLERK_PUBLISHABLE_KEY}\\b`),
    "isolated CI startup must provide a matched synthetic Clerk publishable key",
  );
  assert.match(
    workflow,
    new RegExp(`VITE_CLERK_PUBLISHABLE_KEY:\\s+${SYNTHETIC_CI_CLERK_PUBLISHABLE_KEY}\\b`),
    "isolated CI startup must provide a matched synthetic VITE Clerk publishable key",
  );
  assert.deepEqual(
    parseSyntheticClerkPublishableKey(SYNTHETIC_CI_CLERK_PUBLISHABLE_KEY),
    {
      instanceType: "development",
      frontendApi: SYNTHETIC_CI_CLERK_FRONTEND_API_HOST,
    },
  );
  assert.match(
    workflow,
    new RegExp(`CLERK_SECRET_KEY:\\s+${SYNTHETIC_CI_CLERK_SECRET_KEY}\\b`),
    "isolated CI startup must provide only a synthetic Clerk secret",
  );
  assert.doesNotMatch(
    workflow,
    /\bsecrets\./i,
    "PR canonical validation workflow must never reference GitHub secrets",
  );
  const browserCache = sectionBetween(
    "      - name: Cache Playwright browser engines",
    "      - name: Verify PostgreSQL readiness",
  );
  assert.match(browserCache, /uses:\s+actions\/cache@[0-9a-f]{40}/);
  assert.match(browserCache, /id:\s+playwright-cache/);
  assert.match(browserCache, /path:\s+~\/\.cache\/ms-playwright/);
  assert.match(
    browserCache,
    /key:\s+playwright-chromium-\$\{\{\s*runner\.os\s*\}\}-\$\{\{\s*runner\.arch\s*\}\}-\$\{\{\s*hashFiles\(['"]package-lock\.json['"]\)\s*\}\}/,
  );
  const browserInstall = sectionBetween(
    "      - name: Install Playwright browser engines on cache miss",
    "      - name: Launch-check Playwright browser engines",
  );
  assert.match(
    browserInstall,
    /if:\s+\$\{\{\s*steps\.playwright-cache\.outputs\.cache-hit\s+!=\s+'true'\s*\}\}/,
  );
  assert.match(browserInstall, /playwright install --with-deps chromium\s*$/m);
  assert.doesNotMatch(
    browserInstall,
    /\bwebkit\b/,
    "portable PR CI must not install unused WebKit browser engines",
  );
  const browserLaunch = sectionBetween(
    "      - name: Launch-check Playwright browser engines",
    "      - name: Run canonical validation",
  );
  assert.match(browserLaunch, /import \{ chromium \} from "@playwright\/test"/);
  assert.match(browserLaunch, /chromium\.launch/);
  assert.doesNotMatch(browserLaunch, /\bwebkit\b/);
  assert.match(workflow, /poppler-utils/);
  assert.match(workflow, /npm rebuild better-sqlite3/);
  assert.match(workflow, /DATABASE_URL:\s+postgresql:\/\/postgres:postgres@localhost:5432\/master_reel_counter_test/);
  assert.match(workflow, /SMOKE_EXPECTED_DATABASE:\s+master_reel_counter_test/);
  assert.match(workflow, /Verify blank-database startup and test authentication/);
  assert.match(workflow, /node --test scripts\/__tests__\/github-actions-empty-database\.test\.mjs/);
});

test("workflow checks its contract before installing dependencies or running validation", () => {
  const contractCheck = workflow.indexOf("run: node --test scripts/__tests__/github-actions-workflow.test.mjs");
  const frozenInstall = workflow.indexOf("name: Install frozen dependencies");
  const readinessCheck = workflow.indexOf("name: Verify PostgreSQL readiness");
  assert.ok(contractCheck >= 0, "workflow contract check is missing");
  assert.ok(frozenInstall >= 0, "frozen install is missing");
  assert.ok(readinessCheck >= 0, "PostgreSQL readiness check is missing");
  assert.ok(
    contractCheck < frozenInstall && frozenInstall < readinessCheck,
    "workflow contract check must run before frozen installation and application validation",
  );
});

test("PostgreSQL contract derives the service image from its supported major version", () => {
  assert.match(String(SUPPORTED_POSTGRES_MAJOR_VERSION), /^\d+$/);
  assert.equal(SUPPORTED_POSTGRES_IMAGE, `postgres:${SUPPORTED_POSTGRES_MAJOR_VERSION}`);
});

test("startup smoke verifies the connected PostgreSQL major before launching the server", () => {
  const preflight = startupSmoke.indexOf("check_postgres_version");
  const serverLaunch = startupSmoke.indexOf('setsid node node_modules/tsx/dist/cli.mjs');
  assert.ok(preflight >= 0, "startup smoke is missing its PostgreSQL preflight");
  assert.ok(serverLaunch > preflight, "PostgreSQL preflight must run before the server launches");
  assert.match(startupSmoke, /DATABASE_URL is required/);
  assert.match(startupSmoke, /psql "\$DATABASE_URL"/);
  assert.match(startupSmoke, /PGCONNECT_TIMEOUT="\$DB_TIMEOUT"/);
  assert.match(startupSmoke, /statement_timeout = '\$\{DB_TIMEOUT\}s'/);
  assert.match(startupSmoke, /PostgreSQL readiness timeout/);
  assert.match(startupSmoke, /SMOKE_EXPECTED_DATABASE/);
  assert.match(startupSmoke, /database identity mismatch/);
  assert.match(startupSmoke, /smoke port \$\{SMOKE_PORT\} is still listening/);
  assert.match(startupSmoke, /current_setting\('server_version'\)/);
  assert.match(startupSmoke, /current_setting\('server_version_num'\)/);
  assert.match(startupSmoke, /postgresMajorVersion/);
  assert.match(startupSmoke, /Connected server: PostgreSQL \$\{server_version\}/);
  assert.match(startupSmoke, /Supported validation version: PostgreSQL \$\{supported_major\}/);
  assert.match(startupSmoke, /Intentional upgrade path:/);
  assert.match(startupSmoke, /Refusing to start rather than silently falling back/);
});

test("workflow routes validation through the secret-free portable manifest runner", () => {
  const validationJob = sectionBetween("  validate:", "  validation-result:");
  const canonicalStep = sectionBetween(
    "      - name: Run canonical validation",
    "      - name: Upload diagnostic validation artifacts",
  );
  const runBlock = canonicalStep.match(/^\s+run:\s*\|\n((?:\s{10,}.*(?:\n|$))+)/m);
  assert.ok(runBlock, "canonical validation step must have an explicit shell block");
  const commands = runBlock[1]
    .split("\n")
    .map((line) => line.replace(/^\s{10}/, "").trim())
    .filter(Boolean);
  assert.deepEqual(commands, [
    "set -o pipefail",
    "mkdir -p ci-artifacts",
    "node scripts/run-ci-portable.mjs 2>&1 | tee ci-artifacts/canonical-validation.log",
  ], "GitHub Actions must execute the secret-free portable CI runner and preserve its exit status");

  const portablePlan = resolvePortableCiPlan(validationManifest);
  assert.deepEqual(portablePlan.excludedSteps, ["browser-tests"]);
  assert.deepEqual(LOCAL_ONLY_EXCLUDED_STEPS, ["browser-tests"]);
  assert.deepEqual(EXTRA_PORTABLE_STANDARD_STEPS, ["clerk-release-contract"]);
  const heavyPortableNames = validationManifest.tiers["test-heavy"].steps
    .map((step) => step.name)
    .filter((name) => name !== "browser-tests");
  assert.equal(heavyPortableNames.length, 19);
  assert.deepEqual(
    portablePlan.steps.map((step) => step.name),
    [...heavyPortableNames, "clerk-release-contract"],
    "portable CI runner must execute all 19 portable test-heavy steps plus clerk-release-contract",
  );
  assert.ok(
    !portablePlan.steps.some((step) => step.name === "browser-tests"),
    "Clerk-backed browser-tests must remain explicitly local-only in PR CI",
  );
  const clerkContractStep = portablePlan.steps.find(
    (step) => step.name === "clerk-release-contract",
  );
  assert.deepEqual(clerkContractStep?.command, [
    "npm",
    "run",
    "test:managed-clerk-release-contract",
  ]);

  assert.throws(
    () => resolvePortableCiPlan({ tiers: {} }),
    /missing tiers\['test-heavy'\]\.steps/,
  );
  assert.throws(
    () =>
      resolvePortableCiPlan({
        tiers: {
          "test-heavy": {
            steps: [{ name: "typecheck", kind: "typecheck", command: ["npm", "run", "typecheck"] }],
          },
          "test-standard": validationManifest.tiers["test-standard"],
        },
      }),
    /expected local-only step 'browser-tests' was not found/,
  );
  assert.throws(
    () =>
      resolvePortableCiPlan({
        tiers: {
          "test-heavy": validationManifest.tiers["test-heavy"],
          "test-standard": {
            steps: [{ name: "typecheck", kind: "typecheck", command: ["npm", "run", "typecheck"] }],
          },
        },
      }),
    /expected portable step 'clerk-release-contract' was not found/,
  );

  assert.equal(packageJson.scripts.ci, "npm run test-heavy");
  assert.equal(
    packageJson.scripts["test-heavy"],
    "node scripts/run-tier.mjs test-heavy --allow-no-plan",
  );
  const browserRunner = readFileSync("scripts/run-browser-tests.mjs", "utf8");
  assert.match(browserRunner, /BROWSER_TEST_SHARD_COUNT \?\? 4/);
  assert.match(browserRunner, /--shard=\$\{shard\}\/\$\{shardCount\}/);
  assert.match(browserRunner, /merge-reports/);
  assert.match(browserRunner, /PLAYWRIGHT_JSON_OUTPUT_NAME:\s*"test-results\/failure-gate\/playwright\.json"/);
  assert.doesNotMatch(validationJob, /strategy:\s*\n\s+matrix:/,
    "CI must use a single portable runner job without hidden matrix drift");
  assert.equal(
    packageJson.scripts["test:e2e"],
    "VALIDATION_LOCK_TIMEOUT_MS=${VALIDATION_LOCK_TIMEOUT_MS:-600000} VALIDATION_LOCK_MAX_HOLD_MS=${VALIDATION_LOCK_MAX_HOLD_MS:-900000} node scripts/validation-lock.mjs --advanced --resource e2e-port --priority 3 -- node scripts/run-typechecked-playwright.mjs",
  );
  const jobMinutes = Number(validationJob.match(/^\s+timeout-minutes:\s+(\d+)\s*$/m)?.[1]);
  assert.equal(jobMinutes, 75);
  assert.equal(validationManifest.tiers["test-heavy"].timeoutMs, 3600000);
  assert.ok(jobMinutes * 60_000 > validationManifest.tiers["test-heavy"].timeoutMs);
});

test("stable aggregate fails closed for failure, cancellation, or skips", () => {
  const aggregate = sectionBetween("validation-result:", null);
  assert.match(aggregate, /if:\s+\$\{\{\s*always\(\)\s*\}\}/);
  assert.match(aggregate, /needs:\s+- validate/);
  assert.match(aggregate, /needs\.validate\.result/);
  assert.match(aggregate, /case "\$VALIDATION_RESULT"/);
  assert.match(aggregate, /success\)/);
  assert.match(aggregate, /exit 1/);
});

test("diagnostic uploads are bounded, always attempted, and non-authoritative", () => {
  const upload = sectionBetween("name: Upload diagnostic validation artifacts", "  validation-result:");
  assert.match(upload, /if:\s+\$\{\{\s*always\(\)\s*\}\}/);
  assert.match(upload, /continue-on-error:\s+true/);
  assert.match(upload, /actions\/upload-artifact@[0-9a-f]{40}/);
  assert.match(upload, /retention-days:\s+7/);
  assert.match(upload, /include-hidden-files:\s+false/);
  const pathBlock = upload.match(/path:\s*\|\n([\s\S]*?)\n\s+if-no-files-found:/);
  assert.ok(pathBlock, "artifact upload must declare a bounded path block");
  const paths = pathBlock[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  assert.deepEqual(paths, ["ci-artifacts/", "playwright-report/", "test-results/"]);
  assert.doesNotMatch(upload, /\.env|secrets\.|tests\/\.auth|credential/i);
});

test("all GitHub Actions workflows and Dependabot config parse as valid structural YAML", () => {
  const workflowsDir = resolve(root, ".github/workflows");
  const workflowFiles = readdirSync(workflowsDir)
    .filter((file) => /\.ya?ml$/i.test(file))
    .sort();

  assert.deepEqual(
    workflowFiles,
    ["dependency-audit.yml", "managed-clerk-release.yml", "validation.yml"],
    "expected all tracked GitHub Actions workflows to be discovered for structural YAML validation",
  );

  const parsedWorkflows = new Map();
  for (const file of workflowFiles) {
    const filePath = resolve(workflowsDir, file);
    const content = readFileSync(filePath, "utf8");
    const doc = parseWorkflowYaml(content, `.github/workflows/${file}`);
    assert.ok(doc && typeof doc === "object" && !Array.isArray(doc), `${file} root must be a YAML mapping`);
    assert.equal(typeof doc.name, "string", `${file} must declare a string workflow name`);
    assert.ok(doc.on && typeof doc.on === "object" && !Array.isArray(doc.on), `${file} must declare an 'on' mapping`);
    assert.ok(doc.jobs && typeof doc.jobs === "object" && !Array.isArray(doc.jobs), `${file} must declare a 'jobs' mapping`);
    assert.ok(Object.keys(doc.jobs).length > 0, `${file} must declare at least one job`);
    for (const [jobId, job] of Object.entries(doc.jobs)) {
      assert.ok(job && typeof job === "object" && !Array.isArray(job), `${file} job '${jobId}' must be a mapping`);
      assert.equal(typeof job["runs-on"], "string", `${file} job '${jobId}' must declare runs-on`);
      assert.ok(Array.isArray(job.steps) && job.steps.length > 0, `${file} job '${jobId}' must declare steps`);
    }
    parsedWorkflows.set(file, doc);
  }

  const validationDoc = parsedWorkflows.get("validation.yml");
  assert.equal(validationDoc.name, "Canonical validation");
  assert.deepEqual(validationDoc.on.push.branches, ["main"]);
  assert.equal(validationDoc.jobs.validate.services.postgres.image, SUPPORTED_POSTGRES_IMAGE);
  assert.match(validationDoc.jobs.validate.services.postgres.options, /--health-cmd/);
  assert.equal(validationDoc.jobs.validate.env.PORT, "5000");
  assert.deepEqual(validationDoc.jobs["validation-result"].needs, ["validate"]);

  const auditDoc = parsedWorkflows.get("dependency-audit.yml");
  assert.equal(auditDoc.name, "Dependency security audit");
  assert.equal(auditDoc.jobs.audit["timeout-minutes"], 10);
  assert.deepEqual(auditDoc.on.schedule, [{ cron: "17 8 * * 1" }]);

  const clerkDoc = parsedWorkflows.get("managed-clerk-release.yml");
  assert.equal(clerkDoc.name, "Managed Clerk production release gate");
  assert.deepEqual(clerkDoc.jobs["verify-managed-clerk"].needs, ["require-trusted-main"]);
  assert.equal(clerkDoc.concurrency["cancel-in-progress"], false);

  const dependabotDoc = parseWorkflowYaml(dependabot, ".github/dependabot.yml");
  assert.equal(dependabotDoc.version, 2);
  assert.ok(Array.isArray(dependabotDoc.updates) && dependabotDoc.updates.length > 0);
});

test("structural YAML validator rejects malformed indentation, tabs, duplicate keys, and broken block structure", () => {
  const invalidCases = [
    {
      label: "leading tab indentation",
      yaml: "name: Test\njobs:\n\tvalidate:\n\t\truns-on: ubuntu-24.04\n",
      pattern: /tabs are not allowed/i,
    },
    {
      label: "space followed by tab indentation",
      yaml: "name: Test\njobs:\n  \tvalidate:\n    runs-on: ubuntu-24.04\n",
      pattern: /tabs are not allowed/i,
    },
    {
      label: "tab after sequence dash",
      yaml: "steps:\n  -\tname: Bad\n",
      pattern: /tabs are not allowed/i,
    },
    {
      label: "tab in block scalar indentation",
      yaml: "steps:\n  - name: Bad\n    run: |\n\t  echo hi\n",
      pattern: /tabs are not allowed/i,
    },
    {
      label: "over-indented root",
      yaml: "  name: Indented root\n",
      pattern: /unexpected root indentation/i,
    },
    {
      label: "over-indented sibling key after inline scalar",
      yaml: "jobs:\n  validate:\n    runs-on: ubuntu-24.04\n      timeout-minutes: 10\n",
      pattern: /unexpected indentation after scalar value/i,
    },
    {
      label: "misaligned step property after sequence item",
      yaml: "jobs:\n  validate:\n    steps:\n      - name: First\n       run: echo hi\n",
      pattern: /unexpected indentation/i,
    },
    {
      label: "under-indented line inside block scalar",
      yaml: "steps:\n  - name: Script\n    run: |\n        echo one\n      echo two\n",
      pattern: /invalid block scalar indentation/i,
    },
    {
      label: "over-indented leading blank line inside block scalar",
      yaml: "steps:\n  - name: Script\n    run: |\n          \n      echo one\n",
      pattern: /leading blank line in block scalar/i,
    },
    {
      label: "duplicate top-level mapping key",
      yaml: "name: First\nname: Second\n",
      pattern: /duplicate mapping key "name"/i,
    },
    {
      label: "duplicate nested mapping key",
      yaml: "jobs:\n  validate:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 10\n    timeout-minutes: 20\n",
      pattern: /duplicate mapping key "timeout-minutes"/i,
    },
    {
      label: "duplicate key inside sequence-item inline mapping",
      yaml: "steps:\n  - name: One\n    run: echo 1\n    run: echo 2\n",
      pattern: /duplicate mapping key "run"/i,
    },
    {
      label: "duplicate key inside flow mapping",
      yaml: "env: { A: 1, A: 2 }\n",
      pattern: /duplicate mapping key "A"/i,
    },
    {
      label: "mapping entry mixed into non-compact sequence",
      yaml: "steps:\n  - name: One\n  run: echo bad\n",
      pattern: /expected sequence item/i,
    },
    {
      label: "sequence item mixed into mapping",
      yaml: "env:\n  PORT: 5000\n  - BAD\n",
      pattern: /cannot mix sequence item into mapping/i,
    },
    {
      label: "missing space after colon in mapping entry",
      yaml: "jobs:\n  validate:\n    runs-on:ubuntu-24.04\n",
      pattern: /expected mapping entry/i,
    },
    {
      label: "empty mapping key",
      yaml: "jobs:\n  : invalid\n",
      pattern: /empty mapping key/i,
    },
    {
      label: "unterminated double-quoted string",
      yaml: 'name: "unterminated\n',
      pattern: /unterminated double-quoted string/i,
    },
    {
      label: "unterminated single-quoted string",
      yaml: "name: 'unterminated\n",
      pattern: /unterminated single-quoted string/i,
    },
    {
      label: "trailing tokens after closing quote",
      yaml: 'name: "ok" extra\n',
      pattern: /unexpected content after closing double quote/i,
    },
    {
      label: "invalid block scalar header",
      yaml: "run: |invalid\n  echo hi\n",
      pattern: /invalid block scalar header/i,
    },
    {
      label: "unterminated flow sequence",
      yaml: "branches: [main, dev\n",
      pattern: /unterminated flow sequence/i,
    },
    {
      label: "empty document",
      yaml: "# only comments\n\n",
      pattern: /YAML document is empty/i,
    },
  ];

  for (const { label, yaml, pattern } of invalidCases) {
    assert.throws(
      () => parseWorkflowYaml(yaml, `<invalid:${label}>`),
      pattern,
      `expected parser to reject ${label}`,
    );
  }
});
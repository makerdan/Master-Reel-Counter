import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { runBrowserValidation } from "../run-browser-tests.mjs";
import { dropTemporaryDatabase } from "../lib/browser-test-database.mjs";
import { readPlaywrightConfig, runInertPlaywright } from "./browser-validation-fixtures.mjs";
import {
  allocateFreePort,
  assertPortFree,
  browserTestEnvironment,
  publicPreviewPorts,
  resolveBrowserTestTarget,
} from "../lib/browser-test-port.mjs";
import {
  formatBrowserProjectCoverage,
  getBrowserProjectCoverage,
} from "../lib/browser-project-coverage.mjs";
import {
  isProcessGroupAlive,
  runOwnedProcessGroup,
} from "../lib/owned-process-group.mjs";

const root = resolve(import.meta.dirname, "../..");

test("local heavy coverage explicitly classifies WebKit as CI-only", () => {
  assert.deepEqual(
    getBrowserProjectCoverage({}),
    {
      projects: ["chromium", "mobile-chromium"],
      webkitEnabled: false,
    },
  );
  assert.match(
    formatBrowserProjectCoverage({}),
    /mobile-webkit is CI-only.*local heavy run is partial, not full browser-matrix coverage/,
  );
});

test("CI and explicit opt-in include WebKit in the reported project matrix", () => {
  for (const env of [
    { CI: "true" },
    { PLAYWRIGHT_WEBKIT_ENABLED: "true" },
  ]) {
    assert.deepEqual(
      getBrowserProjectCoverage(env),
      {
        projects: ["chromium", "mobile-chromium", "mobile-webkit"],
        webkitEnabled: true,
      },
    );
    assert.match(formatBrowserProjectCoverage(env), /WebKit coverage is included/);
  }
});

test("Playwright config uses the same WebKit coverage decision as the runner", async () => {
  const config = await readFile(resolve(root, "playwright.config.ts"), "utf8");
  assert.match(config, /getBrowserProjectCoverage\(process\.env\)/);
  assert.match(config, /webkitEnabled\s*\?/);
});

test("cancellation kills descendants and waits for the group before cleanup", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "browser-process-group-"));
  const parentScript = resolve(directory, "parent.mjs");
  const descendantReady = resolve(directory, "descendant-ready");
  const childPidFile = resolve(directory, "child.pid");
  const cleanupMarker = resolve(directory, "database-cleanup");
  const cancellation = new AbortController();
  const descendantSource = [
    'const { writeFileSync } = require("node:fs");',
    'process.on("SIGTERM", () => {});',
    `writeFileSync(${JSON.stringify(descendantReady)}, String(process.pid));`,
    "setInterval(() => {}, 1_000);",
  ].join("\n");
  await writeFile(
    parentScript,
    [
      'import { spawn } from "node:child_process";',
      'import { access, writeFile } from "node:fs/promises";',
      'process.on("SIGTERM", () => process.exit(23));',
      `const child = spawn(process.execPath, ["-e", ${JSON.stringify(descendantSource)}], { detached: true, stdio: "ignore" });`,
      "let ready = false;",
      "for (let i = 0; i < 500; i += 1) {",
      `  try { await access(${JSON.stringify(descendantReady)}); ready = true; break; } catch { await new Promise((resolve) => setTimeout(resolve, 10)); }`,
      "}",
      "if (!ready) process.exit(99);",
      `await writeFile(${JSON.stringify(childPidFile)}, String(child.pid));`,
      "setInterval(() => {}, 1_000);",
    ].join("\n"),
  );

  let running;
  try {
    running = runOwnedProcessGroup(process.execPath, [parentScript], {
      cwd: root,
      env: process.env,
      stdio: "ignore",
      signal: cancellation.signal,
      terminationGraceMs: 100,
      terminationWaitMs: 2_000,
    });

    let childPid;
    for (let attempt = 0; attempt < 500; attempt += 1) {
      childPid = Number(await readFile(childPidFile, "utf8").catch(() => ""));
      if (childPid > 0) break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    }
    assert.ok(childPid > 0, "fixture descendant did not become ready");

    cancellation.abort("SIGTERM");
    const result = await running;
    assert.equal(result.status, 23, "the child's original nonzero status is preserved");
    assert.equal(result.groupGone, true);
    assert.equal(isProcessGroupAlive(result.processGroupId), false);

    // The runner's temporary database cleanup is safe only after this point.
    await writeFile(cleanupMarker, "database dropped\n");
    assert.equal(await readFile(cleanupMarker, "utf8"), "database dropped\n");
  } finally {
    cancellation.abort("SIGTERM");
    if (running) await running.catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});

test("launcher exit cannot hide an unobserved listener in its owned process group", { timeout: 8_000 }, async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "browser-fast-launcher-"));
  const parentScript = resolve(directory, "parent.mjs");
  const launchGate = resolve(directory, "launch-child");
  const childReady = resolve(directory, "child-ready.json");
  const cancellation = new AbortController();
  const childSource = [
    'const net = require("node:net");',
    'const { writeFileSync } = require("node:fs");',
    'const server = net.createServer();',
    `server.listen(0, "127.0.0.1", () => writeFileSync(${JSON.stringify(childReady)}, JSON.stringify({ pid: process.pid, port: server.address().port })));`,
    "setInterval(() => {}, 1_000);",
  ].join("\n");
  await writeFile(
    parentScript,
    [
      'import { spawn } from "node:child_process";',
      'import { access } from "node:fs/promises";',
      `while (true) { try { await access(${JSON.stringify(launchGate)}); break; } catch { await new Promise((resolve) => setTimeout(resolve, 1)); } }`,
      `spawn(process.execPath, ["-e", ${JSON.stringify(childSource)}], { stdio: "ignore" });`,
      "for (let i = 0; i < 500; i += 1) {",
      `  try { await access(${JSON.stringify(childReady)}); process.exit(0); } catch { await new Promise((resolve) => setTimeout(resolve, 2)); }`,
      "}",
      "process.exit(99);",
    ].join("\n"),
  );

  let running;
  let childPid;
  try {
    running = runOwnedProcessGroup(process.execPath, [parentScript], {
      cwd: root,
      env: process.env,
      stdio: "ignore",
      signal: cancellation.signal,
      terminationGraceMs: 100,
      terminationWaitMs: 2_000,
      onSpawn: () => writeFileSync(launchGate, "go"),
    });

    let child;
    for (let attempt = 0; attempt < 500; attempt += 1) {
      child = JSON.parse(await readFile(childReady, "utf8").catch(() => "null"));
      if (child?.pid > 0 && child?.port > 0) break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    }
    assert.ok(child?.pid > 0 && child?.port > 0, "fixture listener did not become ready");
    childPid = child.pid;

    const startedAt = Date.now();
    const result = await running;
    assert.ok(Date.now() - startedAt < 3_000, "owned listener cleanup exceeded its bound");
    assert.equal(result.groupGone, true, "a live owned listener must not be reported as stopped");
    await assertPortFree(child.port);
    const stat = await readFile(`/proc/${child.pid}/stat`, "utf8").catch(() => "");
    if (stat) {
      const closingParen = stat.lastIndexOf(")");
      const state = stat.slice(closingParen + 2).split(/\s+/)[0];
      assert.ok(["Z", "X"].includes(state), `owned listener process remained live in state ${state}`);
    }
  } finally {
    cancellation.abort("SIGTERM");
    if (running) await running.catch(() => {});
    if (childPid) {
      try { process.kill(childPid, "SIGKILL"); } catch (error) {
        if (error?.code !== "ESRCH") throw error;
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("browser runner refuses temporary database cleanup when the group survives", async () => {
  const runner = await readFile(resolve(root, "scripts/run-browser-tests.mjs"), "utf8");
  assert.match(runner, /mostRecentProcessGroup && !mostRecentProcessGroup\.groupGone/);
  assert.match(runner, /Refusing to drop .*browser process group .* could not be confirmed stopped/);
});

test("guarded retry browser selection uses the existing database wrapper after successful compilation", async () => {
  const compiler = await readFile(resolve(root, "scripts/run-typechecked-playwright.mjs"), "utf8");
  assert.ok(compiler.indexOf('if (typecheckStatus !== 0) process.exit(typecheckStatus)') <
    compiler.indexOf('args[0] === "--isolated-database"'));
  assert.match(compiler, /\[resolve\(root, "scripts\/run-browser-tests\.mjs"\), \.\.\.args\]/);
  const runner = await readFile(resolve(root, "scripts/run-browser-tests.mjs"), "utf8");
  assert.match(runner, /prepare-release-test-database\.mjs/);
  assert.match(runner, /"test", \.\.\.args/);
  assert.match(runner, /runBrowserValidation\(\{ args: process\.argv\.slice\(2\) \}\)/);
  assert.match(runner, /DATABASE_URL: browserDatabaseUrl/);
  assert.doesNotMatch(runner, /"--project"/);
});
async function listenOnFreePort(server = createServer(), host = "127.0.0.1") {
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, host, done);
  });
  return { server, port: server.address().port };
}

test("browser target selection excludes preview even when stopped", () => {
  const stopped = resolveBrowserTestTarget({ PORT: "5000" }, { allocatedPort: 41234 });
  assert.equal(stopped.port, 41234);
  assert.equal(stopped.baseUrl, `http://localhost:${stopped.port}`);
  assert.equal(stopped.isolatedFromPreview, true);
  assert.equal(stopped.external, false);
  assert.throws(() => resolveBrowserTestTarget({ PORT: "5000" }), /preview port/);
});

test("browser target excludes an owned running preview", async () => {
  const { server, port: previewPort } = await listenOnFreePort();
  try {
    const running = resolveBrowserTestTarget(
      { PORT: String(previewPort) },
      { allocatedPort: await allocateFreePort(), previewPorts: [previewPort] },
    );
    assert.notEqual(running.port, previewPort);
    assert.equal(running.baseUrl, `http://localhost:${running.port}`);
    assert.equal(running.isolatedFromPreview, true);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("conflicting port and base-URL overrides are rejected", () => {
  assert.throws(
    () => resolveBrowserTestTarget({ PORT: "5000", BROWSER_TEST_PORT: "5000" }),
    /conflicts with the development preview port/,
  );
  assert.throws(
    () => resolveBrowserTestTarget({ PORT: "5000", BROWSER_TEST_PORT: "abc" }),
    /BROWSER_TEST_PORT must be an integer/,
  );
  assert.throws(
    () => resolveBrowserTestTarget({ PORT: "5000", TEST_BASE_URL: "http://localhost:5000" }, { allocatedPort: 41234 }),
    /preview port/,
  );
  assert.throws(
    () => resolveBrowserTestTarget({ PORT: "5000", BROWSER_TEST_PORT: "41234", TEST_BASE_URL: "http://localhost:41235" }),
    /TEST_BASE_URL port 41235 conflicts/,
  );
  for (const port of ["", "0", "-1", "1.5", "65536", "9007199254740993"]) {
    assert.throws(() => resolveBrowserTestTarget({ BROWSER_TEST_PORT: port }), /integer/);
  }
  for (const url of ["https://example.invalid:41234", "file:///etc/passwd", "http://localhost:41234/path"]) {
    assert.throws(() => resolveBrowserTestTarget({ BROWSER_TEST_PORT: "41234", TEST_BASE_URL: url }), /local server|HTTP.S. origin/);
  }
});

test("allocated port is a free local port distinct from a running preview", async () => {
  const { server, port: previewPort } = await listenOnFreePort();
  try {
    const port = await allocateFreePort();
    assert.notEqual(port, previewPort);
    await assertPortFree(port);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("CI keeps its configured port and explicit target", () => {
  assert.deepEqual(resolveBrowserTestTarget({ CI: "true", PORT: "5000" }), {
    port: 5000,
    isolatedFromPreview: false,
    baseUrl: "http://localhost:5000",
    external: false,
  });
  const explicit = resolveBrowserTestTarget({
    PORT: "5000", TEST_BASE_URL: "http://127.0.0.1:41234",
  });
  assert.equal(explicit.port, 41234);
  assert.equal(explicit.baseUrl, "http://127.0.0.1:41234");
  const external = resolveBrowserTestTarget({
    PORT: "5000", TEST_BASE_URL: "https://example.invalid",
  }, { allowExternal: true });
  assert.equal(external.external, true, "direct explicit external targets remain supported");
  assert.equal(
    resolveBrowserTestTarget({
      CI: "true", PORT: "5000", BROWSER_TEST_PORT: "41234",
    }).port,
    41234,
    "parallel CI shards may bind distinct explicit local ports",
  );
});

test("an occupied test port is rejected instead of reused", async () => {
  const { server, port } = await listenOnFreePort();
  try {
    await assert.rejects(assertPortFree(port), /already in use/);
  } finally {
    await new Promise((done) => server.close(done));
  }
  await assertPortFree(port);
});

test("child environment isolates HMR and leaves the parent environment unchanged", () => {
  const parent = { PORT: "5000", REPLIT_DEV_DOMAIN: "preview.invalid", DATABASE_URL: "fixture" };
  const target = resolveBrowserTestTarget(parent, { allocatedPort: 41234 });
  const child = browserTestEnvironment(parent, target);
  assert.equal(child.PORT, "41234");
  assert.equal(child.TEST_BASE_URL, "http://localhost:41234");
  assert.equal(child.REPLIT_DEV_DOMAIN, undefined);
  assert.equal(child.BROWSER_TEST_LOCAL_IMAGE_STORAGE, undefined,
    "the test-runner process does not enable local image storage outside its owned app server");
  assert.equal(child.BROWSER_TEST_LOCAL_IMAGE_DIR, undefined,
    "the test-runner process does not leak its isolated server image directory to ordinary child processes");
  assert.equal(parent.REPLIT_DEV_DOMAIN, "preview.invalid");
  assert.equal(parent.PORT, "5000");
  assert.equal(child.DATABASE_URL, parent.DATABASE_URL);
});

test("ordinary Run starts the application while validation workflows remain", async () => {
  const replit = await readFile(resolve(root, ".replit"), "utf8");
  assert.match(replit, /runButton = "Start application"/);
  const workflows = new Map([...replit.matchAll(
    /\[\[workflows\.workflow\]\]\s*\nname = "([^"]+)"([\s\S]*?)(?=\[\[workflows\.workflow\]\]|\n\[agent\]|$)/g,
  )].map((match) => [match[1], match[2]]));
  const runTarget = replit.match(/runButton = "([^"]+)"/)[1];
  assert.match(workflows.get(runTarget), /args = "npm run dev"/);
  assert.doesNotMatch(workflows.get(runTarget), /workflow\.run|npm run test-/);
  for (const name of ["test-fast", "test-standard", "test-standard-plus", "test-heavy"]) {
    assert.match(workflows.get(name), new RegExp(`args = "npm run ${name}"`));
  }
});

test("every configured public preview binding is rejected, not just inherited PORT", () => {
  const ports = publicPreviewPorts();
  assert.ok(ports.includes(5000));
  for (const port of ports) {
    assert.throws(() => resolveBrowserTestTarget({
      PORT: "4999", BROWSER_TEST_PORT: String(port),
    }), /preview port/);
  }
  assert.throws(() => publicPreviewPorts("unreadable routing"), /Cannot establish/);
});

for (const previewRunning of [false, true]) {
  test(`actual Playwright owns a distinct target with preview ${previewRunning ? "running" : "stopped"}`, async () => {
    const preview = createHttpServer((_req, res) => res.end("normal-database-fixture"));
    const { port: previewPort } = await listenOnFreePort(preview);
    if (!previewRunning) await new Promise((done) => preview.close(done));
    try {
      const port = await allocateFreePort([...publicPreviewPorts(), previewPort]);
      const parentEnv = { PORT: String(previewPort), REPLIT_DEV_DOMAIN: "preview.invalid" };
      const target = resolveBrowserTestTarget(parentEnv, {
        allocatedPort: port, previewPorts: [...publicPreviewPorts(), previewPort],
      });
      const config = readPlaywrightConfig(browserTestEnvironment(parentEnv, target));
      assert.equal(config.use.baseURL, target.baseUrl);
      assert.equal(config.webServer.env.PORT, String(port));
      assert.equal(config.webServer.env.REPLIT_DEV_DOMAIN, "");
      assert.equal(config.webServer.reuseExistingServer, false);
      assert.equal(config.webServer.command, "node --import tsx server/index.ts");
      assert.equal(config.webServer.env.BROWSER_TEST_ISOLATED, "1");
      assert.equal(config.webServer.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE, "1",
        "only Playwright's owned isolated app server receives local image storage mode");
      assert.ok(
        config.webServer.env.BROWSER_TEST_LOCAL_IMAGE_DIR.startsWith(`${tmpdir()}${sep}`),
        "the isolated app server uses a temporary image directory",
      );
      const result = await runInertPlaywright(config);
      assert.equal(result.status, 0, result.output);
      await assertPortFree(port);
      if (previewRunning) {
        const response = await fetch(`http://127.0.0.1:${previewPort}`, { signal: AbortSignal.timeout(2_000) });
        assert.equal(await response.text(), "normal-database-fixture");
      } else {
        await assertPortFree(previewPort);
      }
    } finally {
      if (preview.listening) await new Promise((done) => preview.close(done));
    }
  });
}

test("actual Playwright rejects a late occupied target without reusing or disturbing it", async () => {
  const server = createHttpServer((_req, res) => res.end("unrelated"));
  const { port } = await listenOnFreePort(server);
  try {
    const config = readPlaywrightConfig({
      PORT: String(port), BROWSER_TEST_PORT: String(port), TEST_BASE_URL: `http://127.0.0.1:${port}`,
    });
    const result = await runInertPlaywright(config);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /already used|already in use/);
    const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(2_000) });
    assert.equal(await response.text(), "unrelated");
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("IPv6-only occupied targets are also rejected without closing the listener", async (t) => {
  const server = createServer();
  try {
    const { port } = await listenOnFreePort(server, "::1");
    await assert.rejects(assertPortFree(port), /already in use/);
    assert.equal(server.listening, true);
  } catch (error) {
    if (["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)) t.skip("Host has no IPv6 loopback");
    else throw error;
  } finally {
    if (server.listening) await new Promise((done) => server.close(done));
  }
});

async function runnerFixture({ setupStatus = 0, browserStatus = 0, groupGone = true, cleanupFails = false, occupiedPort } = {}) {
  const events = [];
  const imageDirs = [];
  const env = {
    PORT: "5000", DATABASE_URL: "postgresql://localhost/workspace_fixture",
    REPLIT_DEV_DOMAIN: "preview.invalid",
    BROWSER_TEST_SHARD_COUNT: "1",
    ...(occupiedPort ? { BROWSER_TEST_PORT: String(occupiedPort) } : {}),
  };
  const status = await runBrowserValidation({
    env, args: ["fixture.spec.ts"],
    createDatabase: async () => { events.push({ kind: "create" }); },
    dropDatabase: async () => {
      events.push({ kind: "drop" });
      if (cleanupFails) throw new Error("fixture cleanup failure");
    },
    runGroup: async (_command, args, options) => {
      const setup = args[0].endsWith("prepare-release-test-database.mjs");
      events.push({ kind: setup ? "setup" : "browser", env: options.env, args });
      if (!setup && options.env.BROWSER_TEST_LOCAL_IMAGE_DIR) {
        const imageDir = options.env.BROWSER_TEST_LOCAL_IMAGE_DIR;
        assert.ok(imageDir.startsWith(tmpdir()), "browser images are outside the workspace");
        assert.equal(existsSync(imageDir), true, "the owned image directory exists during browser tests");
        imageDirs.push(imageDir);
      }
      return { status: setup ? setupStatus : browserStatus, groupGone: setup || groupGone, processGroupId: 123 };
    },
    logger: { log() {}, error: (...args) => events.push({ kind: "error", message: args.map(String).join(" ") }) },
  });
  return { status, events, imageDirs };
}

test("runner sends the isolated DB and identical target through the real config then drops only after group exit", async () => {
  const { status, events, imageDirs } = await runnerFixture();
  assert.equal(status, 0);
  assert.deepEqual(events.map((e) => e.kind), ["create", "setup", "browser", "drop"]);
  const browser = events.find((e) => e.kind === "browser");
  const config = readPlaywrightConfig(browser.env);
  assert.equal(String(config.webServer.env.PORT), browser.env.PORT);
  assert.equal(config.use.baseURL, browser.env.TEST_BASE_URL);
  assert.notEqual(browser.env.PORT, "5000");
  assert.match(browser.env.DATABASE_URL, /\/browser_test_/);
  assert.equal(browser.env.RELEASE_SMOKE_DATABASE_URL, browser.env.DATABASE_URL);
  assert.equal(browser.env.REPLIT_DEV_DOMAIN, undefined);
  assert.equal(config.webServer.env.BROWSER_TEST_LOCAL_IMAGE_DIR, imageDirs[0]);
  assert.ok(browser.env.BROWSER_TEST_STORAGE_STATE.startsWith(tmpdir()));
  assert.ok(browser.env.BROWSER_TEST_CLERK_FIXTURE_MARKER.startsWith(tmpdir()));
  assert.equal(imageDirs.length, 1);
  assert.equal(existsSync(imageDirs[0]), false, "the image directory is removed after confirmed process-group exit");
  assert.equal(browser.args.at(-1), "fixture.spec.ts");
});

test("parallel runner isolates shard targets and merges every blob report to the gate JSON path", async (t) => {
  const shardRoots = [];
  let mergeInvocation;
  const seenPorts = new Set();
  const status = await runBrowserValidation({
    env: {
      PORT: "5000",
      DATABASE_URL: "postgresql://localhost/workspace_fixture",
      BROWSER_TEST_SHARD_COUNT: "3",
    },
    args: [],
    runGroup: async (command, args, options) => {
      const isMerge = args.includes("merge-reports");
      if (isMerge) {
        mergeInvocation = { args, env: options.env };
        return { status: 0, groupGone: true, processGroupId: 1234 };
      }
      const shard = Number(options.env.BROWSER_TEST_SHARD_INDEX);
      assert.equal(options.env.BROWSER_TEST_SHARD_CHILD, "1");
      assert.equal(options.env.BROWSER_TEST_SHARD_TOTAL, "3");
      assert.equal(args.at(-1), `--shard=${shard}/3`);
      assert.notEqual(command, "npm");
      assert.ok(!seenPorts.has(options.env.BROWSER_TEST_PORT), "each shard has its own port");
      seenPorts.add(options.env.BROWSER_TEST_PORT);
      const blobDir = resolve(options.env.BROWSER_TEST_SHARD_ROOT, "blob");
      await import("node:fs/promises").then(({ mkdir, writeFile }) =>
        mkdir(blobDir, { recursive: true }).then(() =>
          writeFile(resolve(blobDir, `report-${shard}.zip`), `shard-${shard}`)));
      shardRoots.push(options.env.BROWSER_TEST_SHARD_ROOT);
      return { status: 0, groupGone: true, processGroupId: 1000 + shard };
    },
    logger: { log() {}, error: (...args) => { throw new Error(args.map(String).join(" ")); } },
  });
  t.after(async () => {
    for (const root of shardRoots) await rm(resolve(root, ".."), { recursive: true, force: true });
  });
  assert.equal(status, 0);
  assert.equal(seenPorts.size, 3);
  assert.ok(mergeInvocation, "the report merge command runs after all shards");
  assert.equal(mergeInvocation.args[2], "--reporter=json,html");
  assert.match(mergeInvocation.env.PLAYWRIGHT_JSON_OUTPUT_NAME, /test-results\/failure-gate\/playwright\.json/);
  const blobDir = mergeInvocation.args.at(-1);
  assert.deepEqual((await readdir(blobDir)).sort(), [
    "shard-1-report-1.zip",
    "shard-2-report-2.zip",
    "shard-3-report-3.zip",
  ]);
});

test("runner preserves setup, browser and cleanup failures, and retains data for surviving groups", async (t) => {
  const survivingImageDirs = [];
  t.after(async () => {
    for (const directory of survivingImageDirs) {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const setup = await runnerFixture({ setupStatus: 17 });
  assert.equal(setup.status, 17);
  assert.deepEqual(setup.events.map((e) => e.kind), ["create", "setup", "drop"]);
  assert.deepEqual(setup.imageDirs, [], "image storage is allocated only after successful setup");
  for (const browserStatus of [0, 23]) {
    const cleanup = await runnerFixture({ browserStatus, cleanupFails: true });
    assert.equal(cleanup.status, browserStatus || 1);
    assert.equal(cleanup.events.at(-1).kind, "error");
    assert.equal(existsSync(cleanup.imageDirs[0]), false, "a stopped browser group permits cleanup");
    const survivor = await runnerFixture({ browserStatus, groupGone: false });
    assert.equal(survivor.status, browserStatus || 1);
    assert.equal(survivor.events.some((e) => e.kind === "drop"), false);
    assert.match(survivor.events.at(-1).message, /Refusing to drop/);
    assert.equal(existsSync(survivor.imageDirs[0]), true, "uncertain shutdown retains files the server may still use");
    survivingImageDirs.push(...survivor.imageDirs);
  }
});

test("uncertain app shutdown prevents all disposable-database connection termination and drop", async () => {
  const events = [];
  let adminClientCreated = false;
  let processRuns = 0;
  class FakeAdminClient extends EventEmitter {
    constructor() {
      super();
      adminClientCreated = true;
      this.connection = { stream: { destroy() {} } };
    }
    async connect() { events.push("connect"); }
    async query(sql) { events.push(sql.includes("pg_terminate_backend") ? "terminate" : "drop"); }
    async end() { events.push("end"); }
  }

  const status = await runBrowserValidation({
    env: {
      PORT: "5000", DATABASE_URL: "postgresql://localhost/workspace_fixture",
      BROWSER_TEST_SHARD_COUNT: "1",
    },
    createDatabase: async () => {},
    dropDatabase: (database) => dropTemporaryDatabase(database, {
      createClient: () => new FakeAdminClient(),
    }),
    runGroup: async () => {
      processRuns += 1;
      return { status: 0, groupGone: false, processGroupId: 321 };
    },
    logger: { log() {}, error: (...args) => events.push(args.map(String).join(" ")) },
  });

  assert.equal(status, 1);
  assert.equal(processRuns, 1, "later app startup must not run after uncertain shutdown");
  assert.equal(adminClientCreated, false, "no PostgreSQL admin client may be opened");
  assert.equal(events.length, 2);
  assert.match(events[0], /Browser process group 321 could not be confirmed stopped/);
  assert.match(events[1], /Refusing to drop .*browser process group .* could not be confirmed stopped/);
});

test("runner keeps the startup error visible when disposable database cleanup also fails", async () => {
  const events = [];
  const adminQueries = [];
  class FakeAdminClient extends EventEmitter {
    constructor() {
      super();
      this.connection = { stream: { destroy() {} } };
    }
    async connect() { adminQueries.push("connect"); }
    async query(sql) {
      adminQueries.push(sql.includes("pg_terminate_backend") ? "terminate" : "drop");
      throw new Error("database cleanup failure");
    }
    async end() { adminQueries.push("end"); }
  }
  const status = await runBrowserValidation({
    env: {
      PORT: "5000", DATABASE_URL: "postgresql://localhost/workspace_fixture",
      BROWSER_TEST_SHARD_COUNT: "1",
    },
    createDatabase: async () => {},
    dropDatabase: (database) => dropTemporaryDatabase(database, {
      createClient: () => new FakeAdminClient(),
    }),
    runGroup: async () => { throw new Error("application startup failure"); },
    logger: { log() {}, error: (...args) => events.push(args.map(String).join(" ")) },
  });

  assert.equal(status, 1);
  assert.deepEqual(adminQueries, ["connect", "terminate", "end"]);
  assert.ok(events.some((event) => event.includes("application startup failure")));
  assert.ok(events.some((event) => event.includes("database cleanup failure")));
});

test("isolated browser servers bind loopback without reusePort to prevent host port-metadata drift", async () => {
  const serverSource = await readFile(resolve(root, "server/index.ts"), "utf8");
  assert.match(serverSource, /BROWSER_TEST_ISOLATED === "1"/);
  assert.match(serverSource, /host:\s*isolatedBrowserTest\s*\?\s*"127\.0\.0\.1"\s*:\s*"0\.0\.0\.0"/);
  assert.match(serverSource, /reusePort:\s*!isolatedBrowserTest/);
});

test("occupied targets fail before database creation or subprocess dispatch", async () => {
  const { server, port } = await listenOnFreePort();
  try {
    const { status, events } = await runnerFixture({ occupiedPort: port });
    assert.equal(status, 1);
    assert.deepEqual(events.map((e) => e.kind), ["error"]);
    assert.match(events[0].message, /already in use/);
    assert.equal(server.listening, true);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

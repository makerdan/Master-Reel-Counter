import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

async function availablePort() {
  const server = createServer();
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolvePromise);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  await new Promise((resolvePromise) => server.close(resolvePromise));
  return address.port;
}

async function waitForCondition(predicate, timeoutMs = 15000, description = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function waitForFile(path, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const content = await readFile(path, "utf8");
      if (predicate(content)) return content;
    } catch {
      // The fixture has not created the file yet.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

test("dev supervisor rejects missing and invalid ports instead of using a fallback", async () => {
  for (const port of [undefined, "not-a-port", "0", "65536"]) {
    const env = { ...process.env, NODE_ENV: "test" };
    delete env.REPLIT_DEPLOYMENT;
    if (port === undefined) delete env.PORT;
    else env.PORT = port;
    const supervisor = spawn(
      process.execPath,
      [resolve("scripts/dev-supervisor.mjs")],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    supervisor.stdout.on("data", (chunk) => { output += chunk; });
    supervisor.stderr.on("data", (chunk) => { output += chunk; });
    const exitCode = await new Promise((resolvePromise) => {
      supervisor.once("close", (code) => resolvePromise(code));
    });
    assert.equal(exitCode, 2, `PORT=${String(port)} should be rejected`);
    assert.match(output, /PORT must be set to an integer from 1 to 65535/);
  }
});

test("dev supervisor fails closed under production indicators", async () => {
  const port = await availablePort();
  for (const overrides of [{ NODE_ENV: "production" }, { NODE_ENV: "test", REPLIT_DEPLOYMENT: "1" }]) {
    const env = { ...process.env, PORT: String(port), ...overrides };
    if (!("REPLIT_DEPLOYMENT" in overrides)) delete env.REPLIT_DEPLOYMENT;
    const supervisor = spawn(
      process.execPath,
      [resolve("scripts/dev-supervisor.mjs")],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    supervisor.stdout.on("data", (chunk) => { output += chunk; });
    supervisor.stderr.on("data", (chunk) => { output += chunk; });
    const exitCode = await new Promise((resolvePromise) => {
      supervisor.once("close", (code) => resolvePromise(code));
    });
    assert.equal(exitCode, 2, `production guard should reject ${JSON.stringify(overrides)}: ${output}`);
    assert.match(output, /Refusing to start/);
  }
});

test("dev supervisor restarts a crashed server, verifies real health, and cleans up its child process group", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dev-supervisor-"));
  const fixture = join(directory, "fixture.ts");
  const state = join(directory, "state.txt");
  const descendantPidFile = join(directory, "descendant.pid");
  const port = await availablePort();

  await writeFile(
    fixture,
    `import http from "node:http";
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const state = process.env.DEV_FIXTURE_STATE!;
const descendantPidFile = process.env.DEV_DESCENDANT_PID_FILE!;
let starts = 0;
try { starts = readFileSync(state, "utf8").trim().split("\\n").filter(Boolean).length; } catch {}
appendFileSync(state, "start\\n");
const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(descendantPidFile, String(worker.pid));
const server = http.createServer((req, res) => {
  if (req.url === "/api/healthz") {
    res.setHeader("Content-Type", "application/json");
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.statusCode = 404;
  res.end();
});
server.listen(Number(process.env.PORT), "0.0.0.0", () => {
  if (starts === 0) setTimeout(() => process.exit(7), 200);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
`,
  );

  const env = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(port),
    DEV_SUPERVISOR_ENTRY: fixture,
    DEV_FIXTURE_STATE: state,
    DEV_DESCENDANT_PID_FILE: descendantPidFile,
    DEV_STARTUP_TIMEOUT_MS: "5000",
    DEV_STOP_GRACE_MS: "1000",
    DEV_STOP_KILL_MS: "1000",
  };
  delete env.REPLIT_DEPLOYMENT;

  const supervisor = spawn(
    process.execPath,
    [resolve("scripts/dev-supervisor.mjs")],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );

  let output = "";
  supervisor.stdout.on("data", (chunk) => { output += chunk; });
  supervisor.stderr.on("data", (chunk) => { output += chunk; });

  let descendantPid = null;
  try {
    await waitForFile(
      state,
      (content) =>
        content.trim().split("\n").length >= 2 &&
        /Server ready on port/.test(output),
    );
    descendantPid = Number((await readFile(descendantPidFile, "utf8")).trim());
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 1);
    assert.match(output, /stopped unexpectedly/);
    assert.match(output, /Server ready on port/);
  } finally {
    supervisor.kill("SIGTERM");
    await new Promise((resolvePromise) => supervisor.once("exit", resolvePromise));
    if (descendantPid && processAlive(descendantPid)) {
      try { process.kill(descendantPid, "SIGKILL"); } catch {}
    }
    await rm(directory, { recursive: true, force: true });
  }

  assert.equal(
    processAlive(descendantPid),
    false,
    "owned child process group shutdown must also terminate descendant worker processes",
  );

  const portProbe = createServer();
  await new Promise((resolvePromise, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(port, "127.0.0.1", resolvePromise);
  });
  await new Promise((resolvePromise) => portProbe.close(resolvePromise));
});

test("dev supervisor does not signal a pre-existing listener and starts once the port becomes free", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dev-supervisor-busy-"));
  const fixture = join(directory, "fixture.ts");
  const port = await availablePort();

  await writeFile(
    fixture,
    `import http from "node:http";
const server = http.createServer((req, res) => {
  if (req.url === "/api/healthz") {
    res.setHeader("Content-Type", "application/json");
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.statusCode = 404;
  res.end();
});
server.listen(Number(process.env.PORT), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
`,
  );

  // Start a pre-existing unrelated listener on the target port.
  const preExisting = spawn(
    process.execPath,
    [
      "-e",
      `const net = require("node:net"); const s = net.createServer(); s.listen(${port}, "127.0.0.1", () => console.log("READY")); setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error("pre-existing listener did not start")), 5000);
    preExisting.stdout.on("data", (chunk) => {
      if (String(chunk).includes("READY")) {
        clearTimeout(timer);
        resolvePromise();
      }
    });
  });

  const env = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(port),
    DEV_SUPERVISOR_ENTRY: fixture,
    DEV_STARTUP_TIMEOUT_MS: "5000",
    DEV_STOP_GRACE_MS: "1000",
    DEV_STOP_KILL_MS: "1000",
  };
  delete env.REPLIT_DEPLOYMENT;

  const supervisor = spawn(
    process.execPath,
    [resolve("scripts/dev-supervisor.mjs")],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  supervisor.stdout.on("data", (chunk) => { output += chunk; });
  supervisor.stderr.on("data", (chunk) => { output += chunk; });

  try {
    await waitForCondition(
      () => /PROTECTED_BUSY/.test(output),
      10000,
      "PROTECTED_BUSY inventory log",
    );
    assert.equal(preExisting.exitCode, null, "pre-existing listener must never be signaled by dev-supervisor");

    // Release the pre-existing listener cleanly; dev-supervisor should then start.
    preExisting.kill("SIGTERM");
    await new Promise((resolvePromise) => preExisting.once("close", resolvePromise));

    await waitForCondition(
      () => /Server ready on port/.test(output),
      15000,
      "dev-supervisor server ready after port freed",
    );
  } finally {
    if (preExisting.exitCode === null) preExisting.kill("SIGKILL");
    supervisor.kill("SIGTERM");
    await new Promise((resolvePromise) => supervisor.once("exit", resolvePromise));
    await rm(directory, { recursive: true, force: true });
  }
});

test("dev supervisor rejects HTML-200 health responses and never reports ready", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dev-supervisor-html-"));
  const fixture = join(directory, "fixture.ts");
  const port = await availablePort();

  await writeFile(
    fixture,
    `import http from "node:http";
const server = http.createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.statusCode = 200;
  res.end("<html><body>Not JSON health</body></html>");
});
server.listen(Number(process.env.PORT), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
`,
  );

  const env = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(port),
    DEV_SUPERVISOR_ENTRY: fixture,
    DEV_STARTUP_TIMEOUT_MS: "1500",
    DEV_STOP_GRACE_MS: "1000",
    DEV_STOP_KILL_MS: "1000",
  };
  delete env.REPLIT_DEPLOYMENT;

  const supervisor = spawn(
    process.execPath,
    [resolve("scripts/dev-supervisor.mjs")],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  supervisor.stdout.on("data", (chunk) => { output += chunk; });
  supervisor.stderr.on("data", (chunk) => { output += chunk; });

  try {
    await waitForCondition(
      () => /Server did not pass health check/.test(output),
      10000,
      "health check timeout on HTML-200",
    );
    assert.doesNotMatch(output, /Server ready on port/);
  } finally {
    supervisor.kill("SIGTERM");
    await new Promise((resolvePromise) => supervisor.once("exit", resolvePromise));
    await rm(directory, { recursive: true, force: true });
  }
});

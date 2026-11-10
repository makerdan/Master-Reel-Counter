import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runOwnedProcessGroup } from "../lib/owned-process-group.mjs";

const root = resolve(import.meta.dirname, "../..");

export function readPlaywrightConfig(env) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    resolve(root, "node_modules/tsx/dist/cli.mjs"), "-e",
    'import config from "./playwright.config.ts"; console.log(JSON.stringify(config));',
  ], { cwd: root, env: childEnv, encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
}

// Exercise Playwright's actual server ownership, but no app, database or provider.
export async function runInertPlaywright(config) {
  const directory = await mkdtemp(resolve(tmpdir(), "browser-routing-"));
  const cli = resolve(root, "node_modules/@playwright/test/cli.js");
  const playwright = pathToFileURL(resolve(root, "node_modules/@playwright/test/index.mjs")).href;
  const serverScript = resolve(directory, "server.mjs");
  const fixtureConfig = resolve(directory, "playwright.config.mjs");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  await writeFile(serverScript, `
    import http from "node:http";
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({database: "isolated-fixture"}));
    });
    server.listen({port: Number(process.env.PORT), host: "127.0.0.1", reusePort: false});
    process.on("SIGTERM", () => server.close(() => process.exit(0)));
  `);
  await writeFile(resolve(directory, "routing.spec.mjs"), `
    import { test, expect } from ${JSON.stringify(playwright)};
    test("requests reach the isolated target", async ({ request }) => {
      const response = await request.get("/api/healthz");
      expect(await response.json()).toEqual({database: "isolated-fixture"});
    });
  `);
  await writeFile(fixtureConfig, `
    export default ${JSON.stringify({
      testDir: directory,
      testMatch: "routing.spec.mjs",
      outputDir: resolve(directory, "results"),
      reporter: [["line"]],
      workers: 1,
      retries: 0,
      use: { baseURL: config.use.baseURL },
      webServer: {
        ...config.webServer,
        command: `${JSON.stringify(process.execPath)} ${JSON.stringify(serverScript)}`,
        timeout: 8_000,
      },
    })};
  `);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort("SIGTERM"), 20_000);
  let output = "";
  try {
    const result = await runOwnedProcessGroup(process.execPath, [
      cli, "test", "--config", fixtureConfig,
    ], {
      cwd: root, env, signal: abort.signal,
      onOutput: (chunk) => { output += chunk; },
    });
    assert.equal(result.groupGone, true, "owned fixture processes must stop");
    return { ...result, output };
  } finally {
    clearTimeout(timer);
    await rm(directory, { recursive: true, force: true });
  }
}

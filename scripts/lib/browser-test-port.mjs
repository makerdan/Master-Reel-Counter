import { createServer } from "node:net";
import { readFileSync } from "node:fs";

/** Read routing, not environment guesses: even a stopped preview owns its binding. */
export function publicPreviewPorts(source = readFileSync(new URL("../../.replit", import.meta.url), "utf8")) {
  const ports = [...source.matchAll(/\[\[ports\]\]([\s\S]*?)(?=\n\[|$)/g)]
    .map((section) => section[1].match(/^\s*localPort\s*=\s*(\d+)\s*$/m)?.[1])
    .filter(Boolean).map((port) => parsePort(port, ".replit localPort"));
  if (ports.length === 0) throw new Error("Cannot establish public preview port routing from .replit.");
  return ports;
}

/** A free-port observation, not a reservation; Playwright must also refuse reuse. */
export async function allocateFreePort(excludedPorts = publicPreviewPorts()) {
  const server = createServer();
  for (let attempt = 0; attempt < 16; attempt++) {
    await new Promise((done, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", done);
    });
    const { port } = server.address();
    await new Promise((done) => server.close(done));
    if (!excludedPorts.includes(port)) return port;
  }
  throw new Error("Could not allocate a browser port distinct from public preview routing.");
}

function parsePort(value, label) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new Error(`${label} must be an integer from 1 to 65535.`);
  }
  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new Error(`${label} must be an integer from 1 to 65535.`);
  }
  return port;
}

/**
 * Selects the one port used by both the browser-test server and its base URL.
 * Outside CI it is never the development preview port. CI keeps its configured
 * PORT because it has no preview.
 */
export function resolveBrowserTestTarget(env, {
  allocatedPort,
  previewPorts = publicPreviewPorts(),
  allowExternal = false,
} = {}) {
  let port;
  const isolatedFromPreview = !env.CI;
  const explicitUrl = env.TEST_BASE_URL ? new URL(env.TEST_BASE_URL) : undefined;
  if (explicitUrl && (
    !["http:", "https:"].includes(explicitUrl.protocol) ||
    explicitUrl.username || explicitUrl.password ||
    explicitUrl.pathname !== "/" || explicitUrl.search || explicitUrl.hash
  )) throw new Error("TEST_BASE_URL must be an HTTP(S) origin without credentials, path, query or fragment.");
  const local = !explicitUrl || ["localhost", "127.0.0.1", "[::1]"].includes(explicitUrl.hostname);
  if (!local && !allowExternal) throw new Error("Isolated browser TEST_BASE_URL must target a local server.");
  const urlPort = explicitUrl ? Number(explicitUrl.port || (explicitUrl.protocol === "https:" ? 443 : 80)) : undefined;
  if (env.CI) {
    port = parsePort(env.PORT, "Browser validation PORT");
    if (env.BROWSER_TEST_PORT !== undefined && parsePort(env.BROWSER_TEST_PORT, "BROWSER_TEST_PORT") !== port) {
      throw new Error("BROWSER_TEST_PORT conflicts with CI PORT.");
    }
  } else {
    const requested = env.BROWSER_TEST_PORT ??
      (urlPort && String(urlPort)) ?? (allocatedPort && String(allocatedPort)) ?? env.PORT;
    port = parsePort(requested, "BROWSER_TEST_PORT");
    if (local && previewPorts.includes(port)) {
      throw new Error(
        `BROWSER_TEST_PORT ${port} conflicts with the development preview port; choose a different port.`,
      );
    }
  }
  if (local && urlPort !== undefined && urlPort !== port) {
    throw new Error(`TEST_BASE_URL port ${urlPort} conflicts with the browser test port ${port}.`);
  }
  return {
    port,
    isolatedFromPreview,
    baseUrl: env.TEST_BASE_URL ?? `http://localhost:${port}`,
    external: !local,
  };
}

/** Command-local only: local Vite must not connect to the preview's HMR token. */
export function browserTestEnvironment(env, target) {
  const childEnv = {
    ...env,
    PORT: String(target.port),
    TEST_BASE_URL: target.baseUrl,
    BROWSER_TEST_PORT: String(target.port),
    BROWSER_TEST_ISOLATED: "1",
  };
  delete childEnv.REPLIT_DEV_DOMAIN;
  return childEnv;
}

/** Rejects (never reuses) a port that something already listens on. */
export async function assertPortFree(port) {
  for (const host of ["0.0.0.0", "::"]) {
    const server = createServer();
    try {
      await new Promise((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolvePromise);
      });
    } catch (error) {
      if (error?.code === "EAFNOSUPPORT" || error?.code === "EADDRNOTAVAIL") continue;
      if (error?.code === "EADDRINUSE") {
        throw new Error(
          `Browser test port ${port} is already in use; refusing to reuse an existing server.`,
        );
      }
      throw error;
    }
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
}

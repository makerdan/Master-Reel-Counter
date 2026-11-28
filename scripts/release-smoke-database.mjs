#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { chmod, open, readFile, rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { assertIsolatedReleaseDatabase } from "./release-schema-preflight.mjs";

const DEFAULT_TIMEOUTS = Object.freeze({
  connection: 5_000,
  query: 10_000,
  shutdown: 2_000,
});

function databaseUrlWithName(urlString, databaseName) {
  const url = new URL(urlString);
  url.pathname = `/${encodeURIComponent(databaseName)}`;
  return url.toString();
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function safeFailure(action, error, cleanupErrors = []) {
  const code = typeof error?.code === "string" ? ` (${error.code})` : "";
  const cleanup = cleanupErrors.length
    ? ` Cleanup also failed: ${cleanupErrors.map((cleanupError) => {
      if (cleanupError.message?.startsWith("Managed Clerk release could not ")) {
        return cleanupError.message;
      }
      const cleanupCode = typeof cleanupError.code === "string" ? ` (${cleanupError.code})` : "";
      return `Temporary database cleanup failed${cleanupCode}.`;
    }).join("; ")}`
    : "";
  const failure = new Error(
    `Managed Clerk release could not ${action}${code}.${cleanup} Verify that DATABASE_URL is a PostgreSQL credential with permission to create and drop temporary databases. No publishing data was used.`,
  );
  // Preserve machine-readable classification, never raw driver details or URLs.
  if (typeof error?.code === "string") failure.code = error.code;
  return failure;
}

function timeoutError(action) {
  const error = new Error(`Timed out while attempting to ${action}`);
  error.code = "ETIMEDOUT";
  return error;
}

function destroyClientConnection(client) {
  client.connection?.stream?.destroy();
}

async function callClientWithin(client, method, timeoutMs, action, ...args) {
  let timer;
  const operation = Promise.resolve().then(() => client[method](...args));
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          destroyClientConnection(client);
          reject(timeoutError(action));
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function clientOptions(connectionString, timeouts) {
  return {
    connectionString,
    connectionTimeoutMillis: timeouts.connection,
    query_timeout: timeouts.query,
    statement_timeout: timeouts.query,
  };
}

function clientTimeouts(overrides) {
  const timeouts = { ...DEFAULT_TIMEOUTS, ...overrides };
  for (const [operation, timeoutMs] of Object.entries(timeouts)) {
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`Release smoke database ${operation} timeout must be a positive integer`);
    }
  }
  return timeouts;
}

async function writeState(statePath, state) {
  const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(JSON.stringify(state));
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, statePath);
    await chmod(statePath, 0o600);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function createOwnedDatabase(
  publicationDatabaseUrl,
  statePath,
  { ClientClass = Client, uuid = randomUUID, timeouts: timeoutOverrides } = {},
) {
  const timeouts = clientTimeouts(timeoutOverrides);
  const databaseName = `release_smoke_${process.pid}_${uuid().replaceAll("-", "")}`;
  const adminUrl = databaseUrlWithName(publicationDatabaseUrl, "postgres");
  const state = {
    owned: true,
    databaseName,
  };
  await writeState(statePath, state);
  const admin = new ClientClass(clientOptions(adminUrl, timeouts));
  let operationError;
  const cleanupErrors = [];
  try {
    await callClientWithin(admin, "connect", timeouts.connection, "connect to the release database server");
    await callClientWithin(
      admin,
      "query",
      timeouts.query,
      "create the isolated temporary database",
      `CREATE DATABASE ${quoteIdentifier(databaseName)}`,
    );
  } catch (error) {
    operationError = error;
    try {
      await dropOwnedDatabase(state, {
        ClientClass,
        publicationDatabaseUrl,
        timeouts,
      });
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
  }
  try {
    await callClientWithin(admin, "end", timeouts.shutdown, "close the release database client");
  } catch (shutdownError) {
    cleanupErrors.push(safeFailure("close its temporary database client", shutdownError));
  }
  if (operationError) {
    throw safeFailure("create its isolated temporary database", operationError, cleanupErrors);
  }
  if (cleanupErrors.length) {
    throw cleanupErrors[0];
  }
  return state;
}

export async function dropOwnedDatabase(
  state,
  {
    ClientClass = Client,
    publicationDatabaseUrl = process.env.DATABASE_URL,
    timeouts: timeoutOverrides,
  } = {},
) {
  if (state?.owned === false) return;
  if (state?.owned !== true ||
      typeof state.databaseName !== "string" ||
      !/^release_smoke_[1-9]\d*_[0-9a-f]{32}$/.test(state.databaseName)) {
    throw new Error("Refusing release database cleanup without valid run-owned database state");
  }
  if (!publicationDatabaseUrl) {
    throw new Error("DATABASE_URL is required to remove an owned release smoke database");
  }
  const timeouts = clientTimeouts(timeoutOverrides);
  assertIsolatedReleaseDatabase({
    releaseDatabaseUrl: databaseUrlWithName(publicationDatabaseUrl, state.databaseName),
    publicationDatabaseUrl,
  });
  // Two fresh-client attempts bound recovery to this exact state-owned target.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await dropOwnedDatabaseOnce(state, ClientClass, publicationDatabaseUrl, timeouts);
      return;
    } catch (error) {
      const transient = /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|080[0-9A-Z]{2}|57P0[123]|57014|55P03|55006)$/.test(error.code ?? "");
      if (attempt === 1 || !transient) throw error;
    }
  }
}

async function dropOwnedDatabaseOnce(state, ClientClass, publicationDatabaseUrl, timeouts) {
  const adminUrl = databaseUrlWithName(publicationDatabaseUrl, "postgres");
  const admin = new ClientClass(clientOptions(adminUrl, timeouts));
  let operationError;
  const cleanupErrors = [];
  try {
    await callClientWithin(admin, "connect", timeouts.connection, "connect to the release database server");
    await callClientWithin(
      admin,
      "query",
      timeouts.query,
      "terminate connections to the temporary database",
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [state.databaseName],
    );
    await callClientWithin(
      admin,
      "query",
      timeouts.query,
      "remove the isolated temporary database",
      `DROP DATABASE IF EXISTS ${quoteIdentifier(state.databaseName)}`,
    );
  } catch (error) {
    operationError = error;
  }
  try {
    await callClientWithin(admin, "end", timeouts.shutdown, "close the release database client");
  } catch (shutdownError) {
    cleanupErrors.push(safeFailure("close its temporary database client", shutdownError));
  }
  if (operationError) {
    throw safeFailure("remove its isolated temporary database", operationError, cleanupErrors);
  }
  if (cleanupErrors.length) {
    throw cleanupErrors[0];
  }
}

export async function selectTarget(
  statePath,
  environment = process.env,
  dependencies = {},
) {
  const publicationDatabaseUrl = environment.DATABASE_URL;
  if (!publicationDatabaseUrl) {
    throw new Error(
      "Managed Clerk release requires DATABASE_URL as the publishing database target before compilation.",
    );
  }

  let state;
  if (environment.RELEASE_SMOKE_DATABASE_URL) {
    assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: environment.RELEASE_SMOKE_DATABASE_URL,
      publicationDatabaseUrl,
    });
    state = {
      owned: false,
    };
    await writeState(statePath, state);
  } else {
    state = await createOwnedDatabase(publicationDatabaseUrl, statePath, dependencies);
    assertIsolatedReleaseDatabase({
      releaseDatabaseUrl: databaseUrlWithName(publicationDatabaseUrl, state.databaseName),
      publicationDatabaseUrl,
    });
  }

  console.log(
    state.owned
      ? `[release-database] Created run-owned temporary database ${state.databaseName}.`
      : "[release-database] Using explicitly configured isolated smoke database.",
  );
}

async function main() {
  const [action, statePath] = process.argv.slice(2);
  if (action === "select") {
    if (!statePath) throw new Error("Release database state path is required");
    await selectTarget(statePath);
  } else if (action === "url") {
    if (!statePath) throw new Error("Release database state path is required");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    const selectedUrl = state.owned
      ? databaseUrlWithName(process.env.DATABASE_URL, state.databaseName)
      : process.env.RELEASE_SMOKE_DATABASE_URL;
    if (!selectedUrl) throw new Error("Selected release smoke database URL is unavailable");
    process.stdout.write(selectedUrl);
  } else if (action === "cleanup") {
    if (!statePath) throw new Error("Release database state path is required");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    await dropOwnedDatabase(state);
    if (state.owned) {
      console.log(`[release-database] Removed run-owned temporary database ${state.databaseName}.`);
    }
  } else {
    throw new Error("Usage: release-smoke-database.mjs <select|url|cleanup> <state-path>");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Managed Clerk release database lifecycle failed.");
    process.exitCode = 1;
  });
}
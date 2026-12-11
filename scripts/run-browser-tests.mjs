#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createTemporaryDatabase,
  dropTemporaryDatabase,
} from "./lib/browser-test-database.mjs";
import { assertIsolatedReleaseDatabase } from "./release-schema-preflight.mjs";
import {
  allocateFreePort,
  assertPortFree,
  browserTestEnvironment,
  resolveBrowserTestTarget,
} from "./lib/browser-test-port.mjs";
import { formatBrowserProjectCoverage } from "./lib/browser-project-coverage.mjs";
import {
  runOwnedProcessGroup,
  signalExitCode,
} from "./lib/owned-process-group.mjs";

// Explicit dependency arguments are only an import-time test seam, never env overrides.
export async function runBrowserValidation({
  env = process.env,
  args = [],
  createDatabase = createTemporaryDatabase,
  dropDatabase = dropTemporaryDatabase,
  runGroup = runOwnedProcessGroup,
  logger = console,
} = {}) {
const sourceDatabaseUrl = env.DATABASE_URL;
if (!sourceDatabaseUrl) {
  throw new Error(
    "Heavy browser validation requires DATABASE_URL as the publishing database target",
  );
}

function databaseUrlWithName(urlString, databaseName) {
  const url = new URL(urlString);
  url.pathname = `/${encodeURIComponent(databaseName)}`;
  return url.toString();
}

let temporaryDatabase;
let browserDatabaseUrl = env.RELEASE_SMOKE_DATABASE_URL;
let browserTestImageDir;
let mostRecentProcessGroup;
let validationStatus = 0;
let validationError;
let cleanupError;
let requestedSignal;
const cancellation = new AbortController();

function requestCancellation(signal) {
  if (requestedSignal) return;
  requestedSignal = signal;
  cancellation.abort(signal);
}

const onSigint = () => requestCancellation("SIGINT");
const onSigterm = () => requestCancellation("SIGTERM");
process.on("SIGINT", onSigint);
process.on("SIGTERM", onSigterm);

async function run(command, args, env) {
  if (cancellation.signal.aborted) {
    return {
      status: signalExitCode(requestedSignal),
      groupGone: true,
      processGroupId: undefined,
    };
  }
  const result = await runGroup(command, args, {
    cwd: resolve(import.meta.dirname, ".."),
    env,
    stdio: "inherit",
    signal: cancellation.signal,
  });
  mostRecentProcessGroup = result;
  validationStatus = result.status;
  if (!result.groupGone) {
    throw new Error(
      `Browser process group ${result.processGroupId} could not be confirmed stopped`,
    );
  }
  return result;
}

try {
  if (!cancellation.signal.aborted) {
    const target = resolveBrowserTestTarget(env, {
      allocatedPort: env.CI || env.BROWSER_TEST_PORT || env.TEST_BASE_URL
        ? undefined : await allocateFreePort(),
    });
    await assertPortFree(target.port);
    logger.log(formatBrowserProjectCoverage(env));
    if (browserDatabaseUrl) {
      assertIsolatedReleaseDatabase({
        releaseDatabaseUrl: browserDatabaseUrl,
        publicationDatabaseUrl: sourceDatabaseUrl,
      });
    } else {
      const databaseName = `browser_test_${process.pid}_${randomUUID().replaceAll("-", "")}`;
      browserDatabaseUrl = databaseUrlWithName(sourceDatabaseUrl, databaseName);
      assertIsolatedReleaseDatabase({
        releaseDatabaseUrl: browserDatabaseUrl,
        publicationDatabaseUrl: sourceDatabaseUrl,
      });
      // Retain ownership even if CREATE succeeds remotely but its response or
      // client shutdown stalls. Cleanup still has to attempt the generated name.
      temporaryDatabase = {
        databaseName,
        databaseUrl: browserDatabaseUrl,
        adminUrl: databaseUrlWithName(sourceDatabaseUrl, "postgres"),
      };
      await createDatabase(temporaryDatabase);
      browserDatabaseUrl = temporaryDatabase.databaseUrl;
    }

    const setupResult = await run(
      process.execPath,
      [resolve(import.meta.dirname, "prepare-release-test-database.mjs")],
      {
        ...env,
        DATABASE_URL: sourceDatabaseUrl,
        RELEASE_SMOKE_DATABASE_URL: browserDatabaseUrl,
        RELEASE_PUBLICATION_SCHEMA_PREFLIGHT: "0",
      },
    );
    validationStatus = setupResult.status;
    if (validationStatus === 0 && !cancellation.signal.aborted) {
      await assertPortFree(target.port);
      if (!target.external) {
        browserTestImageDir = await mkdtemp(join(tmpdir(), "replit-browser-test-images-"));
      }
      const browserResult = await run(
        process.execPath,
        [resolve(import.meta.dirname, "../node_modules/@playwright/test/cli.js"), "test", ...args],
        {
          ...browserTestEnvironment(env, target),
          ...(browserTestImageDir
            ? { BROWSER_TEST_LOCAL_IMAGE_DIR: browserTestImageDir }
            : {}),
          DATABASE_URL: browserDatabaseUrl,
          RELEASE_SMOKE_DATABASE_URL: browserDatabaseUrl,
          RELEASE_PUBLICATION_DATABASE_URL: sourceDatabaseUrl,
        },
      );
      validationStatus = browserResult.status;
    }
  }
} catch (error) {
  validationError = error;
} finally {
  if (temporaryDatabase) {
    if (mostRecentProcessGroup && !mostRecentProcessGroup.groupGone) {
      cleanupError = new Error(
        `Refusing to drop ${temporaryDatabase.databaseName}: browser process group ${mostRecentProcessGroup.processGroupId} could not be confirmed stopped`,
      );
      if (mostRecentProcessGroup.terminationError) {
        cleanupError.cause = mostRecentProcessGroup.terminationError;
      }
    } else {
      try {
        await dropDatabase(temporaryDatabase);
      } catch (error) {
        cleanupError = error;
      }
    }
  }
  if (browserTestImageDir) {
    if (mostRecentProcessGroup && !mostRecentProcessGroup.groupGone) {
      cleanupError ??= new Error(
        `Refusing to remove browser-test image directory while process group ${mostRecentProcessGroup.processGroupId} may still use it`,
      );
    } else {
      try {
        await rm(browserTestImageDir, { recursive: true, force: true });
      } catch (error) {
        cleanupError ??= error;
      }
    }
  }
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
}

if (validationError) {
  logger.error("Browser validation failed:", validationError);
  if (validationStatus === 0) validationStatus = 1;
}
if (cleanupError) {
  logger.error("Browser validation cleanup failed:", cleanupError);
  if (validationStatus === 0) validationStatus = 1;
}
if (requestedSignal && validationStatus === 0) {
  validationStatus = signalExitCode(requestedSignal);
}
return validationStatus;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runBrowserValidation({ args: process.argv.slice(2) });
}

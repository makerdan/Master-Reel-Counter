#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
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

const shardCount = Number(env.BROWSER_TEST_SHARD_COUNT ?? 4);
if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 8) {
  throw new Error("BROWSER_TEST_SHARD_COUNT must be an integer from 1 to 8");
}
const hasExplicitShard = args.some((argument) =>
  argument === "--shard" || argument.startsWith("--shard="),
);
if (env.BROWSER_TEST_SHARD_CHILD !== "1" && shardCount > 1 && !hasExplicitShard) {
  if (env.BROWSER_TEST_PORT || env.TEST_BASE_URL) {
    throw new Error(
      "Parallel browser shards require an automatically allocated target; set BROWSER_TEST_SHARD_COUNT=1 for an explicit target",
    );
  }
  const cancellation = new AbortController();
  let requestedSignal;
  let validationError;
  const onSignal = (signal) => {
    if (requestedSignal) return;
    requestedSignal = signal;
    cancellation.abort(signal);
  };
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  const runId = `${process.pid}-${randomUUID()}`;
  const runRoot = resolve(import.meta.dirname, `../test-results/playwright-shards/${runId}`);
  let validationStatus = 0;
  try {
    await mkdir(runRoot, { recursive: true });
    logger.log(`[browser-tests] Running ${shardCount} isolated Playwright shards.`);
    const shardPorts = [];
    for (let index = 0; index < shardCount; index += 1) {
      shardPorts.push(await allocateFreePort(shardPorts));
    }
    const shardResults = await Promise.all(Array.from({ length: shardCount }, async (_, index) => {
      const shard = index + 1;
      const shardRoot = join(runRoot, `shard-${shard}`);
      const childEnv = {
        ...env,
        BROWSER_TEST_SHARD_CHILD: "1",
        BROWSER_TEST_SHARD_COUNT: "1",
        BROWSER_TEST_SHARD_INDEX: String(shard),
        BROWSER_TEST_SHARD_TOTAL: String(shardCount),
        BROWSER_TEST_SHARD_ROOT: shardRoot,
        BROWSER_TEST_PORT: String(shardPorts[index]),
      };
      try {
        const result = await runGroup(
          process.execPath,
          [
            resolve(import.meta.dirname, "run-browser-tests.mjs"),
            ...args,
            `--shard=${shard}/${shardCount}`,
          ],
          {
            cwd: resolve(import.meta.dirname, ".."),
            env: childEnv,
            stdio: "inherit",
            signal: cancellation.signal,
          },
        );
        if (!result.groupGone) {
          validationError ??= new Error(
            `Browser shard ${shard} process group ${result.processGroupId} could not be confirmed stopped`,
          );
          return 1;
        }
        return result.status;
      } catch (error) {
        validationError ??= error;
        return 1;
      }
    }));
    validationStatus = shardResults.find((status) => status !== 0) ?? 0;

    const reportPaths = await Promise.all(Array.from({ length: shardCount }, async (_, index) => {
      const shardRoot = join(runRoot, `shard-${index + 1}`);
      const blobDir = join(shardRoot, "blob");
      const mergedBlobDir = join(runRoot, "blobs");
      await mkdir(mergedBlobDir, { recursive: true });
      let files = [];
      try {
        files = await readdir(blobDir);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const reports = [];
      for (const file of files.filter((name) => name.endsWith(".zip"))) {
        const destination = join(mergedBlobDir, `shard-${index + 1}-${file}`);
        await rename(join(blobDir, file), destination);
        reports.push(destination);
      }
      return reports;
    }));
    const blobFiles = reportPaths.flat();
    if (blobFiles.length > 0 && !cancellation.signal.aborted) {
      const mergeResult = await runGroup(
        process.execPath,
        [
          resolve(import.meta.dirname, "../node_modules/@playwright/test/cli.js"),
          "merge-reports",
          "--reporter=json,html",
          join(runRoot, "blobs"),
        ],
        {
          cwd: resolve(import.meta.dirname, ".."),
          env: {
            ...env,
            PLAYWRIGHT_JSON_OUTPUT_NAME: "test-results/failure-gate/playwright.json",
          },
          stdio: "inherit",
          signal: cancellation.signal,
        },
      );
      if (!mergeResult.groupGone) {
        validationError ??= new Error(
          `Browser report merge process group ${mergeResult.processGroupId} could not be confirmed stopped`,
        );
        if (validationStatus === 0) validationStatus = 1;
      } else if (mergeResult.status !== 0 && validationStatus === 0) {
        validationStatus = mergeResult.status;
      }
    } else if (validationStatus === 0 && blobFiles.length === 0) {
      validationError ??= new Error("No Playwright shard reports were produced");
      validationStatus = 1;
    }
  } catch (error) {
    validationError = error;
    if (validationStatus === 0) validationStatus = 1;
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
  if (validationError) {
    logger.error("Parallel browser validation failed:", validationError);
    if (validationStatus === 0) validationStatus = 1;
  }
  if (requestedSignal && validationStatus === 0) {
    validationStatus = signalExitCode(requestedSignal);
  }
  return validationStatus;
}

function databaseUrlWithName(urlString, databaseName) {
  const url = new URL(urlString);
  url.pathname = `/${encodeURIComponent(databaseName)}`;
  return url.toString();
}

let temporaryDatabase;
let browserDatabaseUrl = env.RELEASE_SMOKE_DATABASE_URL;
let browserTestImageDir;
let browserTestAuthDir;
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
      allocatedPort: env.BROWSER_TEST_PORT || env.TEST_BASE_URL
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
      browserTestAuthDir = await mkdtemp(join(tmpdir(), "replit-browser-test-auth-"));
      const shardRoot = env.BROWSER_TEST_SHARD_ROOT
        ? resolve(env.BROWSER_TEST_SHARD_ROOT)
        : resolve(import.meta.dirname, "../test-results/playwright-artifacts");
      const storageStatePath = join(browserTestAuthDir, "user.json");
      const browserResult = await run(
        process.execPath,
        [resolve(import.meta.dirname, "../node_modules/@playwright/test/cli.js"), "test", ...args],
        {
          ...browserTestEnvironment(env, target),
          ...(browserTestImageDir
            ? { BROWSER_TEST_LOCAL_IMAGE_DIR: browserTestImageDir }
            : {}),
          BROWSER_TEST_AUTH_DIR: browserTestAuthDir,
          BROWSER_TEST_STORAGE_STATE: storageStatePath,
          BROWSER_TEST_CLERK_FIXTURE_MARKER: join(browserTestAuthDir, "clerk-fixture.json"),
          BROWSER_TEST_OUTPUT_DIR: join(shardRoot, "artifacts"),
          BROWSER_TEST_BLOB_DIR: join(shardRoot, "blob"),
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
  if (browserTestAuthDir) {
    if (mostRecentProcessGroup && !mostRecentProcessGroup.groupGone) {
      cleanupError ??= new Error(
        `Refusing to remove browser authentication fixture directory while process group ${mostRecentProcessGroup.processGroupId} may still use it`,
      );
    } else {
      try {
        await rm(browserTestAuthDir, { recursive: true, force: true });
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

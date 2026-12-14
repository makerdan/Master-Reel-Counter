import { defineConfig, devices } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBrowserProjectCoverage } from "./scripts/lib/browser-project-coverage.mjs";
import { resolveBrowserTestTarget } from "./scripts/lib/browser-test-port.mjs";

const target = resolveBrowserTestTarget(process.env, {
  allowExternal: process.env.BROWSER_TEST_ISOLATED !== "1",
});
const BASE_URL = target.baseUrl;

// In NixOS/Replit the bundled Playwright browser may not be available; fall
// back to the system Chromium installed via Nix if the env var is not already
// set.  The Nix store path may change between builds so we resolve it at
// runtime via `which chromium`.
import { execSync } from "child_process";
function findChromium(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  try {
    return execSync("which chromium", { encoding: "utf-8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}
const chromiumExecutable = findChromium();
const { webkitEnabled } = getBrowserProjectCoverage(process.env);
const shardChild = process.env.BROWSER_TEST_SHARD_CHILD === "1";
export default defineConfig({
  testDir: "./tests",
  testIgnore: ["release/**"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  // Each outer shard owns isolated account/server/database state. Keep tests
  // inside a shard serial so settings and sign-out journeys cannot collide.
  // Playwright clears outputDir at startup; shard paths must not overlap.
  outputDir: process.env.BROWSER_TEST_OUTPUT_DIR ?? "test-results/playwright-artifacts",
  reporter: shardChild
    ? [["blob", { outputDir: process.env.BROWSER_TEST_BLOB_DIR ?? "test-results/playwright-blob" }]]
    : [
        ["html", { open: "never" }],
        ["json", { outputFile: "test-results/failure-gate/playwright.json" }],
      ],
  globalSetup: "./tests/global-setup.ts",
  globalTeardown: "./tests/global-teardown.ts",
  use: {
    baseURL: BASE_URL,
    storageState: process.env.BROWSER_TEST_STORAGE_STATE ?? "tests/.auth/user.json",
    extraHTTPHeaders: {
      "x-replit-e2e": "1",
    },
    trace: "on-first-retry",
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    {
      name: "chromium",
      grepInvert: /@mobile-image-orientation|@mobile-location-preview-carousel/,
      use: {
        ...devices["Desktop Chrome"],
        ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : {}),
      },
    },
    {
      name: "mobile-chromium",
      grep: /@mobile-image-orientation|@mobile-location-preview-carousel/,
      use: {
        ...devices["Pixel 5"],
        ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : {}),
      },
    },
    ...(webkitEnabled
      ? [{
          name: "mobile-webkit",
          grep: /@mobile-image-orientation|@mobile-location-preview-carousel/,
          use: {
            ...devices["iPhone 13"],
          },
        }]
      : []),
  ],
  webServer: target.external ? undefined : {
    // Validation owns this single server. Do not run development port reclamation.
    command: "node --import tsx server/index.ts",
    url: `${BASE_URL}/api/healthz`,
    env: {
      PORT: String(target.port),
      REPLIT_DEV_DOMAIN: "",
      BROWSER_TEST_ISOLATED: "1",
      BROWSER_TEST_LOCAL_IMAGE_STORAGE: "1",
      BROWSER_TEST_LOCAL_IMAGE_DIR: process.env.BROWSER_TEST_LOCAL_IMAGE_DIR
        ?? join(tmpdir(), `replit-browser-images-${process.pid}`),
    },
    // The wrapper's free-port check is not a reservation; also reject late listeners.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

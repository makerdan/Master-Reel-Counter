import type { Page } from "@playwright/test";

/**
 * Ask the production queue module to create/upgrade its database before a
 * fixture opens the same database without specifying a version.
 */
export async function initializeOfflineQueueSchema(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const moduleUrl = "/src/lib/offlineQueue.ts";
    const queue = await import(/* @vite-ignore */ moduleUrl) as typeof import("../../client/src/lib/offlineQueue");
    await queue.clearLegacyQueueItems();
  });
}

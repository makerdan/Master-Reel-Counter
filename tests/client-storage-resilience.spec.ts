import { test, expect, createSessionViaApi } from "./fixtures";
import { fulfillNativePdfDownload, guardAgainstPdfBlobs } from "./pdf-native-download-helpers";

test("keeps the authenticated shell and PDF quality controls usable when preference storage throws", async ({
  page,
  request,
  cleanupIds,
}) => {
  const session = await createSessionViaApi(request, `Storage Resilience ${Date.now()}`);
  cleanupIds.push(session.id);
  await guardAgainstPdfBlobs(page);

  await page.route(
    url => url.pathname === `/api/sessions/${session.id}/export/pdf/start`,
    route => route.fulfill({ json: { jobId: "storage-resilience-job" } }),
  );
  await page.route(
    url => url.pathname === `/api/sessions/${session.id}/export/pdf/progress/storage-resilience-job`,
    route => route.fulfill({ json: { done: 1, total: 1, complete: true } }),
  );
  await page.route(
    url => url.pathname === `/api/sessions/${session.id}/export/pdf/download/storage-resilience-job`,
    route => fulfillNativePdfDownload(page, route),
  );
  await page.route(
    url => url.pathname === `/api/sessions/${session.id}/export/pdf`,
    route => route.fulfill({ status: 200 }),
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    const blockedKeys = new Set(["themeMode", "theme", "pdfExportQuality"]);
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;

    Storage.prototype.getItem = function (key: string) {
      if (blockedKeys.has(key)) throw new DOMException("Preference storage denied", "SecurityError");
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (blockedKeys.has(key)) throw new DOMException("Preference storage denied", "SecurityError");
      return setItem.call(this, key, value);
    };
  });

  await page.goto(`/session/${session.id}`);
  await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
  await expect(page.getByTestId("button-theme-toggle")).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

  await page.getByTestId("button-theme-toggle").click();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  await page.getByTestId("button-export").click();
  await page.getByTestId("button-export-pdf").first().click();
  const fullQuality = page.getByTestId("button-pdf-quality-full");
  const standardQuality = page.getByTestId("button-pdf-quality-standard");
  await expect(fullQuality).toBeVisible();
  await expect(standardQuality).toBeVisible();
  await standardQuality.click();
  await expect(standardQuality).toHaveClass(/border-orange-500/);

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("button-pdf-quality-confirm").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  expect(await page.evaluate(() => (window as any).__pdfBlobCalls)).toBe(0);
  await expect(page.getByTestId("button-export")).toBeVisible();
});

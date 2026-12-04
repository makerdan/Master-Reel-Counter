import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import { getPdfExportFailure } from "../shared/pdf-export-errors";
import { fulfillNativePdfDownload, guardAgainstPdfBlobs } from "./pdf-native-download-helpers";

export async function exercisePdfBusyRetry(
  page: Page,
  sessionId: number,
  dashboard: boolean,
  exploded: boolean,
) {
  const counts = { full: 0, standard: 0 };
  const sentinel = "/private/pdf/secret internalBytes=987654321";
  const layout = exploded ? "pdf/exploded" : "pdf";
  const prefix = dashboard ? "button-dashboard-pdf-quality" : "button-pdf-quality";
  const generated: string[] = [];
  await guardAgainstPdfBlobs(page);
  await page.addInitScript(() => localStorage.setItem("pdfExportQuality", "full"));
  await page.route(new RegExp(`/api/sessions/${sessionId}/export/${layout}/start\\?`), async route => {
    const quality = new URL(route.request().url()).searchParams.get("quality") as keyof typeof counts;
    counts[quality]++;
    if (quality === "full" && counts.full === 1) {
      await route.fulfill({
        status: 503, contentType: "application/json", headers: { "Retry-After": "5" },
        body: JSON.stringify({ failure: { code: "PDF_EXPORT_BUSY", message: sentinel }, counters: sentinel }),
      });
    } else {
      await route.fulfill({ json: { jobId: `capacity-${quality}-${counts[quality]}` } });
    }
  });
  await page.route(new RegExp(`/api/sessions/${sessionId}/export/${layout}\\?`), async route => {
    generated.push(new URL(route.request().url()).searchParams.get("jobId")!);
    await route.fulfill({ json: { started: true } });
  });
  await page.route(`**/api/sessions/${sessionId}/export/pdf/progress/*`, route =>
    route.fulfill({ json: { done: 1, total: 1, complete: true, failure: null } }));
  await page.route(`**/api/sessions/${sessionId}/export/pdf/download/*`, route =>
    fulfillNativePdfDownload(page, route));
  await page.goto(dashboard ? "/" : `/session/${sessionId}`);
  if (dashboard) {
    await page.getByTestId(`button-session-menu-${sessionId}`).click();
    await page.getByTestId(`menu-export-session-${sessionId}`).click();
    await page.getByTestId(`menu-export-${exploded ? "pdf-exploded" : "pdf"}-${sessionId}`).click();
  } else {
    await page.getByTestId("button-export").click();
    await page.getByTestId(exploded ? "button-export-pdf-exploded" : "button-export-pdf").click();
  }
  await expect(page.getByTestId(`${prefix}-full`)).toBeVisible();
  await expect(page.getByTestId(`${prefix}-standard`)).toBeVisible();
  expect(counts).toEqual({ full: 0, standard: 0 });
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect(page.getByText(getPdfExportFailure("PDF_EXPORT_BUSY").message, { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(sentinel);
  expect(generated).toEqual([]);
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(page.getByTestId(`${prefix}-full`)).toBeVisible();
  await expect(page.getByTestId(`${prefix}-standard`)).toBeVisible();
  expect(counts).toEqual({ full: 1, standard: 0 });
  expect(generated).toEqual([]);
  await page.getByTestId(`${prefix}-standard`).click();
  const download = page.waitForEvent("download");
  await page.getByTestId(`${prefix}-confirm`).click();
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/i);
  expect(generated).toEqual(["capacity-standard-1"]);
  expect(counts).toEqual({ full: 1, standard: 1 });
  expect(await page.evaluate(() => (window as any).__pdfBlobCalls)).toBe(0);
}

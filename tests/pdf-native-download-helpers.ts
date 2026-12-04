import type { Page, Route } from "@playwright/test";

const installed = new WeakSet<Page>();

export async function fulfillNativePdfDownload(page: Page, route: Route) {
  if (!installed.has(page)) {
    installed.add(page);
    await page.route("**/__fixture-native-report.pdf", response => response.fulfill({
      contentType: "application/pdf", headers: { "Content-Disposition": "attachment" },
      body: "%PDF-" + "x".repeat(600),
    }));
  }
  const target = new URL("/__fixture-native-report.pdf", route.request().url()).href;
  await route.fulfill({ json: { url: target } });
}

export async function guardAgainstPdfBlobs(page: Page) {
  await page.addInitScript(() => {
    const original = Response.prototype.blob;
    (window as any).__pdfBlobCalls = 0;
    Response.prototype.blob = function () {
      if (this.headers.get("content-type")?.includes("application/pdf")) {
        (window as any).__pdfBlobCalls++;
        throw new Error("A PDF must not be fetched into a whole-file Blob");
      }
      return original.call(this);
    };
  });
}

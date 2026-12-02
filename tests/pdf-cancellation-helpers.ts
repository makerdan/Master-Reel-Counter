import { expect, type Page, type Route } from "@playwright/test";

export async function checkPdfCancelReopen(page: Page, sessionId: number, surface: "session" | "dashboard") {
  const base = `/api/sessions/${sessionId}/export/pdf`;
  const starts = { full: 0, standard: 0 };
  const generated: string[] = [];
  const cancelled: string[] = [];
  const downloaded: string[] = [];
  const staleStarts: Route[] = [];
  let staleProgress: Route | undefined;
  let downloadEvents = 0;
  page.on("download", () => { downloadEvents++; });
  await page.route(`**${base}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const end = url.pathname.slice(base.length + 1);
    if (request.method() === "DELETE") {
      cancelled.push(end);
      await route.fulfill({ status: 204 });
    } else if (end === "start") {
      const quality = url.searchParams.get("quality") as "full" | "standard";
      starts[quality]++;
      if (starts[quality] === 1) { staleStarts.push(route); return; }
      await route.fulfill({ json: { jobId: `${quality}-${starts[quality]}` } });
    } else if (end.startsWith("progress/")) {
      const jobId = end.split("/").at(-1)!;
      if (jobId.endsWith("-2")) { staleProgress = route; return; }
      await route.fulfill({ json: { done: 1, total: 1, complete: true } });
    } else if (end.startsWith("download/")) {
      const jobId = end.split("/").at(-1)!;
      downloaded.push(jobId);
      await route.fulfill({ contentType: "application/pdf", body: "x".repeat(600) });
    } else await route.fallback();
  });
  await page.route(`**${base}?*`, async route => {
    generated.push(new URL(route.request().url()).searchParams.get("jobId")!);
    await route.fulfill({ json: { started: true } });
  });
  await page.goto(surface === "session" ? `/session/${sessionId}` : "/");
  const prefix = surface === "session" ? "button-pdf-quality" : "button-dashboard-pdf-quality";
  const open = async () => {
    if (surface === "session") {
      await page.getByTestId("button-export").click();
      await page.getByTestId("button-export-pdf").click();
    } else {
      await page.getByTestId(`button-session-menu-${sessionId}`).click();
      await page.getByTestId(`menu-export-session-${sessionId}`).click();
      await page.getByTestId(`menu-export-pdf-${sessionId}`).click();
    }
    await expect(page.getByTestId(`${prefix}-confirm`)).toBeVisible();
  };
  await open();
  await expect.poll(() => staleStarts.length).toBe(2);
  await page.getByTestId(`${prefix}-cancel`).click();
  await open();
  await expect.poll(() => generated.length).toBe(2);
  // Deliver the old POST responses after a new pair has already started.
  for (const [index, route] of staleStarts.entries()) {
    await route.fulfill({ json: { jobId: `stale-start-${index}` } });
  }
  await expect.poll(() => cancelled.filter(id => id.startsWith("stale-start-")).length).toBe(2);
  expect(generated).toEqual(expect.arrayContaining(["full-2", "standard-2"]));
  expect(generated.some(id => id.startsWith("stale-start-"))).toBe(false);

  await page.getByTestId(`${prefix}-full`).click();
  await page.getByTestId(`${prefix}-confirm`).click();
  await expect.poll(() => !!staleProgress).toBe(true);
  await page.getByTestId(`${prefix}-cancel`).click();
  await expect.poll(() => cancelled.includes("full-2") && cancelled.includes("standard-2")).toBe(true);
  await open();
  await expect.poll(() => generated.length).toBe(4);
  await staleProgress!.fulfill({ json: { done: 999, total: 999, complete: true } }).catch(() => {});
  // A browser round trip lets any stale continuation execute before asserting.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByTestId(`${prefix}-confirm`)).toBeVisible();
  await expect(page.getByText("PDF Export Failed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("PDF Export Interrupted", { exact: true })).toHaveCount(0);
  expect(downloaded).toEqual([]);
  expect(downloadEvents).toBe(0);
  const download = page.waitForEvent("download");
  await page.getByTestId(`${prefix}-confirm`).click();
  await download;
  expect(downloaded).toEqual(["full-3"]);
  await expect.poll(() => cancelled.includes("standard-3")).toBe(true);
}

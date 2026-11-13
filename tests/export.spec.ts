/**
 * @feature export
 * Guards PDF and Excel export functionality end-to-end via the session page UI:
 * - Creates a session with at least one entry via API fixture helpers.
 * - Navigates to the session page and verifies export controls are present.
 * - Excel: clicks the export dropdown → Excel item → captures the browser
 *   download event and reopens the workbook to verify contents and styling.
 * - PDF: clicks the export dropdown → PDF item → handles the "unpinned
 *   entries" warning dialog and the PDF quality chooser dialog → captures
 *   the browser download event and asserts a non-empty .pdf file.
 */
import {
  test,
  expect,
  createSessionViaApi,
  createEntryViaApi,
} from "./fixtures";
import { createLinkedFootageEntry, readFootagePair, dismissWelcome } from "./footage-helpers";

function readPdfInternalLinks(buffer: Buffer) {
  const source = buffer.toString("latin1");
  const objects = new Map<number, string>();
  for (const match of source.matchAll(/(?:^|\n)(\d+) 0 obj\r?\n([\s\S]*?)\r?\nendobj/g)) {
    objects.set(Number(match[1]), match[2]);
  }

  const destinations = new Map<string, number>();
  for (const object of objects.values()) {
    for (const match of object.matchAll(/\((location-(?:entry|section)-[^()]*)\)\s*\[\s*(\d+)\s+0\s+R/g)) {
      destinations.set(match[1], Number(match[2]));
    }
  }

  const linkTargetsByPage = new Map<number, string[]>();
  const linkAnnotationsByPage = new Map<number, { destination: string; rect: number[] }[]>();
  for (const [pageId, page] of objects) {
    if (!/\/Type\s*\/Page\b/.test(page)) continue;
    const annots = page.match(/\/Annots\s*\[([\s\S]*?)\]/)?.[1] || "";
    for (const annotMatch of annots.matchAll(/(\d+)\s+0\s+R/g)) {
      const annotation = objects.get(Number(annotMatch[1])) || "";
      if (!/\/Subtype\s*\/Link\b/.test(annotation)) continue;
      const actionId = Number(annotation.match(/\/A\s+(\d+)\s+0\s+R/)?.[1]);
      const action = objects.get(actionId) || "";
      const destination = action.match(/\/D\s*\(([^)]*)\)/)?.[1];
      if (!destination) continue;
      const pageLinks = linkTargetsByPage.get(pageId) || [];
      pageLinks.push(destination);
      linkTargetsByPage.set(pageId, pageLinks);
      const rect = (annotation.match(/\/Rect\s*\[([^\]]+)\]/)?.[1] || "")
        .trim()
        .split(/\s+/)
        .map(Number);
      const pageAnnotations = linkAnnotationsByPage.get(pageId) || [];
      pageAnnotations.push({ destination, rect });
      linkAnnotationsByPage.set(pageId, pageAnnotations);
    }
  }
  return { objects, destinations, linkTargetsByPage, linkAnnotationsByPage };
}

test("multi-reel workbook total agrees with persisted entries and Final Results after partial edits", async ({ page, request }) => {
  test.setTimeout(90_000);
  const settings = await (await request.get("/api/settings")).json();
  try {
    expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
    const session = await createSessionViaApi(request);
    const entry = await createLinkedFootageEntry(request, session.id);
    for (const patch of [{ footage: 101 }, { reelCount: 2 }]) {
      const response = await request.patch(`/api/entries/${entry.id}`, { data: patch });
      expect(response.ok(), await response.text()).toBe(true);
    }
    const pair = await readFootagePair(request, session.id, entry.id);
    expect(pair.entry.footage).toBe(101);
    expect(pair.pin.footage).toBe(50.5);
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("101");
    await page.getByTestId("button-export").click();
    const downloaded = page.waitForEvent("download");
    await page.getByTestId("button-export-excel").click();
    const download = await downloaded;
    const path = await download.path();
    expect(path).not.toBeNull();
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path!);
    const worksheet = workbook.getWorksheet("Reel Count")!;
    const summaryRows: import("exceljs").Row[] = [];
    worksheet.eachRow(row => {
      if (row.getCell(1).value === "FOOTAGE-CHECK" && row.getCell(3).value === 2) summaryRows.push(row);
    });
    expect(summaryRows.length).toBeGreaterThan(0);
    expect(summaryRows.some(row => row.getCell(4).value === 101)).toBe(true);
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test.describe("export checks @export", () => {
  test("Excel export initiates a non-empty .xlsx download from the UI", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Export Excel E2E ${Date.now()}`,
    );
    cleanupIds.push(sess.id);
    await createEntryViaApi(request, sess.id, {
      reelTag: "EXPORT-TOOLING-14",
      notes: "Export dependency regression",
    });

    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");

    const exportBtn = page.locator('[data-testid="button-export"]');
    await expect(
      exportBtn,
      "Export button must be present in the session UI",
    ).toBeVisible({ timeout: 10_000 });

    // Open the export dropdown — once the button exists the menu item must too
    await exportBtn.click();
    const excelItem = page
      .locator('[data-testid="button-export-excel"]')
      .first();
    await expect(
      excelItem,
      "Excel export item must be present in the export dropdown",
    ).toBeVisible({ timeout: 5_000 });

    // Arm the download listener before triggering so we don't miss it
    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });

    // Click Excel — this starts the fetch + blob download client-side
    await excelItem.click();

    const download = await downloadPromise;
    const filename = download.suggestedFilename();

    expect(
      filename,
      "Downloaded file must have a .xlsx extension",
    ).toMatch(/\.xlsx$/i);

    // Ensure the download resolves without error and produces a real file
    const path = await download.path();
    expect(path, "Download must save to a local temp path").not.toBeNull();

    const { statSync } = await import("fs");
    const { size } = statSync(path!);
    expect(size, "Downloaded Excel file must be non-empty").toBeGreaterThan(0);

    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path!);
    expect(workbook.creator).toBe("Master Reel Counter");
    const worksheet = workbook.getWorksheet("Reel Count");
    expect(worksheet, "Exported worksheet must reopen").toBeDefined();
    const cells: import("exceljs").Cell[] = [];
    worksheet!.eachRow((row) => row.eachCell((cell) => { cells.push(cell); }));
    const title = cells.find((cell) => cell.value === "Master Reel Counter");
    expect(title?.font.bold).toBe(true);
    expect(title?.font.color?.argb).toBe("EA580C");
    expect(cells.some((cell) => cell.value === sess.name)).toBe(true);
    const catalog = cells.find((cell) => cell.value === "EXPORT-TOOLING-14");
    expect(catalog, "Export retains entry catalog").toBeDefined();
    const entryRow = worksheet!.getRow(catalog!.fullAddress.row);
    expect(entryRow.getCell(6).value).toBe(1);
    expect(entryRow.getCell(7).text).toBe("500");
    expect(entryRow.getCell(9).value).toBe("Export dependency regression");
    const header = cells.find((cell) => cell.value === "Catalog:");
    expect(header?.font.bold).toBe(true);
    expect(header?.fill).toMatchObject({
      type: "pattern", pattern: "solid", fgColor: { argb: "F5F0EB" },
    });
    expect(worksheet!.getColumn(4).width).toBe(22);
  });

  test("PDF export initiates a non-empty .pdf download from the UI", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Export PDF E2E ${Date.now()}`,
    );
    cleanupIds.push(sess.id);
    await createEntryViaApi(request, sess.id);

    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");

    const exportBtn = page.locator('[data-testid="button-export"]');
    await expect(
      exportBtn,
      "Export button must be present in the session UI",
    ).toBeVisible({ timeout: 10_000 });

    // Open the export dropdown — once the button exists the menu item must too
    await exportBtn.click();
    const pdfItem = page
      .locator('[data-testid="button-export-pdf"]')
      .first();
    await expect(
      pdfItem,
      "PDF export item must be present in the export dropdown",
    ).toBeVisible({ timeout: 5_000 });

    // Arm the download listener before any action that could trigger it.
    // PDF generation is a background job that may take up to ~60 s.
    const downloadPromise = page.waitForEvent("download", { timeout: 90_000 });

    // Click PDF — triggers exportPdf() in the UI
    await pdfItem.click();

    // The session has an entry without a linked photo pin, so the "unpinned
    // entries" warning dialog may appear. If it does, click "Export Anyway".
    const exportAnywayBtn = page.locator(
      '[data-testid="button-export-anyway"]',
    );
    const warningVisible = await exportAnywayBtn
      .isVisible({ timeout: 3_000 })
      .catch(() => false);
    if (warningVisible) {
      await exportAnywayBtn.click();
    }

    // The PDF quality chooser dialog always opens next. Select "standard"
    // quality (faster for tests) and confirm.
    const qualityStandardBtn = page.locator(
      '[data-testid="button-pdf-quality-standard"]',
    );
    await expect(qualityStandardBtn).toBeVisible({ timeout: 10_000 });
    await qualityStandardBtn.click();

    const confirmBtn = page.locator(
      '[data-testid="button-pdf-quality-confirm"]',
    );
    await expect(confirmBtn).toBeVisible({ timeout: 5_000 });
    await confirmBtn.click();

    // Wait for the background PDF job to finish and the browser to start the
    // download (client-side blob URL download via a.click()).
    const download = await downloadPromise;
    const filename = download.suggestedFilename();

    expect(
      filename,
      "Downloaded file must have a .pdf extension",
    ).toMatch(/\.pdf$/i);

    const path = await download.path();
    expect(path, "Download must save to a local temp path").not.toBeNull();

    const { statSync } = await import("fs");
    const { size } = statSync(path!);
    expect(size, "Downloaded PDF file must be non-empty").toBeGreaterThan(0);
  });

  test("PDF summary location links resolve to reels or their section pages across summary pages", async ({
    request,
    cleanupIds,
  }) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `PDF location links ${Date.now()}`);
    cleanupIds.push(session.id);

    const exactEntry = await createLinkedFootageEntry(request, session.id);
    const fallbackEntries: { id: number; aisle: string; section: string }[] = [];
    for (let index = 1; index <= 28; index++) {
      const section = String(index + 1);
      const aisle = index <= 8
        ? `FALLBACK-LOCATION-${String(index).padStart(2, "0")}`
        : "F";
      const entry = await createEntryViaApi(request, session.id, {
        aisle,
        section,
        reelTag: index <= 8
          ? "PDF-LINK-WRAPPED-LOCATIONS"
          : `PDF-LINK-CATALOG-${String(index).padStart(2, "0")}X`,
        manufacturer: "PDF-LINK-VENDOR",
      });
      fallbackEntries.push({ id: entry.id, aisle, section });
    }

    const startResponse = await request.post(`/api/sessions/${session.id}/export/pdf/start`);
    expect(startResponse.ok(), await startResponse.text()).toBe(true);
    const { jobId } = await startResponse.json() as { jobId: string };
    const generateResponse = await request.get(
      `/api/sessions/${session.id}/export/pdf?jobId=${encodeURIComponent(jobId)}&quality=standard`,
    );
    expect(generateResponse.ok(), await generateResponse.text()).toBe(true);

    await expect.poll(async () => {
      const response = await request.get(`/api/sessions/${session.id}/export/pdf/progress/${jobId}`);
      if (!response.ok()) return false;
      return (await response.json()).complete;
    }, { timeout: 90_000 }).toBe(true);

    const pdfResponse = await request.get(`/api/sessions/${session.id}/export/pdf/download/${jobId}`);
    expect(pdfResponse.ok(), await pdfResponse.text()).toBe(true);
    const pdf = readPdfInternalLinks(await pdfResponse.body());
    const sectionDestination = (aisle: string, section: string) =>
      `location-section-${encodeURIComponent(JSON.stringify([aisle, section]))}`;
    const expectedTargets = [
      `location-entry-${exactEntry.id}`,
      ...fallbackEntries.map(({ aisle, section }) => sectionDestination(aisle, section)),
    ];
    const linkTargets = [...pdf.linkTargetsByPage.values()].flat();
    const summaryPagesWithLinks = [...pdf.linkTargetsByPage.values()]
      .filter((targets) => targets.some((target) => expectedTargets.includes(target))).length;

    expect(linkTargets).toEqual(expect.arrayContaining(expectedTargets));
    expect(summaryPagesWithLinks, "Location links should continue onto additional summary pages").toBeGreaterThan(1);
    const wrappedTargets = fallbackEntries
      .slice(0, 8)
      .map(({ aisle, section }) => sectionDestination(aisle, section));
    const wrappedLinkRows = [...pdf.linkAnnotationsByPage.values()]
      .flat()
      .filter(({ destination }) => wrappedTargets.includes(destination))
      .map(({ rect }) => rect[1]);
    expect(new Set(wrappedLinkRows).size, "Wrapped location labels should have clickable areas on each line").toBeGreaterThan(1);

    const pageIds = new Set(
      [...pdf.objects.entries()]
        .filter(([, object]) => /\/Type\s*\/Page\b/.test(object))
        .map(([id]) => id),
    );
    const summaryPageIds = new Set(
      [...pdf.linkTargetsByPage.entries()]
        .filter(([, targets]) => targets.some((target) => expectedTargets.includes(target)))
        .map(([pageId]) => pageId),
    );
    for (const destination of expectedTargets) {
      const targetPageId = pdf.destinations.get(destination);
      expect(targetPageId, `Named destination ${destination} must exist`).toBeDefined();
      expect(pageIds.has(targetPageId!), `Named destination ${destination} must point to a page`).toBe(true);
      expect(summaryPageIds.has(targetPageId!), `Named destination ${destination} must point into report content`).toBe(false);
      expect(linkTargets).toContain(destination);
    }
    expect(pdf.destinations.has(`location-entry-${exactEntry.id}`)).toBe(true);
    expect(pdf.destinations.has(sectionDestination(
      fallbackEntries[0].aisle,
      fallbackEntries[0].section,
    ))).toBe(true);
  });

  test("session PDF retry reconfirms unpinned entries and downloads a fresh job", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(
      request,
      `Export PDF retry E2E ${Date.now()}`,
    );
    await createEntryViaApi(request, session.id, {
      reelTag: "EXPORT-PDF-RETRY-14",
    });

    const startCounts = { full: 0, standard: 0 };
    const missingJobIds: string[] = [];
    const generatedJobIds: string[] = [];
    const completedJobIds: string[] = [];
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.addInitScript(() => {
      localStorage.setItem("pdfExportQuality", "full");
    });
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") as "full" | "standard";
      startCounts[quality] += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `session-retry-${quality}-${startCounts[quality]}` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      generatedJobIds.push(new URL(route.request().url()).searchParams.get("jobId")!);
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      const jobId = new URL(route.request().url()).pathname.split("/").at(-1)!;
      if (jobId === "session-retry-full-1") {
        missingJobIds.push(jobId);
        await route.fulfill({ status: 404, body: "Job not found" });
        return;
      }
      completedJobIds.push(jobId);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      expect(new URL(route.request().url()).pathname).toContain("session-retry-full-2");
      await route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: "x".repeat(600),
      });
    });

    await page.goto(`/session/${session.id}`);
    await page.getByTestId("button-export").click();
    await page.getByTestId("button-export-pdf").click();

    const warningTitle = page.getByRole("heading", {
      name: "Entries Without Photos (PDF Export)",
    });
    const exportAnywayButton = page.getByTestId("button-export-anyway");
    await expect(warningTitle).toBeVisible();
    await expect(page.getByText("1 entry has no linked photo")).toBeVisible();
    await exportAnywayButton.click();
    const fullQualityButton = page.getByTestId("button-pdf-quality-full");
    await expect(fullQualityButton).toBeVisible();
    await fullQualityButton.click();
    await page.getByTestId("button-pdf-quality-confirm").click();

    await expect(page.getByText("PDF Export Interrupted", { exact: true })).toBeVisible();
    await expect(page.getByText(
      "PDF generation was interrupted — the server may have restarted. Please try again.",
      { exact: true },
    )).toBeVisible();
    expect(missingJobIds).toEqual(["session-retry-full-1"]);

    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(warningTitle).toBeVisible();
    await expect(page.getByText("1 entry has no linked photo")).toBeVisible();
    await exportAnywayButton.click();
    await expect(fullQualityButton).toBeVisible();
    await fullQualityButton.click();
    await expect(page.getByTestId("button-pdf-quality-confirm")).toBeVisible();
    await expect.poll(() => startCounts.full).toBe(2);
    await expect.poll(() => startCounts.standard).toBe(2);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("button-pdf-quality-confirm").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    const path = await download.path();
    expect(path).not.toBeNull();
    expect(generatedJobIds).toContain("session-retry-full-2");
    expect(completedJobIds).toContain("session-retry-full-2");

    const { statSync } = await import("fs");
    expect(statSync(path!).size).toBeGreaterThan(0);
  });
});

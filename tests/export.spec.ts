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
});

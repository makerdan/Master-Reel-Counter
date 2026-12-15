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
  uploadTestPhoto,
} from "./fixtures";
import type { APIRequestContext } from "@playwright/test";
import { createLinkedFootageEntry, readFootagePair, dismissWelcome } from "./footage-helpers";
import { inflateSync } from "node:zlib";
import { checkPdfCancelReopen } from "./pdf-cancellation-helpers";
import { exercisePdfBusyRetry } from "./pdf-capacity-helpers";
import { fulfillNativePdfDownload } from "./pdf-native-download-helpers";

for (const exploded of [false, true]) {
  test(`session PDF busy retry generates only the selected quality (${exploded ? "exploded" : "standard"})`, async ({ page, request }) => {
    const session = await createSessionViaApi(request, `PDF busy retry ${Date.now()}`);
    await exercisePdfBusyRetry(page, session.id, false, exploded);
  });
}

test("Session PDF cancellation fences late starts and progress after reopening", async ({ page, request }) => {
  const session = await createSessionViaApi(request, `Cancel PDF session ${Date.now()}`);
  await checkPdfCancelReopen(page, session.id, "session");
});

function readPdfInternalLinks(buffer: Buffer) {
  const source = buffer.toString("latin1");
  const objects = new Map<number, string>();
  for (const match of source.matchAll(/(?:^|\n)(\d+) 0 obj\r?\n([\s\S]*?)\r?\nendobj/g)) {
    objects.set(Number(match[1]), match[2]);
  }

  const destinations = new Map<string, number>();
  for (const object of objects.values()) {
    for (const match of object.matchAll(/\((location-(?:entry|section)-[^()]*|flagged-reels)\)\s*\[\s*(\d+)\s+0\s+R/g)) {
      destinations.set(match[1], Number(match[2]));
    }
  }

  const linkTargetsByPage = new Map<number, string[]>();
  const linkAnnotationsByPage = new Map<number, { destination: string; rect: number[] }[]>();
  const pageTextById = new Map<number, string>();
  for (const [pageId, page] of objects) {
    if (!/\/Type\s*\/Page\b/.test(page)) continue;
    const contents = page.match(/\/Contents\s+(?:\[([\s\S]*?)\]|(\d+)\s+0\s+R)/);
    const contentIds = contents?.[1]
      ? [...contents[1].matchAll(/(\d+)\s+0\s+R/g)].map((match) => Number(match[1]))
      : contents?.[2] ? [Number(contents[2])] : [];
    const textRuns: string[] = [];
    for (const contentId of contentIds) {
      const contentObject = objects.get(contentId) || "";
      const streamStart = contentObject.match(/stream\r?\n/);
      const streamLength = Number(contentObject.match(/\/Length\s+(\d+)/)?.[1]);
      if (streamStart?.index === undefined || !Number.isInteger(streamLength) || streamLength < 0) continue;
      const bytesStart = streamStart.index + streamStart[0].length;
      let content = Buffer.from(contentObject.slice(bytesStart, bytesStart + streamLength), "latin1");
      if (/\/Filter\s*\/FlateDecode\b/.test(contentObject.slice(0, streamStart.index))) {
        content = inflateSync(content);
      }
      textRuns.push(...[...content.toString("latin1").matchAll(/\[([^\]]*)\]\s*TJ/g)]
        .map(([, run]) => [...run.matchAll(/<([0-9a-f]+)>/gi)]
          .map(([, hex]) => Buffer.from(hex, "hex").toString("latin1"))
          .join("")));
    }
    pageTextById.set(pageId, textRuns.join("\n"));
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
  return { objects, destinations, linkTargetsByPage, linkAnnotationsByPage, pageTextById };
}

async function exportPdf(
  request: APIRequestContext,
  sessionId: number,
  layout: "standard" | "exploded" = "standard",
) {
  const route = layout === "exploded" ? "/export/pdf/exploded" : "/export/pdf";
  const startResponse = await request.post(`/api/sessions/${sessionId}${route}/start`);
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  const { jobId } = await startResponse.json() as { jobId: string };
  const generateResponse = await request.get(
    `/api/sessions/${sessionId}${route}?jobId=${encodeURIComponent(jobId)}&quality=standard`,
  );
  expect(generateResponse.ok(), await generateResponse.text()).toBe(true);

  await expect.poll(async () => {
    const response = await request.get(`/api/sessions/${sessionId}/export/pdf/progress/${jobId}`);
    if (!response.ok()) return false;
    return (await response.json()).complete;
  }, { timeout: 90_000 }).toBe(true);

  const pdfResponse = await request.get(`/api/sessions/${sessionId}/export/pdf/download/${jobId}`);
  expect(pdfResponse.ok(), await pdfResponse.text()).toBe(true);
  return readPdfInternalLinks(await pdfResponse.body());
}

for (const scenario of [
  { name: "No Pin only", noPin: true, noPhoto: false },
  { name: "No Photo only", noPin: false, noPhoto: true },
  { name: "mixed No Pin and No Photo", noPin: true, noPhoto: true },
]) {
  test(`Standard PDF separates ${scenario.name} entries`, async ({ request }) => {
    test.setTimeout(180_000);
    const session = await createSessionViaApi(request, `PDF missing photo status ${scenario.name} ${Date.now()}`);
    let photoId: number | undefined;
    if (scenario.noPin) {
      photoId = (await uploadTestPhoto(request, session.id)).id;
    }
    const expectedEntryTags: string[] = [];
    if (scenario.noPin) {
      for (let section = 1; section <= 12; section++) {
        const reelTag = `PDF-NO-PIN-${String(section).padStart(2, "0")}`;
        const entry = await createEntryViaApi(request, session.id, {
          aisle: "A",
          section: String(section),
          reelTag,
        });
        const linkResponse = await request.patch(`/api/entries/${entry.id}`, { data: { photoId } });
        expect(linkResponse.ok(), await linkResponse.text()).toBe(true);
        expectedEntryTags.push(reelTag);
      }
      if (scenario.name === "No Pin only") {
        for (let index = 1; index <= 30; index++) {
          const reelTag = `PDF-NO-PIN-LONG-${String(index).padStart(2, "0")}`;
          const entry = await createEntryViaApi(request, session.id, {
            aisle: "B",
            section: "99",
            reelTag,
          });
          const linkResponse = await request.patch(`/api/entries/${entry.id}`, { data: { photoId } });
          expect(linkResponse.ok(), await linkResponse.text()).toBe(true);
          expectedEntryTags.push(reelTag);
        }
      }
    }
    if (scenario.noPhoto) {
      const reelTag = "PDF-NO-PHOTO";
      await createEntryViaApi(request, session.id, { aisle: "Z", section: "1", reelTag });
      expectedEntryTags.push(reelTag);
    }

    const pdf = await exportPdf(request, session.id);
    const reportText = [...pdf.pageTextById.values()].join("\n");
    if (scenario.noPin) {
      expect(reportText).toContain("Entries Without Pin Markers");
      for (const reelTag of expectedEntryTags.filter(tag => tag.startsWith("PDF-NO-PIN-"))) {
        expect(reportText).toContain(reelTag);
      }
      if (scenario.name === "No Pin only") {
        expect(reportText).toContain("PDF-NO-PIN-LONG-30");
      }
    } else {
      expect(reportText).not.toContain("Entries Without Pin Markers");
    }
    if (scenario.noPhoto) {
      expect(reportText).toContain("Entries Without Photos");
      expect(reportText).toContain("PDF-NO-PHOTO");
    } else {
      expect(reportText).not.toContain("Entries Without Photos");
    }
    if (scenario.noPin && !scenario.noPhoto) {
      expect(reportText).toContain("Entries Without Pin Markers (cont.)");
    }
  });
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
  test("PDF and Excel keep numeric, text, and blank aisle sections distinct and ordered", async ({
    request,
    cleanupIds,
  }) => {
    test.setTimeout(240_000);
    const session = await createSessionViaApi(request, `Aisle export ordering ${Date.now()}`);
    cleanupIds.push(session.id);

    const locations = [
      { aisle: "", section: "1" },
      { aisle: "2", section: "1" },
      { aisle: "10", section: "1" },
      { aisle: "90071992547409929", section: "1" },
      { aisle: "90071992547409930", section: "1" },
      { aisle: "4A", section: "1" },
      { aisle: "A", section: "1" },
      { aisle: "A", section: "2" },
      { aisle: "a", section: "1" },
      { aisle: "Receiving", section: "1" },
      { aisle: "zebra", section: "1" },
    ];
    for (const [index, location] of [...locations].reverse().entries()) {
      await createEntryViaApi(request, session.id, {
        ...location,
        reelTag: `AISLE-ORDER-${index}`,
      });
    }

    const excelResponse = await request.get(`/api/sessions/${session.id}/export/excel`);
    expect(excelResponse.ok(), await excelResponse.text()).toBe(true);
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await excelResponse.body());
    const worksheet = workbook.getWorksheet("Reel Count")!;
    const excelBands: string[] = [];
    worksheet.eachRow((row) => {
      const value = row.getCell(1).value;
      if (typeof value === "string" && value.startsWith("Aisle ") && value.includes("  /  Section ")) {
        excelBands.push(value);
      }
    });
    const exportedLocations = excelBands.map((band) => {
      const match = band.match(/^Aisle (.*?)  \/  Section (.*?)  —/);
      expect(match, `Excel section band should retain its aisle and section: ${band}`).not.toBeNull();
      return [match![1] === "—" ? "" : match![1], match![2]];
    });
    expect(exportedLocations).toEqual(locations.map(({ aisle, section }) => [aisle, section]));

    for (const layout of ["standard", "exploded"] as const) {
      const pdf = await exportPdf(request, session.id, layout);
      const sectionDestination = (aisle: string, section: string) =>
        `location-section-${encodeURIComponent(JSON.stringify([aisle, section]))}`;
      for (const { aisle, section } of locations) {
        const destination = sectionDestination(aisle, section);
        const destinationPage = pdf.destinations.get(destination);
        expect(destinationPage, `${layout} PDF must preserve ${JSON.stringify([aisle, section])}`).toBeDefined();
        const pageText = pdf.pageTextById.get(destinationPage!);
        expect(pageText, `${layout} PDF section should have rendered text`).toBeDefined();
        expect(pageText).toContain(`Section ${section}`);
        if (aisle) expect(pageText).toContain(`Aisle ${aisle}`);
      }

      const tocText = [...pdf.pageTextById.values()].find((text) =>
        text.includes("Table of Contents") &&
        locations.filter(({ aisle }) => aisle).every(({ aisle, section }) =>
          text.includes(`Aisle ${aisle} / Section ${section}`),
        ),
      );
      expect(tocText, `${layout} PDF TOC should list all aisle groups`).toBeDefined();
      let lastIndex = -1;
      for (const { aisle, section } of locations.filter(({ aisle }) => aisle)) {
        const index = tocText!.indexOf(`Aisle ${aisle} / Section ${section}`, lastIndex + 1);
        expect(index, `${layout} PDF should order aisle ${aisle}, section ${section}`).toBeGreaterThan(lastIndex);
        lastIndex = index;
      }
    }
  });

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

  test("Exploded PDF is a separate export option and uses the exploded job routes", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Exploded PDF E2E ${Date.now()}`);
    cleanupIds.push(session.id);
    await createEntryViaApi(request, session.id);

    const startCalls: string[] = [];
    const generationCalls: string[] = [];
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/exploded/start\\?.*`);
    const generationUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/exploded\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") ?? "standard";
      startCalls.push(quality);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `exploded-${quality}` }),
      });
    });
    await page.route(generationUrl, async (route) => {
      generationCalls.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ started: true }) });
    });
    await page.route(progressUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto(`/session/${session.id}`);
    await page.getByTestId("button-export").click();
    await page.getByTestId("button-export-pdf-exploded").click();
    await expect(page.getByRole("heading", { name: "Exploded PDF Export Quality" })).toBeVisible();
    await expect(page.getByTestId("button-export-anyway")).toHaveCount(0);
    await page.getByTestId("button-pdf-quality-standard").click();

    const downloadPromise = page.waitForEvent("download", { timeout: 15_000 });
    await page.getByTestId("button-pdf-quality-confirm").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/Exploded.*\.pdf$/);
    await expect.poll(() => startCalls).toEqual(["standard"]);
    expect(generationCalls).toHaveLength(1);
    expect(generationCalls.every((url) => new URL(url).pathname.endsWith("/export/pdf/exploded"))).toBe(true);
  });

  test("PDF table of contents links to the first rendered page for photo and photo-less sections", async ({
    request,
    cleanupIds,
  }) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `PDF table of contents links ${Date.now()}`);
    cleanupIds.push(session.id);
    await createLinkedFootageEntry(request, session.id);
    await createEntryViaApi(request, session.id, {
      aisle: "A",
      section: "2",
      reelTag: "PDF-TOC-PHOTOLESS",
    });

    const pdf = await exportPdf(request, session.id);
    const sectionDestination = (aisle: string, section: string) =>
      `location-section-${encodeURIComponent(JSON.stringify([aisle, section]))}`;
    const expectedTargets = [
      sectionDestination("A", "1"),
      sectionDestination("A", "2"),
    ];
    expect(
      [...pdf.linkTargetsByPage.values()].some((targets) =>
        expectedTargets.every((target) => targets.includes(target)),
      ),
      "A table-of-contents page should link to both section destinations",
    ).toBe(true);
    for (const [section, destination] of [["1", expectedTargets[0]], ["2", expectedTargets[1]]] as const) {
      const destinationPage = pdf.destinations.get(destination);
      expect(destinationPage, `Section ${section} destination must exist`).toBeDefined();
      const pageText = pdf.pageTextById.get(destinationPage!);
      expect(pageText, `Section ${section} destination must point to a rendered page`).toBeDefined();
      expect(pageText).toContain("Aisle A");
      expect(pageText).toContain(`Section ${section}`);
    }
  });

  test("PDF flagged-reels note links to the first flagged page in a multi-page section", async ({
    request,
    cleanupIds,
  }) => {
    test.setTimeout(180_000);
    const session = await createSessionViaApi(request, `PDF flagged destinations ${Date.now()}`);
    cleanupIds.push(session.id);

    for (let index = 1; index <= 5; index++) {
      const photo = await uploadTestPhoto(request, session.id);
      const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
        data: {
          label: String(index),
          xPercent: 50,
          yPercent: 50,
          reelCount: 1,
          wireDetails: `PDF-FLAGGED-${index}`,
        },
      });
      expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
      const pin = await pinResponse.json() as { id: number };
      const flagResponse = await request.patch(`/api/pins/${pin.id}/flag`, {
        data: { flagged: true, flagReason: `PDF flagged page ${index}` },
      });
      expect(flagResponse.ok(), await flagResponse.text()).toBe(true);
    }
    const flaggedPinsResponse = await request.get(`/api/sessions/${session.id}/flagged-pins`);
    expect(flaggedPinsResponse.ok()).toBe(true);
    expect(await flaggedPinsResponse.json()).toHaveLength(5);

    const pdf = await exportPdf(request, session.id);
    const flaggedDestination = "flagged-reels";
    const flaggedNotePages = [...pdf.linkTargetsByPage.entries()]
      .filter(([, targets]) => targets.includes(flaggedDestination))
      .map(([pageId]) => pageId);
    expect(flaggedNotePages.length).toBeGreaterThan(0);
    expect(flaggedNotePages.some((pageId) =>
      pdf.pageTextById.get(pageId)?.includes("Final Results"),
    )).toBe(true);

    const flaggedContentPages = [...pdf.pageTextById.entries()]
      .filter(([, text]) => text.includes("[FLAGGED]"))
      .map(([pageId]) => pageId)
      .sort((a, b) => a - b);
    expect(flaggedContentPages.length, "Flagged content should span multiple pages").toBeGreaterThan(1);

    const destinationPage = pdf.destinations.get(flaggedDestination);
    expect(destinationPage, "Flagged-reels named destination must exist").toBeDefined();
    expect(destinationPage).toBe(flaggedContentPages[0]);
    expect(pdf.pageTextById.get(destinationPage!)?.includes("Flagged Reels")).toBe(true);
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
    const wrappedLinkAnnotations = [...pdf.linkAnnotationsByPage.values()]
      .flat()
      .filter(({ destination }) => wrappedTargets.includes(destination));
    const wrappedLinkRows = wrappedLinkAnnotations.map(({ rect }) => rect[1]);
    expect(new Set(wrappedLinkRows).size, "Wrapped location labels should have clickable areas on each line").toBeGreaterThan(1);

    const wrappedByRow = new Map<number, typeof wrappedLinkAnnotations>();
    for (const annot of wrappedLinkAnnotations) {
      const rowKey = Math.round(annot.rect[1] * 10);
      const list = wrappedByRow.get(rowKey) || [];
      list.push(annot);
      wrappedByRow.set(rowKey, list);
    }
    const multiLinkRow = [...wrappedByRow.values()].find((row) => row.length >= 2);
    expect(multiLinkRow, "Expected at least one wrapped line with multiple location links").toBeDefined();
    const sortedRow = [...multiLinkRow!].sort((a, b) => a.rect[0] - b.rect[0]);
    for (let i = 1; i < sortedRow.length; i++) {
      expect(
        sortedRow[i].rect[0] - sortedRow[i - 1].rect[2],
        "Consecutive location link rectangles on the same line should have clear horizontal spacing",
      ).toBeGreaterThan(3);
    }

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
      await fulfillNativePdfDownload(page, route);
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
    expect(startCounts.full).toBe(1);
    expect(startCounts.standard).toBe(0);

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

  test("session PDF failures show allowlisted reasons and retry with a fresh job", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `PDF safe failures ${Date.now()}`);
    cleanupIds.push(session.id);
    const startCounts = { full: 0, standard: 0 };
    const sentinel = "/private/reports/export-secret.pem api_key=PDF_PRIVATE_SENTINEL_7f8c";
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.addInitScript(() => localStorage.setItem("pdfExportQuality", "full"));
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") as "full" | "standard";
      startCounts[quality] += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `session-safe-${quality}-${startCounts[quality]}` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      const jobId = new URL(route.request().url()).pathname.split("/").at(-1)!;
      if (jobId === "session-safe-full-1") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            done: 1,
            total: 1,
            complete: true,
            failure: { code: "UNRECOGNIZED_PRIVATE_FAILURE", message: sentinel },
          }),
        });
        return;
      }
      if (jobId === "session-safe-full-2") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            done: 1,
            total: 1,
            complete: true,
            failure: { code: "PHOTO_UNAVAILABLE", message: sentinel, photoId: 2718 },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true, failure: null }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      expect(new URL(route.request().url()).pathname).toContain("session-safe-full-3");
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto(`/session/${session.id}`);
    await page.getByTestId("button-export").click();
    await page.getByTestId("button-export-pdf").click();
    await page.getByTestId("button-pdf-quality-confirm").click();

    await expect(page.getByText("PDF Export Failed", { exact: true })).toBeVisible();
    await expect(page.getByText(
      "PDF export failed. Please try again. If the problem persists, contact support.",
      { exact: true },
    )).toBeVisible();
    await expect(page.locator("body")).not.toContainText(sentinel);
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(1);
    await page.getByTestId("button-pdf-quality-confirm").click();

    await expect(page.getByText(
      "Could not load report photo 2718. Retry the export; if it still fails, replace or remove that photo before exporting.",
      { exact: true },
    )).toBeVisible();
    await expect(page.locator("body")).not.toContainText(sentinel);
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(2);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("button-pdf-quality-confirm").click();
    expect((await downloadPromise).suggestedFilename()).toMatch(/\.pdf$/i);
    expect(startCounts.full).toBe(3);
    await expect(page.locator("body")).not.toContainText(sentinel);
  });
});

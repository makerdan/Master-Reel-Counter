import { expect, test, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import { dismissWelcome } from "./footage-helpers";
import { readFile } from "node:fs/promises";
import { secondReviewClient } from "./review-sync-fixtures";

test("Final Results summarizes the tally, previews locations, and restores a private workbook after reload", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const session = await createSessionViaApi(request, `Final Results Inventory ${Date.now()}`);
  const photo = await uploadTestPhoto(request, session.id);
  const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
    data: {
      xPercent: 34,
      yPercent: 61,
      label: "17",
      reelCount: 2,
      wireDetails: "WIRE-12",
      vendorCode: "VEND",
      footage: 250,
    },
  });
  expect(pinResponse.ok(), await pinResponse.text()).toBe(true);

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await expect(page.getByTestId("summary-total-reels")).toHaveText("2");
  await expect(page.getByTestId("summary-total-footage")).toHaveText("500");
  await expect(page.getByTestId("summary-catalog-vendor-rows")).toHaveText("1");

  const tallyToggle = page.getByTestId("button-toggle-session-tally");
  await expect(tallyToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("tally-variance-stats")).toHaveCount(0);
  const tally = page.getByTestId("table-tally");
  await expect(tally.getByRole("columnheader", { name: "Catalog:" })).toBeVisible();
  await expect(tally.getByRole("columnheader", { name: "Vendor:" })).toBeVisible();
  await expect(tally.getByRole("columnheader", { name: "# of Reels:" })).toBeVisible();
  await expect(tally.getByRole("columnheader", { name: "Total Footage Found:" })).toBeVisible();
  await expect(tally.getByRole("columnheader", { name: "Location:" })).toBeVisible();
  await expect(page.locator("#section-entry-table")).toBeAttached();

  await tallyToggle.click();
  await expect(tallyToggle).toHaveAttribute("aria-expanded", "false");
  await expect(tally).toBeHidden();
  await expect(page.locator("#section-entry-table")).toBeAttached();
  await tallyToggle.click();
  await expect(tally).toBeVisible();

  await page.getByTestId("button-toggle-locations").click();
  await page.getByTestId("link-pin-location-0").click();
  await expect(page.getByTestId("dialog-tally-location-preview")).toBeVisible();
  await expect(page.getByTestId("img-tally-location-preview")).toBeVisible();
  await expect(page.getByTestId("text-preview-pin")).toHaveText("17");
  await expect(page).toHaveURL(/tab=results/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dialog-tally-location-preview")).toBeHidden();
  await expect(tallyToggle).toBeVisible();
  await expect(page).toHaveURL(/tab=results/);

  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "session-stock.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,2,500\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("session-stock.csv");
  const varianceStats = page.getByTestId("tally-variance-stats");
  await expect(varianceStats).toBeVisible();
  await expect(page.getByTestId("stat-positive-variances")).toHaveText("Positive Variances: 0");
  await expect(page.getByTestId("stat-negative-variances")).toHaveText("Negative Variances: 0");
  await expect(page.getByTestId("stat-matched-variances")).toHaveText("Matched: 1");
  const isDirectlyBelowHeader = await page.evaluate(() => {
    const header = document.getElementById("heading-session-tally")?.getBoundingClientRect();
    const stats = document.querySelector('[data-testid="tally-variance-stats"]')?.getBoundingClientRect();
    const table = document.querySelector('[data-testid="table-tally"]')?.getBoundingClientRect();
    if (!header || !stats || !table) return false;
    return stats.top >= header.bottom - 1 && stats.bottom <= table.top + 1;
  });
  expect(isDirectlyBelowHeader).toBe(true);
  const ownerDownloadPromise = page.waitForEvent("download");
  await page.getByTestId("button-download-inventory").click();
  const ownerDownload = await ownerDownloadPromise;
  expect(ownerDownload.suggestedFilename()).toBe("session-stock.csv");
  expect(await readFile((await ownerDownload.path())!)).toEqual(
    Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,2,500\n"),
  );
  const statusCell = page.getByTestId("text-status-0");
  await expect(tally.getByRole("columnheader", { name: "Variance:" })).toBeVisible();
  await expect(tally.getByRole("columnheader", { name: "Status:" })).toHaveCount(0);
  const invFootageHeader = tally.getByRole("columnheader", { name: "Inv. Footage:" });
  await expect(invFootageHeader).toBeVisible();
  const headerStyles = await invFootageHeader.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return {
      fontWeight: Number(style.fontWeight),
      textDecorationLine: style.textDecorationLine,
      textAlign: style.textAlign,
    };
  });
  expect(headerStyles.fontWeight).toBeGreaterThanOrEqual(700);
  expect(headerStyles.textDecorationLine).toContain("underline");
  expect(headerStyles.textAlign).toBe("center");

  for (const headerName of ["# of Reels:", "Total Footage Found:", "Inv. Footage:"]) {
    const align = await tally.getByRole("columnheader", { name: headerName }).evaluate(
      (el) => window.getComputedStyle(el).textAlign,
    );
    expect(align, `${headerName} header alignment`).toBe("center");
  }
  for (const cellTestId of ["text-reels-0", "text-footage-0", "text-inv-footage-0"]) {
    const align = await page.getByTestId(cellTestId).evaluate(
      (el) => window.getComputedStyle(el).textAlign,
    );
    expect(align, `${cellTestId} alignment`).toBe("center");
  }

  const matchBadge = statusCell.getByTestId("badge-match");
  await expect(matchBadge).toBeVisible();
  await expect(matchBadge).toHaveAttribute("data-variance", "neutral");
  await expect(matchBadge).toHaveClass(/bg-muted/);
  await expect(matchBadge).not.toHaveClass(/green/);
  await expect(page.getByTestId("row-tally-0")).toHaveClass(/bg-muted/);
  await expect(page.getByTestId("row-tally-0")).not.toHaveClass(/green/);
  const centered = await statusCell.evaluate((cell) => {
    const badge = cell.querySelector('[data-testid="badge-match"]')!;
    const cellBox = cell.getBoundingClientRect();
    const badgeBox = badge.getBoundingClientRect();
    return Math.abs((cellBox.left + cellBox.right) / 2 - (badgeBox.left + badgeBox.right) / 2) < 1;
  });
  expect(centered).toBe(true);

  await page.reload();
  await dismissWelcome(page);
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("session-stock.csv");
  await expect(page.getByTestId("badge-match")).toBeVisible();

  await page.route(`**/api/sessions/${session.id}/inventory-file`, async route => {
    if (route.request().method() === "POST") {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Storage unavailable" }) });
      return;
    }
    await route.continue();
  });
  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "failed-replacement.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,3,700\n"),
  });
  await expect(page.getByTestId("text-inventory-error")).toContainText("Storage unavailable");
  await expect(page.getByTestId("badge-match")).toBeVisible();
  await page.unroute(`**/api/sessions/${session.id}/inventory-file`);

  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "overage.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,1,300\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("overage.csv");
  const overBadge = page.getByTestId("badge-discrepancy");
  await expect(overBadge).toBeVisible();
  await expect(overBadge).toHaveAttribute("data-variance", "over");
  await expect(overBadge).toHaveClass(/bg-green-600/);
  await expect(page.getByTestId("row-tally-0")).toHaveClass(/bg-green-500/);
  await expect(page.getByTestId("stat-positive-variances")).toHaveText("Positive Variances: 1");
  await expect(page.getByTestId("stat-negative-variances")).toHaveText("Negative Variances: 0");
  await expect(page.getByTestId("stat-matched-variances")).toHaveText("Matched: 0");

  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "replacement.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,3,700\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("replacement.csv");
  const underBadge = page.getByTestId("badge-discrepancy");
  await expect(underBadge).toBeVisible();
  await expect(underBadge).toHaveAttribute("data-variance", "under");
  await expect(underBadge).toHaveClass(/bg-red-500/);
  await expect(page.getByTestId("row-tally-0")).toHaveClass(/bg-red-500/);
  await expect(page.getByTestId("stat-positive-variances")).toHaveText("Positive Variances: 0");
  await expect(page.getByTestId("stat-negative-variances")).toHaveText("Negative Variances: 1");
  await expect(page.getByTestId("stat-matched-variances")).toHaveText("Matched: 0");

  const trashed = await request.delete(`/api/sessions/${session.id}`);
  expect(trashed.ok(), await trashed.text()).toBe(true);
  expect((await request.get(`/api/sessions/${session.id}/inventory-file`)).status()).toBe(404);
  const restored = await request.post(`/api/sessions/${session.id}/restore`);
  expect(restored.ok(), await restored.text()).toBe(true);
  const restoredInventory = await request.get(`/api/sessions/${session.id}/inventory-file`);
  expect(restoredInventory.ok()).toBe(true);
  expect((await restoredInventory.json()).originalFilename).toBe("replacement.csv");

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("replacement.csv");
  await page.getByTestId("button-clear-inventory").click();
  await expect(page.getByTestId("text-inventory-filename")).toHaveCount(0);
  await expect(page.getByTestId("tally-variance-stats")).toHaveCount(0);
  const missing = await request.get(`/api/sessions/${session.id}/inventory-file`);
  expect(missing.status()).toBe(404);
  await page.reload();
  await dismissWelcome(page);
  await expect(page.getByTestId("text-inventory-filename")).toHaveCount(0);

  const permanentSession = await createSessionViaApi(request, `Permanent Inventory ${Date.now()}`);
  expect((await request.get(`/api/sessions/${permanentSession.id}/inventory-file`)).status()).toBe(404);
  const permanentUpload = await request.post(`/api/sessions/${permanentSession.id}/inventory-file`, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Inventory-Filename": "permanent.csv",
    },
    data: Buffer.from("Catalog\nWIRE-12\n"),
  });
  expect(permanentUpload.ok(), await permanentUpload.text()).toBe(true);
  const permanentTrashed = await request.delete(`/api/sessions/${permanentSession.id}`);
  expect(permanentTrashed.ok()).toBe(true);
  const permanentlyDeleted = await request.delete(`/api/sessions/${permanentSession.id}/permanent`);
  expect(permanentlyDeleted.ok(), await permanentlyDeleted.text()).toBe(true);
  expect((await request.get(`/api/sessions/${permanentSession.id}/inventory-file`)).status()).toBe(404);
});

test("Final Results keeps meter inventory matched and displays it in the selected unit", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const settingsResponse = await request.get("/api/settings");
  expect(settingsResponse.ok(), await settingsResponse.text()).toBe(true);
  const settings = await settingsResponse.json() as { defaultUnit?: string };

  try {
    const feetSetting = await request.patch("/api/settings", { data: { defaultUnit: "feet" } });
    expect(feetSetting.ok(), await feetSetting.text()).toBe(true);

    const session = await createSessionViaApi(request, `Meter Inventory Results ${Date.now()}`);
    const photo = await uploadTestPhoto(request, session.id);
    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 50,
        yPercent: 50,
        label: "1",
        reelCount: 1,
        wireDetails: "WIRE-12",
        vendorCode: "VEND",
        footage: 100,
      },
    });
    expect(pinResponse.ok(), await pinResponse.text()).toBe(true);

    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await page.getByTestId("input-inventory-file").setInputFiles({
      name: "meter-stock.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,1,30.48 m\n"),
    });
    await expect(page.getByTestId("text-inventory-filename")).toHaveText("meter-stock.csv");
    await expect(page.getByTestId("text-footage-0")).toHaveText("100");
    await expect(page.getByTestId("text-inv-footage-0")).toHaveText("100");
    await expect(page.getByTestId("text-status-0").getByTestId("badge-match")).toBeVisible();

    const metersSetting = await request.patch("/api/settings", { data: { defaultUnit: "meters" } });
    expect(metersSetting.ok(), await metersSetting.text()).toBe(true);
    await page.reload();
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("30");
    await expect(page.getByTestId("text-inv-footage-0")).toHaveText("30");
    await expect(page.getByTestId("text-status-0").getByTestId("badge-match")).toBeVisible();
  } finally {
    const restoreSettings = await request.patch("/api/settings", {
      data: { defaultUnit: settings.defaultUnit ?? "feet" },
    });
    expect(restoreSettings.ok(), await restoreSettings.text()).toBe(true);
  }
});

test("Final Results hides empty comparison rows without changing session totals or visible status counts", async ({
  page,
  request,
}) => {
  const session = await createSessionViaApi(request, `Final Results Empty Inventory Rows ${Date.now()}`);
  const photo = await uploadTestPhoto(request, session.id);

  const originalPin = await request.post(`/api/photos/${photo.id}/pins`, {
    data: {
      xPercent: 10,
      yPercent: 10,
      label: "17",
      wireDetails: "WIRE-12",
      vendorCode: "VEND",
      reelCount: 2,
      footage: 250,
    },
  });
  expect(originalPin.ok(), await originalPin.text()).toBe(true);

  const additionalPins = [
    { label: "18", wireDetails: "MATCH-ROW", reelCount: 1, footage: 75 },
    { label: "19", wireDetails: "EMPTY-MATCH", reelCount: 0, footage: 0 },
    { label: "20", wireDetails: "SESSION-ONLY", reelCount: 1, footage: 25 },
  ];
  for (const [index, pin] of additionalPins.entries()) {
    const response = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 15 + index * 20,
        yPercent: 25 + index * 15,
        vendorCode: "VEND",
        ...pin,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "empty-row-cases.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "Catalog,Vendor,Reel Count,Footage",
      "WIRE-12,VEND,3,700",
      "MATCH-ROW,VEND,1,75",
      "EMPTY-MATCH,VEND,0,0",
      "SPREADSHEET-ONLY,VEND,2,100",
      "EMPTY-SHEET-ONLY,VEND,,",
      "",
    ].join("\n")),
  });

  const tally = page.getByTestId("table-tally");
  await expect(tally.locator("tbody tr")).toHaveCount(4);
  for (const catalog of ["WIRE-12", "MATCH-ROW", "SESSION-ONLY", "SPREADSHEET-ONLY"]) {
    await expect(tally.getByText(catalog, { exact: true })).toBeVisible();
  }
  for (const catalog of ["EMPTY-MATCH", "EMPTY-SHEET-ONLY"]) {
    await expect(tally.getByText(catalog, { exact: true })).toHaveCount(0);
  }

  await expect(page.getByTestId("summary-total-reels")).toHaveText("4");
  await expect(page.getByTestId("summary-total-footage")).toHaveText("600");
  await expect(page.getByTestId("summary-catalog-vendor-rows")).toHaveText("4");
  await expect(page.getByTestId("summary-matched")).toHaveText("1 matched");
  await expect(page.getByTestId("summary-discrepancies")).toHaveText("1 discrepancies");
  await expect(page.getByTestId("summary-unmatched")).toHaveText("2 unmatched");
  await expect(page.getByTestId("stat-positive-variances")).toHaveText("Positive Variances: 0");
  await expect(page.getByTestId("stat-negative-variances")).toHaveText("Negative Variances: 1");
  await expect(page.getByTestId("stat-matched-variances")).toHaveText("Matched: 1");
});

test("viewers can download the saved workbook but cannot change it or read another session's file", async ({
  browser,
  request,
  secondApprovedIdentity,
}) => {
  test.setTimeout(120_000);
  const session = await createSessionViaApi(request, `Viewer Inventory Download ${Date.now()}`);
  const workbookBytes = Buffer.from("Catalog,Footage\nWIRE-12,500\n");
  const upload = await request.post(`/api/sessions/${session.id}/inventory-file`, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Inventory-Filename": encodeURIComponent("private/session-stock.csv"),
    },
    data: workbookBytes,
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  expect((await upload.json()).originalFilename).toBe("session-stock.csv");
  const added = await request.post(`/api/sessions/${session.id}/collaborators`, {
    data: { username: secondApprovedIdentity.userId, role: "viewer" },
  });
  expect(added.ok(), await added.text()).toBe(true);

  const viewer = await secondReviewClient(browser, secondApprovedIdentity);
  try {
    await viewer.page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(viewer.page);
    await expect(viewer.page.getByTestId("text-inventory-filename")).toHaveText("session-stock.csv");
    await expect(viewer.page.getByTestId("button-download-inventory")).toBeVisible();
    await expect(viewer.page.getByTestId("button-clear-inventory")).toHaveCount(0);
    await expect(viewer.page.getByTestId("input-inventory-file")).toHaveCount(0);

    const downloadPromise = viewer.page.waitForEvent("download");
    await viewer.page.getByTestId("button-download-inventory").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("session-stock.csv");
    expect(await readFile((await download.path())!)).toEqual(workbookBytes);

    await viewer.page.route(`**/api/sessions/${session.id}/inventory-file/download`, route =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ message: "Saved inventory file is unavailable" }),
      }),
    );
    await viewer.page.getByTestId("button-download-inventory").click();
    await expect(viewer.page.getByTestId("text-inventory-error"))
      .toHaveText("Saved inventory file is unavailable");
    await viewer.page.unroute(`**/api/sessions/${session.id}/inventory-file/download`);

    const foreignSession = await createSessionViaApi(request, `Foreign Inventory ${Date.now()}`);
    const foreignUpload = await request.post(`/api/sessions/${foreignSession.id}/inventory-file`, {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Inventory-Filename": "foreign.csv",
      },
      data: workbookBytes,
    });
    expect(foreignUpload.ok(), await foreignUpload.text()).toBe(true);
    const denied = await viewer.context.request.get(
      `/api/sessions/${foreignSession.id}/inventory-file/download`,
    );
    expect(denied.status()).toBe(404);
  } finally {
    await viewer.context.close();
  }
});

test("Final Results renders mobile comparison cards with zero overflow, filtering, search, sorting, and photo preview", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });

  const session = await createSessionViaApi(request, `Mobile Inventory Comparison ${Date.now()}`);
  const pngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploadAtLocation = async (aisle: string, section: string) => {
    const uploadResponse = await request.post("/api/uploads/direct", {
      multipart: {
        file: { name: `aisle-${aisle}-sec-${section}.png`, mimeType: "image/png", buffer: pngBuffer },
      },
    });
    expect(uploadResponse.ok(), await uploadResponse.text()).toBe(true);
    const { objectPath } = await uploadResponse.json() as { objectPath: string };
    const photoResponse = await request.post(`/api/sessions/${session.id}/photos`, {
      data: {
        objectStorageKey: objectPath,
        originalFilename: `aisle-${aisle}-sec-${section}.png`,
        mimeType: "image/png",
        fileSize: pngBuffer.byteLength,
        aisle,
        section,
        notes: "",
        isDetailShot: false,
      },
    });
    expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
    return await photoResponse.json() as { id: number };
  };

  const photoA10S2 = await uploadAtLocation("10", "2");
  const photoA2S1 = await uploadAtLocation("2", "1");
  const photoA2S4 = await uploadAtLocation("2", "4");

  const pinsToCreate = [
    { photoId: photoA2S4.id, label: "11", wireDetails: "OVER-WIRE", vendorCode: "ENC", reelCount: 3, footage: 250 },
    { photoId: photoA2S1.id, label: "12", wireDetails: "UNDER-WIRE", vendorCode: "COP", reelCount: 1, footage: 200 },
    { photoId: photoA10S2.id, label: "13", wireDetails: "MATCH-WIRE", vendorCode: "SW", reelCount: 2, footage: 250 },
    { photoId: photoA10S2.id, label: "14", wireDetails: "SESSION-ONLY", vendorCode: "VEND", reelCount: 1, footage: 300 },
  ];
  for (const [index, pin] of pinsToCreate.entries()) {
    const response = await request.post(`/api/photos/${pin.photoId}/pins`, {
      data: {
        xPercent: 25 + index * 15,
        yPercent: 30 + index * 10,
        label: pin.label,
        reelCount: pin.reelCount,
        wireDetails: pin.wireDetails,
        vendorCode: pin.vendorCode,
        footage: pin.footage,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await page.getByTestId("button-toggle-mobile").click();
  await expect(page.getByTestId("final-results-tab")).toBeVisible();

  // Compact single-row summary cards on mobile
  const summaryCardsAligned = await page.getByTestId("summary-session-tally").evaluate((grid) => {
    const cards = Array.from(grid.children).map((el) => el.getBoundingClientRect());
    if (cards.length !== 3) return false;
    const baseTop = cards[0].top;
    return cards.every((rect) => Math.abs(rect.top - baseTop) < 2 && rect.width > 0);
  });
  expect(summaryCardsAligned).toBe(true);

  await expect(page.getByTestId("mobile-tally-list")).toBeVisible();
  await expect(page.getByTestId("table-tally")).toBeHidden();

  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "mobile-warehouse.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "Catalog,Vendor,Reel Count,Footage",
      "OVER-WIRE,ENC,2,500",
      "UNDER-WIRE,COP,3,700",
      "MATCH-WIRE,SW,2,500",
      "SHEET-ONLY,VEND,2,800",
    ].join("\n")),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("mobile-warehouse.csv");
  await expect(page.getByTestId("inventory-comparison-controls")).toBeVisible();

  // Zero horizontal overflow on page and Final Results container
  const overflowMetrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const tab = document.querySelector('[data-testid="final-results-tab"]');
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      tabOverflow: tab ? tab.scrollWidth - tab.clientWidth : 0,
    };
  });
  expect(overflowMetrics.docOverflow).toBeLessThanOrEqual(0);
  expect(overflowMetrics.tabOverflow).toBeLessThanOrEqual(0);

  // Inventory Comparison header actions wrap cleanly with comfortable tap targets
  const downloadBox = await page.getByTestId("button-download-inventory").boundingBox();
  const clearBox = await page.getByTestId("button-clear-inventory").boundingBox();
  expect(downloadBox).not.toBeNull();
  expect(clearBox).not.toBeNull();
  expect(downloadBox!.height).toBeGreaterThanOrEqual(38);
  expect(clearBox!.height).toBeGreaterThanOrEqual(38);
  expect(downloadBox!.x + downloadBox!.width).toBeLessThanOrEqual(390);
  expect(clearBox!.x + clearBox!.width).toBeLessThanOrEqual(390);

  // Default state: All filter active, sorted by Catalog
  await expect(page.getByTestId("filter-inventory-all")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("select-inventory-sort")).toHaveValue("catalog");
  const mobileList = page.getByTestId("mobile-tally-list");
  const getVisibleCatalogs = () =>
    mobileList.locator("article").evaluateAll((els) => els.map((el) => el.getAttribute("data-catalog")));

  expect(await getVisibleCatalogs()).toEqual([
    "MATCH-WIRE",
    "OVER-WIRE",
    "SESSION-ONLY",
    "SHEET-ONLY",
    "UNDER-WIRE",
  ]);

  // Verify signed variance deltas and direction badges on cards
  await expect(page.getByTestId("mobile-tally-card-1")).toHaveAttribute("data-variance", "over");
  await expect(page.getByTestId("mobile-variance-delta-1")).toHaveText("+250 ft (+1 reel)");
  await expect(page.getByTestId("mobile-tally-card-4")).toHaveAttribute("data-variance", "under");
  await expect(page.getByTestId("mobile-variance-delta-4")).toHaveText("-500 ft (-2 reels)");

  // One-tap filtering
  await page.getByTestId("filter-inventory-issues").click();
  expect(await getVisibleCatalogs()).toEqual(["OVER-WIRE", "SESSION-ONLY", "SHEET-ONLY", "UNDER-WIRE"]);

  await page.getByTestId("filter-inventory-over").click();
  expect(await getVisibleCatalogs()).toEqual(["OVER-WIRE"]);

  await page.getByTestId("filter-inventory-under").click();
  expect(await getVisibleCatalogs()).toEqual(["UNDER-WIRE"]);

  await page.getByTestId("filter-inventory-unmatched").click();
  expect(await getVisibleCatalogs()).toEqual(["SESSION-ONLY", "SHEET-ONLY"]);
  // Active Unmatched filter pill uses distinct active lavender styling
  await expect(page.getByTestId("filter-inventory-unmatched")).toHaveClass(/bg-violet-600/);

  await page.getByTestId("filter-inventory-matched").click();
  expect(await getVisibleCatalogs()).toEqual(["MATCH-WIRE"]);

  await page.getByTestId("filter-inventory-all").click();
  expect(await getVisibleCatalogs()).toHaveLength(5);

  // Verify Unmatched chips render with soft lavender styling instead of red
  const unmatchedPill = page.getByTestId("filter-inventory-unmatched");
  await expect(unmatchedPill).toHaveClass(/bg-violet-100/);
  await expect(unmatchedPill).not.toHaveClass(/bg-red-/);

  const summaryUnmatched = page.getByTestId("summary-unmatched");
  await expect(summaryUnmatched).toHaveClass(/bg-violet-100/);
  await expect(summaryUnmatched).toHaveClass(/text-violet-800/);
  await expect(summaryUnmatched).not.toHaveClass(/bg-red-|text-red-/);

  const unmatchedBadge = mobileList.getByTestId("mobile-badge-unmatched").first();
  await expect(unmatchedBadge).toHaveClass(/bg-violet-100/);
  await expect(unmatchedBadge).toHaveClass(/text-violet-800/);
  await expect(unmatchedBadge).not.toHaveClass(/bg-red-|text-red-/);
  const badgeRgb = await unmatchedBadge.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  const parseRgb = (rgb: string) => (rgb.match(/\d+/g) ?? []).slice(0, 3).map(Number);
  const [badgeTextR, badgeTextG, badgeTextB] = parseRgb(badgeRgb.color);
  // Lavender/violet text has higher blue channel than red and green
  expect(badgeTextB).toBeGreaterThan(badgeTextR);
  expect(badgeTextB).toBeGreaterThan(badgeTextG);

  // Hide Unmatched checkbox: unchecked by default, comfortable mobile tap target
  const hideUnmatchedCheckbox = page.getByTestId("checkbox-hide-unmatched");
  const hideUnmatchedLabel = page.getByTestId("label-hide-unmatched");
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");
  const hideUnmatchedBox = await hideUnmatchedLabel.boundingBox();
  expect(hideUnmatchedBox).not.toBeNull();
  expect(hideUnmatchedBox!.height).toBeGreaterThanOrEqual(40);

  // Check Hide Unmatched under All: removes SESSION-ONLY and SHEET-ONLY while keeping summary/pill counts intact
  await hideUnmatchedLabel.click();
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "true");
  expect(await getVisibleCatalogs()).toEqual(["MATCH-WIRE", "OVER-WIRE", "UNDER-WIRE"]);
  await expect(summaryUnmatched).toContainText("2 unmatched");
  await expect(unmatchedPill).toContainText("2");

  // Combine Hide Unmatched with Issues pill
  await page.getByTestId("filter-inventory-issues").click();
  expect(await getVisibleCatalogs()).toEqual(["OVER-WIRE", "UNDER-WIRE"]);

  // Combine Hide Unmatched with Unmatched pill -> empty-filtered state, Reset filters clears checkbox and pill
  await unmatchedPill.click();
  await expect(page.getByTestId("empty-filtered-tally")).toBeVisible();
  await page.getByTestId("button-reset-inventory-filters").click();
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("filter-inventory-all")).toHaveAttribute("aria-pressed", "true");
  expect(await getVisibleCatalogs()).toEqual([
    "MATCH-WIRE",
    "OVER-WIRE",
    "SESSION-ONLY",
    "SHEET-ONLY",
    "UNDER-WIRE",
  ]);

  // Check and uncheck Hide Unmatched cleanly restores unmatched rows
  await hideUnmatchedLabel.click();
  expect(await getVisibleCatalogs()).toEqual(["MATCH-WIRE", "OVER-WIRE", "UNDER-WIRE"]);
  await hideUnmatchedLabel.click();
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");
  expect(await getVisibleCatalogs()).toHaveLength(5);

  // Search by vendor, aisle/section, and empty-filter reset
  const searchInput = page.getByTestId("input-inventory-search");
  await searchInput.fill("COP");
  expect(await getVisibleCatalogs()).toEqual(["UNDER-WIRE"]);

  await searchInput.fill("Aisle 2 Sec 4");
  expect(await getVisibleCatalogs()).toEqual(["OVER-WIRE"]);

  await searchInput.fill("NO-SUCH-WIRE");
  await expect(page.getByTestId("empty-filtered-tally")).toBeVisible();
  await page.getByTestId("button-reset-inventory-filters").click();
  await expect(searchInput).toHaveValue("");
  expect(await getVisibleCatalogs()).toHaveLength(5);

  // Sorting: Issues first, then Aisle / Section
  const sortSelect = page.getByTestId("select-inventory-sort");
  await sortSelect.selectOption("issues");
  expect(await getVisibleCatalogs()).toEqual([
    "UNDER-WIRE",
    "OVER-WIRE",
    "SHEET-ONLY",
    "SESSION-ONLY",
    "MATCH-WIRE",
  ]);

  await sortSelect.selectOption("location");
  expect(await getVisibleCatalogs()).toEqual([
    "UNDER-WIRE",
    "OVER-WIRE",
    "MATCH-WIRE",
    "SESSION-ONLY",
    "SHEET-ONLY",
  ]);

  // Tap collapsible location link on mobile card to open zoomable pin photo preview
  await page.getByTestId("mobile-toggle-locations-0").click();
  const locationBtn = page.getByTestId("mobile-link-pin-location-0-0");
  await expect(locationBtn).toBeVisible();
  const locationBtnBox = await locationBtn.boundingBox();
  expect(locationBtnBox).not.toBeNull();
  expect(locationBtnBox!.height).toBeGreaterThanOrEqual(40);
  await locationBtn.click();

  await expect(page.getByTestId("dialog-tally-location-preview")).toBeVisible();
  await expect(page.getByTestId("img-tally-location-preview")).toBeVisible();
  await expect(page.getByTestId("text-preview-pin")).toHaveText("12");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dialog-tally-location-preview")).toBeHidden();
});

test("Final Results provides a temporary, naturally grouped positive-variance field check", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });

  const session = await createSessionViaApi(request, `Field Check ${Date.now()}`);
  const pngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploadAtLocation = async (aisle: string, section: string, suffix: string) => {
    const uploadResponse = await request.post("/api/uploads/direct", {
      multipart: {
        file: { name: `field-check-${suffix}.png`, mimeType: "image/png", buffer: pngBuffer },
      },
    });
    expect(uploadResponse.ok(), await uploadResponse.text()).toBe(true);
    const { objectPath } = await uploadResponse.json() as { objectPath: string };
    const photoResponse = await request.post(`/api/sessions/${session.id}/photos`, {
      data: {
        objectStorageKey: objectPath,
        originalFilename: `field-check-${suffix}.png`,
        mimeType: "image/png",
        fileSize: pngBuffer.byteLength,
        aisle,
        section,
        notes: "",
        isDetailShot: false,
      },
    });
    expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
    return await photoResponse.json() as { id: number };
  };

  const pinDefinitions = [
    { aisle: "10", section: "2", label: "10", catalog: "WIRE-A", reelCount: 1, footage: 500 },
    { aisle: "2", section: "10", label: "20", catalog: "WIRE-A", reelCount: 1, footage: 500 },
    { aisle: "2", section: "2", label: "30", catalog: "WIRE-A", reelCount: 1, footage: 500 },
    { aisle: "2", section: "1", label: "40", catalog: "WIRE-B", reelCount: 1, footage: 100 },
  ];
  const pinIds: number[] = [];
  for (const [index, definition] of pinDefinitions.entries()) {
    const photo = await uploadAtLocation(definition.aisle, definition.section, String(index));
    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 25 + index * 10,
        yPercent: 35 + index * 10,
        label: definition.label,
        reelCount: definition.reelCount,
        wireDetails: definition.catalog,
        vendorCode: "ENC",
        footage: definition.footage,
      },
    });
    expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
    pinIds.push((await pinResponse.json() as { id: number }).id);
  }

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await page.getByTestId("button-toggle-mobile").click();
  await expect(page.getByTestId("final-results-tab")).toBeVisible();
  await expect(page.getByTestId("positive-variance-field-check")).toHaveCount(0);

  const inventoryFile = page.getByTestId("input-inventory-file");
  const uploadInventory = async (filename: string, csv: string) => {
    await inventoryFile.setInputFiles({
      name: filename,
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await expect(page.getByTestId("text-inventory-filename")).toHaveText(filename);
  };
  await uploadInventory(
    "field-check.csv",
    "Catalog,Vendor,Reel Count,Footage\nWIRE-A,ENC,1,1000\nWIRE-B,ENC,1,200\n",
  );

  const panel = page.getByTestId("positive-variance-field-check");
  const toggle = page.getByTestId("button-toggle-positive-variance-field-check");
  await expect(panel).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("field-check-positive-count")).toHaveText("1");
  await expect(page.getByTestId("positive-variance-field-check-content")).toBeHidden();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const aisleOrder = await panel.getByTestId("field-check-aisle").evaluateAll(elements =>
    elements.map(element => element.getAttribute("data-aisle")),
  );
  expect(aisleOrder).toEqual(["2", "10"]);
  const firstAisleSections = await panel.getByTestId("field-check-aisle").first()
    .getByTestId("field-check-section").evaluateAll(elements =>
      elements.map(element => element.getAttribute("data-section")),
    );
  expect(firstAisleSections).toEqual(["2", "10"]);
  await expect(panel.getByText("WIRE-A")).toHaveCount(3);
  await expect(panel.getByText("WIRE-B")).toHaveCount(0);
  await expect(panel.getByText("Pin 30 · 1 reel · 500 ft per reel")).toBeVisible();
  await expect(panel.getByText("Each positive variance applies to the catalog/vendor total. It is not assigned to any individual pin.")).toBeVisible();

  const checkedPin = page.getByTestId(`checkbox-field-check-pin-${pinIds[2]}`);
  const checkedPinLabel = panel.locator(`[data-pin-id="${pinIds[2]}"] label`);
  const labelBox = await checkedPinLabel.boundingBox();
  expect(labelBox).not.toBeNull();
  expect(labelBox!.height).toBeGreaterThanOrEqual(44);
  await checkedPin.click();
  await expect(checkedPin).toHaveAttribute("aria-checked", "true");
  await checkedPin.click();
  await expect(checkedPin).toHaveAttribute("aria-checked", "false");
  await checkedPin.click();
  await expect(checkedPin).toHaveAttribute("aria-checked", "true");

  await page.getByTestId(`button-field-check-photo-${pinIds[2]}`).click();
  await expect(page.getByTestId("dialog-tally-location-preview")).toBeVisible();
  await expect(page.getByTestId("text-preview-pin")).toHaveText("30");
  await expect(page.getByTestId("text-tally-photo-position")).toHaveText("Photo 1 of 3");
  await page.getByTestId("button-tally-photo-next").click();
  await expect(page.getByTestId("text-preview-pin")).toHaveText("20");
  await page.getByTestId("button-tally-photo-previous").click();
  await expect(page.getByTestId("text-preview-pin")).toHaveText("30");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dialog-tally-location-preview")).toBeHidden();

  const overflowMetrics = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    tab: (() => {
      const tab = document.querySelector('[data-testid="final-results-tab"]');
      return tab ? tab.scrollWidth - tab.clientWidth : 0;
    })(),
  }));
  expect(overflowMetrics.document).toBeLessThanOrEqual(0);
  expect(overflowMetrics.tab).toBeLessThanOrEqual(0);

  await uploadInventory(
    "field-check-updated.csv",
    "Catalog,Vendor,Reel Count,Footage\nWIRE-A,ENC,1,1200\nWIRE-B,ENC,1,200\n",
  );
  await expect(page.getByTestId("field-check-positive-count")).toHaveText("1");
  await expect(checkedPin).toHaveAttribute("aria-checked", "false");

  await checkedPin.click();
  await expect(checkedPin).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await dismissWelcome(page);
  await page.getByTestId("button-toggle-mobile").click();
  await expect(page.getByTestId("final-results-tab")).toBeVisible();
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("field-check-updated.csv");
  const reloadedToggle = page.getByTestId("button-toggle-positive-variance-field-check");
  await expect(reloadedToggle).toHaveAttribute("aria-expanded", "false");
  await reloadedToggle.click();
  await expect(page.getByTestId(`checkbox-field-check-pin-${pinIds[2]}`)).toHaveAttribute("aria-checked", "false");
});

test("Final Results explains empty and no-positive-variance field checks", async ({ page, request }) => {
  test.setTimeout(120_000);
  const session = await createSessionViaApi(request, `Empty Field Check ${Date.now()}`);

  await page.goto(`/session/${session.id}?tab=results`);
  await dismissWelcome(page);
  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "no-positive-variance.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nSHEET-ONLY,VEND,2,800\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("no-positive-variance.csv");
  const toggle = page.getByTestId("button-toggle-positive-variance-field-check");
  await expect(page.getByTestId("field-check-positive-count")).toHaveText("0");
  await toggle.click();
  await expect(page.getByTestId("field-check-no-positive-variances")).toBeVisible();

  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "empty-comparison.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nZERO-ROW,VEND,0,0\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("empty-comparison.csv");
  await expect(page.getByTestId("field-check-positive-count")).toHaveText("0");
  await expect(page.getByTestId("field-check-empty-comparison")).toBeVisible();
});

test("Final Results filters desktop unmatched rows and resets lavender chips across sessions and themes", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });

  const firstSession = await createSessionViaApi(request, `Desktop Inventory A ${Date.now()}`);
  const secondSession = await createSessionViaApi(request, `Desktop Inventory B ${Date.now()}`);
  const addPin = async (sessionId: number, catalog: string, label: string) => {
    const photo = await uploadTestPhoto(request, sessionId);
    const response = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 50,
        yPercent: 50,
        label,
        reelCount: 1,
        wireDetails: catalog,
        vendorCode: "VEND",
        footage: 250,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const saveInventory = async (sessionId: number, filename: string, csv: string) => {
    const response = await request.post(`/api/sessions/${sessionId}/inventory-file`, {
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Inventory-Filename": filename,
      },
      data: Buffer.from(csv),
    });
    expect(response.ok(), await response.text()).toBe(true);
  };

  await addPin(firstSession.id, "MATCH-A", "1");
  await addPin(firstSession.id, "SESSION-ONLY-A", "2");
  await saveInventory(
    firstSession.id,
    "desktop-a.csv",
    "Catalog,Vendor,Reel Count,Footage\nMATCH-A,VEND,1,250\nSHEET-ONLY-A,VEND,2,500\n",
  );
  await addPin(secondSession.id, "MATCH-B", "1");
  await saveInventory(
    secondSession.id,
    "desktop-b.csv",
    "Catalog,Vendor,Reel Count,Footage\nMATCH-B,VEND,1,250\nSHEET-ONLY-B,VEND,2,500\n",
  );

  await page.goto(`/session/${firstSession.id}?tab=results`);
  await dismissWelcome(page);
  const waitForInventoryFile = async (filename: string) => {
    const inventoryFilename = page.getByTestId("text-inventory-filename");
    const retrySession = page.getByTestId("button-retry-session");
    await expect.poll(async () => {
      if (await inventoryFilename.isVisible().catch(() => false)) return "loaded";
      if (await retrySession.isVisible().catch(() => false)) return "error";
      return "loading";
    }, { timeout: 15_000 }).not.toBe("loading");
    if (await retrySession.isVisible().catch(() => false)) {
      await retrySession.click();
    }
    await expect(inventoryFilename).toHaveText(filename, { timeout: 15_000 });
  };
  await waitForInventoryFile("desktop-a.csv");
  const tally = page.getByTestId("table-tally");
  await expect(tally).toBeVisible();
  const getVisibleCatalogs = () =>
    tally.locator("tbody tr").evaluateAll((rows) =>
      rows.map((row) => (row.querySelector('[data-testid^="text-catalog-"]') as HTMLElement | null)?.innerText.trim()),
    );
  await expect.poll(() => getVisibleCatalogs(), { timeout: 15_000 }).toEqual([
    "MATCH-A",
    "SESSION-ONLY-A",
    "SHEET-ONLY-A",
  ]);

  const hideUnmatchedCheckbox = page.getByTestId("checkbox-hide-unmatched");
  const hideUnmatchedLabel = page.getByTestId("label-hide-unmatched");
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");

  const measureContrast = async (testId: string) =>
    (testId === "badge-unmatched" ? page.getByTestId(testId).first() : page.getByTestId(testId))
      .evaluate((element) => {
      const parseColor = (value: string) => {
        const channels = value.match(/[\d.]+/g)?.map(Number);
        if (!channels || channels.length < 3) throw new Error(`Unsupported computed color: ${value}`);
        return [channels[0], channels[1], channels[2], channels[3] ?? 1] as const;
      };
      const ancestry: Element[] = [];
      for (let current: Element | null = element; current; current = current.parentElement) {
        ancestry.unshift(current);
      }
      let background = [255, 255, 255];
      for (const ancestor of ancestry) {
        const [red, green, blue, alpha] = parseColor(getComputedStyle(ancestor).backgroundColor);
        background = [
          red * alpha + background[0] * (1 - alpha),
          green * alpha + background[1] * (1 - alpha),
          blue * alpha + background[2] * (1 - alpha),
        ];
      }
      const foreground = parseColor(getComputedStyle(element).color).slice(0, 3);
      const luminance = (color: number[]) => {
        const linear = color.map((channel) => {
          const normalized = channel / 255;
          return normalized <= 0.04045
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      };
      const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return {
        ratio: (values[0] + 0.05) / (values[1] + 0.05),
        background,
        foreground,
      };
    });

  // Avoid measuring Tailwind's 150ms color interpolation between the two palettes.
  await page.addStyleTag({
    content: "*, *::before, *::after { transition-duration: 0s !important; }",
  });
  for (const dark of [false, true]) {
    await page.locator("html").evaluate((root, useDark) => {
      root.classList.toggle("dark", useDark);
    }, dark);
    for (const testId of ["badge-unmatched", "summary-unmatched", "filter-inventory-unmatched"]) {
      const chip = page.getByTestId(testId);
      const target = testId === "badge-unmatched" ? chip.first() : chip;
      await expect(target).toHaveClass(/bg-violet-100/);
      await expect(target).toHaveClass(/text-violet-800/);
      await expect(target).toHaveClass(/dark:bg-violet-400\/(?:15|20)/);
      await expect(target).toHaveClass(/dark:text-violet-200/);
      const contrast = await measureContrast(testId);
      expect(contrast.background[2], `${testId} should keep its lavender background`).toBeGreaterThan(
        contrast.background[0],
      );
      expect(
        contrast.ratio,
        `${testId} contrast in ${dark ? "dark" : "light"} theme: ${JSON.stringify({
          foreground: contrast.foreground,
          background: contrast.background,
        })}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
  await page.locator("html").evaluate((root) => root.classList.remove("dark"));

  await hideUnmatchedLabel.click();
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "true");
  expect(await getVisibleCatalogs()).toEqual(["MATCH-A"]);
  await hideUnmatchedLabel.click();
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");
  expect(await getVisibleCatalogs()).toEqual(["MATCH-A", "SESSION-ONLY-A", "SHEET-ONLY-A"]);

  await hideUnmatchedLabel.click();
  await page.getByTestId("button-clear-inventory").click();
  await expect(page.getByTestId("text-inventory-filename")).toHaveCount(0);
  await expect(page.getByTestId("checkbox-hide-unmatched")).toHaveCount(0);
  await page.getByTestId("input-inventory-file").setInputFiles({
    name: "desktop-a-again.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nMATCH-A,VEND,1,250\nSHEET-ONLY-A,VEND,2,500\n"),
  });
  await waitForInventoryFile("desktop-a-again.csv");
  await expect(hideUnmatchedCheckbox).toHaveAttribute("aria-checked", "false");
  expect(await getVisibleCatalogs()).toEqual(["MATCH-A", "SESSION-ONLY-A", "SHEET-ONLY-A"]);

  await hideUnmatchedLabel.click();
  // Change the route in-place so the same page instance receives the new session ID.
  await page.evaluate((sessionId) => {
    window.history.pushState({}, "", `/session/${sessionId}?tab=results`);
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  }, secondSession.id);
  await expect(page).toHaveURL(new RegExp(`/session/${secondSession.id}\\?tab=results`));
  await waitForInventoryFile("desktop-b.csv");
  await expect(page.getByTestId("checkbox-hide-unmatched")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("table-tally").getByText("SHEET-ONLY-B", { exact: true })).toBeVisible();
});

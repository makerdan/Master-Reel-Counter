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

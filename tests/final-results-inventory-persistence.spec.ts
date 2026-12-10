import { expect, test, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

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
  const statusCell = page.getByTestId("text-status-0");
  await expect(statusCell.getByTestId("badge-match")).toBeVisible();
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
    name: "replacement.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Catalog,Vendor,Reel Count,Footage\nWIRE-12,VEND,3,700\n"),
  });
  await expect(page.getByTestId("text-inventory-filename")).toHaveText("replacement.csv");
  await expect(page.getByTestId("badge-discrepancy")).toBeVisible();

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

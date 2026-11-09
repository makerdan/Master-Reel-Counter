import type { APIRequestContext } from "@playwright/test";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { test, expect, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import { createLinkedFootageEntry, readFootagePair, openFootageEdit, dismissWelcome } from "./footage-helpers";

function uniqueCatalog() { return `SHARED${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`; }
async function removeOwnedCatalog(catalog: string) {
  // run-browser-tests uses an isolated database; remove only this test's unique row.
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try { await pool.query("DELETE FROM shared_wire_catalogs WHERE catalog = $1 AND vendor = 'NEW'", [catalog]); }
  finally { await pool.end(); }
}
async function addShared(request: APIRequestContext, catalog: string, reelLength = 900) {
  const response = await request.post("/api/shared-wire-catalogs", {
    data: { catalog, vendor: "NEW", reelLength, description: "Shared test specification", wireType: "THHN", color: "GN", conductors: "3" },
  });
  expect(response.status(), await response.text()).toBe(201);
}

test("Admin shared catalog save retains inputs on error, prevents repeated submission, persists and reloads", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const catalog = uniqueCatalog();
  const settings = await (await request.get("/api/settings")).json();
  expect((await request.patch("/api/settings", { data: { defaultUnit: "meters" } })).ok()).toBe(true);
  let failRead = true;
  await page.route("**/api/shared-wire-catalogs", async route => {
    if (route.request().method() === "GET" && failRead) {
      failRead = false;
      return route.fulfill({ status: 503, json: { message: "Temporary read failure" } });
    }
    return route.fallback();
  });
  try {
    await page.goto("/settings#admin");
    await expect(page.getByTestId("shared-catalog-read-error")).toBeVisible();
    await page.getByTestId("button-retry-shared-catalogs").click();
    await expect(page.getByTestId("shared-catalog-list")).toBeVisible();
    await expect(page.getByText("Length in m; saved in feet.", { exact: true })).toBeVisible();
    expect(await page.getByTestId("card-shared-wire-catalogs").evaluate(card => card.scrollWidth <= card.clientWidth)).toBe(true);
    await page.getByTestId("button-add-shared-catalog").click();
    await expect(page.getByTestId("shared-catalog-error")).toContainText("catalog and vendor");
    await page.getByTestId("shared-catalog-catalog").fill(catalog);
    await page.getByTestId("shared-catalog-vendor").fill("NEW");
    await page.getByTestId("shared-catalog-reelLength").fill("100");
    await page.getByTestId("shared-catalog-description").fill("Saved through Settings");
    let posts = 0;
    let releaseSave!: () => void;
    const saveBarrier = new Promise<void>(resolve => { releaseSave = resolve; });
    await page.route("**/api/shared-wire-catalogs", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      posts++;
      if (posts === 1) return route.fulfill({ status: 500, json: { message: "Catalog was not saved. Please retry." } });
      await saveBarrier;
      return route.fallback();
    });
    await page.getByTestId("button-add-shared-catalog").click();
    await expect(page.getByTestId("shared-catalog-error")).toContainText("not saved");
    await expect(page.getByTestId("shared-catalog-success")).toHaveCount(0);
    await expect(page.getByTestId("shared-catalog-catalog")).toHaveValue(catalog);
    await expect(page.getByTestId("shared-catalog-description")).toHaveValue("Saved through Settings");
    await page.getByTestId("button-add-shared-catalog").click();
    await expect(page.getByTestId("button-add-shared-catalog")).toBeDisabled();
    await page.getByTestId("button-add-shared-catalog").evaluate((button: HTMLButtonElement) => button.form?.requestSubmit());
    expect(posts).toBe(2);
    releaseSave();
    await expect(page.getByTestId("shared-catalog-success")).toBeVisible();
    await expect(page.getByTestId("shared-catalog-catalog")).toHaveValue("");
    const rows = await (await request.get("/api/shared-wire-catalogs")).json();
    expect(rows.filter((row: { catalog: string }) => row.catalog === catalog)).toHaveLength(1);
    expect(rows.find((row: { catalog: string }) => row.catalog === catalog).reelLength).toBe(328);
    await page.reload();
    await expect(page.getByTestId("shared-catalog-list")).toContainText(catalog);
    await expect(page.getByTestId("shared-catalog-list")).toContainText("100 m");
    await page.getByTestId("shared-catalog-catalog").fill(catalog);
    await page.getByTestId("shared-catalog-vendor").fill("new");
    await page.getByTestId("shared-catalog-reelLength").fill("100");
    await page.getByTestId("button-add-shared-catalog").click();
    await expect(page.getByTestId("shared-catalog-error")).toContainText("already shared");
    await expect(page.getByTestId("shared-catalog-catalog")).toHaveValue(catalog);
  } finally {
    await removeOwnedCatalog(catalog);
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test("shared catalog is selectable in manual, committed photo and flagged-reel editing", async ({ page, request }) => {
  test.setTimeout(90000);
  const catalog = uniqueCatalog();
  await addShared(request, catalog);
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  const { pin } = await readFootagePair(request, session.id, entry.id);
  try {
    const dialog = await openFootageEdit(page, session.id, entry.id);
    await dialog.getByTestId("input-manufacturer").fill("");
    await dialog.getByTestId("input-reel-tag").fill(catalog);
    await dialog.getByTestId(`suggestion-${catalog}`).click();
    await expect(dialog.getByTestId("input-footage")).toHaveValue("1800");
    await expect(dialog.getByTestId("input-manufacturer")).toHaveValue("NEW");
    await dialog.getByTestId("button-cancel-edit").click();

    await page.goto(`/session/${session.id}?tab=photo`);
    await dismissWelcome(page);
    await page.getByTestId(`button-relabel-committed-committed-${pin.id}`).click();
    const sheet = page.getByTestId("committed-pin-edit-sheet");
    await sheet.getByTestId("input-committed-catalog").fill(catalog);
    await sheet.getByTestId(`committed-suggestion-${catalog}`).click();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("900");
    await sheet.getByTestId("button-cancel-committed-edit").click();

    const draftResponse = await request.post(`/api/photos/${pin.photoId}/pins`, {
      data: { label: "2", xPercent: 25, yPercent: 25, reelCount: 2, isDraft: true },
    });
    expect(draftResponse.ok(), await draftResponse.text()).toBe(true);
    const flagged = await draftResponse.json();
    expect((await request.patch(`/api/pins/${flagged.id}/flag`, { data: { flagged: true, flagReason: "Catalog test" } })).ok()).toBe(true);
    const flaggedRows = await (await request.get(`/api/sessions/${session.id}/flagged-pins`)).json();
    expect(flaggedRows.some((row: { id: number }) => row.id === flagged.id)).toBe(true);
    await page.goto(`/session/${session.id}?tab=flagged`);
    await dismissWelcome(page);
    await page.locator(`[data-testid="button-edit-${flagged.id}"]:visible, [data-testid="button-edit-mobile-${flagged.id}"]:visible`).first().click();
    const field = page.locator(`[data-testid="input-wire-details-${flagged.id}"]:visible, [data-testid="input-wire-details-mobile-${flagged.id}"]:visible`).first();
    await field.fill(catalog);
    const suggestion = page.locator('[data-testid^="catalog-suggestions-"]:visible').getByRole("button").filter({ hasText: catalog });
    await suggestion.click();
    await expect(field).toHaveValue(catalog);
    await expect(page.locator(`[data-testid="input-footage-${flagged.id}"]:visible, [data-testid="input-footage-mobile-${flagged.id}"]:visible`).first()).toHaveValue("1800");
  } finally { await removeOwnedCatalog(catalog); }
});

test("AI scanner uses the current shared catalog metadata rather than built-ins only", async ({ page, request }) => {
  const catalog = uniqueCatalog();
  await addShared(request, catalog);
  const session = await createSessionViaApi(request);
  const photo = await uploadTestPhoto(request, session.id);
  const response = await request.post(`/api/photos/${photo.id}/pins`, {
    data: { label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const pin = await response.json();
  await page.route(`**/api/photos/${photo.id}/analyze-labels`, route => route.fulfill({
    json: { results: [{ pinId: pin.id, pinLabel: "P1", rawText: catalog, readable: true }], truncated: false, truncatedCount: 0 },
  }));
  let releaseShared!: () => void;
  const sharedBarrier = new Promise<void>(resolve => { releaseShared = resolve; });
  await page.route("**/api/shared-wire-catalogs", async route => {
    await sharedBarrier;
    return route.fallback();
  });
  try {
    await page.goto(`/session/${session.id}?tab=scanner`);
    await dismissWelcome(page);
    await page.getByTestId("btn-analyze-labels").click();
    await expect(page.getByRole("status").getByText("Analysis complete", { exact: true }).first()).toBeVisible();
    releaseShared();
    await expect(page.locator(`[data-testid="input-catalog-${pin.id}"]:visible`).first()).toHaveValue(catalog);
    await expect(page.locator(`[data-testid="input-vendor-${pin.id}"]:visible`).first()).toHaveValue("NEW");
  } finally { releaseShared(); await removeOwnedCatalog(catalog); }
});

test("failed shared reads leave personal-first and built-in lookup usable", async ({ page, request }) => {
  const catalog = uniqueCatalog();
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  await page.route("**/api/shared-wire-catalogs", route => route.fulfill({ status: 503, json: { message: "Unavailable" } }));
  await page.route("**/api/wire-catalogs", route => route.fulfill({
    json: [{ id: 1, catalog, vendor: "NEW", reelLength: 321 }],
  }));
  const dialog = await openFootageEdit(page, session.id, entry.id);
  await expect(dialog.getByTestId("shared-lookup-error")).toContainText("Personal and built-in");
  await dialog.getByTestId("button-retry-shared-lookup").click();
  await expect(dialog.getByTestId("shared-lookup-error")).toBeVisible();
  await dialog.getByTestId("input-reel-tag").fill(catalog);
  await dialog.getByTestId(`suggestion-${catalog}`).click();
  await expect(dialog.getByTestId("input-footage")).toHaveValue("642");
  await dialog.getByTestId("input-reel-tag").fill("4TRIPLEX1500");
  await dialog.getByTestId("suggestion-4TRIPLEX1500").click();
  await expect(dialog.getByTestId("input-footage")).toHaveValue("3000");
});

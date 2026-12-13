import type { APIRequestContext, Locator } from "@playwright/test";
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

const yellowReels = ["THHN20YL500", "THHN20YL1000", "THHN20YL2500", "THHN20YL5000"];
const supplementalReels = [
  { id: 90001, catalog: "SORTREELZ", vendor: "COP", reelLength: 250 },
  { id: 90002, catalog: "SORTREELA", vendor: "ALU", reelLength: 750 },
  { id: 90003, catalog: "SORTREELB", vendor: "PRI", reelLength: 750 },
  { id: 90004, catalog: "SORTREEL500", vendor: "COR", reelLength: null },
];

async function expectCatalogOrder(list: Locator, catalogs: string[]) {
  await expect(list.getByRole("button").locator("span.font-mono").first()).toBeVisible();
  await expect(list.getByRole("button").locator("span.font-mono")).toHaveText(catalogs);
}

async function waitForFieldLayoutSettled(field: Locator) {
  await field.evaluate(element => new Promise<void>((resolve, reject) => {
    let previousTop = element.getBoundingClientRect().top;
    let previousScrollY = window.scrollY;
    let stableFrames = 0;
    let frames = 0;
    const settle = () => {
      frames++;
      const top = element.getBoundingClientRect().top;
      const scrollY = window.scrollY;
      stableFrames = top === previousTop && scrollY === previousScrollY ? stableFrames + 1 : 0;
      previousTop = top;
      previousScrollY = scrollY;
      if (stableFrames >= 10) resolve();
      else if (frames >= 120) reject(new Error("Draft row layout/scroll did not settle"));
      else requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  }));
}

test("Reel IDs draft and committed suggestions sort by length on typing and focus without changing selection", async ({ page, request }) => {
  test.setTimeout(90000);
  // Keep the photo preview and draft row visible together: the existing editor
  // intentionally dismisses its floating dropdown whenever the window scrolls.
  await page.setViewportSize({ width: 1280, height: 2000 });
  const settings = await (await request.get("/api/settings")).json();
  expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  const { pin } = await readFootagePair(request, session.id, entry.id);
  const draft = await request.post(`/api/photos/${pin.photoId}/pins`, {
    data: { label: "2", xPercent: 25, yPercent: 25, reelCount: 1, isDraft: true },
  });
  expect(draft.ok(), await draft.text()).toBe(true);
  // Personal metadata wins over the same shared identity. No shared catalog data is changed.
  await page.route("**/api/wire-catalogs", route => route.fulfill({ json: supplementalReels }));
  await page.route("**/api/shared-wire-catalogs", route => route.fulfill({
    json: [{ ...supplementalReels[1], reelLength: 9999 }],
  }));
  try {
    await page.goto(`/session/${session.id}?tab=photo`);
    await dismissWelcome(page);
    const field = page.getByTestId("input-wire-details-0");
    const suggestions = page.getByTestId("suggestions-0");
    await field.focus();
    await expect(page.getByRole("button", { name: "Close preview", exact: true })).toBeVisible();
    // Selecting the row opens the crop preview and smoothly centers it. Wait for
    // that existing layout/scroll behavior before testing the floating dropdown.
    await waitForFieldLayoutSettled(field);
    await field.fill("THHN20YL");
    await expectCatalogOrder(suggestions, yellowReels);
    await page.getByTestId("input-footage-0").focus();
    await expect(suggestions).toBeHidden();
    await field.focus();
    await expectCatalogOrder(suggestions, yellowReels);
    await field.fill("THHN20YL5");
    await expectCatalogOrder(suggestions, [yellowReels[0], yellowReels[3]]);
    await field.fill("THHN20YL");
    await expectCatalogOrder(suggestions, yellowReels);
    await field.press("ArrowDown");
    await field.press("ArrowDown");
    await expect(suggestions.getByRole("button").nth(1)).toHaveClass(/bg-primary/);
    await field.press("Enter");
    await expect(field).toHaveValue("THHN20YL1000");
    await expect(page.getByTestId("select-vendor-code-0")).toHaveValue("COP");
    await expect(page.getByTestId("input-footage-0")).toHaveValue("1,000");
    await field.fill("THHN20YL500");
    await expectCatalogOrder(suggestions, ["THHN20YL500", "THHN20YL5000"]);
    await field.press("Enter");
    await expect(field).toHaveValue("THHN20YL500");
    await expect(page.getByText("Ambiguous catalog entry")).toHaveCount(0);
    await page.getByTestId("input-footage-0").focus();
    await expect(suggestions).toBeHidden();
    await expect(page.getByText("Ambiguous catalog entry")).toHaveCount(0);
    await field.focus();
    await expectCatalogOrder(suggestions, ["THHN20YL500", "THHN20YL5000"]);
    await suggestions.getByTestId("suggestion-THHN20YL5000").click();
    await expect(field).toHaveValue("THHN20YL5000");
    await expect(page.getByTestId("input-footage-0")).toHaveValue("5,000");

    // Verify dropup orientation (less than 180px space below the input) also shows exact + longer prefix matches.
    const rowBottom = await field.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom));
    await page.setViewportSize({ width: 1280, height: Math.max(400, rowBottom + 80) });
    await waitForFieldLayoutSettled(field);
    await field.fill("THHN20YL50");
    await field.fill("THHN20YL500");
    await expectCatalogOrder(suggestions, ["THHN20YL500", "THHN20YL5000"]);
    const opensUpward = await suggestions.evaluate(el => Boolean((el as HTMLElement).style.bottom) && !(el as HTMLElement).style.top);
    expect(opensUpward).toBe(true);
    await page.setViewportSize({ width: 1280, height: 2000 });
    await waitForFieldLayoutSettled(field);

    await field.fill("SORTREEL");
    const fixtureOrder = ["SORTREELZ", "SORTREELA", "SORTREELB", "SORTREEL500"];
    await expectCatalogOrder(suggestions, fixtureOrder);
    // Rapid blur -> refocus within the 200ms blur-dismiss window must not let the stale blur timer hide suggestions.
    await page.getByTestId("input-footage-0").focus();
    await field.focus();
    await page.waitForTimeout(260);
    await expectCatalogOrder(suggestions, fixtureOrder);
    await page.getByTestId("input-footage-0").focus();
    await expect(suggestions).toBeHidden();
    await field.focus();
    await expectCatalogOrder(suggestions, fixtureOrder);
    await suggestions.getByTestId("suggestion-SORTREELA").click();
    await expect(field).toHaveValue("SORTREELA");
    await expect(page.getByTestId("select-vendor-code-0")).toHaveValue("ALU");
    await expect(page.getByTestId("input-footage-0")).toHaveValue("750");

    await page.getByTestId(`button-relabel-committed-committed-${pin.id}`).click();
    const sheet = page.getByTestId("committed-pin-edit-sheet");
    const committed = sheet.getByTestId("input-committed-catalog");
    const committedSuggestions = sheet.getByTestId("committed-catalog-suggestions");
    await committed.fill("THHN20YL");
    await expectCatalogOrder(committedSuggestions, yellowReels);
    await sheet.getByTestId("input-committed-footage").focus();
    await expect(committedSuggestions).toBeHidden();
    await committed.focus();
    await expectCatalogOrder(committedSuggestions, yellowReels);
    await committed.fill("THHN20YL5");
    await expectCatalogOrder(committedSuggestions, [yellowReels[0], yellowReels[3]]);
    await committed.fill("THHN20YL500");
    await expectCatalogOrder(committedSuggestions, ["THHN20YL500", "THHN20YL5000"]);
    await committed.fill("THHN20YL");
    await committedSuggestions.getByTestId("committed-suggestion-THHN20YL2500").click();
    await expect(committed).toHaveValue("THHN20YL2500");
    await expect(sheet.getByTestId("input-committed-vendor")).toHaveValue("COP");
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("2500");
    await committed.fill("SORTREEL");
    await expectCatalogOrder(committedSuggestions, fixtureOrder);
    await sheet.getByTestId("input-committed-footage").focus();
    await expect(committedSuggestions).toBeHidden();
    await committed.focus();
    await expectCatalogOrder(committedSuggestions, fixtureOrder);
    await committedSuggestions.getByTestId("committed-suggestion-SORTREELA").click();
    await expect(committed).toHaveValue("SORTREELA");
    await expect(sheet.getByTestId("input-committed-vendor")).toHaveValue("ALU");
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("750");
    await sheet.getByTestId("button-cancel-committed-edit").click();
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test("Reel IDs opt-in ordering precedes limits and preserves default lookup, exact matches and aliases", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const modulePath = "/src/lib/wireReference.ts";
    const { lookupCatalog, countCatalogMatchesForReview } = await import(/* @vite-ignore */ modulePath) as typeof import("../client/src/lib/wireReference");
    const fixtures = Array.from({ length: 20 }, (_, index) => ({
      catalog: `LIMITREEL${String(index).padStart(2, "0")}`, vendor: "COP", description: "Controlled length",
      footage: 2000 - index * 50,
    }));
    const exactCapFixtures = [
      { catalog: "LIMITREEL", vendor: "COP", description: "Exact long reel", footage: 5000 },
      ...fixtures,
    ];
    const edgeCases = [
      { catalog: "EDGEREEL20", vendor: "COP", description: "Gauge 20 without reel footage" },
      { catalog: "EDGEREELA", vendor: "ALU", description: "Equal length", footage: 500 },
      { catalog: "EDGEREELB", vendor: "PRI", description: "Equal length", footage: 500 },
      { catalog: "EDGEREELC", vendor: "COR", description: "Invalid length", footage: 0 },
      { catalog: "EDGEREELD", vendor: "COP", description: "Invalid length", footage: -1 },
      { catalog: "EDGEREELE", vendor: "COP", description: "Invalid length", footage: NaN },
      { catalog: "EDGEREELF", vendor: "COP", description: "Invalid length", footage: Infinity },
      { catalog: "EDGEREELZ", vendor: "COP", description: "Shortest", footage: 250 },
      { catalog: "EDGEREELA", vendor: "ALU", description: "Shadowed duplicate", footage: 1 },
      { catalog: "EDGEREELA", vendor: "COP", description: "Separate vendor", footage: 1000 },
    ];
    const names = (entries: ReturnType<typeof lookupCatalog>) => entries.map(e => e.catalog);
    const sorted = lookupCatalog("EDGEREEL", edgeCases, "footage-ascending");
    const exact = lookupCatalog("THHN20YL500");
    const exactSorted = lookupCatalog("THHN20YL500", [], "footage-ascending");
    const alias = lookupCatalog("25001XHHWALOR");
    return {
      defaultFamily: names(lookupCatalog("THHN20YL")),
      defaultLimit: names(lookupCatalog("LIMITREEL", fixtures)),
      sortedLimit: names(lookupCatalog("LIMITREEL", fixtures, "footage-ascending")),
      exactCapDefault: names(lookupCatalog("LIMITREEL", exactCapFixtures)),
      exactCapSorted: names(lookupCatalog("LIMITREEL", exactCapFixtures, "footage-ascending")),
      edges: sorted.map(e => [e.catalog, e.vendor]),
      contains: names(lookupCatalog("DGEREEL", edgeCases, "footage-ascending")),
      exactNames: names(exact),
      exactSortedNames: names(exactSorted),
      exactUnchanged: JSON.stringify(exact) === JSON.stringify(exactSorted),
      aliasUnchanged: JSON.stringify(alias) === JSON.stringify(lookupCatalog("25001XHHWALOR", [], "footage-ascending")),
      alias: alias.map(e => [e.catalog, e.vendor, e.aliasLabel]),
      reviewExactCount: countCatalogMatchesForReview("THHN20YL500"),
      reviewAliasCount: countCatalogMatchesForReview("25001XHHWALOR"),
      reviewAmbiguousCount: countCatalogMatchesForReview("THHN20YL"),
      empty: lookupCatalog("", fixtures, "footage-ascending"),
      short: lookupCatalog("L", fixtures, "footage-ascending"),
    };
  });
  expect(result.defaultFamily).toEqual(["THHN20YL1000", "THHN20YL2500", "THHN20YL500", "THHN20YL5000"]);
  expect(result.defaultLimit).toEqual(Array.from({ length: 15 }, (_, i) => `LIMITREEL${String(i).padStart(2, "0")}`));
  expect(result.sortedLimit).toEqual(Array.from({ length: 15 }, (_, i) => `LIMITREEL${String(19 - i).padStart(2, "0")}`));
  expect(result.exactCapDefault).toEqual(["LIMITREEL", ...Array.from({ length: 14 }, (_, i) => `LIMITREEL${String(i).padStart(2, "0")}`)]);
  expect(result.exactCapSorted).toEqual(["LIMITREEL", ...Array.from({ length: 14 }, (_, i) => `LIMITREEL${String(19 - i).padStart(2, "0")}`)]);
  expect(result.edges).toEqual([
    ["EDGEREELZ", "COP"], ["EDGEREELA", "ALU"], ["EDGEREELB", "PRI"], ["EDGEREELA", "COP"],
    ["EDGEREEL20", "COP"], ["EDGEREELC", "COR"], ["EDGEREELD", "COP"], ["EDGEREELE", "COP"], ["EDGEREELF", "COP"],
  ]);
  expect(result.contains).toEqual([
    "EDGEREELZ", "EDGEREELA", "EDGEREELB", "EDGEREELA",
    "EDGEREELC", "EDGEREELD", "EDGEREELE", "EDGEREELF", "EDGEREEL20",
  ]);
  expect(result.exactNames).toEqual(["THHN20YL500", "THHN20YL5000"]);
  expect(result.exactSortedNames).toEqual(["THHN20YL500", "THHN20YL5000"]);
  expect(result.exactUnchanged).toBe(true);
  expect(result.aliasUnchanged).toBe(true);
  expect(result.alias).toContainEqual(["XHHW250OR1000", "ALU", "25001XHHWALOR"]);
  expect(result.reviewExactCount).toBe(1);
  expect(result.reviewAliasCount).toBe(1);
  expect(result.reviewAmbiguousCount).toBe(4);
  expect(result.empty).toEqual([]);
  expect(result.short).toEqual([]);
});

test("Edit Entry catalog suggestions support arrow navigation, Enter apply without submit, hover sync, scrolling, and Escape dismiss", async ({ page, request }) => {
  test.setTimeout(90000);
  const settings = await (await request.get("/api/settings")).json();
  expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  let patchCount = 0;
  await page.route(`**/api/entries/${entry.id}`, async route => {
    if (route.request().method() === "PATCH") patchCount++;
    return route.fallback();
  });
  try {
    const dialog = await openFootageEdit(page, session.id, entry.id);
    await dialog.getByTestId("input-manufacturer").fill("");

    const catalogInput = dialog.getByTestId("input-reel-tag");
    const suggestions = dialog.getByTestId("catalog-suggestions");
    const options = suggestions.getByRole("option");

    await catalogInput.fill("THHN20YL");
    await expect(suggestions).toBeVisible();
    await expect(catalogInput).toHaveAttribute("aria-expanded", "true");
    await expect(options).toHaveCount(4);
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "false");

    await catalogInput.press("ArrowDown");
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(options.nth(0)).toHaveClass(/bg-accent/);

    await catalogInput.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    const secondOptionId = await options.nth(1).getAttribute("id");
    expect(secondOptionId).toBeTruthy();
    await expect(catalogInput).toHaveAttribute("aria-activedescendant", secondOptionId!);

    await catalogInput.press("ArrowUp");
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");

    // Mouse hover stays synchronized with keyboard navigation.
    await options.nth(2).hover();
    await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
    await catalogInput.press("ArrowUp");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");

    // Enter applies the highlighted suggestion without prematurely submitting or closing the dialog.
    await catalogInput.press("Enter");
    await expect(suggestions).toBeHidden();
    await expect(dialog).toBeVisible();
    expect(patchCount).toBe(0);
    await expect(catalogInput).toHaveValue("THHN20YL2500");
    await expect(dialog.getByTestId("input-manufacturer")).toHaveValue("COP");
    await expect(dialog.getByTestId("input-footage")).toHaveValue("5000");

    // Longer lists scroll the keyboard-highlighted option into view.
    // Move the pointer back to the input so the prior hover target cannot
    // become the active option when the suggestion list is rendered again.
    await catalogInput.hover();
    await catalogInput.fill("THHN");
    await expect(suggestions).toBeVisible();
    const scrollable = await suggestions.evaluate(el => el.scrollHeight > el.clientHeight);
    expect(scrollable).toBe(true);

    // Place the pointer over the list, then close and reopen it without moving
    // the pointer. Scrolling under that stationary pointer must not reset the
    // keyboard's active option.
    const stationaryBox = (await options.nth(3).boundingBox())!;
    const stationaryPointer = {
      x: stationaryBox.x + stationaryBox.width / 2,
      y: stationaryBox.y + stationaryBox.height / 2,
    };
    await options.nth(3).hover();
    await expect(options.nth(3)).toHaveAttribute("aria-selected", "true");
    await catalogInput.press("Escape");
    await expect(suggestions).toBeHidden();
    await catalogInput.fill("");
    await catalogInput.fill("THHN");
    await expect(suggestions).toBeVisible();
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "false");

    for (let i = 0; i < 8; i++) {
      await catalogInput.press("ArrowDown");
    }
    // Simulate Chromium's synthetic same-coordinate mousemove fired when a list
    // scrolls beneath a stationary pointer; keyboard selection must survive it.
    await suggestions.evaluate((list, pointer) => {
      const target = document.elementFromPoint(pointer.x, pointer.y) ?? list.querySelector('[role="option"]');
      target?.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true,
        clientX: pointer.x,
        clientY: pointer.y,
      }));
    }, stationaryPointer);
    const eighthOption = options.nth(7);
    await expect(eighthOption).toHaveAttribute("aria-selected", "true");
    await expect(catalogInput).toHaveAttribute(
      "aria-activedescendant",
      (await eighthOption.getAttribute("id"))!,
    );
    const inView = await suggestions.evaluate((list) => {
      const active = list.querySelector('[aria-selected="true"]');
      if (!active) return false;
      const listRect = list.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      return activeRect.top >= listRect.top - 1 && activeRect.bottom <= listRect.bottom + 1;
    });
    expect(inView).toBe(true);

    // Escape closes only the dropdown, leaving the Edit Entry dialog open.
    await catalogInput.press("Escape");
    await expect(suggestions).toBeHidden();
    await expect(catalogInput).toHaveAttribute("aria-expanded", "false");
    await expect(dialog).toBeVisible();

    // Typing an exact catalog code that is also a prefix of a longer catalog shows both options.
    await catalogInput.fill("THHN20YL500");
    await expect(suggestions).toBeVisible();
    await expect(suggestions.getByTestId("suggestion-THHN20YL500")).toBeVisible();
    await expect(suggestions.getByTestId("suggestion-THHN20YL5000")).toBeVisible();
    await expect(options.nth(0)).toHaveAttribute("data-testid", "suggestion-THHN20YL500");
    await expect(options.nth(1)).toHaveAttribute("data-testid", "suggestion-THHN20YL5000");

    // Blurring an exact catalog match applies it without flagging an ambiguous entry.
    await dialog.getByTestId("input-manufacturer").focus();
    await expect(suggestions).toBeHidden();
    await expect(page.getByText("Ambiguous catalog entry")).toHaveCount(0);
    await expect(catalogInput).toHaveValue("THHN20YL500");
    await expect(dialog.getByTestId("input-footage")).toHaveValue("1000");

    // Re-focusing shows both options again and selecting the longer prefix applies its 5000-foot footage (2 reels -> 10000).
    await catalogInput.focus();
    await expect(suggestions.getByTestId("suggestion-THHN20YL500")).toBeVisible();
    await expect(suggestions.getByTestId("suggestion-THHN20YL5000")).toBeVisible();
    await suggestions.getByTestId("suggestion-THHN20YL5000").click();
    await expect(catalogInput).toHaveValue("THHN20YL5000");
    await expect(dialog.getByTestId("input-footage")).toHaveValue("10000");

    page.once("dialog", d => d.accept());
    await dialog.getByTestId("button-cancel-edit").click();
    await expect(dialog).toBeHidden();
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

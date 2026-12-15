import { test, expect, createSessionViaApi, createEntryViaApi } from "./fixtures";
import { createLinkedFootageEntry, readFootagePair, openFootageEdit, dismissWelcome } from "./footage-helpers";

test("committed Photos edit keeps per-reel footage when reel count changes and preserves odd totals on metadata-only edits", async ({ page, request }) => {
  test.setTimeout(90_000);
  const settings = await (await request.get("/api/settings")).json();
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  expect((await request.patch(`/api/entries/${entry.id}`, { data: { footage: 101 } })).ok()).toBe(true);
  const initial = await readFootagePair(request, session.id, entry.id);
  // Only image pixels are fixed; all entry/pin reads and writes use the real API.
  await page.route("**/uploads/**", route => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  }));
  const openCommittedSheet = async () => {
    await page.goto(`/session/${session.id}?tab=photo`);
    await dismissWelcome(page);
    await page.getByTestId(`button-relabel-committed-committed-${initial.pin.id}`).click();
    const sheet = page.getByTestId("committed-pin-edit-sheet");
    await expect(sheet).toBeVisible();
    return sheet;
  };
  try {
    expect((await request.patch("/api/settings", { data: { defaultUnit: "meters" } })).ok()).toBe(true);

    // 1. Metadata-only edit in meters preserves odd total (101 ft) without rounding drift.
    let sheet = await openCommittedSheet();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("15");
    await sheet.getByTestId("input-committed-vendor").fill("ABC");
    let saved = page.waitForResponse(r => r.url().endsWith(`/api/entries/${entry.id}`) && r.request().method() === "PATCH");
    await sheet.getByTestId("button-save-committed-edit").click();
    expect((await saved).ok()).toBe(true);
    await expect(sheet).not.toBeVisible();
    let pair = await readFootagePair(request, session.id, entry.id);
    expect(pair.entry).toMatchObject({ footage: 101, reelCount: 2, manufacturer: "ABC" });
    expect(pair.pin.footage).toBeCloseTo(50.5, 10);
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("31");

    // 2. Changing # Reels in meters leaves Per-reel footage unchanged and recalculates total footage.
    sheet = await openCommittedSheet();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("15");
    await sheet.getByTestId("input-committed-reel-count").fill("3");
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("15");
    saved = page.waitForResponse(r => r.url().endsWith(`/api/entries/${entry.id}`) && r.request().method() === "PATCH");
    await sheet.getByTestId("button-save-committed-edit").click();
    expect((await saved).ok()).toBe(true);
    await expect(sheet).not.toBeVisible();
    pair = await readFootagePair(request, session.id, entry.id);
    expect(pair.entry).toMatchObject({ footage: 152, reelCount: 3, manufacturer: "ABC" });
    expect(pair.pin.footage).toBeCloseTo(152 / 3, 10);
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("46");

    // Reloaded edit sheet retains per-reel footage and updated reel count in meters.
    sheet = await openCommittedSheet();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("15");
    await expect(sheet.getByTestId("input-committed-reel-count")).toHaveValue("3");
    await sheet.getByTestId("button-cancel-committed-edit").click();

    // 3. Changing # Reels in feet leaves Per-reel footage unchanged and recalculates exact total.
    expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
    expect((await request.patch(`/api/entries/${entry.id}`, { data: { footage: 100, reelCount: 2 } })).ok()).toBe(true);
    sheet = await openCommittedSheet();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("50");
    await sheet.getByTestId("input-committed-reel-count").fill("4");
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("50");
    saved = page.waitForResponse(r => r.url().endsWith(`/api/entries/${entry.id}`) && r.request().method() === "PATCH");
    await sheet.getByTestId("button-save-committed-edit").click();
    expect((await saved).ok()).toBe(true);
    await expect(sheet).not.toBeVisible();
    pair = await readFootagePair(request, session.id, entry.id);
    expect(pair.entry).toMatchObject({ footage: 200, reelCount: 4 });
    expect(pair.pin.footage).toBeCloseTo(50, 10);
    sheet = await openCommittedSheet();
    await expect(sheet.getByTestId("input-committed-footage")).toHaveValue("50");
    await expect(sheet.getByTestId("input-committed-reel-count")).toHaveValue("4");
    await sheet.getByTestId("button-cancel-committed-edit").click();
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("200");
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

for (const unit of ["feet", "meters"]) {
  for (const total of [100, 101]) {
    test(`multi-reel dialog preserves ${total} feet through repeated ${unit} saves`, async ({ page, request }) => {
      test.setTimeout(90_000);
      const settings = await (await request.get("/api/settings")).json();
      try {
        expect((await request.patch("/api/settings", { data: { defaultUnit: unit } })).ok()).toBe(true);
        const session = await createSessionViaApi(request);
        const entry = await createEntryViaApi(request, session.id, { footage: total, reelCount: 2, reelTag: "FOOTAGE-CHECK" });
        for (let save = 0; save < 3; save++) {
          const dialog = await openFootageEdit(page, session.id, entry.id);
          await expect(dialog.getByTestId("input-footage")).toHaveValue(String(unit === "meters" ? Math.round(total * 0.3048) : total));
          if (save === 1) await dialog.getByTestId("input-notes").fill("Only notes changed");
          if (save === 2) await dialog.getByTestId("input-reel-count").fill("3");
          await dialog.getByTestId("button-save-entry").click();
          await expect(dialog).not.toBeVisible();
          const entries = await (await request.get(`/api/sessions/${session.id}/entries`)).json();
          expect(entries.find((e: { id: number }) => e.id === entry.id)).toMatchObject({
            footage: total, reelCount: save === 2 ? 3 : 2,
            ...(save >= 1 ? { notes: "Only notes changed" } : {}),
          });
        }
        // Explicitly replacing the total converts once, then remains stable on reopen.
        const dialog = await openFootageEdit(page, session.id, entry.id);
        await dialog.getByTestId("input-footage").fill("200");
        await dialog.getByTestId("button-save-entry").click();
        await expect(dialog).not.toBeVisible();
        const expected = unit === "meters" ? 656 : 200;
        const reopened = await openFootageEdit(page, session.id, entry.id);
        await reopened.getByTestId("button-save-entry").click();
        await expect(reopened).not.toBeVisible();
        const entries = await (await request.get(`/api/sessions/${session.id}/entries`)).json();
        expect(entries[0].footage).toBe(expected);
      } finally {
        expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
      }
    });
  }
}

for (const footage of [null, 0]) {
  test(`edit dialog preserves ${footage} footage rather than fabricating a value`, async ({ page, request }) => {
    const session = await createSessionViaApi(request);
    const entry = await createEntryViaApi(request, session.id, { footage, reelCount: 2 });
    const dialog = await openFootageEdit(page, session.id, entry.id);
    await expect(dialog.getByTestId("input-footage")).toHaveValue(footage == null ? "" : "0");
    await dialog.getByTestId("input-notes").fill("Quantity still unknown or zero");
    await dialog.getByTestId("button-save-entry").click();
    await expect(dialog).not.toBeVisible();
    expect((await (await request.get(`/api/sessions/${session.id}/entries`)).json())[0].footage).toBe(footage);
  });
}

test("switching display units between edits does not drift an indivisible total", async ({ page, request }) => {
  test.setTimeout(90_000);
  const settings = await (await request.get("/api/settings")).json();
  const session = await createSessionViaApi(request);
  const entry = await createEntryViaApi(request, session.id, { footage: 101, reelCount: 2 });
  try {
    for (const unit of ["meters", "feet", "meters", "feet"]) {
      expect((await request.patch("/api/settings", { data: { defaultUnit: unit } })).ok()).toBe(true);
      const dialog = await openFootageEdit(page, session.id, entry.id);
      await expect(dialog.getByTestId("input-footage")).toHaveValue(unit === "meters" ? "31" : "101");
      await dialog.getByTestId("button-save-entry").click();
      await expect(dialog).not.toBeVisible();
      expect((await (await request.get(`/api/sessions/${session.id}/entries`)).json())[0].footage).toBe(101);
    }
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test("linked partial PATCH keeps per-reel lengths and reloaded Final Results consistent", async ({ page, request }) => {
  test.setTimeout(90_000);
  const settings = await (await request.get("/api/settings")).json();
  try {
    expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
    const session = await createSessionViaApi(request);
    const entry = await createLinkedFootageEntry(request, session.id);
    for (const { patch, total, count, perReel } of [
      { patch: { footage: 100, reelCount: 2 }, total: 100, count: 2, perReel: 50 },
      { patch: { reelCount: 4 }, total: 100, count: 4, perReel: 25 },
      { patch: { footage: 120 }, total: 120, count: 4, perReel: 30 },
      { patch: { footage: 101, reelCount: 2 }, total: 101, count: 2, perReel: 50.5 },
      { patch: { reelCount: 1 }, total: 101, count: 1, perReel: 101 },
      { patch: { footage: null }, total: null, count: 1, perReel: null },
      { patch: { reelCount: 2 }, total: null, count: 2, perReel: null },
      { patch: { footage: 0 }, total: 0, count: 2, perReel: 0 },
    ]) {
      const response = await request.patch(`/api/entries/${entry.id}`, { data: patch });
      expect(response.ok(), await response.text()).toBe(true);
      const pair = await readFootagePair(request, session.id, entry.id);
      expect(pair.entry).toMatchObject({ footage: total, reelCount: count });
      expect(pair.pin).toMatchObject({ footage: perReel, reelCount: count });
      await page.goto(`/session/${session.id}?tab=results`);
      await dismissWelcome(page);
      await expect(page.getByTestId("text-footage-0")).toHaveText(total ? String(total) : "—");
    }
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test("Final Results missing-pin footage falls back to entry total only once", async ({ page, request }) => {
  const session = await createSessionViaApi(request);
  const entry = await createLinkedFootageEntry(request, session.id);
  const settings = await (await request.get("/api/settings")).json();
  try {
    expect((await request.patch("/api/settings", { data: { defaultUnit: "feet" } })).ok()).toBe(true);
    // Simulate a legacy missing pin length at the read boundary, leaving persisted entry total intact.
    const persistedPinsResponse = await request.get(`/api/sessions/${session.id}/pins`);
    expect(persistedPinsResponse.ok()).toBe(true);
    const persistedPins = await persistedPinsResponse.json();
    expect(Array.isArray(persistedPins)).toBe(true);
    await page.route(`**/api/sessions/${session.id}/pins`, async route => {
      await route.fulfill({ json: persistedPins.map((pin: Record<string, unknown>) => ({ ...pin, footage: null })) });
    });
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await expect(page.getByTestId("text-footage-0")).toHaveText("100");
    expect((await readFootagePair(request, session.id, entry.id)).entry.footage).toBe(100);
  } finally {
    expect((await request.patch("/api/settings", { data: { defaultUnit: settings.defaultUnit } })).ok()).toBe(true);
  }
});

test("entry validation retains nullable fields, footage edits and string conductors", async ({ page, request }) => {
  const session = await createSessionViaApi(request, `Validation compatibility ${Date.now()}`);
  const body = { aisle: "A", section: "1", footage: null, conductors: "3", reelTag: null, wireType: null, gauge: null, notes: null };
  const response = await request.post(`/api/sessions/${session.id}/entries`, { data: body });
  expect(response.ok(), await response.text()).toBe(true);
  const entry = await response.json();
  expect(entry).toMatchObject(body);
  const updated = await request.patch(`/api/entries/${entry.id}`, { data: { footage: 250, conductors: "4" } });
  expect(updated.ok(), await updated.text()).toBe(true);
  expect(await updated.json()).toMatchObject({ footage: 250, conductors: "4" });
  const invalid = await request.patch(`/api/entries/${entry.id}`, { data: { footage: "invalid" } });
  expect(invalid.status()).toBe(400);
  expect((await invalid.json()).errors.footage.length).toBeGreaterThan(0);
  await page.goto(`/session/${session.id}`);
  const welcome = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
  if (await welcome.isVisible()) await welcome.getByRole("button", { name: "Not now" }).click();
  await page.getByRole("button", { name: "Aisle A - Section 1, 1 entry, collapsed", exact: true }).click();
  await expect(page.locator(`[data-testid="row-entry-${entry.id}"]`)).toBeVisible();
});

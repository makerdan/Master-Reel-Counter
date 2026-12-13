/**
 * @feature undo
 * Guards the class of bug where undo is wired for one deletion type (entries)
 * but not another (pins). Both must show an "Undo" toast action and restore
 * the deleted item when clicked.
 */
import { test, expect, createSessionViaApi, createEntryViaApi, uploadTestPhoto } from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

async function createDuplicateReviewFixture(
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  label = "DUP-R",
) {
  const photos = [];
  const entries = [];
  const pins = [];

  for (let index = 0; index < 2; index += 1) {
    const photo = await uploadTestPhoto(request, sessionId);
    const entry = await createEntryViaApi(request, sessionId, {
      category: `DUPLICATE-${index}`,
      aisle: "A",
      section: "1",
    });
    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 25 + index * 50,
        yPercent: 50,
        label,
        reelCount: 1,
        entryId: entry.id,
      },
    });
    expect(pinResponse.ok(), `Duplicate pin creation failed: ${await pinResponse.text()}`).toBe(true);
    photos.push(photo);
    entries.push(entry);
    pins.push(await pinResponse.json() as { id: number });
  }

  return { photos, entries, pins };
}

async function readDuplicateReviewData(request: Parameters<typeof createSessionViaApi>[0], sessionId: number) {
  const [photosResponse, pinsResponse, entriesResponse, dismissedResponse] = await Promise.all([
    request.get(`/api/sessions/${sessionId}/photos`),
    request.get(`/api/sessions/${sessionId}/pins`),
    request.get(`/api/sessions/${sessionId}/entries`),
    request.get(`/api/sessions/${sessionId}/dismissed-duplicates`),
  ]);
  for (const response of [photosResponse, pinsResponse, entriesResponse, dismissedResponse]) {
    expect(response.ok(), `Duplicate review data request failed: ${response.status()}`).toBe(true);
  }
  return {
    photos: await photosResponse.json() as { id: number }[],
    pins: await pinsResponse.json() as { id: number; entryId: number | null; photoId: number }[],
    entries: await entriesResponse.json() as { id: number }[],
    dismissed: await dismissedResponse.json() as string[],
  };
}

function sortedIds(items: { id: number }[]) {
  return items.map((item) => item.id).sort((a, b) => a - b);
}

test.describe("undo/redo parity @undo", () => {
  test("editing, deleting, and undoing an unpinned entry from Flagged works", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Flagged Unpinned Entry ${Date.now()}`);
    cleanupIds.push(session.id);
    const entry = await createEntryViaApi(request, session.id, {
      aisle: "A",
      section: "1",
      reelTag: "UNPINNED-ORIGINAL",
      footage: 500,
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/session/${session.id}?tab=flagged`);
    await dismissWelcome(page);
    const card = page.getByTestId(`issue-entry-card-${entry.id}`);
    await expect(card).toBeVisible({ timeout: 15_000 });
    const editButton = page.getByTestId(`button-issue-edit-entry-${entry.id}`);
    const deleteButton = page.getByTestId(`button-issue-delete-entry-${entry.id}`);
    await expect(editButton).toBeVisible();
    await expect(editButton).toBeEnabled();
    await expect(deleteButton).toBeVisible();
    await expect(deleteButton).toBeEnabled();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(editButton).toBeVisible();
    await expect(deleteButton).toBeVisible();
    await editButton.click();
    const editDialog = page.getByRole("dialog", { name: `Edit Entry #${entry.id}`, exact: true });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByTestId("input-reel-tag")).toHaveValue("UNPINNED-ORIGINAL");
    await editDialog.getByTestId("input-reel-tag").fill("UNPINNED-EDITED");
    await editDialog.getByTestId("button-save-entry").click();
    await expect(editDialog).not.toBeVisible();
    await expect(page.getByTestId(`text-issue-label-${entry.id}`)).toHaveText("UNPINNED-EDITED");

    const entryUrl = `**/api/entries/${entry.id}`;
    await page.route(entryUrl, (route) => route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ message: "Delete failed for test" }),
    }));
    await page.getByTestId(`button-issue-delete-entry-${entry.id}`).click();
    let confirmDialog = page.getByRole("alertdialog");
    await confirmDialog.getByTestId(`button-issue-delete-confirm-${entry.id}`).click();
    await expect(page.getByText("Failed to delete entry", { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(card).toBeVisible();
    await page.unroute(entryUrl);

    await page.getByTestId(`button-issue-delete-entry-${entry.id}`).click();
    confirmDialog = page.getByRole("alertdialog");
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByTestId(`button-issue-delete-confirm-${entry.id}`).click();
    await expect(page.getByTestId("section-issues")).toHaveCount(0, { timeout: 10_000 });
    const undoButton = page.getByRole("button", { name: /^Undo$/i });
    await expect(undoButton).toBeVisible({ timeout: 8_000 });
    await undoButton.click();

    await expect.poll(async () => {
      const response = await request.get(`/api/sessions/${session.id}/entries`);
      expect(response.ok()).toBe(true);
      const restoredEntries = await response.json() as { reelTag: string }[];
      return restoredEntries.some((restored) => restored.reelTag === "UNPINNED-EDITED");
    }).toBe(true);
    await expect(page.getByTestId("section-issues")).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText("UNPINNED-EDITED", { exact: true }).last()).toBeVisible();
  });

  test("deleting an entry shows undo toast and restoring it works", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Undo Entry ${Date.now()}`);
    cleanupIds.push(sess.id);
    const entry = await createEntryViaApi(request, sess.id);

    await page.goto(`/session/${sess.id}`);
    const photoTab = page.locator('[data-testid="tab-photo-mode"]');
    await expect(photoTab).toBeVisible({ timeout: 30_000 });
    await photoTab.click();

    // Entry sections are collapsed by default — expand the section first
    const sectionToggle = page.locator('[data-testid="section-toggle-A-1"]');
    if (await sectionToggle.isVisible({ timeout: 8_000 }).catch(() => false)) {
      await sectionToggle.click();
    }

    const entryRow = page.locator(`[data-testid="row-entry-${entry.id}"]`);
    await expect(entryRow).toBeVisible({ timeout: 10_000 });

    await page.click(`[data-testid="button-delete-entry-${entry.id}"]`);

    // The delete button opens a confirmation dialog — confirm the deletion
    const deleteConfirmBtn = page.getByRole("button", { name: /^Delete$/i }).last();
    if (await deleteConfirmBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await deleteConfirmBtn.click();
    }

    // Undo toast action button must appear
    const undoBtn = page.getByRole("button", { name: /^Undo$/i });
    await expect(undoBtn).toBeVisible({ timeout: 8_000 });

    // Clicking undo must restore the row.
    // The undo for delete-entry re-creates the entry via POST (new server-assigned ID),
    // so we check that ANY entry row is visible rather than the original ID.
    await undoBtn.click();
    await expect(page.locator('[data-testid^="row-entry-"]').first()).toBeVisible({ timeout: 8_000 });
  });

  test("deleting a draft pin can be undone @undo", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Undo Pin ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);
    const draftClientId = `undo-pin-${Date.now()}`;

    // Create a draft pin
    const pinRes = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        photoId: photo.id,
        label: "P1",
        xPercent: 50,
        yPercent: 50,
        reelCount: 1,
        draftClientId,
      },
    });
    expect(pinRes.ok(), `Pin creation failed: ${await pinRes.text()}`).toBe(true);
    const pin = await pinRes.json();

    // PhotoMode renders pin overlays after the image load completes. Keep this
    // fixture independent from object-storage availability in the browser
    // test environment while still exercising the real photo and pin APIs.
    await page.route("**/uploads/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          "base64",
        ),
      }),
    );
    await page.goto(`/session/${sess.id}?tab=photo`);

    // Wait for photo mode to load with the pin
    const pinEl = page.locator(`[data-testid="pin-${draftClientId}"]`);
    await expect(pinEl).toBeVisible({ timeout: 10_000 });

    // Delete the pin — must trigger an undo toast (parity check with entry deletion)
    await page.click(`[data-testid="button-delete-pin-${draftClientId}"]`);

    await expect(pinEl).toHaveCount(0);
    const undoBtn = page.locator('[data-testid="button-undo"]');
    await expect(
      undoBtn,
      "Deleting a draft pin must enable the session Undo control",
    ).toBeEnabled({ timeout: 8_000 });

    // Clicking undo must restore the pin
    await undoBtn.click();
    await expect(pinEl).toBeVisible({ timeout: 8_000 });
  });

  test("dismissing a duplicate warning preserves data and can be undone @undo", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Dismiss Duplicate ${Date.now()}`);
    cleanupIds.push(session.id);
    const fixture = await createDuplicateReviewFixture(request, session.id);
    await createDuplicateReviewFixture(request, session.id, "DUP-S");
    const before = await readDuplicateReviewData(request, session.id);
    const groupKey = "label||DUP-R||A||1";
    const otherGroupKey = "label||DUP-S||A||1";

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/session/${session.id}?tab=flagged`);
    const group = page.getByTestId(`dup-group-${groupKey}`);
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(group.getByRole("button", { name: "Dismiss Warning", exact: true })).toBeVisible();
    await group.getByRole("button", { name: "Dismiss Warning", exact: true }).click();

    await expect(group).toHaveCount(0);
    await expect(page.getByTestId(`dup-group-${otherGroupKey}`)).toBeVisible();
    const undoButton = page.locator('[data-testid="button-undo"]');
    await expect(undoButton).toBeEnabled({ timeout: 8_000 });
    const dismissed = await readDuplicateReviewData(request, session.id);
    expect(dismissed.dismissed).toContain(groupKey);
    expect(sortedIds(dismissed.photos)).toEqual(sortedIds(before.photos));
    expect(sortedIds(dismissed.pins)).toEqual(sortedIds(before.pins));
    expect(sortedIds(dismissed.entries)).toEqual(sortedIds(before.entries));

    await undoButton.click();
    await expect(page.getByTestId(`dup-group-${groupKey}`)).toBeVisible({ timeout: 8_000 });
    await expect(page.getByTestId(`dup-group-${otherGroupKey}`)).toBeVisible();
    await expect.poll(async () => (await readDuplicateReviewData(request, session.id)).dismissed).not.toContain(groupKey);
    const restored = await readDuplicateReviewData(request, session.id);
    expect(sortedIds(restored.photos)).toEqual(sortedIds(before.photos));
    expect(sortedIds(restored.pins)).toEqual(sortedIds(before.pins));
    expect(sortedIds(restored.entries)).toEqual(sortedIds(before.entries));
    expect(fixture.pins).toHaveLength(2);
  });

  test("keeping a duplicate pin removes other pins and their entries on mobile", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Keep Duplicate ${Date.now()}`);
    cleanupIds.push(session.id);
    const fixture = await createDuplicateReviewFixture(request, session.id);
    const keeper = fixture.pins[0];
    const keeperEntry = fixture.entries[0];
    const removed = fixture.pins[1];
    const removedEntry = fixture.entries[1];

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/session/${session.id}?tab=flagged`);
    const modeToggle = page.getByTestId("button-toggle-mobile");
    await expect(modeToggle).toBeVisible();
    await expect(modeToggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
    if ((await modeToggle.textContent())?.trim() === "Reel IDs") await modeToggle.click();
    const flaggedTab = page.getByTestId("tab-flagged-mode");
    await expect(flaggedTab).toBeVisible();
    await flaggedTab.click();
    const group = page.getByTestId("dup-group-label||DUP-R||A||1");
    await expect(group).toBeVisible({ timeout: 15_000 });
    const dismissButton = group.getByRole("button", { name: "Dismiss Warning", exact: true });
    await expect(dismissButton).toBeVisible();
    await expect(dismissButton).toHaveAttribute("aria-label", "Dismiss Warning");
    const keepButton = page.getByTestId(`button-keep-mobile-${keeper.id}`);
    const deleteButton = page.getByTestId(`button-delete-photo-mobile-${keeper.id}`);
    await expect(keepButton).toBeVisible();
    await expect(keepButton).toHaveAttribute("aria-label", "Keep Pin, Remove Other Pins");
    await expect(keepButton).not.toHaveAttribute("aria-describedby");
    await expect(deleteButton).toBeVisible();
    await expect(deleteButton).toHaveAttribute("aria-label", "Delete Photo Entirely");
    await expect(deleteButton).not.toHaveAttribute("aria-describedby");
    await expect(group.getByText(/Keep removes other duplicate pins and their entries/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Keep Pin, Remove Other Pins", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete Photo Entirely", exact: true }).first()).toBeVisible();

    await keepButton.click();
    await expect.poll(async () => sortedIds((await readDuplicateReviewData(request, session.id)).pins)).toEqual([keeper.id]);
    const after = await readDuplicateReviewData(request, session.id);
    expect(sortedIds(after.photos)).toEqual(sortedIds(fixture.photos));
    expect(sortedIds(after.entries)).toEqual([keeperEntry.id]);
    expect(after.pins).toEqual([
      expect.objectContaining({ id: keeper.id, photoId: fixture.photos[0].id, entryId: keeperEntry.id }),
    ]);
    expect(after.pins.some((pin) => pin.id === removed.id || pin.entryId === removedEntry.id)).toBe(false);
  });

  test("deleting a duplicate photo removes its pins and entries", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Delete Duplicate Photo ${Date.now()}`);
    cleanupIds.push(session.id);
    const fixture = await createDuplicateReviewFixture(request, session.id);
    const deletedPhoto = fixture.photos[0];
    const deletedPin = fixture.pins[0];
    const deletedEntry = fixture.entries[0];
    const survivorPhoto = fixture.photos[1];
    const survivorPin = fixture.pins[1];
    const survivorEntry = fixture.entries[1];

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/session/${session.id}?tab=flagged`);
    const group = page.getByTestId("dup-group-label||DUP-R||A||1");
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expect(group.getByText(/Keep removes other duplicate pins and their entries/i)).toHaveCount(0);
    const keepButton = page.getByTestId(`button-keep-${deletedPin.id}`);
    await expect(keepButton).toBeVisible();
    await expect(keepButton).toHaveAccessibleName("Keep Pin, Remove Other Pins");
    await expect(keepButton).not.toHaveAttribute("aria-describedby");
    const deleteButton = page.getByTestId(`button-delete-photo-${deletedPin.id}`);
    await expect(deleteButton).toBeVisible();
    await expect(deleteButton).toHaveAccessibleName("Delete Photo Entirely");
    await expect(deleteButton).not.toHaveAttribute("aria-describedby");
    await deleteButton.click();

    await expect.poll(async () => sortedIds((await readDuplicateReviewData(request, session.id)).photos)).toEqual([survivorPhoto.id]);
    const after = await readDuplicateReviewData(request, session.id);
    expect(sortedIds(after.pins)).toEqual([survivorPin.id]);
    expect(sortedIds(after.entries)).toEqual([survivorEntry.id]);
    expect(after.photos.some((photo) => photo.id === deletedPhoto.id)).toBe(false);
    expect(after.pins.some((pin) => pin.id === deletedPin.id || pin.entryId === deletedEntry.id)).toBe(false);
  });
});

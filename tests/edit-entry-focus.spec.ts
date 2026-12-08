import { randomUUID } from "node:crypto";
import { test, expect, createSessionViaApi, createEntryViaApi, uploadTestPhoto } from "./fixtures";
import { openFootageEdit } from "./footage-helpers";

test.describe("Edit Entry initial keyboard focus", () => {
  test("focuses Catalog when Aisle and Section are populated and Catalog is blank", async ({ page, request }) => {
    const session = await createSessionViaApi(request);
    const entry = await createEntryViaApi(request, session.id, {
      aisle: "A",
      section: "1",
      reelTag: "",
      manufacturer: "COP",
      reelCount: 1,
      footage: 500,
    });

    const dialog = await openFootageEdit(page, session.id, entry.id);
    const catalogInput = dialog.getByTestId("input-reel-tag");
    await expect(catalogInput).toBeFocused();

    await page.keyboard.type("THHN12");
    await expect(catalogInput).toHaveValue("THHN12");
  });

  test("focuses Total Footage when only footage is missing on a photo-linked entry", async ({ page, request }) => {
    const session = await createSessionViaApi(request);
    const photo = await uploadTestPhoto(request, session.id);
    const response = await request.post(`/api/sessions/${session.id}/entries`, {
      headers: { "Idempotency-Key": randomUUID() },
      data: {
        aisle: "A",
        section: "1",
        reelTag: "THHN12BK",
        manufacturer: "COP",
        reelCount: 2,
        footage: null,
        photoId: photo.id,
        pinCommit: {
          photoId: photo.id,
          draftClientId: `focus-footage-${photo.id}`,
          xPercent: 50,
          yPercent: 50,
          label: "1",
          reelCount: 2,
          wireDetails: "THHN12BK",
          footage: null,
        },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const entry = await response.json() as { id: number };

    const dialog = await openFootageEdit(page, session.id, entry.id);
    await expect(dialog.getByTestId("edit-entry-photo-viewport")).toBeVisible();
    await expect(dialog.getByTestId("button-edit-photo-zoom-in")).toBeVisible();
    await expect(dialog.getByTestId("input-footage")).toBeFocused();
  });

  test("focuses Aisle when all core fields are populated, even with a linked photo", async ({ page, request }) => {
    const session = await createSessionViaApi(request);
    const photo = await uploadTestPhoto(request, session.id);
    const response = await request.post(`/api/sessions/${session.id}/entries`, {
      headers: { "Idempotency-Key": randomUUID() },
      data: {
        aisle: "A",
        section: "1",
        reelTag: "THHN12BK",
        manufacturer: "COP",
        reelCount: 1,
        footage: 0,
        notes: "",
        photoId: photo.id,
        pinCommit: {
          photoId: photo.id,
          draftClientId: `focus-complete-${photo.id}`,
          xPercent: 50,
          yPercent: 50,
          label: "1",
          reelCount: 1,
          wireDetails: "THHN12BK",
          footage: 0,
        },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const entry = await response.json() as { id: number };

    const dialog = await openFootageEdit(page, session.id, entry.id);
    await expect(dialog.getByTestId("edit-entry-photo-viewport")).toBeVisible();
    await expect(dialog.getByTestId("button-edit-photo-zoom-in")).toBeVisible();
    await expect(dialog.getByTestId("input-aisle")).toBeFocused();
  });
});

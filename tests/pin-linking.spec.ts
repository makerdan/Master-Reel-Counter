/**
 * @feature pin-linking
 *
 * Verifies linking a child (detail) photo pin to a parent photo pin in Reel IDs:
 * - Opening the Parent Pin Picker from a committed child pin
 * - Merging two committed pins via Choose Entry to Keep (defaulting to child close-up)
 * - Confirming single-count totals (duplicate entry removed)
 * - Confirming matching blue committed boxes on both child and parent photos while
 *   unlinked child pins stay the standard committed color
 */
import { test, expect, createSessionViaApi, createEntryViaApi, uploadTestPhoto } from "./fixtures";

test.describe("Link Child and Parent Pins in Reel IDs @pin-linking", () => {
  test("links committed child pin to parent pin, deduplicates entry, and renders matching blue committed boxes", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Pin Link E2E ${Date.now()}`);
    cleanupIds.push(sess.id);

    // 1. Upload parent photo and child detail photo (with NO legacy linkedPinLabel)
    const parentPhoto = await uploadTestPhoto(request, sess.id);
    const childPhoto = await uploadTestPhoto(request, sess.id);

    const linkPhotoRes = await request.patch(`/api/photos/${childPhoto.id}`, {
      data: {
        isDetailShot: true,
        parentPhotoId: parentPhoto.id,
        linkReason: "Close-up",
        linkedPinLabel: null,
      },
    });
    expect(linkPhotoRes.ok(), `Failed to link child photo: ${await linkPhotoRes.text()}`).toBe(true);

    // 2. Seed committed parent pin #001, committed child pin #002 (to link), and committed child pin #003 (unlinked)
    const parentEntryRes = await request.post(`/api/sessions/${sess.id}/entries`, {
      headers: { "Idempotency-Key": `e2e-parent-${Date.now()}` },
      data: {
        aisle: "A1",
        section: "S1",
        position: "001",
        reelTag: "PARENT-OVERVIEW-500",
        manufacturer: "SOU",
        footage: 500,
        reelCount: 1,
        photoId: parentPhoto.id,
        pinCommit: {
          photoId: parentPhoto.id,
          draftClientId: `e2e-parent-pin-${Date.now()}`,
          xPercent: 35,
          yPercent: 40,
          label: "001",
          reelCount: 1,
          wireDetails: "PARENT-OVERVIEW-500",
          vendorCode: "SOU",
          footage: 500,
        },
      },
    });
    expect(parentEntryRes.ok(), `Parent commit failed: ${await parentEntryRes.text()}`).toBe(true);
    const parentEntry = await parentEntryRes.json();
    const parentPinId: number = parentEntry.committedPinId;

    const childLinkedEntryRes = await request.post(`/api/sessions/${sess.id}/entries`, {
      headers: { "Idempotency-Key": `e2e-child-link-${Date.now()}` },
      data: {
        aisle: "A1",
        section: "S1",
        position: "002",
        reelTag: "CHILD-CLOSEUP-750",
        manufacturer: "ENC",
        footage: 750,
        reelCount: 1,
        photoId: childPhoto.id,
        pinCommit: {
          photoId: childPhoto.id,
          draftClientId: `e2e-child-link-pin-${Date.now()}`,
          xPercent: 40,
          yPercent: 45,
          label: "002",
          reelCount: 1,
          wireDetails: "CHILD-CLOSEUP-750",
          vendorCode: "ENC",
          footage: 750,
        },
      },
    });
    expect(childLinkedEntryRes.ok(), `Child #002 commit failed: ${await childLinkedEntryRes.text()}`).toBe(true);
    const childLinkedEntry = await childLinkedEntryRes.json();
    const childLinkedPinId: number = childLinkedEntry.committedPinId;

    const childUnlinkedEntryRes = await request.post(`/api/sessions/${sess.id}/entries`, {
      headers: { "Idempotency-Key": `e2e-child-unlinked-${Date.now()}` },
      data: {
        aisle: "A1",
        section: "S1",
        position: "003",
        reelTag: "CHILD-UNLINKED-200",
        manufacturer: "SOU",
        footage: 200,
        reelCount: 1,
        photoId: childPhoto.id,
        pinCommit: {
          photoId: childPhoto.id,
          draftClientId: `e2e-child-unlinked-pin-${Date.now()}`,
          xPercent: 72,
          yPercent: 60,
          label: "003",
          reelCount: 1,
          wireDetails: "CHILD-UNLINKED-200",
          vendorCode: "SOU",
          footage: 200,
        },
      },
    });
    expect(childUnlinkedEntryRes.ok(), `Child #003 commit failed: ${await childUnlinkedEntryRes.text()}`).toBe(true);
    const childUnlinkedEntry = await childUnlinkedEntryRes.json();
    const childUnlinkedPinId: number = childUnlinkedEntry.committedPinId;

    const welcomeDialog = page.getByTestId("dialog-help-onboarding");
    await page.addLocatorHandler(welcomeDialog, async (dialog) => {
      await dialog.getByRole("button", { name: "Not now", exact: true }).click();
    });

    // 3. Open Reel IDs on the parent photo (index 0), verify parent pin #001 is unshaded initially
    await page.goto(`/session/${sess.id}?tab=photo`);
    await page.waitForLoadState("domcontentloaded");

    const parentMarker = page.getByTestId(`pin-committed-committed-${parentPinId}`);
    await expect(parentMarker).toBeVisible({ timeout: 12_000 });
    await expect(parentMarker).not.toHaveClass(/pin-linked/);

    // Navigate to the child detail photo (index 1)
    await page.getByTestId("button-next-photo").click();

    const linkedChildMarker = page.getByTestId(`pin-committed-committed-${childLinkedPinId}`);
    const unlinkedChildMarker = page.getByTestId(`pin-committed-committed-${childUnlinkedPinId}`);
    await expect(linkedChildMarker).toBeVisible({ timeout: 12_000 });
    await expect(unlinkedChildMarker).toBeVisible({ timeout: 12_000 });

    // Before linking: neither child pin should have blue pin-linked class (no legacy linkedPinLabel)
    await expect(linkedChildMarker).not.toHaveClass(/pin-linked/);
    await expect(unlinkedChildMarker).not.toHaveClass(/pin-linked/);

    // 4. Open Parent Pin Picker on child pin #002
    await page.getByTestId(`button-link-committed-committed-${childLinkedPinId}`).click();
    const picker = page.getByTestId("dialog-parent-pin-picker");
    await expect(picker).toBeVisible({ timeout: 8_000 });

    // Select parent pin #001 on the parent photo marker
    await page.getByTestId(`picker-parent-pin-marker-${parentPinId}`).click();
    await page.getByTestId("button-confirm-link-parent-pin").click();

    // Choose Entry to Keep step appears with child close-up entry defaulted
    await expect(page.getByTestId("parent-pin-merge-step")).toBeVisible();
    await page.getByTestId("button-confirm-merge-link").click();
    await expect(picker).toBeHidden({ timeout: 8_000 });
    await expect(page.getByTestId("button-undo")).toBeDisabled();

    // 5. Verify single-count entries via API (3 entries merged down to 2, keeping CHILD-CLOSEUP-750)
    await expect.poll(async () => {
      const entriesRes = await request.get(`/api/sessions/${sess.id}/entries`);
      const list = await entriesRes.json();
      return list.length;
    }, { timeout: 8_000 }).toBe(2);

    const finalEntriesRes = await request.get(`/api/sessions/${sess.id}/entries`);
    const finalEntries = await finalEntriesRes.json();
    expect(finalEntries.map((e: any) => e.reelTag).sort()).toEqual([
      "CHILD-CLOSEUP-750",
      "CHILD-UNLINKED-200",
    ]);

    // 6. Verify linked child pin is blue and unlinked child pin stays standard committed color
    await expect(linkedChildMarker).toHaveClass(/pin-linked/, { timeout: 8_000 });
    await expect(unlinkedChildMarker).not.toHaveClass(/pin-linked/);
    const childBlueColor = await linkedChildMarker.evaluate(
      el => getComputedStyle(el).getPropertyValue("--pin-linked-color").trim(),
    );
    expect(childBlueColor).not.toBe("");

    // 7. Navigate back to the parent photo and verify parent pin #001 has the EXACT same blue shade
    await page.getByTestId("button-prev-photo").click();
    await expect(parentMarker).toBeVisible({ timeout: 12_000 });
    await expect(parentMarker).toHaveClass(/pin-linked/, { timeout: 8_000 });
    const parentBlueColor = await parentMarker.evaluate(
      el => getComputedStyle(el).getPropertyValue("--pin-linked-color").trim(),
    );
    expect(parentBlueColor).toBe(childBlueColor);
  });

  test("undoes and redoes pin links and unlinks without deleting an entry", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Pin Link Undo Redo ${Date.now()}`);
    cleanupIds.push(session.id);
    const parentPhoto = await uploadTestPhoto(request, session.id);
    const childPhoto = await uploadTestPhoto(request, session.id);
    const detailResponse = await request.patch(`/api/photos/${childPhoto.id}`, {
      data: {
        isDetailShot: true,
        parentPhotoId: parentPhoto.id,
        linkReason: "Close-up",
        linkedPinLabel: null,
      },
    });
    expect(detailResponse.ok(), `Failed to link child photo: ${await detailResponse.text()}`).toBe(true);

    // Both pins share one entry, so linking them does not merge or delete an entry.
    const entry = await createEntryViaApi(request, session.id, {
      photoId: parentPhoto.id,
      aisle: "A1",
      section: "S1",
      reelTag: "SHARED-PIN-LINK-500",
    });
    const parentPinResponse = await request.post(`/api/photos/${parentPhoto.id}/pins`, {
      data: { entryId: entry.id, xPercent: 30, yPercent: 40, label: "101", reelCount: 1 },
    });
    expect(parentPinResponse.ok(), `Parent pin creation failed: ${await parentPinResponse.text()}`).toBe(true);
    const parentPin = await parentPinResponse.json() as { id: number };
    const childPinResponse = await request.post(`/api/photos/${childPhoto.id}/pins`, {
      data: { entryId: entry.id, xPercent: 45, yPercent: 55, label: "102", reelCount: 1 },
    });
    expect(childPinResponse.ok(), `Child pin creation failed: ${await childPinResponse.text()}`).toBe(true);
    const childPin = await childPinResponse.json() as { id: number };

    await page.route("**/uploads/**", (route) => route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGJwAAAABJRU5ErkJggg==",
        "base64",
      ),
    }));
    const welcomeDialog = page.getByTestId("dialog-help-onboarding");
    await page.addLocatorHandler(welcomeDialog, async (dialog) => {
      await dialog.getByRole("button", { name: "Not now", exact: true }).click();
    });
    await page.goto(`/session/${session.id}?tab=photo`);
    await page.waitForLoadState("domcontentloaded");

    const parentMarker = page.getByTestId(`pin-committed-committed-${parentPin.id}`);
    const childMarker = page.getByTestId(`pin-committed-committed-${childPin.id}`);
    await expect(parentMarker).toBeVisible({ timeout: 12_000 });
    await page.getByTestId("button-next-photo").click();
    await expect(childMarker).toBeVisible({ timeout: 12_000 });

    const readChildParentPinId = async () => {
      const response = await request.get(`/api/photos/${childPhoto.id}/pins`);
      expect(response.ok()).toBe(true);
      const pins = await response.json() as { id: number; parentPinId: number | null }[];
      return pins.find((pin) => pin.id === childPin.id)?.parentPinId ?? null;
    };
    const assertLinkState = async (linked: boolean) => {
      await expect.poll(readChildParentPinId).toBe(linked ? parentPin.id : null);
      if (linked) await expect(childMarker).toHaveClass(/pin-linked/);
      else await expect(childMarker).not.toHaveClass(/pin-linked/);

      await page.getByTestId("button-prev-photo").click();
      if (linked) await expect(parentMarker).toHaveClass(/pin-linked/);
      else await expect(parentMarker).not.toHaveClass(/pin-linked/);
      await page.getByTestId("button-next-photo").click();
      if (linked) await expect(childMarker).toHaveClass(/pin-linked/);
      else await expect(childMarker).not.toHaveClass(/pin-linked/);
    };

    // Link, undo, and redo.
    await page.getByTestId(`button-link-committed-committed-${childPin.id}`).click();
    await page.getByTestId(`picker-parent-pin-marker-${parentPin.id}`).click();
    await page.getByTestId("button-confirm-link-parent-pin").click();
    await expect(page.getByTestId("dialog-parent-pin-picker")).toBeHidden();
    await assertLinkState(true);
    const undoButton = page.getByTestId("button-undo");
    const redoButton = page.getByTestId("button-redo");
    await expect(undoButton).toBeEnabled();
    await undoButton.click();
    await assertLinkState(false);
    await expect(redoButton).toBeEnabled();
    await redoButton.click();
    await assertLinkState(true);

    // Unlink, undo, and redo.
    await page.getByTestId(`button-link-committed-committed-${childPin.id}`).click();
    await page.getByTestId("button-unlink-parent-pin").click();
    await expect(page.getByTestId("dialog-parent-pin-picker")).toBeHidden();
    await assertLinkState(false);
    await undoButton.click();
    await assertLinkState(true);
    await redoButton.click();
    await assertLinkState(false);

    const entriesResponse = await request.get(`/api/sessions/${session.id}/entries`);
    expect(entriesResponse.ok()).toBe(true);
    expect((await entriesResponse.json() as { id: number }[]).map((item) => item.id)).toEqual([entry.id]);
  });
});

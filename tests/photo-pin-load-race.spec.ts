import { test, expect, createSessionViaApi, uploadTestPhoto } from "./fixtures";

const transparentPixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("photo pin load races", () => {
  test("a late pin response stays with its photo and is not saved to the active photo", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Pin Load Race ${Date.now()}`);
    cleanupIds.push(session.id);

    const photoA = await uploadTestPhoto(request, session.id);
    const photoB = await uploadTestPhoto(request, session.id);
    const pinAId = `race-a-${Date.now()}`;
    const pinBId = `race-b-${Date.now()}`;

    for (const [photoId, draftClientId, label, xPercent] of [
      [photoA.id, pinAId, "A-pin", 25],
      [photoB.id, pinBId, "B-pin", 75],
    ] as const) {
      const response = await request.post(`/api/photos/${photoId}/pins`, {
        data: {
          photoId,
          label,
          xPercent,
          yPercent: 50,
          reelCount: 1,
          draftClientId,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }

    const pinsAResponse = await request.get(`/api/photos/${photoA.id}/pins`);
    expect(pinsAResponse.ok(), await pinsAResponse.text()).toBe(true);
    const pinsA = await pinsAResponse.json();

    let releasePhotoA!: () => void;
    const photoAReleased = new Promise<void>((resolve) => {
      releasePhotoA = resolve;
    });
    let photoARequestSeen!: () => void;
    const photoARequestStarted = new Promise<void>((resolve) => {
      photoARequestSeen = resolve;
    });
    let completePhotoAResponse!: () => void;
    const photoAResponseCompleted = new Promise<void>((resolve) => {
      completePhotoAResponse = resolve;
    });
    const draftPinWritesForB: Array<{ pins: Array<{ draftClientId?: string; reelCount: number }> }> = [];
    let completeFirstDraftPinWrite!: () => void;
    const firstDraftPinWriteCompleted = new Promise<void>((resolve) => {
      completeFirstDraftPinWrite = resolve;
    });

    await page.route("**/api/photos/*/pins", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/photos/${photoA.id}/pins`) {
        photoARequestSeen();
        await photoAReleased;
        await route.fulfill({ status: 200, json: pinsA });
        completePhotoAResponse();
        return;
      }
      await route.continue();
    });
    await page.route(`**/api/photos/${photoB.id}/draft-pins`, async (route) => {
      draftPinWritesForB.push(route.request().postDataJSON() as typeof draftPinWritesForB[number]);
      await route.continue();
      completeFirstDraftPinWrite();
    });
    await page.route("**/uploads/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: transparentPixel }),
    );

    await page.goto(`/session/${session.id}?tab=photo`);
    await photoARequestStarted;

    const photoCounter = page.locator('[data-testid="input-photo-number-top"]');
    await expect(photoCounter).toHaveValue("01");
    await page.locator('[data-testid="button-next-photo"]').click();
    await expect(photoCounter).toHaveValue("02");
    const pinB = page.locator(`[data-testid="pin-${pinBId}"]`);
    await expect(pinB).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(`[data-testid="pin-${pinAId}"]`)).toHaveCount(0);

    // The load effect suppresses autosave briefly after selecting a photo.
    await page.waitForTimeout(650);
    releasePhotoA();
    await photoAResponseCompleted;
    // Let the held fetch resolve and React process its response before editing B.
    await page.waitForTimeout(250);

    const pinA = page.locator(`[data-testid="pin-${pinAId}"]`);
    const visiblePinToEdit = await pinB.isVisible().catch(() => false) ? pinB : pinA;
    const editedPinId = visiblePinToEdit === pinB ? pinBId : pinAId;
    await page.locator(`[data-testid="button-plus-pin-${editedPinId}"]`).click();
    await expect.poll(() => draftPinWritesForB.length, {
      message: "Editing the active photo should persist through its draft-pin endpoint",
      timeout: 8_000,
    }).toBeGreaterThan(0);
    await firstDraftPinWriteCompleted;

    const storedPinsResponse = await request.get(`/api/photos/${photoB.id}/pins`);
    expect(storedPinsResponse.ok(), await storedPinsResponse.text()).toBe(true);
    const storedPins = await storedPinsResponse.json() as Array<{ draftClientId?: string }>;
    const payloadPinIds = draftPinWritesForB.flatMap((write) =>
      write.pins.map((pin) => pin.draftClientId),
    );

    expect.soft(await photoCounter.inputValue()).toBe("02");
    expect.soft(await pinB.count()).toBe(1);
    expect.soft(await pinA.count()).toBe(0);
    expect.soft(payloadPinIds).toContain(pinBId);
    expect.soft(payloadPinIds).not.toContain(pinAId);
    expect.soft(storedPins.map((pin) => pin.draftClientId)).toContain(pinBId);
    expect.soft(storedPins.map((pin) => pin.draftClientId)).not.toContain(pinAId);
  });

  test("a late adjacent preload cannot replace a newer saved pin state on revisit", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Pin Preload Cache Race ${Date.now()}`);
    cleanupIds.push(session.id);

    const photoA = await uploadTestPhoto(request, session.id);
    const photoB = await uploadTestPhoto(request, session.id);
    const pinAId = `preload-a-${Date.now()}`;
    const pinBId = `preload-b-${Date.now()}`;

    for (const [photoId, draftClientId, label, xPercent] of [
      [photoA.id, pinAId, "A-pin", 25],
      [photoB.id, pinBId, "B-pin", 75],
    ] as const) {
      const response = await request.post(`/api/photos/${photoId}/pins`, {
        data: {
          photoId,
          label,
          xPercent,
          yPercent: 50,
          reelCount: 1,
          draftClientId,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }

    const initialPinsResponse = await request.get(`/api/photos/${photoB.id}/pins`);
    expect(initialPinsResponse.ok(), await initialPinsResponse.text()).toBe(true);
    const stalePreloadPins = await initialPinsResponse.json();

    let releasePreload!: () => void;
    const preloadReleased = new Promise<void>(resolve => { releasePreload = resolve; });
    let preloadStarted!: () => void;
    const preloadRequestStarted = new Promise<void>(resolve => { preloadStarted = resolve; });
    let finishPreload!: () => void;
    const preloadFinished = new Promise<void>(resolve => { finishPreload = resolve; });
    let photoBPinReads = 0;
    const writesToPhotoB: Array<{ pins: Array<{ draftClientId?: string; reelCount: number }> }> = [];
    let photoBWriteFinished!: () => void;
    const photoBWrite = new Promise<void>(resolve => { photoBWriteFinished = resolve; });

    await page.route("**/api/photos/*/pins", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/photos/${photoB.id}/pins` && ++photoBPinReads === 1) {
        preloadStarted();
        await preloadReleased;
        await route.fulfill({ status: 200, json: stalePreloadPins });
        finishPreload();
        return;
      }
      await route.continue();
    });
    await page.route(`**/api/photos/${photoB.id}/draft-pins`, async route => {
      writesToPhotoB.push(route.request().postDataJSON() as typeof writesToPhotoB[number]);
      await route.continue();
      photoBWriteFinished();
    });
    await page.route("**/uploads/**", route =>
      route.fulfill({ status: 200, contentType: "image/png", body: transparentPixel }),
    );

    await page.goto(`/session/${session.id}?tab=photo`);
    await preloadRequestStarted;

    const photoCounter = page.locator('[data-testid="input-photo-number-top"]');
    await expect(photoCounter).toHaveValue("01");
    await page.locator('[data-testid="button-next-photo"]').click();
    await expect(photoCounter).toHaveValue("02");
    const pinB = page.locator(`[data-testid="pin-${pinBId}"]`);
    await expect(pinB).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => photoBPinReads).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(650);

    await page.locator(`[data-testid="button-plus-pin-${pinBId}"]`).click();
    await expect(page.locator(`[data-testid="count-pin-${pinBId}"]`)).toHaveText("2");
    await photoBWrite;
    expect(writesToPhotoB.at(-1)?.pins).toContainEqual(expect.objectContaining({
      draftClientId: pinBId,
      reelCount: 2,
    }));

    await page.locator('[data-testid="button-prev-photo"]').click();
    await expect(photoCounter).toHaveValue("01");
    releasePreload();
    await preloadFinished;

    await page.locator('[data-testid="button-next-photo"]').click();
    await expect(photoCounter).toHaveValue("02");
    await expect(page.locator(`[data-testid="count-pin-${pinBId}"]`)).toHaveText("2");
    expect(photoBPinReads).toBeGreaterThanOrEqual(3);

    const savedPinsResponse = await request.get(`/api/photos/${photoB.id}/pins`);
    expect(savedPinsResponse.ok(), await savedPinsResponse.text()).toBe(true);
    const savedPins = await savedPinsResponse.json() as Array<{ draftClientId?: string; reelCount: number }>;
    expect(savedPins.find(pin => pin.draftClientId === pinBId)?.reelCount).toBe(2);
  });

  test("an active pin load failure can be retried without saving an empty draft", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Pin Load Retry ${Date.now()}`);
    cleanupIds.push(session.id);

    const photo = await uploadTestPhoto(request, session.id);
    const pinId = `retry-pin-${Date.now()}`;
    const createPin = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        photoId: photo.id,
        label: "Retry-pin",
        xPercent: 50,
        yPercent: 50,
        reelCount: 1,
        draftClientId: pinId,
      },
    });
    expect(createPin.ok(), await createPin.text()).toBe(true);

    let pinReads = 0;
    const draftPinWrites: Array<{ pins: Array<{ draftClientId?: string; reelCount: number }> }> = [];
    let firstSuccessfulWrite!: () => void;
    const successfulWrite = new Promise<void>(resolve => { firstSuccessfulWrite = resolve; });

    await page.route(`**/api/photos/${photo.id}/pins`, async route => {
      if (++pinReads === 1) {
        await route.fulfill({ status: 503, body: "Temporary pin load failure" });
        return;
      }
      await route.continue();
    });
    await page.route(`**/api/photos/${photo.id}/draft-pins`, async route => {
      draftPinWrites.push(route.request().postDataJSON() as typeof draftPinWrites[number]);
      await route.continue();
      firstSuccessfulWrite();
    });
    await page.route("**/uploads/**", route =>
      route.fulfill({ status: 200, contentType: "image/png", body: transparentPixel }),
    );

    await page.goto(`/session/${session.id}?tab=photo`);
    const errorAlert = page.getByTestId("alert-pin-load-error");
    await expect(errorAlert).toBeVisible({ timeout: 10_000 });
    await expect(errorAlert).toContainText("Could not load pins for this photo.");

    await page.waitForTimeout(1_200);
    expect(draftPinWrites).toHaveLength(0);

    const successfulRetryResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/photos/${photo.id}/pins` &&
      response.request().method() === "GET" &&
      response.status() === 200,
    );
    await page.getByTestId("button-retry-pin-load").click();
    await successfulRetryResponse;
    await expect(page.locator(`[data-testid="pin-${pinId}"]`)).toBeVisible();
    await page.waitForTimeout(650);
    await page.locator(`[data-testid="button-plus-pin-${pinId}"]`).click();
    await expect(page.locator(`[data-testid="count-pin-${pinId}"]`)).toHaveText("2");
    await successfulWrite;

    expect(draftPinWrites.length).toBeGreaterThan(0);
    expect(draftPinWrites.every(write => write.pins.some(pin =>
      pin.draftClientId === pinId && pin.reelCount === 2,
    ))).toBe(true);
    expect(draftPinWrites.every(write => write.pins.length > 0)).toBe(true);

    const savedPinsResponse = await request.get(`/api/photos/${photo.id}/pins`);
    expect(savedPinsResponse.ok(), await savedPinsResponse.text()).toBe(true);
    const savedPins = await savedPinsResponse.json() as Array<{ draftClientId?: string }>;
    expect(savedPins.some(pin => pin.draftClientId === pinId)).toBe(true);
  });

  test("a late pin load failure does not clear the active photo pins", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Pin Load Failure Race ${Date.now()}`);
    cleanupIds.push(session.id);

    const photoA = await uploadTestPhoto(request, session.id);
    const photoB = await uploadTestPhoto(request, session.id);
    const pinAId = `race-failure-a-${Date.now()}`;
    const pinBId = `race-failure-b-${Date.now()}`;

    for (const [photoId, draftClientId, label] of [
      [photoA.id, pinAId, "A-pin"],
      [photoB.id, pinBId, "B-pin"],
    ] as const) {
      const response = await request.post(`/api/photos/${photoId}/pins`, {
        data: {
          photoId,
          label,
          xPercent: 50,
          yPercent: 50,
          reelCount: 1,
          draftClientId,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }

    let releasePhotoA!: () => void;
    const photoAReleased = new Promise<void>((resolve) => {
      releasePhotoA = resolve;
    });
    let photoARequestSeen!: () => void;
    const photoARequestStarted = new Promise<void>((resolve) => {
      photoARequestSeen = resolve;
    });
    let completePhotoAResponse!: () => void;
    const photoAResponseCompleted = new Promise<void>((resolve) => {
      completePhotoAResponse = resolve;
    });

    await page.route("**/api/photos/*/pins", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/photos/${photoA.id}/pins`) {
        photoARequestSeen();
        await photoAReleased;
        await route.fulfill({ status: 503, body: "Pin load failed" });
        completePhotoAResponse();
        return;
      }
      await route.continue();
    });
    await page.route("**/uploads/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: transparentPixel }),
    );

    await page.goto(`/session/${session.id}?tab=photo`);
    await photoARequestStarted;

    const photoCounter = page.locator('[data-testid="input-photo-number-top"]');
    await expect(photoCounter).toHaveValue("01");
    await page.locator('[data-testid="button-next-photo"]').click();
    await expect(photoCounter).toHaveValue("02");
    const pinA = page.locator(`[data-testid="pin-${pinAId}"]`);
    const pinB = page.locator(`[data-testid="pin-${pinBId}"]`);
    await expect(pinB).toBeVisible({ timeout: 10_000 });

    await page.waitForTimeout(650);
    releasePhotoA();
    await photoAResponseCompleted;
    await page.waitForTimeout(250);

    expect.soft(await photoCounter.inputValue()).toBe("02");
    expect.soft(await pinB.count()).toBe(1);
    expect.soft(await pinA.count()).toBe(0);
  });
});

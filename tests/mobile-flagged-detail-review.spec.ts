import sharp from "sharp";
import {
  test,
  expect,
  createSessionViaApi,
  uploadTestPhoto,
} from "./fixtures";

type FlaggedFixture = {
  sessionId: number;
  selectedPinId: number;
  siblingPinId: number;
  flagReason: string;
};

async function createFlaggedFixture(
  request: import("@playwright/test").APIRequestContext,
  cleanupIds: number[],
): Promise<FlaggedFixture> {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const session = await createSessionViaApi(request, `Mobile detail actions ${suffix}`);
  cleanupIds.push(session.id);
  const parent = await uploadTestPhoto(request, session.id);
  const flagReason = "Needs close-up";

  const createPin = async (label: string, extra: Record<string, unknown> = {}) => {
    const response = await request.post(`/api/photos/${parent.id}/pins`, {
      data: {
        xPercent: label === "SELECTED" ? 30 : 70,
        yPercent: 45,
        label: `${label}-${suffix}`,
        reelCount: 1,
        flagged: true,
        flagReason: label === "SELECTED" ? flagReason : "Sibling still needs review",
        ...extra,
      },
    });
    expect(response.ok(), `pin creation failed: ${await response.text()}`).toBe(true);
    return response.json() as Promise<{ id: number }>;
  };

  const selectedPin = await createPin("SELECTED");
  const siblingPin = await createPin("SIBLING");
  return {
    sessionId: session.id,
    selectedPinId: selectedPin.id,
    siblingPinId: siblingPin.id,
    flagReason,
  };
}

async function beginMobileDetailCapture(
  page: import("@playwright/test").Page,
  fixture: FlaggedFixture,
): Promise<void> {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`/session/${fixture.sessionId}?tab=flagged`);
  const modeToggle = page.getByTestId("button-toggle-mobile");
  await expect(modeToggle).toBeVisible();
  await expect(modeToggle).toHaveText("Reel IDs");
  await modeToggle.click();
  await expect(modeToggle).toHaveText("Mobile Flow");
  await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
  await page.getByTestId(`button-edit-mobile-${fixture.selectedPinId}`).click();
  await page.getByTestId(`button-reshoot-mobile-${fixture.selectedPinId}`).click();
  await expect(page.getByTestId("text-detail-shot-banner")).toBeVisible();
}

async function captureDetailPhoto(
  page: import("@playwright/test").Page,
  sessionId: number,
): Promise<number> {
  const image = await sharp({
    create: {
      width: 24,
      height: 32,
      channels: 3,
      background: { r: 190, g: 80, b: 115 },
    },
  }).jpeg().toBuffer();
  const responsePromise = page.waitForResponse(response =>
    new URL(response.url()).pathname === `/api/sessions/${sessionId}/photos` &&
    response.request().method() === "POST",
  );
  await page.getByTestId("input-mobile-file").setInputFiles({
    name: "flagged-detail-review.jpg",
    mimeType: "image/jpeg",
    buffer: image,
  });
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const savedPhoto = await response.json() as { id: number };
  await expect(page.getByTestId("img-detail-review")).toBeVisible();
  await expect(page.getByTestId("button-detail-save-all")).toBeVisible();
  return savedPhoto.id;
}

async function readFlaggedPins(
  request: import("@playwright/test").APIRequestContext,
  sessionId: number,
): Promise<Array<{ id: number; flagReason: string | null }>> {
  const response = await request.get(`/api/sessions/${sessionId}/flagged-pins`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function expectNarrowActionsToFit(page: import("@playwright/test").Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const ids = [
      "button-detail-save-all",
      "button-detail-save-unflag",
      "button-detail-cancel",
    ];
    const buttons = ids.map(id => {
      const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (!element) throw new Error(`Missing detail review action ${id}`);
      const rect = element.getBoundingClientRect();
      return {
        id,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      };
    });
    return {
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      buttons,
    };
  });

  expect(metrics.documentWidth, "review must not cause horizontal page overflow")
    .toBe(metrics.viewportWidth);
  for (const button of metrics.buttons) {
    await expect(page.getByTestId(button.id)).toBeVisible();
    expect(button.left, `${button.id} left edge`).toBeGreaterThanOrEqual(0);
    expect(button.right, `${button.id} right edge`).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(button.height, `${button.id} touch target`).toBeGreaterThanOrEqual(48);
  }
}

test.describe("mobile Flagged detail review @mobile-image-orientation", () => {
  test("Save All saves notes, keeps the pin flagged, and fits all actions", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    await expectNarrowActionsToFit(page);
    await page.getByTestId("input-detail-review-notes").fill("Close-up of the worn label");

    const saveResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/photos/${detailPhotoId}` &&
      response.request().method() === "PATCH",
    );
    await page.getByTestId("button-detail-save-all").tap();
    expect((await saveResponse).ok()).toBe(true);
    await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();

    const flags = await readFlaggedPins(request, fixture.sessionId);
    expect(flags.map(pin => pin.id)).toEqual(expect.arrayContaining([
      fixture.selectedPinId,
      fixture.siblingPinId,
    ]));
    expect(flags.find(pin => pin.id === fixture.selectedPinId)?.flagReason)
      .toBe(fixture.flagReason);
    const photosResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    expect(photosResponse.ok()).toBe(true);
    const photos = await photosResponse.json() as Array<{ id: number; notes: string | null }>;
    expect(photos.find(photo => photo.id === detailPhotoId)?.notes).toBe("Close-up of the worn label");
  });

  test("Save & Un-Flag resolves only the initiating pin on a shared parent", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    await page.getByTestId("input-detail-review-notes").fill("Selected reel detail");

    const noteSave = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/photos/${detailPhotoId}` &&
      response.request().method() === "PATCH",
    );
    const pinResolution = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/pins/${fixture.selectedPinId}/flag` &&
      response.request().method() === "PATCH",
    );
    await page.getByTestId("button-detail-save-unflag").tap();
    expect((await noteSave).ok()).toBe(true);
    expect((await pinResolution).ok()).toBe(true);
    await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();

    const flags = await readFlaggedPins(request, fixture.sessionId);
    expect(flags.map(pin => pin.id)).not.toContain(fixture.selectedPinId);
    expect(flags.map(pin => pin.id)).toContain(fixture.siblingPinId);
    expect(flags.find(pin => pin.id === fixture.siblingPinId)?.flagReason)
      .toBe("Sibling still needs review");
  });

  test("Cancel deletes the captured photo before returning to Flagged", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    const deleteResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/photos/${detailPhotoId}` &&
      response.request().method() === "DELETE",
    );
    await page.getByTestId("button-detail-cancel").tap();
    expect((await deleteResponse).ok()).toBe(true);
    await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();

    const photosResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    expect(photosResponse.ok()).toBe(true);
    const photos = await photosResponse.json() as Array<{ id: number }>;
    expect(photos.some(photo => photo.id === detailPhotoId)).toBe(false);
    expect((await readFlaggedPins(request, fixture.sessionId)).map(pin => pin.id))
      .toEqual(expect.arrayContaining([fixture.selectedPinId, fixture.siblingPinId]));
  });

  test("keeps the review open when saving detail notes fails", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    await page.getByTestId("input-detail-review-notes").fill("This note must not be lost silently");
    await page.route(`**/api/photos/${detailPhotoId}`, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Injected notes failure"}' });
    });

    await page.getByTestId("button-detail-save-all").tap();
    await expect(page.getByTestId("text-detail-review-error")).toContainText("Could not save");
    await expect(page.getByTestId("img-detail-review")).toBeVisible();
    expect((await readFlaggedPins(request, fixture.sessionId)).map(pin => pin.id))
      .toEqual(expect.arrayContaining([fixture.selectedPinId, fixture.siblingPinId]));
  });

  test("keeps the selected flag intact when unflagging fails", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    await page.getByTestId("input-detail-review-notes").fill("Notes save before resolution");
    await page.route(`**/api/pins/${fixture.selectedPinId}/flag`, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Injected unflag failure"}' });
    });

    await page.getByTestId("button-detail-save-unflag").tap();
    await expect(page.getByTestId("text-detail-review-error")).toContainText("Could not un-flag");
    await expect(page.getByTestId("img-detail-review")).toBeVisible();
    expect((await readFlaggedPins(request, fixture.sessionId)).map(pin => pin.id))
      .toEqual(expect.arrayContaining([fixture.selectedPinId, fixture.siblingPinId]));
    const photosResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    const photos = await photosResponse.json() as Array<{ id: number; notes: string | null }>;
    expect(photos.find(photo => photo.id === detailPhotoId)?.notes).toBe("Notes save before resolution");
  });

  test("keeps the review open and photo present when Cancel deletion fails", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    const detailPhotoId = await captureDetailPhoto(page, fixture.sessionId);
    await page.route(`**/api/photos/${detailPhotoId}`, async route => {
      if (route.request().method() !== "DELETE") return route.continue();
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"message":"Injected delete failure"}' });
    });

    await page.getByTestId("button-detail-cancel").tap();
    await expect(page.getByTestId("text-detail-review-error")).toContainText("Could not delete");
    await expect(page.getByTestId("img-detail-review")).toBeVisible();
    const photosResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    expect(photosResponse.ok()).toBe(true);
    const photos = await photosResponse.json() as Array<{ id: number }>;
    expect(photos.some(photo => photo.id === detailPhotoId)).toBe(true);
    expect((await readFlaggedPins(request, fixture.sessionId)).map(pin => pin.id))
      .toEqual(expect.arrayContaining([fixture.selectedPinId, fixture.siblingPinId]));
  });
});

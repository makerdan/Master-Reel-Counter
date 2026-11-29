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
  parentPhotoId: number;
  selectedLabel: string;
  siblingLabel: string;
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
        label: label === "SELECTED" ? "019" : "020",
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
    parentPhotoId: parent.id,
    selectedLabel: "019",
    siblingLabel: "020",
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
  test("local capture retries a lost registration response without uploading bytes twice", async ({
    page, request, cleanupIds,
  }) => {
    const fixture = await createFlaggedFixture(request, cleanupIds);
    await beginMobileDetailCapture(page, fixture);
    let uploads = 0;
    let committedId: number | undefined;
    const payloads: any[] = [];
    page.on("response", response => {
      if (response.request().method() === "POST" && new URL(response.url()).pathname === "/api/uploads/direct" && response.ok()) uploads++;
    });
    await page.route(`**/api/sessions/${fixture.sessionId}/photos`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      payloads.push(route.request().postDataJSON());
      if (payloads.length === 1) {
        const committed = await request.post(`/api/sessions/${fixture.sessionId}/photos`, {
          data: route.request().postDataJSON(),
        });
        expect(committed.ok(), `initial registration: ${committed.status()} ${await committed.text()}`).toBe(true);
        committedId = (await committed.json()).id;
        return route.abort("connectionreset");
      }
      return route.continue();
    });
    const image = await sharp({ create: { width: 24, height: 32, channels: 3, background: "orange" } })
      .jpeg().toBuffer();
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "lost-registration.jpg", mimeType: "image/jpeg", buffer: image,
    });
    await expect(page.getByTestId("img-detail-review")).toBeVisible({ timeout: 20_000 });
    expect(payloads.length).toBeGreaterThanOrEqual(2);
    expect(uploads).toBe(1);
    for (const payload of payloads) {
      expect(payload).toMatchObject({
        registrationKey: payloads[0].registrationKey,
        objectStorageKey: payloads[0].objectStorageKey,
        parentPhotoId: fixture.parentPhotoId, linkedPinLabel: fixture.selectedLabel, isDetailShot: true,
      });
    }
    const response = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    const photos = await response.json();
    expect(photos.filter((photo: any) => photo.registrationKey === payloads[0].registrationKey))
      .toMatchObject([{ id: committedId, linkedPinLabel: fixture.selectedLabel, parentPhotoId: fixture.parentPhotoId }]);
    await page.getByTestId("button-detail-save-all").tap();
    await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
  });

  test("captures two sibling pins with their own persisted association after reopening", async ({
    page, request, cleanupIds,
  }) => {
    const fixture = await createFlaggedFixture(request, cleanupIds);
    const captured: Array<{ id: number; label: string }> = [];
    for (const [pinId, label] of [
      [fixture.selectedPinId, fixture.selectedLabel],
      [fixture.siblingPinId, fixture.siblingLabel],
    ] as const) {
      await beginMobileDetailCapture(page, { ...fixture, selectedPinId: pinId });
      const id = await captureDetailPhoto(page, fixture.sessionId);
      await page.getByTestId("button-detail-save-all").tap();
      await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
      captured.push({ id, label });
    }
    await page.reload();
    const response = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
    expect(response.ok()).toBe(true);
    const photos = await response.json();
    for (const { id, label } of captured) {
      expect(photos.find((photo: { id: number }) => photo.id === id)).toMatchObject({
        parentPhotoId: fixture.parentPhotoId, linkedPinLabel: label, isDetailShot: true,
      });
    }
    expect(photos.find((photo: { id: number }) => photo.id === fixture.parentPhotoId))
      .toMatchObject({ parentPhotoId: null, linkedPinLabel: null, isDetailShot: false });
    expect((await readFlaggedPins(request, fixture.sessionId)).map(pin => pin.id))
      .toEqual(expect.arrayContaining([fixture.selectedPinId, fixture.siblingPinId]));
  });

  for (const layout of ["mobile", "desktop"] as const) {
    test(`${layout} linked thumbnails prioritize exact labels and retain sibling and legacy photos`, async ({
      page, request, cleanupIds,
    }) => {
      const fixture = await createFlaggedFixture(request, cleanupIds);
      const makeDetail = async (label: string | null, reason: string | null, parent = fixture.parentPhotoId) => {
        const photo = await uploadTestPhoto(request, fixture.sessionId);
        const response = await request.patch(`/api/photos/${photo.id}`, {
          data: { parentPhotoId: parent, isDetailShot: true, linkedPinLabel: label, linkReason: reason },
        });
        expect(response.ok()).toBe(true);
        return photo.id;
      };
      const sibling = await makeDetail(fixture.siblingLabel, "Sibling reason");
      const older = await makeDetail(fixture.selectedLabel, "Older close-up");
      const legacy = await makeDetail(null, "Legacy reason");
      const tieLow = await makeDetail(fixture.selectedLabel, "Close-up");
      const tieHigh = await makeDetail(fixture.selectedLabel, "Close-up");
      const nearMatch = await makeDetail("19", "Not an exact stored label");
      const otherParent = await uploadTestPhoto(request, fixture.sessionId);
      const unrelated = await makeDetail(fixture.selectedLabel, "Other parent", otherParent.id);
      const photosPath = `/api/sessions/${fixture.sessionId}/photos`;
      const response = await request.get(photosPath);
      expect(response.ok()).toBe(true);
      const persisted = await response.json();
      // Deliberately shuffled input with controlled timestamps exercises the
      // actual component comparator, including ties, independently of API order.
      const inputIds = [sibling, tieLow, legacy, older, tieHigh, nearMatch];
      const byId = new Map<number, any>(persisted.map((photo: any) => [photo.id, photo]));
      const shuffled = [
        ...persisted.filter((photo: any) => !inputIds.includes(photo.id)),
        ...inputIds.map(id => ({ ...byId.get(id), createdAt:
          id === older ? "2025-01-01T00:00:00Z" : "2026-01-01T00:00:00Z" })),
      ];
      await page.route(`**${photosPath}`, route => route.fulfill({ json: shuffled }));
      await page.setViewportSize(layout === "mobile"
        ? { width: 390, height: 844 } : { width: 1280, height: 900 });
      await page.goto(`/session/${fixture.sessionId}?tab=flagged`);
      // Mobile Flow initially occupies the workspace on narrow displays.
      if (layout === "mobile") await page.getByTestId("button-toggle-mobile").click();
      const group = page.getByTestId(`detail-photos-${layout}-${fixture.selectedPinId}`);
      await expect(group).toBeVisible();
      const thumbs = group.locator("button");
      const expected = [tieHigh, tieLow, older, sibling, legacy, nearMatch];
      await expect(thumbs).toHaveCount(expected.length);
      expect(await thumbs.evaluateAll(elements => elements.map(element => element.getAttribute("data-testid"))))
        .toEqual(expected.map(id => `detail-thumb-${layout}-${id}`));
      await expect(thumbs.nth(0)).toHaveText("P019 · Close-up");
      await expect(thumbs.nth(3)).toHaveText("P020 · Sibling reason");
      await expect(thumbs.nth(4)).toHaveText("Legacy reason");
      await expect(group.getByTestId(`detail-thumb-${layout}-${unrelated}`)).toHaveCount(0);
      const siblingGroup = page.getByTestId(`detail-photos-${layout}-${fixture.siblingPinId}`);
      await expect(siblingGroup.locator("button").first()).toHaveAttribute("data-testid", `detail-thumb-${layout}-${sibling}`);
      await page.reload();
      if (layout === "mobile") await page.getByTestId("button-toggle-mobile").click();
      await expect(group.locator("button").first()).toHaveAttribute("data-testid", `detail-thumb-${layout}-${tieHigh}`);
    });
  }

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

// The desktop and mobile projects use the same cases and displayed group ordering.
for (const mobile of [false, true]) {
  test.describe(`linked Flagged preview${mobile ? " @mobile-image-orientation" : ""}`, () => {
    test("grouped linked-photo navigation and responsive viewer controls", async ({
      page, request, cleanupIds,
    }) => {
      await page.setViewportSize(mobile
        ? { width: 320, height: 740 }
        : { width: 1280, height: 800 });
      const fixture = await createFlaggedFixture(request, cleanupIds);
      const photosResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
      const [parent] = await photosResponse.json() as Array<{ id: number }>;
      const otherParent = await uploadTestPhoto(request, fixture.sessionId);
      const flag = await request.post(`/api/photos/${otherParent.id}/pins`, {
        data: { xPercent: 50, yPercent: 50, label: "OTHER", reelCount: 1, flagged: true },
      });
      expect(flag.ok()).toBe(true);
      const otherSession = await createSessionViaApi(request, `Flagged navigation session change ${Date.now()}`);
      cleanupIds.push(otherSession.id);
      const otherSessionParent = await uploadTestPhoto(request, otherSession.id);
      const otherSessionFlag = await request.post(`/api/photos/${otherSessionParent.id}/pins`, {
        data: { xPercent: 50, yPercent: 50, label: "NEW-SESSION", reelCount: 1, flagged: true },
      });
      expect(otherSessionFlag.ok()).toBe(true);
      const otherSessionPin = await otherSessionFlag.json() as { id: number };
      const image = await sharp({
        create: { width: 1200, height: 900, channels: 3, background: "#b85073" },
      }).jpeg().toBuffer();
      const addDetail = async (sessionId: number, parentId: number, name: string) => {
        const upload = await request.post("/api/uploads/direct", {
          multipart: { file: { name, mimeType: "image/jpeg", buffer: image } },
        });
        expect(upload.ok()).toBe(true);
        const objectPath = (await upload.json() as { objectPath: string }).objectPath;
        const saved = await request.post(`/api/sessions/${sessionId}/photos`, {
          data: {
            objectStorageKey: objectPath, originalFilename: name,
            mimeType: "image/jpeg", fileSize: image.length, aisle: "A", section: "1",
            isDetailShot: true, parentPhotoId: parentId, linkReason: "Detail",
          },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
        return saved.json() as Promise<{ id: number; objectStorageKey: string }>;
      };
      const details: Array<{ id: number; objectStorageKey: string }> = [];
      for (let i = 0; i < 3; i++) {
        details.push(await addDetail(fixture.sessionId, parent.id, `linked-${i}.jpg`));
      }
      const unrelated = await addDetail(fixture.sessionId, otherParent.id, "other-group.jpg");
      const otherSessionDetail = await addDetail(
        otherSession.id, otherSessionParent.id, "different-session.jpg",
      );
      // Give distinct photo identities in separate groups the same displayed URL.
      // This exercises identity-based resets without changing storage records.
      const displayResponse = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
      expect(displayResponse.ok()).toBe(true);
      const displayedPhotos = await displayResponse.json() as Array<{ id: number; objectStorageKey: string }>;
      const alias = displayedPhotos.find(photo => photo.id === unrelated.id);
      if (!alias) throw new Error("Missing unrelated single-photo fixture");
      alias.objectStorageKey = details[0].objectStorageKey;
      await page.route(`**/api/sessions/${fixture.sessionId}/photos`, route =>
        route.request().method() === "GET"
          ? route.fulfill({ json: displayedPhotos })
          : route.continue());
      const sameUrlUnrelated = { ...unrelated, objectStorageKey: details[0].objectStorageKey };
      await page.goto(`/session/${fixture.sessionId}?tab=flagged`);
      if (mobile) {
        await page.getByTestId("button-toggle-mobile").click();
        await page.getByTestId("tab-flagged-mode").click();
      }
      const prefix = mobile ? "mobile" : "desktop";
      const modal = page.getByTestId("modal-detail-photo-preview");
      const preview = page.getByTestId("img-detail-preview");
      const previous = page.getByRole("button", { name: "Previous linked photo", exact: true });
      const next = page.getByRole("button", { name: "Next linked photo", exact: true });
      const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
      const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
      const close = page.getByRole("button", { name: "Close detail photo", exact: true });
      const flaggedTab = page.getByTestId("tab-flagged-mode");
      const controls = [close, previous, next, zoomIn, zoomOut];
      const press = (control: import("@playwright/test").Locator) =>
        mobile ? control.tap() : control.click();
      const tapAtControl = async (control: import("@playwright/test").Locator) => {
        const box = (await control.boundingBox())!;
        if (mobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      };
      const expectControlHitIsolated = async (control: import("@playwright/test").Locator) => {
        const box = (await control.boundingBox())!;
        const hit = await page.evaluate(({ x, y }) => {
          const target = document.elementFromPoint(x, y);
          return {
            inModal: Boolean(target?.closest('[data-testid="modal-detail-photo-preview"]')),
            onPreviewImage: Boolean(target?.closest('[data-testid="img-detail-preview"]')),
            onFlaggedTab: Boolean(target?.closest('[data-testid="tab-flagged-mode"]')),
          };
        }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
        expect(hit.inModal).toBe(true);
        expect(hit.onPreviewImage).toBe(false);
        expect(hit.onFlaggedTab).toBe(false);
      };
      const swipeTouchAtControl = async (control: import("@playwright/test").Locator) => {
        const box = (await control.boundingBox())!;
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await page.evaluate(({ x, y }) => {
          const target = document.elementFromPoint(x, y);
          if (!target) throw new Error("Overlay control has no hit-test target");
          const start = new Touch({ identifier: 41, target, clientX: x, clientY: y });
          const end = new Touch({ identifier: 41, target, clientX: x - 100, clientY: y });
          target.dispatchEvent(new TouchEvent("touchstart", {
            bubbles: true, cancelable: true, touches: [start], targetTouches: [start], changedTouches: [start],
          }));
          target.dispatchEvent(new TouchEvent("touchmove", {
            bubbles: true, cancelable: true, touches: [end], targetTouches: [end], changedTouches: [end],
          }));
          target.dispatchEvent(new TouchEvent("touchend", {
            bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [end],
          }));
        }, point);
      };
      const source = (photo: typeof unrelated) =>
        photo.objectStorageKey.startsWith("/uploads/") ? photo.objectStorageKey : `/uploads/${photo.objectStorageKey}`;
      const expectPhoto = async (photo: typeof unrelated) => {
        await expect(preview).toHaveAttribute("src", source(photo));
        await expect(preview).toHaveAttribute("data-photo-id", String(photo.id));
        await expect.poll(() => preview.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(1200);
        await expect(preview).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
      };
      const expectControlsFit = async (width: number, height: number) => {
        const container = (await modal.locator(":scope > div").boundingBox())!;
        const boxes = [];
        for (const control of controls) {
          await expect(control).toBeVisible();
          const box = (await control.boundingBox())!;
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.y + box.height).toBeLessThanOrEqual(height);
          expect(box.x).toBeGreaterThanOrEqual(container.x);
          expect(box.y).toBeGreaterThanOrEqual(container.y);
          expect(box.x + box.width).toBeLessThanOrEqual(container.x + container.width);
          expect(box.y + box.height).toBeLessThanOrEqual(container.y + container.height);
          boxes.push(box);
        }
        expect(boxes[4].y - (boxes[3].y + boxes[3].height)).toBeCloseTo(52, 0);
        for (let a = 0; a < boxes.length; a++) {
          for (let b = a + 1; b < boxes.length; b++) {
            const x = boxes[a], y = boxes[b];
            expect(x.x + x.width <= y.x || y.x + y.width <= x.x ||
              x.y + x.height <= y.y || y.y + y.height <= x.y,
            `controls ${a} and ${b} overlap: ${JSON.stringify(boxes)}`).toBe(true);
          }
        }
      };
      // Read the actual thumbnail order, rather than assuming API insertion order.
      const row = page.getByTestId(`detail-photos-${prefix}-${fixture.selectedPinId}`);
      await expect(row).toBeVisible();
      const orderedIds = await row.locator("button").evaluateAll(buttons =>
        buttons.map(button => Number(button.getAttribute("data-testid")!.split("-").at(-1))));
      const ordered = orderedIds.map(id => details.find(photo => photo.id === id)!);
      expect(ordered).toHaveLength(3);
      await row.getByTestId(`detail-thumb-${prefix}-${ordered[1].id}`).click();
      await expectPhoto(ordered[1]);
      await expect(previous).toBeEnabled();
      await expect(next).toBeEnabled();

      await expectControlsFit(mobile ? 320 : 1280, mobile ? 740 : 800);
      if (mobile) {
        await page.setViewportSize({ width: 320, height: 320 });
        await expectControlsFit(320, 320);
        await page.setViewportSize({ width: 320, height: 740 });
      }
      await expect(zoomOut).toBeDisabled();
      await expectControlHitIsolated(zoomOut);
      await tapAtControl(zoomOut);
      await expectPhoto(ordered[1]);
      if (mobile) await expect(flaggedTab).toHaveAttribute("data-state", "active");
      for (let i = 0; i < 8; i++) await press(zoomIn);
      await expect(zoomIn).toBeDisabled();
      await expect(preview).toHaveCSS("transform", "matrix(5, 0, 0, 5, 0, 0)");
      await expectControlHitIsolated(zoomIn);
      if (mobile) {
        await swipeTouchAtControl(zoomIn);
        await expect(flaggedTab).toHaveAttribute("data-state", "active");
      } else {
        await tapAtControl(zoomIn);
      }
      await expect(modal).toBeVisible();
      await expect(preview).toHaveCSS("transform", "matrix(5, 0, 0, 5, 0, 0)");
      const imageBox = (await preview.boundingBox())!;
      const start = { x: mobile ? 120 : 550, y: 350 };
      if (mobile) {
        // Dispatch a real single-touch event sequence at the image boundary.
        await preview.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: start.x, clientY: start.y }] });
        await preview.dispatchEvent("touchmove", { touches: [{ identifier: 1, clientX: start.x + 35, clientY: start.y + 25 }] });
        await preview.dispatchEvent("touchend", {
          touches: [], changedTouches: [{ identifier: 1, clientX: start.x + 35, clientY: start.y + 25 }],
        });
        const pannedTransform = await preview.evaluate(img => getComputedStyle(img).transform);
        await preview.dispatchEvent("touchstart", {
          touches: [{ identifier: 2, clientX: start.x, clientY: start.y }],
          changedTouches: [{ identifier: 2, clientX: start.x, clientY: start.y }],
        });
        await preview.dispatchEvent("touchmove", {
          touches: [{ identifier: 2, clientX: start.x + 20, clientY: start.y + 20 }],
          changedTouches: [{ identifier: 2, clientX: start.x + 20, clientY: start.y + 20 }],
        });
        await expect.poll(() => preview.evaluate(img => getComputedStyle(img).transform))
          .not.toBe(pannedTransform);
        const cancelledGestureTransform = await preview.evaluate(img => getComputedStyle(img).transform);
        await preview.dispatchEvent("touchcancel", {
          touches: [], changedTouches: [{ identifier: 2, clientX: start.x + 20, clientY: start.y + 20 }],
        });
        await preview.dispatchEvent("touchmove", {
          touches: [{ identifier: 2, clientX: start.x + 90, clientY: start.y + 90 }],
          changedTouches: [{ identifier: 2, clientX: start.x + 90, clientY: start.y + 90 }],
        });
        await expect(preview).toHaveCSS("transform", cancelledGestureTransform);
      } else {
        expect(imageBox.width).toBeGreaterThan(768);
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + 35, start.y + 25, { steps: 3 });
        await page.mouse.up();
      }
      await expect.poll(() => preview.evaluate(img => {
        const matrix = new DOMMatrix(getComputedStyle(img).transform);
        return Math.abs(matrix.e) + Math.abs(matrix.f);
      })).toBeGreaterThan(10);
      await press(previous);
      await expectPhoto(ordered[0]);
      await expect(previous).toBeDisabled();
      await expect(next).toBeEnabled();
      await expectControlHitIsolated(previous);
      await tapAtControl(previous);
      await expect(modal).toBeVisible();
      await expectPhoto(ordered[0]);
      await press(next);
      await expectPhoto(ordered[1]);
      await press(next);
      await expectPhoto(ordered[2]);
      await expect(next).toBeDisabled();
      await expectControlHitIsolated(next);
      await expect(preview).not.toHaveAttribute("src", source(unrelated));
      await tapAtControl(next);
      await expect(modal).toBeVisible();
      await expectPhoto(ordered[2]);
      await press(zoomIn);
      // Overlay touch/mouse-down must not establish a new image drag.
      await zoomOut.dispatchEvent(mobile ? "touchstart" : "mousedown",
        mobile ? { touches: [{ identifier: 1, clientX: 270, clientY: 220 }] } : { clientX: 900, clientY: 220 });
      await preview.dispatchEvent(mobile ? "touchmove" : "mousemove",
        mobile ? { touches: [{ identifier: 1, clientX: 200, clientY: 280 }] } : { clientX: 850, clientY: 280 });
      await expect(preview).toHaveCSS("transform", "matrix(1.5, 0, 0, 1.5, 0, 0)");
      await press(zoomOut);
      await expectPhoto(ordered[2]);
      await expect(zoomOut).toBeDisabled();
      await expect(modal).toBeVisible();
      await press(zoomIn);
      await press(close);
      await expect(modal).toBeHidden();
      await row.getByTestId(`detail-thumb-${prefix}-${ordered[0].id}`).click();
      await expectPhoto(ordered[0]);
      await press(zoomIn);
      await press(close);
      // The next group deliberately has exactly the same URL as ordered[0].
      await page.getByTestId(`detail-thumb-${prefix}-${unrelated.id}`).click();
      await expectPhoto(sameUrlUnrelated);
      await expect(previous).toBeDisabled();
      await expect(next).toBeDisabled();
      await tapAtControl(previous);
      await tapAtControl(next);
      await expectPhoto(sameUrlUnrelated);
      await modal.click({ position: { x: 2, y: 2 } });
      await expect(modal).toBeHidden();
      await row.getByTestId(`detail-thumb-${prefix}-${ordered[1].id}`).click();
      await expectPhoto(ordered[1]);

      // Reordering on live refresh preserves selection by ID rather than index.
      // Then remove that ID and finally make the remaining group unusable.
      const changedPhotos = await request.get(`/api/sessions/${fixture.sessionId}/photos`);
      let currentPhotos = await changedPhotos.json() as Array<{ id: number; objectStorageKey: string }>;
      const sameUrlPhoto = currentPhotos.find(photo => photo.id === unrelated.id);
      if (!sameUrlPhoto) throw new Error("Missing unrelated single-photo fixture during refresh");
      sameUrlPhoto.objectStorageKey = details[0].objectStorageKey;
      await page.route(`**/api/sessions/${fixture.sessionId}/photos`, route =>
        route.fulfill({ json: currentPhotos }));
      const refreshedGroupIds = [ordered[2].id, ordered[0].id, ordered[1].id];
      currentPhotos = [
        ...currentPhotos.filter(photo => !orderedIds.includes(photo.id)),
        ...refreshedGroupIds.map(id => currentPhotos.find(photo => photo.id === id)!),
      ];
      await page.evaluate(async () => {
        const modulePath = "/src/lib/queryClient.ts";
        const { queryClient } = await import(modulePath);
        await queryClient.invalidateQueries({ queryKey: ["/api/sessions"] });
      });
      await expectPhoto(ordered[1]);
      await expect(next).toBeDisabled();
      await expect(previous).toBeEnabled();
      currentPhotos = currentPhotos.filter(photo => photo.id !== ordered[1].id);
      await page.evaluate(async () => {
        const modulePath = "/src/lib/queryClient.ts";
        const { queryClient } = await import(modulePath);
        await queryClient.invalidateQueries({ queryKey: ["/api/sessions"] });
      });
      await expectPhoto(ordered[2]);
      currentPhotos = currentPhotos.map(photo => orderedIds.includes(photo.id)
        ? { ...photo, objectStorageKey: "" } : photo);
      await page.evaluate(async () => {
        const modulePath = "/src/lib/queryClient.ts";
        const { queryClient } = await import(modulePath);
        await queryClient.invalidateQueries({ queryKey: ["/api/sessions"] });
      });
      await expect(modal).toBeHidden();

      // Change sessions while a linked photo is open, then verify only the new
      // session's photo can be selected even if the component instance survives.
      await page.getByTestId(`detail-thumb-${prefix}-${unrelated.id}`).click();
      await expectPhoto(sameUrlUnrelated);
      await page.evaluate(sessionId => {
        history.pushState({}, "", `/session/${sessionId}?tab=flagged`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, otherSession.id);
      await expect(modal).toBeHidden();
      await expect(preview).toHaveCount(0);
      if (mobile) {
        await page.getByTestId("button-toggle-mobile").click();
        await page.getByTestId("tab-flagged-mode").click();
      }
      const newSessionRow = page.getByTestId(`detail-photos-${prefix}-${otherSessionPin.id}`);
      await expect(newSessionRow).toBeVisible();
      await newSessionRow.getByTestId(`detail-thumb-${prefix}-${otherSessionDetail.id}`).click();
      await expectPhoto(otherSessionDetail);
      await expect(previous).toBeDisabled();
      await expect(next).toBeDisabled();
    });
  });
}

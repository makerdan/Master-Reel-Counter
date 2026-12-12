import sharp from "sharp";
import { test, expect, createSessionViaApi } from "./fixtures";

async function uploadPhoto(
  request: import("@playwright/test").APIRequestContext,
  sessionId: number,
  filename: string,
  color: { r: number; g: number; b: number },
) {
  const buffer = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: color },
  }).png().toBuffer();
  const uploadResponse = await request.post("/api/uploads/direct", {
    multipart: {
      file: { name: filename, mimeType: "image/png", buffer },
    },
  });
  expect(uploadResponse.ok(), await uploadResponse.text()).toBe(true);
  const upload = await uploadResponse.json() as { objectPath: string };

  const photoResponse = await request.post(`/api/sessions/${sessionId}/photos`, {
    data: {
      objectStorageKey: upload.objectPath,
      originalFilename: filename,
      mimeType: "image/png",
      fileSize: buffer.byteLength,
      aisle: "ZOOM",
      section: "001",
      notes: "",
      isDetailShot: false,
    },
  });
  expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
  return await photoResponse.json() as { id: number; objectStorageKey: string };
}

async function addPin(
  request: import("@playwright/test").APIRequestContext,
  photoId: number,
) {
  const pinResponse = await request.post(`/api/photos/${photoId}/pins`, {
    data: {
      photoId,
      label: "42",
      xPercent: 35,
      yPercent: 64,
      reelCount: 1,
    },
  });
  expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
  return await pinResponse.json() as { id: number };
}

async function createLightboxFixture(
  request: import("@playwright/test").APIRequestContext,
) {
  const session = await createSessionViaApi(request, `Lightbox Zoom ${Date.now()}`);
  const firstPhoto = await uploadPhoto(request, session.id, "first.png", { r: 35, g: 100, b: 180 });
  const secondPhoto = await uploadPhoto(request, session.id, "second.png", { r: 180, g: 85, b: 35 });
  const firstPin = await addPin(request, firstPhoto.id);
  const secondPin = await addPin(request, secondPhoto.id);
  return { session, firstPhoto, secondPhoto, firstPin, secondPin };
}

async function openLightbox(
  page: import("@playwright/test").Page,
  sessionId: number,
  options?: { keepWelcomeOpen?: boolean },
) {
  const welcomeDialog = page.getByTestId("dialog-help-onboarding");
  if (!options?.keepWelcomeOpen) {
    await page.addLocatorHandler(welcomeDialog, async (dialog) => {
      await dialog.getByRole("button", { name: "Not now", exact: true }).click();
    });
  }
  await page.goto(`/session/${sessionId}`);
  const mobileModeToggle = page.locator('[data-testid="button-toggle-mobile"]');
  if (await mobileModeToggle.isVisible().catch(() => false) &&
      (await mobileModeToggle.textContent())?.trim() === "Reel IDs") {
    await mobileModeToggle.click();
  }
  await expect(page.locator('[data-testid="tab-strip-mode"]')).toBeVisible();
  if (!options?.keepWelcomeOpen && await welcomeDialog.isVisible().catch(() => false)) {
    await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(welcomeDialog).toBeHidden();
  }
  await page.locator('[data-testid="tab-strip-mode"]').click();
  const thumbnail = page.locator('[data-testid^="img-strip-thumb-"]').first();
  await expect(thumbnail).toBeVisible();
  const photoId = Number((await thumbnail.getAttribute("data-testid"))?.replace("img-strip-thumb-", ""));
  if (!Number.isInteger(photoId)) throw new Error("First reel photo has an invalid test id");
  await thumbnail.click();
  await expect(page.locator('[data-testid="lightbox-overlay"]')).toBeVisible();
  await expect(page.locator('[data-testid="img-lightbox-full"]')).toBeVisible();
  await expect.poll(() => page.locator('[data-testid="img-lightbox-full"]').evaluate(
    (element: HTMLImageElement) => element.complete && element.naturalWidth > 0,
  )).toBe(true);
  return photoId;
}

async function expectCentered(page: import("@playwright/test").Page) {
  const group = page.getByTestId("lightbox-image-group");
  await expect(group).toHaveAttribute("data-zoom-scale", "1");
  await expect.poll(() => group.evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    return { scale: matrix.a, x: matrix.e, y: matrix.f };
  })).toEqual({ scale: 1, x: 0, y: 0 });
}

test.describe("Photos Reel lightbox zoom @photos-reel-lightbox", () => {
  test("anchors off-center image detail during wheel zoom, after pan and rapid input without limit drift", async ({
    page, request,
  }) => {
    const { session, firstPhoto, firstPin, secondPin } = await createLightboxFixture(request);
    const photoId = await openLightbox(page, session.id);
    const pinId = photoId === firstPhoto.id ? firstPin.id : secondPin.id;
    const image = page.getByTestId("img-lightbox-full");
    const group = page.getByTestId("lightbox-image-group");
    const viewport = page.getByTestId("lightbox-image-viewport");
    const scale = async () => Number(await group.getAttribute("data-zoom-scale"));
    // Unlike mouse.move, locator.hover waits for stable geometry and verifies
    // that the image receives pointer input. Do this before sampling coordinates:
    // a decoded image is not necessarily ready for compositor hit testing yet.
    await image.hover();
    const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    const initial = (await image.boundingBox())!;
    // A real image-space point, deliberately well away from the transform origin.
    const cursor = { x: initial.x + initial.width * 0.7, y: initial.y + initial.height * 0.35 };
    const pointAtCursor = async () => {
      const box = (await image.boundingBox())!;
      return { x: (cursor.x - box.x) / box.width, y: (cursor.y - box.y) / box.height };
    };
    const expectAnchor = async (point: { x: number; y: number }) => {
      // Sample consecutive painted frames, not only an eventual settled transform.
      const errors = await image.evaluate(async (element, { cursor, point }) => {
        const samples = [];
        for (let frame = 0; frame < 10; frame++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const box = element.getBoundingClientRect();
          samples.push(Math.hypot(
            box.left + box.width * point.x - cursor.x,
            box.top + box.height * point.y - cursor.y,
          ));
        }
        return samples;
      }, { cursor, point });
      expect(Math.max(...errors), "image detail must stay within 2px of cursor on every sampled frame").toBeLessThan(2);
    };
    const expectPinAligned = async () => {
      const box = (await image.boundingBox())!;
      const pin = (await page.getByTestId(`lightbox-pin-${pinId}`).boundingBox())!;
      expect(Math.abs(pin.x + pin.width / 2 - (box.x + box.width * 0.35))).toBeLessThan(2);
      expect(Math.abs(pin.y + pin.height / 2 - (box.y + box.height * 0.64))).toBeLessThan(2);
    };
    const point = await pointAtCursor();
    await image.hover({ position: { x: initial.width * 0.7, y: initial.height * 0.35 } });
    await expect.poll(() => image.evaluate((element, cursor) => {
      return document.elementFromPoint(cursor.x, cursor.y) === element;
    }, cursor), { message: "off-center wheel input must target the lightbox image" }).toBe(true);
    for (const [delta, expected] of [[-120, 1.2], [-120, 1.44], [120, 1.2]]) {
      await page.mouse.wheel(0, delta);
      await expect.poll(scale).toBeCloseTo(expected, 8);
      await expectAnchor(point);
      await expectPinAligned();
    }

    // Enough scale to drag on both axes; preserve the existing drag containment.
    for (let i = 0; i < 5; i++) await page.getByTestId("button-lightbox-zoom-in").click();
    const beforeDrag = (await image.boundingBox())!;
    await page.mouse.move(cursor.x, cursor.y);
    await page.mouse.down();
    await page.mouse.move(cursor.x + 40, cursor.y + 30);
    await page.mouse.up();
    await expect.poll(async () => (await image.boundingBox())!.x - beforeDrag.x).toBeCloseTo(40, 5);
    await expect.poll(async () => (await image.boundingBox())!.y - beforeDrag.y).toBeCloseTo(30, 5);
    await page.mouse.move(cursor.x, cursor.y);
    const pannedPoint = await pointAtCursor();
    const pannedScale = await scale();
    await page.mouse.wheel(0, -120);
    await expect.poll(scale).toBeCloseTo(pannedScale * 1.2, 8);
    await expectAnchor(pannedPoint);
    await page.mouse.wheel(0, 120);
    await expect.poll(scale).toBeCloseTo(pannedScale, 8);
    await expectAnchor(pannedPoint);

    // Synchronous burst intentionally prevents intervening React renders.
    await viewport.evaluate((element, cursor) => {
      for (const deltaY of [-120, -120, 120, -120]) {
        element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...{
          clientX: cursor.x, clientY: cursor.y, deltaY,
        } }));
      }
    }, cursor);
    await expect.poll(scale).toBeCloseTo(pannedScale * 1.2 ** 2, 8);
    await expectAnchor(pannedPoint);
    await expectPinAligned();

    const dispatchBurst = async (deltaY: number, count: number, deltaX = 0) => {
      await viewport.evaluate((element, input) => {
        for (let i = 0; i < input.count; i++) {
          const event = new WheelEvent("wheel", {
            bubbles: true, cancelable: true, clientX: input.cursor.x, clientY: input.cursor.y,
            deltaY: input.deltaY, deltaX: input.deltaX,
          });
          element.dispatchEvent(event);
          if (!event.defaultPrevented) throw new Error("Wheel event must prevent page scrolling");
        }
      }, { cursor, deltaY, count, deltaX });
    };
    const renderedTransform = () => group.evaluate((element) => getComputedStyle(element).transform);
    const beforeHorizontal = await renderedTransform();
    await dispatchBurst(0, 1, 120);
    expect(await renderedTransform()).toBe(beforeHorizontal);
    await dispatchBurst(-120, 30);
    await expect.poll(scale).toBe(8);
    const atMaximum = await renderedTransform();
    await dispatchBurst(-120, 5);
    expect(await renderedTransform()).toBe(atMaximum);
    await expectPinAligned();
    await dispatchBurst(120, 40);
    await expectCentered(page);
    const atMinimum = await renderedTransform();
    await dispatchBurst(120, 5);
    await dispatchBurst(0, 1);
    expect(await renderedTransform()).toBe(atMinimum);
    expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(scroll);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("lightbox-overlay")).toHaveCount(0);
  });

  test("bounds wheel and button zoom, keeps pins aligned, and preserves navigation and close", async ({
    page,
    request,
  }) => {
    const { session, firstPhoto, secondPhoto, firstPin, secondPin } = await createLightboxFixture(request);
    const initialPhotoId = await openLightbox(page, session.id);
    const initialPhoto = initialPhotoId === firstPhoto.id ? firstPhoto : secondPhoto;
    const nextPhoto = initialPhotoId === firstPhoto.id ? secondPhoto : firstPhoto;
    const pin = initialPhotoId === firstPhoto.id ? firstPin : secondPin;

    const group = page.locator('[data-testid="lightbox-image-group"]');
    const zoom = async () => Number(await group.getAttribute("data-zoom-scale"));
    const image = page.locator('[data-testid="img-lightbox-full"]');
    const pinMarker = page.locator(`[data-testid="lightbox-pin-${pin.id}"]`);
    await expect(pinMarker).toBeVisible();
    await expect(image).toHaveAttribute("src", initialPhoto.objectStorageKey);

    await image.hover();
    const scrollY = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, -120);
    await expect.poll(zoom).toBeGreaterThan(1);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);

    const zoomIn = page.locator('[data-testid="button-lightbox-zoom-in"]');
    const zoomOut = page.locator('[data-testid="button-lightbox-zoom-out"]');
    const reset = page.locator('[data-testid="button-lightbox-zoom-reset"]');
    await expect(zoomIn).toBeVisible();
    await zoomIn.click();
    await expect.poll(zoom).toBeGreaterThan(1);

    await image.hover();
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -120);
    await expect.poll(zoom).toBe(8);
    await expect(zoomIn).toBeDisabled();
    await image.hover();
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 120);
    await expect.poll(zoom).toBe(1);
    await expect(zoomOut).toBeDisabled();

    for (let i = 0; i < 10; i++) await zoomIn.click();
    await expect.poll(zoom).toBeGreaterThan(1);
    await reset.click();
    await expectCentered(page);

    for (let i = 0; i < 5; i++) await zoomIn.click();
    await page.waitForTimeout(150);
    const imageBeforeDrag = await image.boundingBox();
    expect(imageBeforeDrag).not.toBeNull();
    await page.mouse.move(
      imageBeforeDrag!.x + imageBeforeDrag!.width / 2,
      imageBeforeDrag!.y + imageBeforeDrag!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      imageBeforeDrag!.x + imageBeforeDrag!.width / 2 + 40,
      imageBeforeDrag!.y + imageBeforeDrag!.height / 2 + 30,
    );
    await page.mouse.up();
    await expect.poll(async () => (await image.boundingBox())!.x).toBeGreaterThan(imageBeforeDrag!.x + 30);
    const imageBox = await image.boundingBox();
    const pinBox = await pinMarker.boundingBox();
    expect(imageBox).not.toBeNull();
    expect(pinBox).not.toBeNull();
    expect(Math.abs((pinBox!.x + pinBox!.width / 2) - (imageBox!.x + imageBox!.width * 0.35))).toBeLessThan(3);
    expect(Math.abs((pinBox!.y + pinBox!.height / 2) - (imageBox!.y + imageBox!.height * 0.64))).toBeLessThan(3);

    await page.locator('[data-testid="button-lightbox-next"]').click();
    await expect(image).toHaveAttribute("src", nextPhoto.objectStorageKey);
    await expectCentered(page);

    await page.keyboard.press("ArrowLeft");
    await expect(image).toHaveAttribute("src", initialPhoto.objectStorageKey);
    await expectCentered(page);
    await page.locator('[data-testid="button-lightbox-close"]').click();
    await expect(page.locator('[data-testid="lightbox-overlay"]')).toHaveCount(0);
  });

  test("stays bounded, pin-aligned, resettable and navigable after viewport resizes while zoomed", async ({
    page, request,
  }) => {
    const { session, firstPhoto, secondPhoto, firstPin, secondPin } = await createLightboxFixture(request);
    await page.setViewportSize({ width: 1400, height: 900 });
    const initialPhotoId = await openLightbox(page, session.id);
    const initialPhoto = initialPhotoId === firstPhoto.id ? firstPhoto : secondPhoto;
    const nextPhoto = initialPhotoId === firstPhoto.id ? secondPhoto : firstPhoto;
    const pin = initialPhotoId === firstPhoto.id ? firstPin : secondPin;
    const image = page.getByTestId("img-lightbox-full");
    const group = page.getByTestId("lightbox-image-group");
    const viewport = page.getByTestId("lightbox-image-viewport");
    const scale = async () => Number(await group.getAttribute("data-zoom-scale"));
    const expectPinAligned = async () => {
      await expect.poll(async () => {
        const box = (await image.boundingBox())!;
        const marker = (await page.getByTestId(`lightbox-pin-${pin.id}`).boundingBox())!;
        return Math.max(
          Math.abs(marker.x + marker.width / 2 - (box.x + box.width * 0.35)),
          Math.abs(marker.y + marker.height / 2 - (box.y + box.height * 0.64)),
        );
      }).toBeLessThan(2);
    };
    const expectBounded = async () => {
      const value = await scale();
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(8);
    };

    for (let i = 0; i < 5; i++) await page.getByTestId("button-lightbox-zoom-in").click();
    const start = (await image.boundingBox())!;
    const center = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 40, center.y + 30);
    await page.mouse.up();
    await expect.poll(async () => (await image.boundingBox())!.x - start.x).toBeCloseTo(40, 5);
    await expect.poll(async () => (await image.boundingBox())!.y - start.y).toBeCloseTo(30, 5);
    await expectBounded();
    await expectPinAligned();

    for (const size of [
      { width: 390, height: 700 },
      { width: 1600, height: 900 },
      { width: 480, height: 640 },
    ]) {
      await page.setViewportSize(size);
      await expectBounded();
      await expectPinAligned();
      await expect(page.getByTestId("button-lightbox-close")).toBeVisible();
    }

    await page.getByTestId("button-lightbox-zoom-reset").click();
    await expectCentered(page);
    await expectPinAligned();
    const expectResetFitsViewport = async () => {
      await expectCentered(page);
      await expect.poll(async () => {
        const box = (await image.boundingBox())!;
        const area = (await viewport.boundingBox())!;
        return Math.max(
          Math.abs(box.x + box.width / 2 - (area.x + area.width / 2)),
          Math.abs(box.y + box.height / 2 - (area.y + area.height / 2)),
        );
      }).toBeLessThan(2);
      const box = (await image.boundingBox())!;
      const area = (await viewport.boundingBox())!;
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      expect(box.x).toBeGreaterThanOrEqual(area.x);
      expect(box.y).toBeGreaterThanOrEqual(area.y);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
      expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
    };
    await expectResetFitsViewport();

    await page.setViewportSize({ width: 1400, height: 900 });
    await expectResetFitsViewport();
    await page.setViewportSize({ width: 390, height: 700 });
    await expectResetFitsViewport();

    await page.getByTestId("button-lightbox-next").click();
    await expect(image).toHaveAttribute("src", nextPhoto.objectStorageKey);
    await expectCentered(page);
    await page.getByTestId("button-lightbox-prev").click();
    await expect(image).toHaveAttribute("src", initialPhoto.objectStorageKey);
    await page.getByTestId("button-lightbox-close").click();
    await expect(page.getByTestId("lightbox-overlay")).toHaveCount(0);
  });

  test("unzoomed touch swipe still navigates", async ({ page, request }) => {
    const { session, firstPhoto, secondPhoto } = await createLightboxFixture(request);
    const initialPhotoId = await openLightbox(page, session.id);
    const nextPhoto = initialPhotoId === firstPhoto.id ? secondPhoto : firstPhoto;

    await page.evaluate(() => {
      const overlay = document.querySelector('[data-testid="lightbox-overlay"]');
      if (!overlay) throw new Error("Lightbox overlay was not rendered");
      const start = new Touch({ identifier: 1, target: overlay, clientX: 320, clientY: 400 });
      const end = new Touch({ identifier: 1, target: overlay, clientX: 100, clientY: 400 });
      overlay.dispatchEvent(new TouchEvent("touchstart", {
        bubbles: true,
        touches: [start],
        changedTouches: [start],
      }));
      overlay.dispatchEvent(new TouchEvent("touchend", {
        bubbles: true,
        touches: [],
        changedTouches: [end],
      }));
    });
    await expect(page.locator('[data-testid="img-lightbox-full"]')).toHaveAttribute(
      "src",
      nextPhoto.objectStorageKey,
    );
  });

  test("wheel zoom still changes scale from 1 when onboarding dialog is open", async ({
    page,
    request,
  }) => {
    const { session } = await createLightboxFixture(request);
    await page.goto(`/session/${session.id}`);
    await expect(page.locator('[data-testid="tab-strip-mode"]')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("help-guide-reset")));
    await expect(page.getByTestId("dialog-help-onboarding")).toBeVisible();

    await page.locator('[data-testid="tab-strip-mode"]').click();
    const thumbnail = page.locator('[data-testid^="img-strip-thumb-"]').first();
    await expect(thumbnail).toBeVisible();
    await thumbnail.click();
    await expect(page.getByTestId("lightbox-overlay")).toBeVisible();
    const image = page.getByTestId("img-lightbox-full");
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(
      (element: HTMLImageElement) => element.complete && element.naturalWidth > 0,
    )).toBe(true);

    const group = page.getByTestId("lightbox-image-group");
    const scale = async () => Number(await group.getAttribute("data-zoom-scale"));
    const box = (await image.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -120);
    await expect.poll(scale).toBeCloseTo(1.2, 8);
  });
});

import sharp from "sharp";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect, createSessionViaApi } from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

async function uploadSizedPhoto(
  request: APIRequestContext,
  sessionId: number,
  width: number,
  height: number,
  filename: string,
  color: { r: number; g: number; b: number },
  location: { aisle?: string; section?: string } = {},
) {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: color },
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
      aisle: location.aisle ?? "A",
      section: location.section ?? "1",
      notes: "",
      isDetailShot: false,
    },
  });
  expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
  return await photoResponse.json() as { id: number; objectStorageKey: string };
}

async function createPin(
  request: APIRequestContext,
  photoId: number,
  opts: { label: string; wireDetails: string; xPercent: number; yPercent: number },
) {
  const response = await request.post(`/api/photos/${photoId}/pins`, {
    data: {
      xPercent: opts.xPercent,
      yPercent: opts.yPercent,
      label: opts.label,
      reelCount: 1,
      wireDetails: opts.wireDetails,
      vendorCode: "VEND",
      footage: 250,
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as { id: number };
}

async function openLocationPreviewByPinLabel(page: Page, pinLabel: string) {
  const locationBtn = page.getByRole("button", { name: new RegExp(`^Pin ${pinLabel} — Aisle A / Sec 1`) });
  await locationBtn.click();
  const dialog = page.getByTestId("dialog-tally-location-preview");
  await expect(dialog).toBeVisible();
  const img = dialog.getByTestId("img-tally-location-preview");
  await expect(img).toBeVisible();
  await expect.poll(() =>
    img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
  ).toBe(true);
  return dialog;
}

async function expectPinAligned(
  img: Locator,
  pinEl: Locator,
  xPercent: number,
  yPercent: number,
) {
  await expect.poll(async () => {
    const [imgBox, pinBox] = await Promise.all([img.boundingBox(), pinEl.boundingBox()]);
    if (!imgBox || !pinBox) return { dx: Infinity, dy: Infinity };
    const expectedX = imgBox.x + (imgBox.width * xPercent) / 100;
    const expectedY = imgBox.y + (imgBox.height * yPercent) / 100;
    const actualX = pinBox.x + pinBox.width / 2;
    const actualY = pinBox.y + pinBox.height / 2;
    return {
      dx: Math.abs(actualX - expectedX),
      dy: Math.abs(actualY - expectedY),
    };
  }).toEqual({
    dx: expect.any(Number),
    dy: expect.any(Number),
  });
  await expect.poll(async () => {
    const [imgBox, pinBox] = await Promise.all([img.boundingBox(), pinEl.boundingBox()]);
    if (!imgBox || !pinBox) return Infinity;
    const expectedX = imgBox.x + (imgBox.width * xPercent) / 100;
    const expectedY = imgBox.y + (imgBox.height * yPercent) / 100;
    const actualX = pinBox.x + pinBox.width / 2;
    const actualY = pinBox.y + pinBox.height / 2;
    return Math.max(Math.abs(actualX - expectedX), Math.abs(actualY - expectedY));
  }).toBeLessThan(3);
}

test.describe("Inventory Comparison location preview zoom & pin highlight @tally-location-preview-zoom", () => {
  test("updates carousel photo, pin details, and zoom on mobile @mobile-location-preview-carousel", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Mobile Tally Carousel ${Date.now()}`);
    const firstPhoto = await uploadSizedPhoto(
      request, session.id, 1000, 700, "mobile-carousel-aisle-2.png",
      { r: 40, g: 110, b: 180 }, { aisle: "2", section: "1" },
    );
    const secondPhoto = await uploadSizedPhoto(
      request, session.id, 1000, 700, "mobile-carousel-aisle-4.png",
      { r: 170, g: 75, b: 45 }, { aisle: "4", section: "3" },
    );
    const firstPin = await createPin(request, firstPhoto.id, {
      label: "21",
      wireDetails: "MOBILE-CAROUSEL",
      xPercent: 25,
      yPercent: 35,
    });
    const secondPin = await createPin(request, secondPhoto.id, {
      label: "22",
      wireDetails: "MOBILE-CAROUSEL",
      xPercent: 70,
      yPercent: 65,
    });

    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await page.getByTestId("button-toggle-mobile").click();
    const mobileList = page.getByTestId("mobile-tally-list");
    await expect(mobileList).toBeVisible();
    const card = mobileList.locator("article").filter({
      has: page.getByText("MOBILE-CAROUSEL", { exact: true }),
    }).first();
    await card.locator('[data-testid^="mobile-toggle-locations-"]').click();
    await card.getByRole("button", { name: /^Pin 21 — Aisle 2 \/ Sec 1/ }).click();

    const dialog = page.getByTestId("dialog-tally-location-preview");
    const position = dialog.getByTestId("text-tally-photo-position");
    const previous = dialog.getByTestId("button-tally-photo-previous");
    const next = dialog.getByTestId("button-tally-photo-next");
    const image = dialog.getByTestId("img-tally-location-preview");
    const transform = dialog.getByTestId("tally-location-photo-transform");

    await expect(dialog).toBeVisible();
    await expect(position).toHaveText("Photo 1 of 2");
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("21");
    await expect(dialog.getByText("2 / 1", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${firstPin.id}`)).toBeVisible();
    await expect.poll(() =>
      image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);
    const firstImageSrc = await image.getAttribute("src");
    expect(firstImageSrc).toContain(firstPhoto.objectStorageKey);

    for (let i = 0; i < 4; i++) {
      await dialog.getByTestId("button-tally-photo-zoom-in").click();
    }
    await expect(transform).toHaveAttribute("data-zoom-scale", "3");

    await next.click();
    await expect(position).toHaveText("Photo 2 of 2");
    await expect(previous).toBeEnabled();
    await expect(next).toBeDisabled();
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("22");
    await expect(dialog.getByText("4 / 3", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${secondPin.id}`)).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${firstPin.id}`)).toHaveCount(0);
    await expect(transform).toHaveAttribute("data-zoom-scale", "1");
    await expect(transform).toHaveAttribute("data-pan-x", "0");
    await expect(transform).toHaveAttribute("data-pan-y", "0");
    await expect(image).not.toHaveAttribute("src", firstImageSrc!);
    const secondImageSrc = await image.getAttribute("src");
    expect(secondImageSrc).toContain(secondPhoto.objectStorageKey);
    await expect.poll(() =>
      image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);

    await dialog.getByTestId("button-tally-photo-zoom-in").click();
    await expect(transform).toHaveAttribute("data-zoom-scale", "1.5");

    await previous.click();
    await expect(position).toHaveText("Photo 1 of 2");
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("21");
    await expect(dialog.getByText("2 / 1", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${firstPin.id}`)).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${secondPin.id}`)).toHaveCount(0);
    await expect(transform).toHaveAttribute("data-zoom-scale", "1");
    await expect(transform).toHaveAttribute("data-pan-x", "0");
    await expect(transform).toHaveAttribute("data-pan-y", "0");
    await expect(image).not.toHaveAttribute("src", secondImageSrc!);
    await expect.poll(() =>
      image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);
    expect(await image.getAttribute("src")).toContain(firstPhoto.objectStorageKey);
  });

  test("navigates only distinct photos in the comparison entry's displayed location order", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `Tally Location Carousel ${Date.now()}`);
    const firstPhoto = await uploadSizedPhoto(
      request, session.id, 1200, 800, "nav-aisle-2-section-1.png",
      { r: 40, g: 110, b: 180 }, { aisle: "2", section: "1" },
    );
    const secondPhoto = await uploadSizedPhoto(
      request, session.id, 1200, 800, "nav-aisle-2-section-4.png",
      { r: 170, g: 75, b: 45 }, { aisle: "2", section: "4" },
    );
    const thirdPhoto = await uploadSizedPhoto(
      request, session.id, 1200, 800, "nav-aisle-10-section-2.png",
      { r: 80, g: 150, b: 75 }, { aisle: "10", section: "2" },
    );
    const unrelatedPhoto = await uploadSizedPhoto(
      request, session.id, 1200, 800, "unrelated-aisle-1-section-1.png",
      { r: 120, g: 80, b: 160 }, { aisle: "1", section: "1" },
    );

    const firstPin = await createPin(request, firstPhoto.id, {
      label: "12",
      wireDetails: "NAV-WIRE",
      xPercent: 25,
      yPercent: 30,
    });
    const duplicatePhotoPin = await createPin(request, firstPhoto.id, {
      label: "14",
      wireDetails: "NAV-WIRE",
      xPercent: 80,
      yPercent: 75,
    });
    const secondPin = await createPin(request, secondPhoto.id, {
      label: "11",
      wireDetails: "NAV-WIRE",
      xPercent: 45,
      yPercent: 55,
    });
    const thirdPin = await createPin(request, thirdPhoto.id, {
      label: "13",
      wireDetails: "NAV-WIRE",
      xPercent: 65,
      yPercent: 70,
    });
    await createPin(request, unrelatedPhoto.id, {
      label: "99",
      wireDetails: "OTHER-WIRE",
      xPercent: 50,
      yPercent: 50,
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    const targetDesktopRow = page.locator('[data-testid^="row-tally-"]').filter({ hasText: "NAV-WIRE" });
    await targetDesktopRow.getByTestId("button-toggle-locations").click();
    await page.getByRole("button", { name: /^Pin 12 — Aisle 2 \/ Sec 1/ }).click();

    const dialog = page.getByTestId("dialog-tally-location-preview");
    const position = dialog.getByTestId("text-tally-photo-position");
    const previous = dialog.getByTestId("button-tally-photo-previous");
    const next = dialog.getByTestId("button-tally-photo-next");
    const image = dialog.getByTestId("img-tally-location-preview");
    const transform = dialog.getByTestId("tally-location-photo-transform");
    const aisleSection = dialog.getByText("2 / 1", { exact: true });

    await expect(dialog).toBeVisible();
    await expect(position).toHaveText("Photo 1 of 3");
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("12");
    await expect(aisleSection).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${firstPin.id}`)).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${duplicatePhotoPin.id}`)).toHaveCount(0);
    const firstImageSrc = await image.getAttribute("src");
    expect(firstImageSrc).toContain(firstPhoto.objectStorageKey);

    // Establish both zoom and pan before changing photos.
    const zoomIn = dialog.getByTestId("button-tally-photo-zoom-in");
    for (let i = 0; i < 4; i++) await zoomIn.click();
    await expect(transform).toHaveAttribute("data-zoom-scale", "3");
    const viewport = dialog.getByTestId("tally-location-photo-viewport");
    const viewportBox = (await viewport.boundingBox())!;
    await page.mouse.move(viewportBox.x + viewportBox.width / 2, viewportBox.y + viewportBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(viewportBox.x + viewportBox.width / 2 + 70, viewportBox.y + viewportBox.height / 2 + 55);
    await page.mouse.up();
    await expect.poll(async () => Number(await transform.getAttribute("data-pan-x"))).not.toBe(0);

    await next.click();
    await expect(position).toHaveText("Photo 2 of 3");
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("11");
    await expect(dialog.getByText("2 / 4", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${secondPin.id}`)).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${firstPin.id}`)).toHaveCount(0);
    await expect(transform).toHaveAttribute("data-zoom-scale", "1");
    await expect(transform).toHaveAttribute("data-pan-x", "0");
    await expect(transform).toHaveAttribute("data-pan-y", "0");
    const secondImageSrc = await image.getAttribute("src");
    expect(secondImageSrc).toContain(secondPhoto.objectStorageKey);
    expect(secondImageSrc).not.toBe(firstImageSrc);

    await next.click();
    await expect(position).toHaveText("Photo 3 of 3");
    await expect(next).toBeDisabled();
    await expect(dialog.getByTestId("text-preview-pin")).toHaveText("13");
    await expect(dialog.getByText("10 / 2", { exact: true })).toBeVisible();
    await expect(dialog.getByTestId(`pin-highlight-tally-${thirdPin.id}`)).toBeVisible();
    const thirdImageSrc = await image.getAttribute("src");
    expect(thirdImageSrc).toContain(thirdPhoto.objectStorageKey);
    expect(thirdImageSrc).not.toBe(unrelatedPhoto.objectStorageKey);
    await previous.click();
    await expect(position).toHaveText("Photo 2 of 3");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const unrelatedDesktopRow = page.locator('[data-testid^="row-tally-"]').filter({ hasText: "OTHER-WIRE" });
    await unrelatedDesktopRow.getByTestId("button-toggle-locations").click();
    await page.getByRole("button", { name: /^Pin 99 — Aisle 1 \/ Sec 1/ }).click();
    const singlePhotoDialog = page.getByTestId("dialog-tally-location-preview");
    await expect(singlePhotoDialog).toBeVisible();
    await expect(singlePhotoDialog.getByTestId("button-tally-photo-previous")).toHaveCount(0);
    await expect(singlePhotoDialog.getByTestId("button-tally-photo-next")).toHaveCount(0);

    // The mobile location link opens the same scoped, ordered carousel.
    await page.keyboard.press("Escape");
    await expect(singlePhotoDialog).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await dismissWelcome(page);
    await page.getByTestId("button-toggle-mobile").click();
    const mobileList = page.getByTestId("mobile-tally-list");
    await expect(mobileList).toBeVisible();
    const targetCard = mobileList.locator("article").filter({
      has: page.getByText("NAV-WIRE", { exact: true }),
    }).first();
    await targetCard.locator('[data-testid^="mobile-toggle-locations-"]').click();
    await targetCard.getByRole("button", { name: /^Pin 12 — Aisle 2 \/ Sec 1/ }).click();
    const mobileDialog = page.getByTestId("dialog-tally-location-preview");
    await expect(mobileDialog.getByTestId("text-tally-photo-position")).toHaveText("Photo 1 of 3");
    await expect(mobileDialog.getByTestId("button-tally-photo-previous")).toBeDisabled();
    await mobileDialog.getByTestId("button-tally-photo-next").click();
    await expect(mobileDialog.getByTestId("text-preview-pin")).toHaveText("11");
    await expect(mobileDialog.getByText("2 / 4", { exact: true })).toBeVisible();
    await expect(mobileDialog.getByTestId("button-tally-photo-next")).toBeEnabled();
  });

  test("supports button zoom, cursor-anchored wheel zoom, clamped drag pan, reset, and pin alignment", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Tally Zoom Landscape ${Date.now()}`);
    const photo = await uploadSizedPhoto(request, session.id, 1200, 800, "tally-landscape.png", {
      r: 40,
      g: 110,
      b: 180,
    });
    const pin = await createPin(request, photo.id, {
      label: "17",
      wireDetails: "WIRE-ZOOM-1",
      xPercent: 30,
      yPercent: 70,
    });

    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await page.getByTestId("button-toggle-locations").click();

    const dialog = await openLocationPreviewByPinLabel(page, "17");
    const viewport = dialog.getByTestId("tally-location-photo-viewport");
    const transformEl = dialog.getByTestId("tally-location-photo-transform");
    const img = dialog.getByTestId("img-tally-location-preview");
    const pinEl = dialog.getByTestId(`pin-highlight-tally-${pin.id}`);
    const zoomIn = dialog.getByTestId("button-tally-photo-zoom-in");
    const zoomOut = dialog.getByTestId("button-tally-photo-zoom-out");
    const zoomReset = dialog.getByTestId("button-tally-photo-zoom-reset");
    const zoomLabel = dialog.getByTestId("text-tally-photo-zoom");

    await expect(viewport).toHaveAttribute("data-pull-to-refresh-ignore", "true");
    await expect(pinEl).toBeVisible();
    await expect(zoomLabel).toHaveText("100%");
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "1");
    await expect(zoomOut).toBeDisabled();
    await expect(zoomReset).toBeDisabled();
    await expect(zoomIn).toBeEnabled();

    await expectPinAligned(img, pinEl, 30, 70);

    // Cursor-anchored wheel zoom at an off-center point on the image
    const initialImgBox = (await img.boundingBox())!;
    const cursorX = initialImgBox.x + initialImgBox.width * 0.28;
    const cursorY = initialImgBox.y + initialImgBox.height * 0.32;

    const imagePointUnderCursor = async () => {
      const box = (await img.boundingBox())!;
      return {
        u: (cursorX - box.x) / box.width,
        v: (cursorY - box.y) / box.height,
      };
    };

    const beforeWheel = await imagePointUnderCursor();
    await page.mouse.move(cursorX, cursorY);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => Number(await transformEl.getAttribute("data-zoom-scale"))).toBeGreaterThan(1);
    const afterWheelIn = await imagePointUnderCursor();
    expect(Math.abs(afterWheelIn.u - beforeWheel.u)).toBeLessThan(0.02);
    expect(Math.abs(afterWheelIn.v - beforeWheel.v)).toBeLessThan(0.02);

    // Wheel zoom out returns to 1x
    await page.mouse.wheel(0, 120);
    await expect.poll(async () => Number(await transformEl.getAttribute("data-zoom-scale"))).toBeCloseTo(1, 5);

    // Button zoom in to max bound (8x) and check disabled state
    for (let i = 0; i < 16; i++) {
      if (await zoomIn.isDisabled()) break;
      await zoomIn.click();
    }
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "8");
    await expect(zoomLabel).toHaveText("800%");
    await expect(zoomIn).toBeDisabled();
    await expect(zoomOut).toBeEnabled();
    await expect(zoomReset).toBeEnabled();

    // Button zoom out reduces scale
    await zoomOut.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "7.5");
    await expect(zoomLabel).toHaveText("750%");

    // Reset back to 1x, then zoom in to 3x for clamped drag-pan test
    await zoomReset.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "1");
    await expect(transformEl).toHaveAttribute("data-pan-x", "0");
    await expect(transformEl).toHaveAttribute("data-pan-y", "0");

    for (let i = 0; i < 4; i++) await zoomIn.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "3");

    const vpBox = (await viewport.boundingBox())!;
    const dragStartX = vpBox.x + vpBox.width / 2;
    const dragStartY = vpBox.y + vpBox.height / 2;
    await page.mouse.move(dragStartX, dragStartY);
    await page.mouse.down();
    await page.mouse.move(dragStartX + 900, dragStartY + 900, { steps: 5 });
    await page.mouse.up();

    const pannedX = Number(await transformEl.getAttribute("data-pan-x"));
    const pannedY = Number(await transformEl.getAttribute("data-pan-y"));
    expect(pannedX).toBeGreaterThan(0);
    expect(pannedY).toBeGreaterThan(0);

    const pannedImgBox = (await img.boundingBox())!;
    expect(pannedImgBox.x).toBeLessThanOrEqual(vpBox.x + 2);
    expect(pannedImgBox.y).toBeLessThanOrEqual(vpBox.y + 2);
    expect(pannedImgBox.x + pannedImgBox.width).toBeGreaterThanOrEqual(vpBox.x + vpBox.width - 2);
    expect(pannedImgBox.y + pannedImgBox.height).toBeGreaterThanOrEqual(vpBox.y + vpBox.height - 2);

    // Pin remains aligned while zoomed and panned
    await expectPinAligned(img, pinEl, 30, 70);

    // Reset restores 1x and (0, 0)
    await zoomReset.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "1");
    await expect(transformEl).toHaveAttribute("data-pan-x", "0");
    await expect(transformEl).toHaveAttribute("data-pan-y", "0");
    await expect(zoomOut).toBeDisabled();
    await expect(zoomReset).toBeDisabled();
  });

  test("supports touch pinch/pan on portrait photos and resets zoom/pan when reopening or switching pins", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Tally Zoom Portrait ${Date.now()}`);
    const portraitPhoto = await uploadSizedPhoto(request, session.id, 700, 1400, "tally-portrait.png", {
      r: 170,
      g: 75,
      b: 45,
    });
    const pin1 = await createPin(request, portraitPhoto.id, {
      label: "1",
      wireDetails: "PORTRAIT-WIRE",
      xPercent: 25,
      yPercent: 20,
    });
    const pin2 = await createPin(request, portraitPhoto.id, {
      label: "2",
      wireDetails: "PORTRAIT-WIRE",
      xPercent: 75,
      yPercent: 80,
    });

    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await page.getByTestId("button-toggle-locations").click();

    const dialog1 = await openLocationPreviewByPinLabel(page, "1");
    const viewport1 = dialog1.getByTestId("tally-location-photo-viewport");
    const transform1 = dialog1.getByTestId("tally-location-photo-transform");
    const img1 = dialog1.getByTestId("img-tally-location-preview");
    const pinEl1 = dialog1.getByTestId(`pin-highlight-tally-${pin1.id}`);

    await expect(pinEl1).toBeVisible();
    const vpBox = (await viewport1.boundingBox())!;
    const imgBox = (await img1.boundingBox())!;
    expect(imgBox.height).toBeGreaterThan(imgBox.width);
    expect(imgBox.width).toBeLessThan(vpBox.width);
    await expectPinAligned(img1, pinEl1, 25, 20);

    // Two-finger pinch-out
    await viewport1.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const makeTouch = (id: number, x: number, y: number) =>
        new Touch({ identifier: id, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
      const t1Start = makeTouch(1, cx - 20, cy);
      const t2Start = makeTouch(2, cx + 20, cy);
      el.dispatchEvent(new TouchEvent("touchstart", {
        bubbles: true,
        cancelable: true,
        touches: [t1Start, t2Start],
        targetTouches: [t1Start, t2Start],
        changedTouches: [t1Start, t2Start],
      }));
      const t1Move = makeTouch(1, cx - 60, cy);
      const t2Move = makeTouch(2, cx + 60, cy);
      el.dispatchEvent(new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [t1Move, t2Move],
        targetTouches: [t1Move, t2Move],
        changedTouches: [t1Move, t2Move],
      }));
      el.dispatchEvent(new TouchEvent("touchend", {
        bubbles: true,
        cancelable: true,
        touches: [],
        targetTouches: [],
        changedTouches: [t1Move, t2Move],
      }));
    });
    await expect.poll(async () => Number(await transform1.getAttribute("data-zoom-scale"))).toBeCloseTo(3, 1);

    // Single-touch pan
    await viewport1.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const makeTouch = (x: number, y: number) =>
        new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
      const tStart = makeTouch(cx, cy);
      el.dispatchEvent(new TouchEvent("touchstart", {
        bubbles: true,
        cancelable: true,
        touches: [tStart],
        targetTouches: [tStart],
        changedTouches: [tStart],
      }));
      const tMove = makeTouch(cx + 80, cy + 80);
      el.dispatchEvent(new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [tMove],
        targetTouches: [tMove],
        changedTouches: [tMove],
      }));
      el.dispatchEvent(new TouchEvent("touchend", {
        bubbles: true,
        cancelable: true,
        touches: [],
        targetTouches: [],
        changedTouches: [tMove],
      }));
    });

    await expect.poll(async () => Number(await transform1.getAttribute("data-pan-y"))).toBeGreaterThan(0);
    await expectPinAligned(img1, pinEl1, 25, 20);

    // Close and reopen same pin: resets to 1x / (0, 0) and shows highlight on cached image
    await page.keyboard.press("Escape");
    await expect(dialog1).not.toBeVisible();

    const reopened = await openLocationPreviewByPinLabel(page, "1");
    await expect(reopened.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-zoom-scale", "1");
    await expect(reopened.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-pan-x", "0");
    await expect(reopened.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-pan-y", "0");
    await expect(reopened.getByTestId(`pin-highlight-tally-${pin1.id}`)).toBeVisible();

    // Zoom in, close, and open a different pin on the same cached photo
    await reopened.getByTestId("button-tally-photo-zoom-in").click();
    await expect(reopened.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-zoom-scale", "1.5");
    await page.keyboard.press("Escape");
    await expect(reopened).not.toBeVisible();

    const dialog2 = await openLocationPreviewByPinLabel(page, "2");
    await expect(dialog2.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-zoom-scale", "1");
    await expect(dialog2.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-pan-x", "0");
    await expect(dialog2.getByTestId("tally-location-photo-transform")).toHaveAttribute("data-pan-y", "0");
    const pinEl2 = dialog2.getByTestId(`pin-highlight-tally-${pin2.id}`);
    await expect(pinEl2).toBeVisible();
    await expectPinAligned(dialog2.getByTestId("img-tally-location-preview"), pinEl2, 75, 80);
  });

  test("auto-hides pin highlight 5 seconds after load and restarts cleanly on reopen or pin switch", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Tally Highlight Auto-Hide ${Date.now()}`);
    const photo = await uploadSizedPhoto(request, session.id, 1000, 750, "tally-autohide.png", {
      r: 65,
      g: 120,
      b: 165,
    });
    const pin1 = await createPin(request, photo.id, {
      label: "1",
      wireDetails: "AUTOHIDE-WIRE",
      xPercent: 35,
      yPercent: 45,
    });
    const pin2 = await createPin(request, photo.id, {
      label: "2",
      wireDetails: "AUTOHIDE-WIRE",
      xPercent: 70,
      yPercent: 60,
    });

    await page.clock.install();
    await page.goto(`/session/${session.id}?tab=results`);
    await dismissWelcome(page);
    await page.getByTestId("button-toggle-locations").click();

    const photoPath =
      photo.objectStorageKey.startsWith("/uploads/") || photo.objectStorageKey.startsWith("/objects/")
        ? photo.objectStorageKey
        : `/uploads/${photo.objectStorageKey}`;

    let releasePhotoLoad!: () => void;
    const photoLoadGate = new Promise<void>((resolve) => {
      releasePhotoLoad = resolve;
    });
    let photoRequested!: () => void;
    const photoRequestedPromise = new Promise<void>((resolve) => {
      photoRequested = resolve;
    });

    await page.route(`**${photoPath}`, async (route) => {
      photoRequested();
      await photoLoadGate;
      await route.continue();
    }, { times: 1 });

    await page.getByRole("button", { name: /^Pin 1 — Aisle A \/ Sec 1/ }).click();
    const dialog1 = page.getByTestId("dialog-tally-location-preview");
    await expect(dialog1).toBeVisible();
    await photoRequestedPromise;

    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

    const pinEl1 = dialog1.getByTestId(`pin-highlight-tally-${pin1.id}`);
    const img1 = dialog1.getByTestId("img-tally-location-preview");
    await expect(pinEl1).toHaveCount(0);

    // Waiting while photo is still loading does not consume the 5-second window
    await page.clock.runFor(3_000);
    await expect(pinEl1).toHaveCount(0);

    // Release photo load; highlight appears and stays for full 5 seconds
    releasePhotoLoad();
    await expect.poll(() =>
      img1.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);
    await expect(pinEl1).toBeVisible();

    await page.clock.runFor(4_900);
    await expect(pinEl1).toBeVisible();

    await page.clock.runFor(150);
    await expect(pinEl1).toHaveCount(0);
    await expect(img1).toBeVisible();

    // Close and reopen same pin after auto-hide: highlight appears again
    await page.keyboard.press("Escape");
    await expect(dialog1).not.toBeVisible();

    await page.getByRole("button", { name: /^Pin 1 — Aisle A \/ Sec 1/ }).click();
    const reopened1 = page.getByTestId("dialog-tally-location-preview");
    await expect(reopened1).toBeVisible();
    const reopenedPin1 = reopened1.getByTestId(`pin-highlight-tally-${pin1.id}`);
    await expect(reopenedPin1).toBeVisible();

    // Close 3s into window and switch to pin 2: pin 2 gets a full fresh 5s window
    await page.clock.runFor(3_000);
    await expect(reopenedPin1).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened1).not.toBeVisible();

    await page.getByRole("button", { name: /^Pin 2 — Aisle A \/ Sec 1/ }).click();
    const dialog2 = page.getByTestId("dialog-tally-location-preview");
    await expect(dialog2).toBeVisible();
    const pinEl2 = dialog2.getByTestId(`pin-highlight-tally-${pin2.id}`);
    await expect(pinEl2).toBeVisible();

    await page.clock.runFor(2_500);
    await expect(pinEl2).toBeVisible();
    await page.clock.runFor(2_400);
    await expect(pinEl2).toBeVisible();
    await page.clock.runFor(150);
    await expect(pinEl2).toHaveCount(0);
    await expect(dialog2.getByTestId("img-tally-location-preview")).toBeVisible();
  });
});

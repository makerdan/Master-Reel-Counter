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
) {
  await page.goto(`/session/${sessionId}`);
  const welcomeDialog = page.getByTestId("dialog-help-onboarding");
  if (await welcomeDialog.isVisible().catch(() => false)) {
    await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
  }
  const mobileModeToggle = page.locator('[data-testid="button-toggle-mobile"]');
  if (await mobileModeToggle.isVisible().catch(() => false) &&
      (await mobileModeToggle.textContent())?.trim() === "Reel IDs") {
    await mobileModeToggle.click();
  }
  await page.locator('[data-testid="tab-strip-mode"]').click();
  const thumbnail = page.locator('[data-testid^="img-strip-thumb-"]').first();
  await expect(thumbnail).toBeVisible();
  const photoId = Number((await thumbnail.getAttribute("data-testid"))?.replace("img-strip-thumb-", ""));
  if (!Number.isInteger(photoId)) throw new Error("First reel photo has an invalid test id");
  await thumbnail.click();
  await expect(page.locator('[data-testid="lightbox-overlay"]')).toBeVisible();
  await expect(page.locator('[data-testid="img-lightbox-full"]')).toBeVisible();
  return photoId;
}

test.describe("Photos Reel lightbox zoom @photos-reel-lightbox", () => {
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
    expect(await zoom()).toBeGreaterThan(1);

    await image.hover();
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -120);
    expect(await zoom()).toBe(8);
    await expect(zoomIn).toBeDisabled();
    await image.hover();
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 120);
    expect(await zoom()).toBe(1);
    await expect(zoomOut).toBeDisabled();

    for (let i = 0; i < 10; i++) await zoomIn.click();
    expect(await zoom()).toBeGreaterThan(1);
    await reset.click();
    expect(await zoom()).toBe(1);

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
    expect(await zoom()).toBe(1);

    await page.keyboard.press("ArrowLeft");
    await expect(image).toHaveAttribute("src", initialPhoto.objectStorageKey);
    expect(await zoom()).toBe(1);
    await page.locator('[data-testid="button-lightbox-close"]').click();
    await expect(page.locator('[data-testid="lightbox-overlay"]')).toHaveCount(0);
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
});

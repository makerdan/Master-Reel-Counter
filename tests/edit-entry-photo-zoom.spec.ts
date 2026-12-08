import sharp from "sharp";
import { randomUUID } from "node:crypto";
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
      aisle: "A",
      section: "1",
      notes: "",
      isDetailShot: false,
    },
  });
  expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
  return await photoResponse.json() as { id: number; objectStorageKey: string };
}

async function createPinnedEntry(
  request: APIRequestContext,
  sessionId: number,
  photoId: number,
  opts: { label: string; reelTag: string; xPercent: number; yPercent: number },
) {
  const response = await request.post(`/api/sessions/${sessionId}/entries`, {
    headers: { "Idempotency-Key": randomUUID() },
    data: {
      aisle: "A",
      section: "1",
      reelTag: opts.reelTag,
      footage: 250,
      reelCount: 1,
      photoId,
      pinCommit: {
        photoId,
        draftClientId: `zoom-pin-${photoId}-${opts.label}`,
        xPercent: opts.xPercent,
        yPercent: opts.yPercent,
        label: opts.label,
        reelCount: 1,
        wireDetails: opts.reelTag,
        footage: 250,
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as { id: number };
}

async function openEntryEditDialog(
  page: Page,
  sessionId: number,
  entryId: number,
  entryCountLabel: string,
) {
  await page.goto(`/session/${sessionId}`);
  await dismissWelcome(page);
  const sectionBtn = page.getByRole("button", {
    name: `Aisle A - Section 1, ${entryCountLabel}, collapsed`,
    exact: true,
  });
  if (await sectionBtn.isVisible().catch(() => false)) {
    await sectionBtn.click();
  }
  await page.getByTestId(`button-edit-entry-${entryId}`).click();
  const dialog = page.getByRole("dialog", { name: `Edit Entry #${entryId}`, exact: true });
  await expect(dialog).toBeVisible();
  const img = dialog.getByTestId("img-edit-entry-photo");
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
  const imgBox = await img.boundingBox();
  const pinBox = await pinEl.boundingBox();
  expect(imgBox).not.toBeNull();
  expect(pinBox).not.toBeNull();
  const expectedX = imgBox!.x + (imgBox!.width * xPercent) / 100;
  const expectedY = imgBox!.y + (imgBox!.height * yPercent) / 100;
  const actualX = pinBox!.x + pinBox!.width / 2;
  const actualY = pinBox!.y + pinBox!.height / 2;
  expect(Math.abs(actualX - expectedX)).toBeLessThan(3);
  expect(Math.abs(actualY - expectedY)).toBeLessThan(3);
}

test.describe("Edit Entry photo zoom & pan @edit-entry-photo-zoom", () => {
  test("supports button zoom, cursor-anchored wheel zoom, clamped drag pan, reset, pin alignment, and form editing", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Edit Zoom Landscape ${Date.now()}`);
    const photo = await uploadSizedPhoto(request, session.id, 1200, 800, "landscape.png", {
      r: 40,
      g: 110,
      b: 180,
    });
    const entry = await createPinnedEntry(request, session.id, photo.id, {
      label: "1",
      reelTag: "ZOOM-LANDSCAPE",
      xPercent: 30,
      yPercent: 70,
    });

    const dialog = await openEntryEditDialog(page, session.id, entry.id, "1 entry");
    const viewport = dialog.getByTestId("edit-entry-photo-viewport");
    const transformEl = dialog.getByTestId("edit-entry-photo-transform");
    const img = dialog.getByTestId("img-edit-entry-photo");
    const pinEl = dialog.getByTestId(`pin-highlight-edit-${entry.id}`);
    const zoomIn = dialog.getByTestId("button-edit-photo-zoom-in");
    const zoomOut = dialog.getByTestId("button-edit-photo-zoom-out");
    const zoomReset = dialog.getByTestId("button-edit-photo-zoom-reset");
    const zoomLabel = dialog.getByTestId("text-edit-photo-zoom");

    await expect(pinEl).toBeVisible();
    await expect(zoomLabel).toHaveText("100%");
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "1");
    await expect(zoomOut).toBeDisabled();
    await expect(zoomReset).toBeDisabled();
    await expect(zoomIn).toBeEnabled();

    // Pin aligned at 1x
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

    // Reset back to 1x, then zoom in to 3x for drag-pan clamping test
    await zoomReset.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "1");
    await expect(transformEl).toHaveAttribute("data-pan-x", "0");
    await expect(transformEl).toHaveAttribute("data-pan-y", "0");

    for (let i = 0; i < 4; i++) await zoomIn.click();
    await expect(transformEl).toHaveAttribute("data-zoom-scale", "3");

    // Drag far past right/bottom bounds and verify clamping keeps image covering viewport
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
    // Image must not be dragged off-screen: left/top edges stay <= viewport left/top (within 2px border/rounding)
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

    // Form below the photo remains scrollable and usable
    const notesInput = dialog.getByTestId("input-notes");
    await notesInput.scrollIntoViewIfNeeded();
    await notesInput.fill("Verified zoom and pan");
    await dialog.getByTestId("button-save-entry").click();
    await expect(dialog).not.toBeVisible();

    const entries = await (await request.get(`/api/sessions/${session.id}/entries`)).json();
    expect(entries.find((e: { id: number }) => e.id === entry.id)?.notes).toBe("Verified zoom and pan");
  });

  test("keeps pin aligned on portrait photo across zoom/pan and resets state on reopen and entry switch", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Edit Zoom Portrait ${Date.now()}`);
    const portraitPhoto = await uploadSizedPhoto(request, session.id, 700, 1400, "portrait.png", {
      r: 170,
      g: 75,
      b: 45,
    });
    const entry1 = await createPinnedEntry(request, session.id, portraitPhoto.id, {
      label: "1",
      reelTag: "PORTRAIT-1",
      xPercent: 25,
      yPercent: 20,
    });
    const entry2 = await createPinnedEntry(request, session.id, portraitPhoto.id, {
      label: "2",
      reelTag: "PORTRAIT-2",
      xPercent: 75,
      yPercent: 80,
    });

    const dialog1 = await openEntryEditDialog(page, session.id, entry1.id, "2 entries");
    const viewport1 = dialog1.getByTestId("edit-entry-photo-viewport");
    const transform1 = dialog1.getByTestId("edit-entry-photo-transform");
    const img1 = dialog1.getByTestId("img-edit-entry-photo");
    const pin1 = dialog1.getByTestId(`pin-highlight-edit-${entry1.id}`);

    await expect(pin1).toBeVisible();
    // Portrait photo renders narrower than viewport; pin must align to rendered image box, not letterboxed viewport
    const vpBox = (await viewport1.boundingBox())!;
    const imgBox = (await img1.boundingBox())!;
    expect(imgBox.height).toBeGreaterThan(imgBox.width);
    expect(imgBox.width).toBeLessThan(vpBox.width);
    await expectPinAligned(img1, pin1, 25, 20);

    // Dispatch synthetic two-finger pinch-out to verify pinch-to-zoom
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

    // Zoom to 4x via buttons and pan with single-touch drag on portrait photo
    const zoomIn1 = dialog1.getByTestId("button-edit-photo-zoom-in");
    await zoomIn1.click();
    await zoomIn1.click();
    await expect(transform1).toHaveAttribute("data-zoom-scale", "4");

    // Dispatch synthetic single-touch drag to verify touch panning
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
    await expectPinAligned(img1, pin1, 25, 20);

    // Close and reopen the same entry: zoom & pan must reset to 1x / (0, 0) and cached image must show pin
    await page.keyboard.press("Escape");
    await expect(dialog1).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry1.id}`).click();
    const reopened = page.getByRole("dialog", { name: `Edit Entry #${entry1.id}`, exact: true });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-zoom-scale", "1");
    await expect(reopened.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-pan-x", "0");
    await expect(reopened.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-pan-y", "0");
    await expect(reopened.getByTestId(`pin-highlight-edit-${entry1.id}`)).toBeVisible();

    // Zoom in again, then close and open a DIFFERENT entry on the same cached photo
    await reopened.getByTestId("button-edit-photo-zoom-in").click();
    await expect(reopened.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-zoom-scale", "1.5");
    await page.keyboard.press("Escape");
    await expect(reopened).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry2.id}`).click();
    const dialog2 = page.getByRole("dialog", { name: `Edit Entry #${entry2.id}`, exact: true });
    await expect(dialog2).toBeVisible();
    await expect(dialog2.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-zoom-scale", "1");
    await expect(dialog2.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-pan-x", "0");
    await expect(dialog2.getByTestId("edit-entry-photo-transform")).toHaveAttribute("data-pan-y", "0");
    const pin2 = dialog2.getByTestId(`pin-highlight-edit-${entry2.id}`);
    await expect(pin2).toBeVisible();
    await expectPinAligned(dialog2.getByTestId("img-edit-entry-photo"), pin2, 75, 80);
  });

  test("auto-hides reel highlight 5 seconds after photo load and resets cleanly on reopen and entry switch", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Edit Highlight Auto-Hide ${Date.now()}`);
    const photo = await uploadSizedPhoto(request, session.id, 1000, 750, "highlight-autohide.png", {
      r: 65,
      g: 120,
      b: 165,
    });
    const entry1 = await createPinnedEntry(request, session.id, photo.id, {
      label: "1",
      reelTag: "AUTOHIDE-1",
      xPercent: 35,
      yPercent: 45,
    });
    const entry2 = await createPinnedEntry(request, session.id, photo.id, {
      label: "2",
      reelTag: "AUTOHIDE-2",
      xPercent: 70,
      yPercent: 60,
    });

    await page.clock.install();
    await page.goto(`/session/${session.id}`);
    await dismissWelcome(page);
    const sectionBtn = page.getByRole("button", {
      name: "Aisle A - Section 1, 2 entries, collapsed",
      exact: true,
    });
    if (await sectionBtn.isVisible().catch(() => false)) {
      await sectionBtn.click();
    }

    const photoPath = photo.objectStorageKey.startsWith("/uploads/")
      ? photo.objectStorageKey
      : `/uploads/${photo.objectStorageKey}`;

    // Hold the initial photo response so we can verify the highlight waits for photo load.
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

    await page.getByTestId(`button-edit-entry-${entry1.id}`).click();
    const dialog1 = page.getByRole("dialog", { name: `Edit Entry #${entry1.id}`, exact: true });
    await expect(dialog1).toBeVisible();
    await photoRequestedPromise;

    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

    const pin1 = dialog1.getByTestId(`pin-highlight-edit-${entry1.id}`);
    const img1 = dialog1.getByTestId("img-edit-entry-photo");
    await expect(pin1).toHaveCount(0);

    // Waiting while the photo is still loading must not start or consume the 5-second window.
    await page.clock.runFor(3_000);
    await expect(pin1).toHaveCount(0);

    // Release the photo load and wait for the image and highlight to appear.
    releasePhotoLoad();
    await expect.poll(() =>
      img1.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
    ).toBe(true);
    await expect(pin1).toBeVisible();

    // Highlight stays visible for the full 5 seconds after load, then disappears automatically.
    await page.clock.runFor(4_900);
    await expect(pin1).toBeVisible();

    await page.clock.runFor(150);
    await expect(pin1).toHaveCount(0);
    await expect(img1).toBeVisible();

    // Close and reopen the same entry after auto-hide: highlight appears again.
    await page.keyboard.press("Escape");
    await expect(dialog1).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry1.id}`).click();
    const reopened1 = page.getByRole("dialog", { name: `Edit Entry #${entry1.id}`, exact: true });
    await expect(reopened1).toBeVisible();
    const reopenedPin1 = reopened1.getByTestId(`pin-highlight-edit-${entry1.id}`);
    await expect(reopenedPin1).toBeVisible();

    // Close mid-window (3s in) and immediately reopen the same entry:
    // the previous timer must be cancelled so it does not hide the new highlight early.
    await page.clock.runFor(3_000);
    await expect(reopenedPin1).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened1).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry1.id}`).click();
    const reopened1Again = page.getByRole("dialog", { name: `Edit Entry #${entry1.id}`, exact: true });
    await expect(reopened1Again).toBeVisible();
    const reopenedPin1Again = reopened1Again.getByTestId(`pin-highlight-edit-${entry1.id}`);
    await expect(reopenedPin1Again).toBeVisible();

    // 2.5s later (5.5s since previous open): still visible.
    await page.clock.runFor(2_500);
    await expect(reopenedPin1Again).toBeVisible();

    // 4.9s total on this open: still visible; 5.05s total: hidden.
    await page.clock.runFor(2_400);
    await expect(reopenedPin1Again).toBeVisible();
    await page.clock.runFor(150);
    await expect(reopenedPin1Again).toHaveCount(0);

    // Reopen entry 1, close mid-window (3s in), and open entry 2:
    // entry 2 must get a fresh 5-second highlight window with no stale timer interference.
    await page.keyboard.press("Escape");
    await expect(reopened1Again).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry1.id}`).click();
    const beforeSwitch = page.getByRole("dialog", { name: `Edit Entry #${entry1.id}`, exact: true });
    await expect(beforeSwitch.getByTestId(`pin-highlight-edit-${entry1.id}`)).toBeVisible();
    await page.clock.runFor(3_000);
    await expect(beforeSwitch.getByTestId(`pin-highlight-edit-${entry1.id}`)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(beforeSwitch).not.toBeVisible();

    await page.getByTestId(`button-edit-entry-${entry2.id}`).click();
    const dialog2 = page.getByRole("dialog", { name: `Edit Entry #${entry2.id}`, exact: true });
    await expect(dialog2).toBeVisible();
    const pin2 = dialog2.getByTestId(`pin-highlight-edit-${entry2.id}`);
    await expect(pin2).toBeVisible();

    await page.clock.runFor(2_500);
    await expect(pin2).toBeVisible();
    await page.clock.runFor(2_400);
    await expect(pin2).toBeVisible();
    await page.clock.runFor(150);
    await expect(pin2).toHaveCount(0);
    await expect(dialog2.getByTestId("img-edit-entry-photo")).toBeVisible();
  });
});

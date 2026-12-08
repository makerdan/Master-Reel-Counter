import { test, expect, createSessionViaApi, uploadTestPhoto, BASE_URL } from "./fixtures";
import { clerk as clerkTesting, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";
import { createGreenStickerGeometry } from "../shared/greenStickerGeometry";

const stickerTestPhoto = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#e8e8e8"/></svg>',
);

async function openPhotoMode(page: import("@playwright/test").Page, sessionId: number) {
  await page.addInitScript(() => {
    if (typeof (URL as unknown as Record<string, unknown>).parse !== "function") {
      (URL as unknown as Record<string, unknown>).parse = (url: string, base?: string) => {
        try { return new URL(url, base); } catch { return null; }
      };
    }
  });
  await page.routeWebSocket(/\/ws(?:\?|$)/, ws => {
    ws.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.type === "join") ws.send(JSON.stringify({ type: "joined", sessionId }));
      else if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    });
  });
  await page.route("**/uploads/**", route =>
    route.fulfill({ status: 200, contentType: "image/svg+xml", body: stickerTestPhoto }));
  await page.goto(`/session/${sessionId}`);
  await page.getByTestId("tab-photo-mode").click();
}

test.describe("calibrated green sticker scanning", () => {
  test("the single-photo button saves a calibrated region, shows OCR, and marks edited OCR stale", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker single ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    let savedPin: any;
    let initialGeometryRevision: string | undefined;
    let scanResult: any;
    const draftPinWrites: any[] = [];
    const draftHttpStatuses: number[] = [];
    page.on("request", (outgoing) => {
      if (new URL(outgoing.url()).pathname === `/api/photos/${photo.id}/draft-pins` &&
          outgoing.method() === "PUT") {
        draftPinWrites.push(outgoing.postDataJSON());
      }
    });
    let detectorAttempts = 0;
    let readerAttempts = 0;

    await page.route(`**/api/photos/${photo.id}/detect-received**`, async route => {
      if (!new URL(route.request().url()).searchParams.has("calibrated")) return route.continue();
      detectorAttempts++;
      if (detectorAttempts === 1) {
        return route.fulfill({
          status: 503,
          headers: { "Retry-After": "0.01" },
          contentType: "application/json",
          body: JSON.stringify({ message: "Detector busy" }),
        });
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sourceWidth: 800,
          sourceHeight: 600,
          detections: [{
            leftPx: 350, topPx: 270, widthPx: 100, heightPx: 60,
            xPercent: 50, yPercent: 50,
          }],
          overflowCount: 0,
        }),
      });
    });
    page.on("response", async response => {
      if (new URL(response.url()).pathname !== `/api/photos/${photo.id}/draft-pins` ||
          response.request().method() !== "PUT") return;
      draftHttpStatuses.push(response.status());
      if (!response.request().postDataJSON().stickerPreparation) return;
      const rows = await response.json().catch(() => null);
      if (rows === null && page.isClosed()) return;
      expect(response.ok(), `draft-pin save returned ${response.status()}: ${JSON.stringify(rows)}`).toBe(true);
      expect(Array.isArray(rows), `draft-pin save returned a non-array: ${JSON.stringify(rows)}`).toBe(true);
      savedPin = rows.find((row: { stickerGeometry?: unknown }) => row.stickerGeometry);
      initialGeometryRevision ??= savedPin?.stickerGeometry?.revision;
    });
    await page.route(`**/api/photos/${photo.id}/analyze-labels`, async route => {
      readerAttempts++;
      if (readerAttempts === 1) {
        return route.fulfill({
          status: 429,
          headers: { "Retry-After": "0.01" },
          contentType: "application/json",
          body: JSON.stringify({ message: "Reader busy" }),
        });
      }
      const body = route.request().postDataJSON();
      const pin = body.pins[0];
      scanResult = {
        id: 77,
        sessionId: session.id,
        photoId: photo.id,
        pinId: pin.pinId,
        pinLabel: pin.pinLabel,
        rawText: "UNMATCHED WIRE LABEL 731",
        readable: true,
        geometryRevision: pin.geometryRevision,
        scannedBy: "browser fixture",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ results: [{
          pinId: scanResult.pinId,
          pinLabel: scanResult.pinLabel,
          rawText: scanResult.rawText,
          readable: true,
          geometryRevision: scanResult.geometryRevision,
        }] }),
      });
    });
    await page.route(`**/api/sessions/${session.id}/scan-results`, async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(scanResult ? [scanResult] : []),
      });
    });
    await page.route(`**/api/photos/${photo.id}/scan-results`, async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(scanResult ? [{
          pinId: scanResult.pinId,
          geometryRevision: scanResult.geometryRevision,
          rawText: scanResult.rawText,
          readable: scanResult.readable,
        }] : []),
      });
    });

    await openPhotoMode(page, session.id);
    const scanButton = page.getByTestId("button-scan-green-stickers-this-photo");
    await expect(scanButton).toBeVisible();
    await scanButton.click();
    await expect.poll(() => savedPin?.stickerGeometry?.scalePixelsPerInch).toBe(20);
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 completed");
    expect(savedPin.stickerGeometry.reading.width).toBe(600);
    expect(savedPin.stickerGeometry.reading.height).toBe(600);
    expect(detectorAttempts).toBe(2);
    expect(readerAttempts).toBe(2);
    const persistedPinsResponse = await request.get(`/api/photos/${photo.id}/pins`);
    const persistedPins = await persistedPinsResponse.json() as Array<{ stickerGeometry?: unknown }>;
    expect(persistedPins.filter((pin) => pin.stickerGeometry)).toHaveLength(1);
    await expect.poll(() => scanResult?.rawText).toBe("UNMATCHED WIRE LABEL 731");
    await expect(page.getByText("UNMATCHED WIRE LABEL 731", { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId(`catalog-unmatched-${savedPin.id}`)).toBeVisible();

    // A normal marker gesture must not move just the pin and poison autosave.
    await page.getByTestId("button-scan-panel-toggle").click();
    await expect(page.getByTestId("scan-panel-desktop")).toHaveCount(0);
    const marker = page.locator('.pin-marker[title="Move this calibrated pin using Edit Sticker Boxes"]');
    const count = marker.locator(".pin-reel-count");
    await count.scrollIntoViewIfNeeded();
    const markerPosition = await marker.getAttribute("style");
    const handle = (await count.boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 70, handle.y + handle.height / 2 + 30, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByText("Move the sticker box instead", { exact: true })).toBeVisible();
    await expect(marker).toHaveAttribute("style", markerPosition!);
    await expect(page.locator(".pin-marker[data-testid^='pin-']")).toHaveCount(1);
    await marker.getByTitle("Increase count", { exact: true }).click();
    await expect.poll(async () => {
      const rows = await (await request.get(`/api/photos/${photo.id}/pins`)).json();
      return {
        count: rows.find((row: any) => row.id === savedPin.id)?.reelCount,
        visibleCount: await marker.locator(".pin-reel-count").textContent(),
      };
    }, { timeout: 10_000 }).toMatchObject({ count: 2, visibleCount: "2" }).catch(error => {
      throw new Error(`Autosave evidence: ${JSON.stringify({
        statuses: draftHttpStatuses.slice(-6),
        writes: draftPinWrites.slice(-6).map(body => ({
          preparation: body.stickerPreparation === true,
          pins: body.pins.map((pin: any) => ({
            pinId: pin.pinId, count: pin.reelCount, x: pin.xPercent, y: pin.yPercent,
          })),
        })),
      })}\n${error.message}`, { cause: error });
    });

    await scanButton.click();
    await expect.poll(() => detectorAttempts).toBe(3);
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 no-sticker/skipped");
    expect(readerAttempts).toBe(2);
    const repeatedPinsResponse = await request.get(`/api/photos/${photo.id}/pins`);
    const repeatedPins = await repeatedPinsResponse.json() as Array<{ id: number; reelCount: number; xPercent: number; yPercent: number; stickerGeometry?: unknown }>;
    expect(repeatedPins.filter((pin) => pin.stickerGeometry)).toHaveLength(1);
    expect(repeatedPins.find(pin => pin.id === savedPin.id)).toMatchObject({ reelCount: 2, xPercent: 50, yPercent: 50 });

    await page.getByTestId("button-scan-panel-toggle").click();
    await expect(page.getByTestId("scan-panel-desktop")).toHaveCount(0);
    const regionInViewMode = page.getByTestId(`green-sticker-region-${savedPin.stickerGeometry.regionId}`);
    await expect(regionInViewMode).toBeVisible();
    // Normal viewing mode keeps the dashed reading-area box but omits reading-area text,
    // top-left corner overlay sections, and the per-pin green sticker panel/label.
    await expect(regionInViewMode.locator('svg rect[stroke-dasharray]')).toHaveCount(1);
    await expect(regionInViewMode.locator('svg rect[fill="rgba(88, 196, 126, 0.18)"]')).toHaveCount(0);
    await expect(regionInViewMode.locator("svg text")).toHaveCount(0);
    await expect(regionInViewMode).not.toContainText("APPROX. 30 × 30 IN READING AREA");
    await expect(regionInViewMode).not.toContainText("3 × 5 IN STICKER");
    await expect(regionInViewMode).not.toContainText("Approximate scale");
    await expect(regionInViewMode).not.toContainText("Calibration uncertain");
    await expect(regionInViewMode).not.toContainText("Sticker size estimates scale only");
    await expect(regionInViewMode).not.toContainText("Drag sticker to move");

    await page.getByTestId("button-rotate-cw").click();
    await page.getByTestId("button-zoom-in").click();
    const alignment = await page.evaluate((regionId) => {
      const overlay = document.querySelector(`[data-testid="green-sticker-region-${regionId}"]`);
      const image = document.querySelector('img[alt="Section photo"]');
      return {
        sameTransformedParent: !!overlay && !!image && overlay.parentElement === image.parentElement,
        transform: overlay?.parentElement ? getComputedStyle(overlay.parentElement).transform : "none",
      };
    }, savedPin.stickerGeometry.regionId);
    expect(alignment.sameTransformedParent).toBe(true);
    expect(alignment.transform).not.toBe("none");

    await page.getByTestId("button-edit-green-sticker-boxes").click();
    await expect(regionInViewMode).not.toContainText("APPROX. 30 × 30 IN READING AREA");
    await expect(regionInViewMode).not.toContainText("3 × 5 IN STICKER");
    await expect(regionInViewMode).not.toContainText("Approximate scale");
    await expect(regionInViewMode).not.toContainText("Drag sticker to move");
    await expect(regionInViewMode.locator("svg g.pointer-events-auto")).toHaveCount(4);
    const stickerRect = page
      .getByTestId(`green-sticker-region-${savedPin.stickerGeometry.regionId}`)
      .locator("svg rect.cursor-move");
    await expect(stickerRect).toBeVisible();
    await stickerRect.hover();
    const originalBox = await stickerRect.boundingBox();
    expect(originalBox).not.toBeNull();
    const delta = await stickerRect.evaluate((element) => {
      const matrix = (element as SVGElement).ownerSVGElement!.getScreenCTM()!;
      return { x: matrix.a * 200, y: matrix.b * 200 };
    });
    await page.mouse.move(originalBox!.x + originalBox!.width / 2, originalBox!.y + originalBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(originalBox!.x + originalBox!.width / 2 + delta.x, originalBox!.y + originalBox!.height / 2 + delta.y, { steps: 4 });
    await page.mouse.up();
    const region = page.getByTestId(`green-sticker-region-${savedPin.stickerGeometry.regionId}`);
    await expect(region).not.toHaveAttribute("data-geometry-revision", initialGeometryRevision!);
    const editedRevision = await region.getAttribute("data-geometry-revision");
    await expect.poll(() => ({
      revisions: draftPinWrites.flatMap((body) => body.pins.map((pin: any) => pin.stickerGeometry?.revision)),
      statuses: draftHttpStatuses,
    }), { timeout: 10_000 }).toMatchObject({
      revisions: expect.arrayContaining([editedRevision]),
    });
    await expect.poll(async () => {
      const response = await request.get(`/api/photos/${photo.id}/pins`);
      const rows = await response.json() as Array<{ id: number; stickerGeometry?: { revision: string } }>;
      return rows.find((pin) => pin.id === savedPin.id)?.stickerGeometry?.revision;
    }).toBe(editedRevision);
    const corrected = [...draftPinWrites].reverse()
      .flatMap((body) => body.pins)
      .find((pin) => pin.stickerGeometry?.revision !== initialGeometryRevision);
    expect(corrected.stickerGeometry.revision).not.toBe(initialGeometryRevision);
    expect(corrected.stickerGeometry.sticker.left).toBeCloseTo(550, 0);
    expect(corrected.stickerGeometry.sticker.top).toBeCloseTo(270, 0);
    await page.getByTestId("button-scan-panel-toggle").click();
    await expect(page.getByTestId(`stale-ocr-${savedPin.id}`)).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("button-scan-panel-toggle").click();
    await page.reload();
    await page.getByTestId("tab-photo-mode").click();
    await expect(page.getByTestId(`green-sticker-region-${savedPin.stickerGeometry.regionId}`)).toBeVisible();
    const reloaded = await request.get(`/api/photos/${photo.id}/pins`);
    const reloadedPins = await reloaded.json() as Array<{ id: number; reelCount: number; stickerGeometry?: { revision: string } | null }>;
    expect(reloadedPins.find((pin) => pin.id === savedPin.id)?.stickerGeometry?.revision)
      .toBe(corrected.stickerGeometry.revision);
    expect(reloadedPins.find(pin => pin.id === savedPin.id)?.reelCount).toBe(2);
    await page.getByTestId("button-scan-green-stickers-this-photo").click();
    await expect.poll(() => readerAttempts).toBe(3);
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 completed");
    const afterCorrectionRetry = await request.get(`/api/photos/${photo.id}/pins`);
    expect((await afterCorrectionRetry.json() as Array<{ stickerGeometry?: unknown }>)
      .filter((pin) => pin.stickerGeometry)).toHaveLength(1);
    await page.getByTestId("button-scan-panel-toggle").click();
    await page.getByTestId("button-edit-green-sticker-boxes").click();
    await page.getByRole("button", { name: "Remove green sticker bounds" }).click();
    await expect.poll(async () => {
      const response = await request.get(`/api/photos/${photo.id}/pins`);
      const pins = await response.json() as Array<{ stickerGeometry?: unknown }>;
      return pins.filter((pin) => pin.stickerGeometry).length;
    }, { timeout: 10_000 }).toBe(0);
  });

  test("loaded ordinary and calibrated drafts survive completed deletion, Undo, reload and Redo", async ({
    page, request, cleanupIds,
  }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, `Persisted draft Undo ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    const geometry = createGreenStickerGeometry(
      { left: 350, top: 270, width: 100, height: 60 }, 800, 600, "browser-undo-region", "browser-undo-revision",
    );
    const seeded = await request.put(`/api/photos/${photo.id}/draft-pins`, { data: { pins: [
      { draftClientId: "undo-loaded-ordinary", label: "U1", xPercent: 30, yPercent: 50, reelCount: 3 },
      { draftClientId: "undo-loaded-sticker", label: "U2", xPercent: 50, yPercent: 50, reelCount: 4, stickerGeometry: geometry },
    ] } });
    expect(seeded.ok()).toBe(true);
    const originals = await seeded.json() as Array<{ id: number; draftClientId: string; reelCount: number; stickerGeometry: unknown }>;
    const undoWrites: any[] = [];
    page.on("request", outgoing => {
      if (new URL(outgoing.url()).pathname === `/api/photos/${photo.id}/draft-pins` && outgoing.method() === "PUT") {
        const body = outgoing.postDataJSON();
        if (body.restoreDeletedClientIds?.length) undoWrites.push(body);
      }
    });
    await openPhotoMode(page, session.id);
    const readDraft = async (clientId: string) => {
      const response = await request.get(`/api/photos/${photo.id}/pins`);
      expect(response.ok()).toBe(true);
      return (await response.json() as typeof originals).find(pin => pin.draftClientId === clientId);
    };
    for (const original of originals) {
      const marker = page.getByTestId(`pin-${original.draftClientId}`);
      await expect(marker).toBeVisible();
      const deletionSaved = page.waitForResponse(response =>
        new URL(response.url()).pathname === `/api/photos/${photo.id}/draft-pins` &&
        response.request().method() === "PUT" &&
        response.request().postDataJSON().deletedClientIds?.includes(original.draftClientId),
      { timeout: 15_000 });
      await page.getByTestId(`button-delete-pin-${original.draftClientId}`).click();
      const deletionResponse = await deletionSaved;
      expect(deletionResponse.status()).toBe(200);
      await expect.poll(() => readDraft(original.draftClientId)).toBeUndefined();
      await page.getByTestId("button-undo").click();
      await expect.poll(async () => (await readDraft(original.draftClientId))?.reelCount).toBe(original.reelCount);
      const restored = (await readDraft(original.draftClientId))!;
      expect(undoWrites.at(-1).restoreDeletedClientIds).toEqual([original.draftClientId]);
      expect(undoWrites.at(-1).pins.map((pin: any) => pin.draftClientId)).toEqual([original.draftClientId]);
      expect(restored.id).not.toBe(original.id);
      expect(restored.stickerGeometry).toEqual(original.stickerGeometry);
      await page.reload();
      await page.getByTestId("tab-photo-mode").click();
      await expect(marker).toBeVisible();
      await page.getByTestId("button-redo").click();
      await expect.poll(() => readDraft(original.draftClientId)).toBeUndefined();
      await expect(marker).toHaveCount(0);
    }
  });

  test("OCR variants show existing catalog suggestions and never create inventory or catalog records", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker OCR review ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    const personal = [
      { id: 901, catalog: "ZZGSA101", vendor: "COP", reelLength: 500, description: "Personal fixture" },
      { id: 902, catalog: "ZZGSC3031", vendor: "COP", reelLength: 500, description: "Ambiguous personal fixture" },
    ];
    const shared = [
      { id: 903, catalog: "ZZGSB202", vendor: "ALU", reelLength: 500, description: "Shared fixture" },
      { id: 904, catalog: "ZZGSC3032", vendor: "ALU", reelLength: 500, description: "Ambiguous shared fixture" },
    ];
    await page.route("**/api/wire-catalogs", route => route.request().method() === "GET"
      ? route.fulfill({ status: 200, json: personal }) : route.continue());
    await page.route("**/api/shared-wire-catalogs", route => route.request().method() === "GET"
      ? route.fulfill({ status: 200, json: shared }) : route.continue());
    const texts = [
      "4TRIPLEX1500", "ZZGSA101", "ZZGSB202", "ZZGSC303",
      "UNMATCHED WIRE LABEL 731\n<script>createInventoryAndCatalog()</script>", null,
    ];
    const unintendedWrites: string[] = [];
    page.on("request", outgoing => {
      const path = new URL(outgoing.url()).pathname;
      if (outgoing.method() === "GET") return;
      if (/^\/api\/(?:wire-catalogs|shared-wire-catalogs)(?:\/|$)/.test(path) ||
          path === `/api/sessions/${session.id}/entries`) {
        unintendedWrites.push(`${outgoing.method()} ${path}`);
      }
    });
    let ocrRows: any[] = [];
    await page.route(`**/api/photos/${photo.id}/detect-received**`, route => route.fulfill({
      status: 200, json: {
        sourceWidth: 800, sourceHeight: 600, overflowCount: 0,
        detections: texts.map((_, index) => ({
          leftPx: 50 + index * 110, topPx: 270, widthPx: 50, heightPx: 30,
          xPercent: (75 + index * 110) / 8, yPercent: 47.5,
        })),
      },
    }));
    await page.route(`**/api/photos/${photo.id}/analyze-labels`, async route => {
      const body = route.request().postDataJSON();
      ocrRows = body.pins.map((pin: any, index: number) => ({
        id: 700 + index, pinId: pin.pinId, pinLabel: pin.pinLabel,
        sessionId: session.id, photoId: photo.id,
        rawText: texts[index], readable: texts[index] !== null,
        geometryRevision: pin.geometryRevision, scannedBy: "OCR variant fixture",
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }));
      await route.fulfill({ status: 200, json: { results: ocrRows } });
    });
    await page.route(`**/api/photos/${photo.id}/scan-results`, route =>
      route.fulfill({ status: 200, json: ocrRows }));
    await page.route(`**/api/sessions/${session.id}/scan-results`, route =>
      route.fulfill({ status: 200, json: ocrRows }));
    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-this-photo").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("6 completed");
    await expect(page.getByTestId(`input-catalog-${ocrRows[0].pinId}`)).toHaveValue("4TRIPLEX1500");
    await expect(page.getByTestId(`input-catalog-${ocrRows[1].pinId}`)).toHaveValue("ZZGSA101");
    await expect(page.getByTestId(`input-catalog-${ocrRows[2].pinId}`)).toHaveValue("ZZGSB202");
    await expect(page.getByTestId(`catalog-ambiguous-${ocrRows[3].pinId}`)).toBeVisible();
    await expect(page.getByTestId(`input-catalog-${ocrRows[3].pinId}`)).toHaveValue(/^ZZGSC303[12]$/);
    await expect(page.getByTestId(`raw-text-${ocrRows[4].pinId}`)).toContainText("<script>createInventoryAndCatalog()</script>");
    await expect(page.getByTestId(`catalog-unmatched-${ocrRows[4].pinId}`)).toBeVisible();
    await expect(page.getByTestId(`ocr-unreadable-${ocrRows[5].pinId}`)).toBeVisible();
    const pins = await (await request.get(`/api/photos/${photo.id}/pins`)).json() as Array<{
      entryId: number | null; wireDetails: string | null;
    }>;
    expect(pins).toHaveLength(6);
    expect(pins.every(pin => !pin.entryId && !pin.wireDetails)).toBe(true);
    expect(await (await request.get(`/api/sessions/${session.id}/entries`)).json()).toEqual([]);
    expect(unintendedWrites).toEqual([]);
  });

  test("All Photos refreshes prefetched pins before navigating to another scanned photo", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker prefetch ${Date.now()}`);
    cleanupIds.push(session.id);
    await uploadTestPhoto(request, session.id);
    const secondPhoto = await uploadTestPhoto(request, session.id);
    await page.route("**/api/photos/*/detect-received**", async route => {
      await route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({
          sourceWidth: 800, sourceHeight: 600, overflowCount: 0,
          detections: [{
            leftPx: 350, topPx: 270, widthPx: 100, heightPx: 60,
            xPercent: 50, yPercent: 50,
          }],
        }),
      });
    });
    await page.route("**/api/photos/*/analyze-labels", async route => {
      const body = route.request().postDataJSON();
      await route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ results: body.pins.map((pin: any) => ({
          pinId: pin.pinId, pinLabel: pin.pinLabel,
          rawText: "UNMATCHED PREFETCH FIXTURE", readable: true,
          geometryRevision: pin.geometryRevision,
        })) }),
      });
    });
    const prefetched = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/photos/${secondPhoto.id}/pins` &&
      response.request().method() === "GET" && response.ok());
    await openPhotoMode(page, session.id);
    expect(await (await prefetched).json()).toEqual([]);
    await page.getByTestId("button-scan-green-stickers-all-photos").click();
    await page.getByTestId("button-confirm-all-green-sticker-scan").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("2 completed");
    const response = await request.get(`/api/photos/${secondPhoto.id}/pins`);
    const pins = await response.json() as Array<{ stickerGeometry?: { regionId: string } }>;
    const secondRegion = pins.find((pin) => pin.stickerGeometry)!.stickerGeometry!;
    await page.getByTestId("button-scan-panel-toggle").click();
    await page.getByTestId("button-next-photo-bottom").click();
    await expect(page.getByTestId("input-photo-number")).toHaveValue("02");
    await expect(page.getByTestId(`green-sticker-region-${secondRegion.regionId}`)).toBeVisible();
    await expect(page.getByTestId("button-add-missed-green-sticker")).toBeEnabled();
  });

  test("a delayed photo reply stays with its original photo after navigation", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker photo navigation ${Date.now()}`);
    cleanupIds.push(session.id);
    const firstPhoto = await uploadTestPhoto(request, session.id);
    const secondPhoto = await uploadTestPhoto(request, session.id);
    let releaseReader!: () => void;
    let readerStarted!: () => void;
    const readerGate = new Promise<void>((resolve) => { releaseReader = resolve; });
    const readerReady = new Promise<void>((resolve) => { readerStarted = resolve; });
    const detectorPhotoIds: number[] = [];
    let scanResult: Record<string, unknown> | null = null;

    await page.route("**/api/photos/*/detect-received**", async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      const photoId = Number(url.pathname.split("/")[3]);
      detectorPhotoIds.push(photoId);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sourceWidth: 800,
          sourceHeight: 600,
          detections: photoId === firstPhoto.id ? [{
            leftPx: 350, topPx: 270, widthPx: 100, heightPx: 60,
            xPercent: 50, yPercent: 50,
          }] : [],
          overflowCount: 0,
        }),
      });
    });
    await page.route(`**/api/photos/${firstPhoto.id}/analyze-labels`, async route => {
      const body = route.request().postDataJSON();
      const pin = body.pins[0];
      scanResult = {
        id: 8101,
        sessionId: session.id,
        photoId: firstPhoto.id,
        pinId: pin.pinId,
        pinLabel: pin.pinLabel,
        rawText: "OCR from the first photo",
        readable: true,
        geometryRevision: pin.geometryRevision,
        scannedBy: "browser fixture",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      readerStarted();
      await readerGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ results: [{
          pinId: pin.pinId,
          pinLabel: pin.pinLabel,
          rawText: "OCR from the first photo",
          readable: true,
          geometryRevision: pin.geometryRevision,
        }] }),
      });
    });
    await page.route(`**/api/sessions/${session.id}/scan-results`, async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(scanResult ? [scanResult] : []),
      });
    });

    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-this-photo").click();
    await readerReady;
    await page.getByTestId("button-next-photo-bottom").click();
    await expect(page.getByTestId("input-photo-number")).toHaveValue("02");
    releaseReader();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 completed");
    expect(detectorPhotoIds).toEqual([firstPhoto.id]);
    await expect(page.locator('[data-testid^="green-sticker-region-"]')).toHaveCount(0);
    const firstPins = await request.get(`/api/photos/${firstPhoto.id}/pins`);
    const secondPins = await request.get(`/api/photos/${secondPhoto.id}/pins`);
    expect((await firstPins.json() as Array<{ stickerGeometry?: unknown }>)
      .filter((pin) => pin.stickerGeometry)).toHaveLength(1);
    expect((await secondPins.json() as Array<{ stickerGeometry?: unknown }>)
      .filter((pin) => pin.stickerGeometry)).toHaveLength(0);
  });

  test("an identity switch cancels a delayed all-photo reader reply", async ({
    browser, request, cleanupIds, secondApprovedIdentity,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker identity change ${Date.now()}`);
    cleanupIds.push(session.id);
    const firstPhoto = await uploadTestPhoto(request, session.id);
    await uploadTestPhoto(request, session.id);
    const collaborator = await request.post(`/api/sessions/${session.id}/collaborators`, {
      data: { username: secondApprovedIdentity.userId, role: "editor" },
    });
    expect(collaborator.status(), await collaborator.text()).toBe(200);
    const frontendApiUrl = parsePublishableKey(process.env.VITE_CLERK_PUBLISHABLE_KEY)?.frontendApi;
    const emailAddress = process.env.E2E_CLERK_EMAIL;
    if (!frontendApiUrl || !emailAddress) throw new Error("Identity-switch fixture requires configured test authentication");
    // Logging out must not revoke the shared fixture owner's saved session.
    const identityContext = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
    });
    await setupClerkTestingToken({ context: identityContext, options: { frontendApiUrl } });
    const page = await identityContext.newPage();
    await page.goto("/sign-in");
    await clerkTesting.signIn({ page, emailAddress });

    let releaseReader!: () => void;
    let readerStarted!: () => void;
    const readerGate = new Promise<void>((resolve) => { releaseReader = resolve; });
    const readerReady = new Promise<void>((resolve) => { readerStarted = resolve; });
    const detectorPhotoIds: number[] = [];
    let secondPhotoDetectionStarted!: () => void;
    const secondPhotoDetection = new Promise<void>((resolve) => {
      secondPhotoDetectionStarted = resolve;
    });
    await page.route("**/api/photos/*/detect-received**", async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      const photoId = Number(url.pathname.split("/")[3]);
      detectorPhotoIds.push(photoId);
      if (photoId !== firstPhoto.id) secondPhotoDetectionStarted();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sourceWidth: 800,
          sourceHeight: 600,
          detections: photoId === firstPhoto.id ? [{
            leftPx: 350, topPx: 270, widthPx: 100, heightPx: 60,
            xPercent: 50, yPercent: 50,
          }] : [],
          overflowCount: 0,
        }),
      });
    });
    await page.route(`**/api/photos/${firstPhoto.id}/analyze-labels`, async route => {
      const body = route.request().postDataJSON();
      const pin = body.pins[0];
      readerStarted();
      await readerGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ results: [{
          pinId: pin.pinId,
          pinLabel: pin.pinLabel,
          rawText: "Private first-account OCR",
          readable: true,
          geometryRevision: pin.geometryRevision,
        }] }),
      }).catch(() => {});
    });

    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-all-photos").click();
    await page.getByTestId("button-confirm-all-green-sticker-scan").click();
    await readerReady;

    const switchPage = await page.context().newPage();
    try {
      await switchPage.goto("/sign-in");
      await clerkTesting.signOut({ page: switchPage });
      await switchPage.goto("/sign-in");
      await clerkTesting.signIn({
        page: switchPage,
        emailAddress: secondApprovedIdentity.email,
      });
      await expect.poll(async () => {
        return switchPage.evaluate(async () => {
          const response = await fetch("/api/auth/user", { credentials: "same-origin" });
          if (!response.ok) return null;
          return (await response.json()).id as string;
        });
      }).toBe(secondApprovedIdentity.userId);
      await expect.poll(async () => page.evaluate(async () => {
        const response = await fetch("/api/auth/user", { credentials: "same-origin" });
        if (!response.ok) return null;
        return (await response.json()).id as string;
      })).toBe(secondApprovedIdentity.userId);
      await expect(page.getByTestId("button-cancel-green-sticker-scan")).toHaveCount(0);
      const sharedSessionStatus = await switchPage.evaluate(async (sessionId) => {
        const response = await fetch(`/api/sessions/${sessionId}`, { credentials: "same-origin" });
        return response.status;
      }, session.id);
      expect(sharedSessionStatus).toBe(200);
      releaseReader();
      const secondPhotoWasScheduled = await Promise.race([
        secondPhotoDetection.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000)),
      ]);
      expect(secondPhotoWasScheduled).toBe(false);
      expect(detectorPhotoIds).toEqual([firstPhoto.id]);
      await expect(page.getByText("Private first-account OCR", { exact: true })).toHaveCount(0);
      await expect(page.getByTestId("green-sticker-scan-summary")).toHaveCount(0);
    } finally {
      releaseReader();
      await switchPage.close();
      await identityContext.close();
    }
  });

  test("All Photos confirms AI use and scans beyond the first 100-photo page", async ({
    page, request, cleanupIds,
  }) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `Green sticker all photos ${Date.now()}`);
    cleanupIds.push(session.id);
    await uploadTestPhoto(request, session.id);
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: 20_000 + index,
      sessionId: session.id,
      userId: "fixture-owner",
      objectStorageKey: `/uploads/scan-page-${index}.jpg`,
      originalFilename: `photo-${index}.jpg`,
      rotation: 0,
    }));
    const secondPage = [{
      id: 20_100,
      sessionId: session.id,
      userId: "fixture-owner",
      objectStorageKey: "/uploads/scan-page-100.jpg",
      originalFilename: "photo-100.jpg",
      rotation: 0,
    }];
    const scanPageRequests: Array<{ afterId: string; snapshotMaxId: string | null }> = [];
    const detectedPhotoIds: number[] = [];
    const fixturePhotoIds = new Set([...firstPage, ...secondPage].map(photo => photo.id));
    for (const collection of ["pins", "scan-results"]) {
      await page.route(`**/api/photos/*/${collection}`, route => {
        const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
        return fixturePhotoIds.has(id) && route.request().method() === "GET"
          ? route.fulfill({ status: 200, json: [] }) : route.continue();
      });
    }
    await page.route(`**/api/sessions/${session.id}/photos**`, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("scanPage") !== "1") return route.continue();
      scanPageRequests.push({
        afterId: url.searchParams.get("afterId") || "",
        snapshotMaxId: url.searchParams.get("snapshotMaxId"),
      });
      const second = url.searchParams.get("afterId") === "20099";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          photos: second ? secondPage : firstPage,
          total: 101,
          snapshotMaxId: 20_100,
        }),
      });
    });
    await page.route("**/api/photos/*/detect-received**", async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      detectedPhotoIds.push(Number(url.pathname.split("/")[3]));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ sourceWidth: 1200, sourceHeight: 800, detections: [], overflowCount: 0 }),
      });
    });

    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-all-photos").click();
    await expect(page.getByTestId("green-sticker-all-photos-confirm")).toContainText("AI");
    await expect(page.getByTestId("green-sticker-all-photos-confirm")).toContainText("101");
    await page.getByTestId("button-confirm-all-green-sticker-scan").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("101 no-sticker/skipped", {
      timeout: 60_000,
    });
    expect(scanPageRequests).toHaveLength(2);
    expect(scanPageRequests[0].snapshotMaxId).toBeNull();
    expect(scanPageRequests[1]).toEqual({ afterId: "20099", snapshotMaxId: "20100" });
    expect(detectedPhotoIds).toHaveLength(101);
    expect(detectedPhotoIds[0]).toBe(20_000);
    expect(detectedPhotoIds.at(-1)).toBe(20_100);
  });

  test("All Photos continues after a failed photo and summarizes partial results", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker partial batch ${Date.now()}`);
    cleanupIds.push(session.id);
    await uploadTestPhoto(request, session.id);
    const photos = [41_001, 41_002, 41_003].map((id, index) => ({
      id,
      sessionId: session.id,
      userId: "fixture-owner",
      objectStorageKey: `/uploads/partial-${index}.svg`,
      originalFilename: `partial-${index}.svg`,
      rotation: 0,
    }));
    const fixturePhotoIds = new Set(photos.map(photo => photo.id));
    for (const collection of ["pins", "scan-results"]) {
      await page.route(`**/api/photos/*/${collection}`, route => {
        const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
        return fixturePhotoIds.has(id) && route.request().method() === "GET"
          ? route.fulfill({ status: 200, json: [] }) : route.continue();
      });
    }
    const detectionIds: number[] = [];
    await page.route(`**/api/sessions/${session.id}/photos**`, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("scanPage") !== "1") return route.continue();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ photos, total: photos.length, snapshotMaxId: photos[2].id }),
      });
    });
    await page.route("**/api/photos/*/detect-received**", async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      const photoId = Number(url.pathname.split("/")[3]);
      detectionIds.push(photoId);
      if (photoId === photos[1].id) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ message: "Fixture detector failure" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sourceWidth: 800, sourceHeight: 600, detections: [],
          overflowCount: photoId === photos[0].id ? 3 : 0,
        }),
      });
    });

    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-all-photos").click();
    await page.getByTestId("button-confirm-all-green-sticker-scan").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 no-sticker/skipped");
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("3 need review");
    await expect(page.getByTestId("green-sticker-scan-summary"))
      .toContainText(`Photo ${photos[0].id}: 3 additional sticker candidate(s) were not prepared.`);
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 failed");
    expect(detectionIds).toEqual(photos.map((photo) => photo.id));
  });

  test("a missed sticker can be drawn with touch, persisted, and read despite another detector miss", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker touch draw ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    let manualOcr: any[] = [];
    let manualReads = 0;
    await page.route(`**/api/photos/${photo.id}/scan-results`, route =>
      route.fulfill({ status: 200, json: manualOcr }));
    await page.route(`**/api/sessions/${session.id}/scan-results`, route =>
      route.fulfill({ status: 200, json: manualOcr }));
    await page.route(`**/api/photos/${photo.id}/analyze-labels`, async route => {
      manualReads++;
      manualOcr = route.request().postDataJSON().pins.map((pin: any) => ({
        ...pin, photoId: photo.id, sessionId: session.id,
        rawText: "UNMATCHED MANUAL LABEL 731", readable: true,
      }));
      await route.fulfill({ status: 200, json: { results: manualOcr } });
    });
    const saveFailures: string[] = [];
    page.on("response", async response => {
      if (new URL(response.url()).pathname === `/api/photos/${photo.id}/draft-pins` &&
          response.request().method() === "PUT" && !response.ok()) {
        saveFailures.push(`${response.status()}: ${await response.text()}`);
        expect(response.ok(), saveFailures.join("; ")).toBe(true);
      }
    });
    await page.route(`**/api/photos/${photo.id}/detect-received**`, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ sourceWidth: 800, sourceHeight: 600, detections: [], overflowCount: 0 }),
      });
    });
    await page.setViewportSize({ width: 1200, height: 900 });
    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-this-photo").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 no-sticker/skipped");
    await page.getByTestId("button-add-missed-green-sticker").click();
    const drawing = page.locator('svg[aria-label="Draw a missed green sticker box"]');
    await expect(drawing).toBeVisible();
    const bounds = await drawing.boundingBox();
    expect(bounds).not.toBeNull();
    const start = { x: bounds!.x + bounds!.width * 0.4375, y: bounds!.y + bounds!.height * 0.45 };
    const end = { x: bounds!.x + bounds!.width * 0.5625, y: bounds!.y + bounds!.height * 0.55 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: start.x, y: start.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: end.x, y: end.y, id: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator('[data-testid^="green-sticker-region-"]')).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(async () => {
      const response = await request.get(`/api/photos/${photo.id}/pins`);
      const pins = await response.json() as Array<{ stickerGeometry?: { needsCorrection: boolean } | null }>;
      return pins.filter((pin) => pin.stickerGeometry).length;
    }, { timeout: 10_000, message: `A drawn box must reach the draft API; failures: ${saveFailures.join("; ")}` }).toBe(1);
    const response = await request.get(`/api/photos/${photo.id}/pins`);
    const pins = await response.json() as Array<{ id: number; stickerGeometry?: { needsCorrection: boolean } | null }>;
    const manualPin = pins.find((pin) => pin.stickerGeometry)!;
    expect(manualPin.stickerGeometry?.needsCorrection).toBe(false);
    await cdp.detach();
    await page.getByTestId("button-scan-green-stickers-this-photo").click();
    await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("1 completed");
    await expect(page.getByTestId(`raw-text-${manualPin.id}`)).toContainText("UNMATCHED MANUAL LABEL 731");
    expect(manualReads).toBe(1);
    expect(manualOcr.map(row => row.pinId)).toEqual([manualPin.id]);
    expect((await (await request.get(`/api/photos/${photo.id}/pins`)).json()).map((pin: { id: number }) => pin.id))
      .toEqual([manualPin.id]);
  });

  for (const cancelVia of ["button", "session navigation"] as const) {
  test(`cancellation by ${cancelVia} stops an all-photo run from scheduling more photos`, async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Green sticker cancellation ${Date.now()}`);
    cleanupIds.push(session.id);
    await uploadTestPhoto(request, session.id);
    const photos = Array.from({ length: 3 }, (_, index) => ({
      id: 30_000 + index,
      sessionId: session.id,
      userId: "fixture-owner",
      objectStorageKey: `/uploads/cancel-${index}.jpg`,
      originalFilename: `cancel-${index}.jpg`,
      rotation: 0,
    }));
    let releaseFirst!: () => void;
    const firstRequestReady = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const detectionIds: number[] = [];
    let furtherRequestStarted!: () => void;
    const furtherRequest = new Promise<void>((resolve) => { furtherRequestStarted = resolve; });
    await page.route(`**/api/sessions/${session.id}/photos**`, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("scanPage") !== "1") return route.continue();
      await route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ photos, total: photos.length, snapshotMaxId: photos[2].id }),
      });
    });
    await page.route("**/api/photos/*/detect-received**", async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("calibrated") !== "1") return route.continue();
      detectionIds.push(Number(url.pathname.split("/")[3]));
      if (detectionIds.length > 1) furtherRequestStarted();
      if (detectionIds.length === 1) {
        await firstRequestReady;
      }
      await route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ sourceWidth: 1200, sourceHeight: 800, detections: [], overflowCount: 0 }),
      });
    });
    await openPhotoMode(page, session.id);
    await page.getByTestId("button-scan-green-stickers-all-photos").click();
    await page.getByTestId("button-confirm-all-green-sticker-scan").click();
    await expect(page.getByTestId("button-cancel-green-sticker-scan")).toBeVisible();
    await expect.poll(() => detectionIds.length).toBe(1);
    await expect(page.getByTestId("button-scan-green-stickers-all-photos")).toBeDisabled();
    if (cancelVia === "button") {
      await page.getByTestId("button-cancel-green-sticker-scan").click();
    } else {
      const otherSession = await createSessionViaApi(request, `Different sticker session ${Date.now()}`);
      await page.goto(`/session/${otherSession.id}`);
      await page.getByTestId("tab-photo-mode").click();
      await expect(page.getByTestId("button-cancel-green-sticker-scan")).toHaveCount(0);
    }
    releaseFirst();
    if (cancelVia === "button") {
      await expect(page.getByTestId("green-sticker-scan-summary")).toContainText("Scan stopped.", { timeout: 10_000 });
    } else {
      await expect(page.getByTestId("green-sticker-scan-summary")).toHaveCount(0);
    }
    expect(await Promise.race([
      furtherRequest.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
    ])).toBe(false);
    expect(detectionIds).toEqual([30_000]);
  });
  }
});

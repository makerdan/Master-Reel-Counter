import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createGreenStickerGeometry } from "@shared/greenStickerGeometry";
import type { Pin } from "@shared/schema";
import {
  DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD,
  clampAutoPinConfidenceThreshold,
  fetchStickerPhotoSnapshot,
  runHybridAutoPinScan,
  type HybridAutoPinProgress,
  type StickerScanRun,
} from "../greenStickerScan";

function makeJsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("hybrid auto-pin client orchestration", () => {
  it("clamps confidence thresholds to valid bounds and defaults invalid inputs", () => {
    assert.equal(clampAutoPinConfidenceThreshold(undefined), DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD);
    assert.equal(clampAutoPinConfidenceThreshold(Number.NaN), DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD);
    assert.equal(clampAutoPinConfidenceThreshold(0.01), 0.1);
    assert.equal(clampAutoPinConfidenceThreshold(1.5), 0.99);
    assert.equal(clampAutoPinConfidenceThreshold(0.75), 0.75);
  });

  it("places confident foreground sticker and vision-only draft pins and reports full summary counts", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const autoPinBodies: Array<{ confidenceThreshold?: number }> = [];
    const draftPutPayloads: Array<{ pins: Array<Record<string, unknown>>; stickerPreparation?: boolean }> = [];
    const savedCallbacks: Array<{ photoId: number; count: number }> = [];
    const sourceDims: Array<{ photoId: number; width: number; height: number }> = [];

    const stickerGeom = createGreenStickerGeometry(
      { left: 200, top: 300, width: 60, height: 40 },
      1000,
      1000,
      "region-1",
      "rev-1",
      0,
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/photos/101/auto-pin") {
        autoPinBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          rotation: 0,
          confidenceThreshold: 0.75,
          model: "Claude-Sonnet-4.6",
          detections: [
            {
              source: "green_sticker",
              xPercent: 23,
              yPercent: 32,
              confidence: 0.92,
              leftPx: 200,
              topPx: 300,
              widthPx: 60,
              heightPx: 40,
              stickerGeometry: stickerGeom,
            },
            {
              source: "vision_reel",
              xPercent: 62.5,
              yPercent: 48.0,
              confidence: 0.84,
            },
            {
              source: "vision_reel",
              xPercent: 75.0,
              yPercent: 55.0,
              confidence: 0.50, // below threshold -> client safety filter counts lowConfidenceSkipped
            },
          ],
          summary: {
            totalKept: 2,
            foregroundStickersKept: 1,
            unstickeredReelsKept: 1,
            rejectedBackgroundStickers: 2,
            rejectedFalsePositiveStickers: 1,
            rejectedLowConfidence: 3,
            guardrailExcluded: 1,
            duplicateSkipped: 0,
            overflowCount: 0,
          },
        });
      }
      if (method === "GET" && url === "/api/photos/101/pins") {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && url === "/api/photos/101/draft-pins") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        draftPutPayloads.push(body);
        const saved = body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 900 + idx,
          photoId: 101,
          entryId: null,
          ...pin,
        }));
        return makeJsonResponse(saved);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = {
      id: "run-single",
      sessionId: 7,
      identityId: "editor-1",
      cancelled: false,
      abortController: new AbortController(),
    };

    const result = await runHybridAutoPinScan({
      sessionId: 7,
      scope: "photo",
      run,
      confidenceThreshold: 0.75,
      autoScanLabels: false,
      photos: [{
        id: 101,
        rotation: 0,
        originalFilename: "aisle-a-sec-1.jpg",
        aisle: "A",
        section: "1",
        isDetailShot: false,
      }],
      getLocalPins: () => [],
      onPinsSaved: (photoId, pins) => savedCallbacks.push({ photoId, count: pins.length }),
      onSourceDimensions: (photoId, width, height) => sourceDims.push({ photoId, width, height }),
      onProgress: () => {},
    });

    assert.equal(result.status, "complete");
    assert.equal(result.done, 1);
    assert.equal(result.total, 1);
    assert.equal(autoPinBodies.length, 1);
    assert.equal(autoPinBodies[0].confidenceThreshold, 0.75);

    assert.equal(draftPutPayloads.length, 1);
    assert.equal(draftPutPayloads[0].stickerPreparation, undefined);
    assert.equal(draftPutPayloads[0].pins.length, 2);
    assert.ok(draftPutPayloads[0].pins[0].stickerGeometry, "foreground sticker pin keeps calibrated geometry");
    assert.equal(draftPutPayloads[0].pins[1].stickerGeometry, null, "vision-only pin has null stickerGeometry");
    assert.equal(draftPutPayloads[0].pins[0].label, "001");
    assert.equal(draftPutPayloads[0].pins[1].label, "002");

    assert.deepEqual(savedCallbacks, [{ photoId: 101, count: 2 }]);
    assert.deepEqual(sourceDims, [{ photoId: 101, width: 1000, height: 1000 }]);
    assert.equal(result.summary.placed, 2);
    assert.equal(result.summary.placedForegroundStickers, 1);
    assert.equal(result.summary.placedVisionReels, 1);
    assert.equal(result.summary.lowConfidenceSkipped, 4); // 3 from server + 1 below threshold
    assert.equal(result.summary.backgroundExcluded, 2);
    assert.equal(result.summary.falsePositiveExcluded, 1);
    assert.equal(result.summary.guardrailExcluded, 1);
    assert.equal(result.summary.skippedExisting, 0);
    assert.equal(result.summary.failed, 0);
  });

  it("deduplicates against committed pins, existing nearby drafts, and user-corrected sticker boxes", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const draftPutPayloads: Array<{ pins: Array<Record<string, unknown>> }> = [];
    const userCorrectedGeom = createGreenStickerGeometry(
      { left: 480, top: 480, width: 80, height: 60 },
      1000,
      1000,
      "user-region",
      "user-rev",
      0,
    );
    const detectorStickerGeom = createGreenStickerGeometry(
      { left: 490, top: 485, width: 70, height: 55 },
      1000,
      1000,
      "det-region",
      "det-rev",
      0,
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/photos/202/auto-pin") {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          rotation: 0,
          confidenceThreshold: 0.65,
          detections: [
            // Overlaps committed pin at (20, 20)
            { source: "vision_reel", xPercent: 21.0, yPercent: 20.5, confidence: 0.91 },
            // Overlaps user-corrected sticker draft at ~52%, 51%
            {
              source: "green_sticker",
              xPercent: 52.5,
              yPercent: 51.25,
              confidence: 0.95,
              stickerGeometry: detectorStickerGeom,
            },
            // Overlaps unsaved local draft at (70, 70)
            { source: "vision_reel", xPercent: 71.2, yPercent: 69.5, confidence: 0.88 },
            // Brand new non-overlapping reel at (85, 30)
            { source: "vision_reel", xPercent: 85.0, yPercent: 30.0, confidence: 0.87 },
          ],
          summary: {
            totalKept: 4,
            foregroundStickersKept: 1,
            unstickeredReelsKept: 3,
            rejectedBackgroundStickers: 0,
            rejectedFalsePositiveStickers: 0,
            rejectedLowConfidence: 0,
            guardrailExcluded: 0,
            duplicateSkipped: 0,
            overflowCount: 0,
          },
        });
      }
      if (method === "GET" && url === "/api/photos/202/pins") {
        const existingPins: Partial<Pin>[] = [
          {
            id: 10,
            photoId: 202,
            entryId: 5001, // committed pin
            xPercent: 20,
            yPercent: 20,
            label: "001",
            draftClientId: null,
            stickerGeometry: null,
          },
          {
            id: 11,
            photoId: 202,
            entryId: null, // draft with user-corrected stickerGeometry
            xPercent: 52,
            yPercent: 51,
            label: "002",
            draftClientId: "user-corrected-draft",
            stickerGeometry: userCorrectedGeom,
          },
        ];
        return makeJsonResponse(existingPins);
      }
      if (method === "PUT" && url === "/api/photos/202/draft-pins") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        draftPutPayloads.push(body);
        const saved = body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 950 + idx,
          photoId: 202,
          entryId: null,
          ...pin,
        }));
        return makeJsonResponse(saved);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-dedupe", sessionId: 7, identityId: "editor-1", cancelled: false };
    const result = await runHybridAutoPinScan({
      sessionId: 7,
      scope: "photo",
      run,
      photos: [{ id: 202, rotation: 0, originalFilename: "dedupe.jpg", aisle: "B", section: "2", isDetailShot: false }],
      getLocalPins: () => [
        { id: "local-unsaved-1", x: 70, y: 70, label: "003", reelCount: 1 },
      ],
      onPinsSaved: () => {},
      onProgress: () => {},
    });

    assert.equal(draftPutPayloads.length, 1);
    assert.equal(draftPutPayloads[0].pins.length, 1, "only the 1 brand-new reel should be saved");
    assert.equal(draftPutPayloads[0].pins[0].xPercent, 85);
    assert.equal(draftPutPayloads[0].pins[0].label, "004", "label continues after max existing/local label");
    assert.equal(result.summary.placed, 1);
    assert.equal(result.summary.skippedExisting, 3);
  });

  it("orchestrates paginated all-photo runs and hands eligible pins to automatic label scanning", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const analyzeRequests: Array<{ photoId: number; pinIds: number[] }> = [];
    const progressSnapshots: HybridAutoPinProgress[] = [];
    let resultsSavedCount = 0;

    const needsCorrectionGeom = {
      ...createGreenStickerGeometry(
        { left: 100, top: 100, width: 50, height: 40 },
        1000,
        1000,
        "region-warn",
        "rev-warn",
        0,
      ),
      needsCorrection: true,
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (method === "GET" && url.startsWith("/api/sessions/9/photos?")) {
        if (url.includes("afterId=0")) {
          return makeJsonResponse({
            photos: [{ id: 1, rotation: 0, originalFilename: "page1.jpg", aisle: "A", section: "1", isDetailShot: false }],
            total: 2,
            snapshotMaxId: 2,
          });
        }
        if (url.includes("afterId=1")) {
          return makeJsonResponse({
            photos: [{ id: 2, rotation: 0, originalFilename: "page2.jpg", aisle: "A", section: "2", isDetailShot: false }],
            total: 2,
            snapshotMaxId: 2,
          });
        }
      }
      if (method === "POST" && url === "/api/photos/1/auto-pin") {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [
            { source: "green_sticker", xPercent: 12.5, yPercent: 12.0, confidence: 0.9, stickerGeometry: needsCorrectionGeom },
            { source: "vision_reel", xPercent: 50, yPercent: 50, confidence: 0.85 },
          ],
          summary: { totalKept: 2, rejectedLowConfidence: 1, rejectedBackgroundStickers: 0, rejectedFalsePositiveStickers: 0, guardrailExcluded: 0, duplicateSkipped: 0, overflowCount: 0 },
        });
      }
      if (method === "POST" && url === "/api/photos/2/auto-pin") {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [
            { source: "vision_reel", xPercent: 40, yPercent: 60, confidence: 0.9 },
          ],
          summary: { totalKept: 1, rejectedLowConfidence: 0, rejectedBackgroundStickers: 1, rejectedFalsePositiveStickers: 0, guardrailExcluded: 0, duplicateSkipped: 0, overflowCount: 0 },
        });
      }
      if (method === "GET" && url.endsWith("/pins")) {
        return makeJsonResponse([]);
      }
      if (method === "GET" && url.endsWith("/scan-results")) {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && url.endsWith("/draft-pins")) {
        const photoId = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}"));
        const saved = body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: photoId * 100 + idx + 1,
          photoId,
          entryId: null,
          ...pin,
        }));
        return makeJsonResponse(saved);
      }
      if (method === "POST" && url.endsWith("/analyze-labels")) {
        const photoId = Number(url.split("/")[3]);
        const body = JSON.parse(String(init?.body ?? "{}"));
        analyzeRequests.push({
          photoId,
          pinIds: body.pins.map((p: { pinId: number }) => p.pinId),
        });
        return makeJsonResponse({
          results: body.pins.map((p: { pinId: number; pinLabel: string }) => ({
            pinId: p.pinId,
            pinLabel: p.pinLabel,
            rawText: `WIRE-${p.pinId}`,
            readable: true,
          })),
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-all", sessionId: 9, identityId: "editor-1", cancelled: false };
    const snapshot = await fetchStickerPhotoSnapshot(9, run);
    assert.equal(snapshot.photos.length, 2);

    const result = await runHybridAutoPinScan({
      sessionId: 9,
      scope: "all",
      run,
      autoScanLabels: true,
      photos: snapshot.photos,
      getLocalPins: () => [],
      onPinsSaved: () => {},
      onResultsSaved: () => { resultsSavedCount++; },
      catalogSuggestionCount: () => 1,
      onProgress: (p) => progressSnapshots.push(p),
    });

    assert.equal(result.status, "complete");
    assert.equal(result.done, 2);
    assert.equal(result.total, 2);
    assert.equal(result.summary.placed, 3);
    assert.equal(result.summary.labelsScanned, 2, "needsCorrection pin is skipped from auto label scan");
    assert.equal(result.summary.needsReview, 1);
    assert.equal(result.summary.lowConfidenceSkipped, 1);
    assert.equal(result.summary.backgroundExcluded, 1);
    assert.equal(resultsSavedCount, 2);
    assert.deepEqual(analyzeRequests, [
      { photoId: 1, pinIds: [102] },
      { photoId: 2, pinIds: [201] },
    ]);
    assert.ok(progressSnapshots.some((p) => p.status === "running" && p.done === 1));
  });

  it("supports immediate cancellation mid-run without failing already-saved work", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const run: StickerScanRun = {
      id: "run-cancel",
      sessionId: 11,
      identityId: "editor-1",
      cancelled: false,
      abortController: new AbortController(),
    };
    const requestedPhotoIds: number[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/photos/1/auto-pin") {
        requestedPhotoIds.push(1);
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [{ source: "vision_reel", xPercent: 50, yPercent: 50, confidence: 0.9 }],
          summary: { totalKept: 1 },
        });
      }
      if (method === "GET" && url === "/api/photos/1/pins") {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && url === "/api/photos/1/draft-pins") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return makeJsonResponse(body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 700 + idx,
          photoId: 1,
          entryId: null,
          ...pin,
        })));
      }
      if (method === "POST" && url === "/api/photos/2/auto-pin") {
        requestedPhotoIds.push(2);
        // Simulate immediate cancellation while photo 2 request is in flight
        run.cancelled = true;
        run.abortController?.abort();
        const abortError = new Error("Aborted");
        abortError.name = "AbortError";
        throw abortError;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const result = await runHybridAutoPinScan({
      sessionId: 11,
      scope: "all",
      run,
      photos: [
        { id: 1, rotation: 0, originalFilename: "p1.jpg" },
        { id: 2, rotation: 0, originalFilename: "p2.jpg" },
        { id: 3, rotation: 0, originalFilename: "p3.jpg" },
      ],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      onProgress: () => {},
    });

    assert.equal(result.status, "cancelled");
    assert.equal(result.done, 1);
    assert.equal(result.total, 3);
    assert.equal(result.summary.placed, 1);
    assert.equal(result.summary.failed, 0);
    assert.deepEqual(requestedPhotoIds, [1, 2]);
  });

  it("retries 429 busy responses and reports partial failures without halting remaining photos", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    let photo1Attempts = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/photos/1/auto-pin") {
        photo1Attempts++;
        if (photo1Attempts === 1) {
          return makeJsonResponse({ message: "Busy" }, 429, { "Retry-After": "0.01" });
        }
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [{ source: "vision_reel", xPercent: 45, yPercent: 55, confidence: 0.9 }],
          summary: { totalKept: 1 },
        });
      }
      if (method === "POST" && url === "/api/photos/2/auto-pin") {
        return makeJsonResponse({ message: "Provider unavailable" }, 500);
      }
      if (method === "GET" && url === "/api/photos/1/pins") {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && url === "/api/photos/1/draft-pins") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return makeJsonResponse(body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 800 + idx,
          photoId: 1,
          entryId: null,
          ...pin,
        })));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-retry", sessionId: 12, identityId: "editor-1", cancelled: false };
    const result = await runHybridAutoPinScan({
      sessionId: 12,
      scope: "all",
      run,
      photos: [
        { id: 1, rotation: 0, originalFilename: "retry-ok.jpg" },
        { id: 2, rotation: 0, originalFilename: "broken.jpg" },
      ],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      onProgress: () => {},
    });

    assert.equal(photo1Attempts, 2, "429 with Retry-After should retry and succeed");
    assert.equal(result.status, "complete");
    assert.equal(result.done, 2);
    assert.equal(result.summary.placed, 1);
    assert.equal(result.summary.failed, 1);
    assert.ok(result.warnings?.some((w) => w.includes("broken.jpg")));
  });

  it("consolidates multi-angle section photos onto the clearest viewpoint and skips consolidation for normal wide-section shots", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const consolidateBodies: Array<Record<string, unknown>> = [];
    const savedByPhoto = new Map<number, Array<Record<string, unknown>>>();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (method === "POST" && url === "/api/photos/10/auto-pin") {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [
            { source: "vision_reel", xPercent: 30, yPercent: 40, confidence: 0.9, clarityScore: 0.25 }, // glared
            { source: "vision_reel", xPercent: 75, yPercent: 40, confidence: 0.88, clarityScore: 0.86 }, // unique to photo 10
          ],
          summary: { totalKept: 2 },
        });
      }
      if (method === "POST" && url === "/api/photos/11/auto-pin") {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [
            { source: "vision_reel", xPercent: 33, yPercent: 41, confidence: 0.92, clarityScore: 0.95 }, // clear winner
            { source: "vision_reel", xPercent: 72, yPercent: 80, confidence: 0.87, clarityScore: 0.89 }, // unique to photo 11
          ],
          summary: { totalKept: 2 },
        });
      }
      if (method === "POST" && (url === "/api/photos/20/auto-pin" || url === "/api/photos/21/auto-pin")) {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [{ source: "vision_reel", xPercent: 40, yPercent: 50, confidence: 0.9, clarityScore: 0.85 }],
          summary: { totalKept: 1 },
        });
      }
      if (method === "POST" && url === "/api/sessions/15/auto-pin/consolidate") {
        consolidateBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return makeJsonResponse({
          decisions: [
            { photoId: 10, candidateIndex: 0, status: "suppress_duplicate", winnerPhotoId: 11, winnerCandidateIndex: 0, matchConfidence: 0.89 },
            { photoId: 10, candidateIndex: 1, status: "keep" },
            { photoId: 11, candidateIndex: 0, status: "keep", winnerPhotoId: 11, winnerCandidateIndex: 0, matchConfidence: 0.89 },
            { photoId: 11, candidateIndex: 1, status: "keep" },
          ],
          consolidatedCount: 1,
          committedPrecedenceCount: 0,
        });
      }
      if (method === "GET" && /^\/api\/photos\/\d+\/pins$/.test(url)) {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && /^\/api\/photos\/(\d+)\/draft-pins$/.test(url)) {
        const photoId = Number(url.match(/\/api\/photos\/(\d+)\/draft-pins$/)![1]);
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedByPhoto.set(photoId, body.pins);
        return makeJsonResponse(body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: photoId * 100 + idx,
          photoId,
          entryId: null,
          ...pin,
        })));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-multi-angle", sessionId: 15, identityId: "editor-1", cancelled: false };
    const result = await runHybridAutoPinScan({
      sessionId: 15,
      scope: "all",
      run,
      photos: [
        { id: 10, rotation: 0, originalFilename: "a1-primary.jpg", aisle: "A", section: "1", isDetailShot: false, isAlternateViewpoint: false },
        { id: 11, rotation: 0, originalFilename: "a1-alt.jpg", aisle: "A", section: "1", isDetailShot: false, isAlternateViewpoint: true },
        // Normal wide-section shots (neither marked alternate viewpoint) -> must NOT consolidate
        { id: 20, rotation: 0, originalFilename: "a2-left.jpg", aisle: "A", section: "2", isDetailShot: false, isAlternateViewpoint: false },
        { id: 21, rotation: 0, originalFilename: "a2-right.jpg", aisle: "A", section: "2", isDetailShot: false, isAlternateViewpoint: false },
      ],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      onProgress: () => {},
    });

    assert.equal(result.status, "complete");
    assert.equal(consolidateBodies.length, 1, "only the section with an alternate viewpoint should call consolidate");
    assert.equal(result.summary.multiAngleConsolidated, 1);
    assert.equal(savedByPhoto.get(10)?.length, 1, "glared duplicate on photo 10 suppressed, unique reel kept");
    assert.equal(savedByPhoto.get(11)?.length, 2, "clear winner + unique reel both placed on photo 11");
    assert.equal(savedByPhoto.get(20)?.length, 1, "normal wide-section photo 20 kept intact");
    assert.equal(savedByPhoto.get(21)?.length, 1, "normal wide-section photo 21 kept intact");
    assert.equal(result.summary.placed, 5);
  });

  it("falls back conservatively and keeps all detections if multi-angle consolidation fails", async (t) => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const savedCounts = new Map<number, number>();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && (url === "/api/photos/30/auto-pin" || url === "/api/photos/31/auto-pin")) {
        return makeJsonResponse({
          sourceWidth: 1000,
          sourceHeight: 1000,
          detections: [{ source: "vision_reel", xPercent: 50, yPercent: 50, confidence: 0.9, clarityScore: 0.8 }],
          summary: { totalKept: 1 },
        });
      }
      if (method === "POST" && url === "/api/sessions/16/auto-pin/consolidate") {
        return makeJsonResponse({ message: "Temporary error" }, 500);
      }
      if (method === "GET" && /^\/api\/photos\/\d+\/pins$/.test(url)) {
        return makeJsonResponse([]);
      }
      if (method === "PUT" && /^\/api\/photos\/(\d+)\/draft-pins$/.test(url)) {
        const photoId = Number(url.match(/\/api\/photos\/(\d+)\/draft-pins$/)![1]);
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedCounts.set(photoId, body.pins.length);
        return makeJsonResponse(body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: photoId * 100 + idx,
          photoId,
          entryId: null,
          ...pin,
        })));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-fallback", sessionId: 16, identityId: "editor-1", cancelled: false };
    const result = await runHybridAutoPinScan({
      sessionId: 16,
      scope: "section",
      run,
      photos: [
        { id: 30, rotation: 0, originalFilename: "p30.jpg", aisle: "B", section: "4", isDetailShot: false, isAlternateViewpoint: false },
        { id: 31, rotation: 0, originalFilename: "p31.jpg", aisle: "B", section: "4", isDetailShot: false, isAlternateViewpoint: true },
      ],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      onProgress: () => {},
    });

    assert.equal(result.status, "complete");
    assert.equal(result.summary.multiAngleConsolidated, 0);
    assert.equal(savedCounts.get(30), 1);
    assert.equal(savedCounts.get(31), 1);
    assert.ok(result.warnings?.some((w) => w.includes("kept all angle detections")));
  });
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AISLE_SECTION_AUTO_PIN_GUARDRAILS,
  filterDetectionsByAisleSectionGuardrails,
  getGuardrailExclusionZone,
  isAisleSectionPhoto,
  isExcludedByAisleSectionGuardrails,
  normalizeQuarterTurnRotation,
  projectPhotoPointToDisplayPercent,
} from "@shared/autoPinGuardrails";
import { runGreenStickerScan, type StickerScanRun } from "../greenStickerScan";

describe("aisle-section auto-pin guardrails", () => {
  it("matches the shared percentage width contract in client CSS", () => {
    assert.equal(AISLE_SECTION_AUTO_PIN_GUARDRAILS.leftPercent, 4.8);
    assert.equal(AISLE_SECTION_AUTO_PIN_GUARDRAILS.rightPercent, 4.8);

    const cssPath = path.resolve(process.cwd(), "client/src/index.css");
    const css = fs.readFileSync(cssPath, "utf8");
    assert.match(css, /\.photo-scroll-strip\.left\s*\{[^}]*var\(--photo-guardrail-left,\s*4\.8%\)/);
    assert.match(css, /\.photo-scroll-strip\.right\s*\{[^}]*var\(--photo-guardrail-right,\s*4\.8%\)/);
    assert.doesNotMatch(css, /\.photo-scroll-strip\.right\s*\{[^}]*52px/);
  });

  it("applies only to non-detail photos assigned to a section", () => {
    assert.equal(isAisleSectionPhoto({ aisle: "A", section: "1", isDetailShot: false }), true);
    assert.equal(isAisleSectionPhoto({ aisle: "12", section: "B", isDetailShot: null }), true);
    assert.equal(isAisleSectionPhoto({ aisle: null, section: "3", isDetailShot: false }), true);

    // Detail shots are exempt even when assigned to an aisle section
    assert.equal(isAisleSectionPhoto({ aisle: "A", section: "1", isDetailShot: true }), false);

    // Non-section photos are exempt
    assert.equal(isAisleSectionPhoto({ aisle: "A", section: "", isDetailShot: false }), false);
    assert.equal(isAisleSectionPhoto({ aisle: "Receiving", section: "   ", isDetailShot: false }), false);
    assert.equal(isAisleSectionPhoto({ aisle: "A", section: null, isDetailShot: false }), false);
    assert.equal(isAisleSectionPhoto({ aisle: null, section: null, isDetailShot: false }), false);
    assert.equal(isAisleSectionPhoto(null), false);
    assert.equal(isAisleSectionPhoto(undefined), false);
  });

  it("enforces exact left/right boundary inclusion and exclusion", () => {
    assert.equal(getGuardrailExclusionZone(0), "left");
    assert.equal(getGuardrailExclusionZone(4.79), "left");
    assert.equal(getGuardrailExclusionZone(4.8), null);
    assert.equal(getGuardrailExclusionZone(50), null);
    assert.equal(getGuardrailExclusionZone(95.2), null);
    assert.equal(getGuardrailExclusionZone(95.21), "right");
    assert.equal(getGuardrailExclusionZone(100), "right");
  });

  it("normalizes quarter-turn rotations including negative and multi-turn values", () => {
    assert.equal(normalizeQuarterTurnRotation(0), 0);
    assert.equal(normalizeQuarterTurnRotation(90), 90);
    assert.equal(normalizeQuarterTurnRotation(180), 180);
    assert.equal(normalizeQuarterTurnRotation(270), 270);
    assert.equal(normalizeQuarterTurnRotation(360), 0);
    assert.equal(normalizeQuarterTurnRotation(-90), 270);
    assert.equal(normalizeQuarterTurnRotation(-180), 180);
    assert.equal(normalizeQuarterTurnRotation(450), 90);
    assert.equal(normalizeQuarterTurnRotation(null), 0);
  });

  it("excludes left/right scroll-strip centers accurately across 0/90/180/270-degree rotations", () => {
    const basePhoto = { aisle: "A", section: "1", isDetailShot: false };

    // 0 degrees: x < 4.8 or x > 95.2 excluded; top/bottom (y=2, y=98) kept
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 2, 50), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 98, 50), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 4.8, 50), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 95.2, 50), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 50, 2), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 0 }, 50, 98), false);

    // 90 degrees clockwise: displayX = 100 - y
    // Top edge (y=2) moves to right strip (displayX=98) -> excluded
    // Bottom edge (y=98) moves to left strip (displayX=2) -> excluded
    // Original left/right edges (x=2, y=50 and x=98, y=50) move to top/bottom (displayX=50) -> kept
    assert.deepEqual(projectPhotoPointToDisplayPercent(50, 2, 90), { xPercent: 98, yPercent: 50 });
    assert.deepEqual(projectPhotoPointToDisplayPercent(50, 98, 90), { xPercent: 2, yPercent: 50 });
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 90 }, 50, 2), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 90 }, 50, 98), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 90 }, 2, 50), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 90 }, 98, 50), false);

    // 180 degrees: displayX = 100 - x
    assert.deepEqual(projectPhotoPointToDisplayPercent(2, 50, 180), { xPercent: 98, yPercent: 50 });
    assert.deepEqual(projectPhotoPointToDisplayPercent(98, 50, 180), { xPercent: 2, yPercent: 50 });
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 180 }, 2, 50), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 180 }, 98, 50), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 180 }, 50, 2), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 180 }, 50, 98), false);

    // 270 degrees clockwise (90 CCW): displayX = y
    // Top edge (y=2) moves to left strip (displayX=2) -> excluded
    // Bottom edge (y=98) moves to right strip (displayX=98) -> excluded
    // Original left/right edges (x=2, y=50 and x=98, y=50) move to bottom/top (displayX=50) -> kept
    assert.deepEqual(projectPhotoPointToDisplayPercent(50, 2, 270), { xPercent: 2, yPercent: 50 });
    assert.deepEqual(projectPhotoPointToDisplayPercent(50, 98, 270), { xPercent: 98, yPercent: 50 });
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 270 }, 50, 2), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 270 }, 50, 98), true);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 270 }, 2, 50), false);
    assert.equal(isExcludedByAisleSectionGuardrails({ ...basePhoto, rotation: 270 }, 98, 50), false);
  });

  it("supports already-rotated coordinates without double-rotating", () => {
    const rotatedPhoto = { aisle: "A", section: "1", isDetailShot: false, rotation: 90 };
    assert.equal(
      isExcludedByAisleSectionGuardrails(rotatedPhoto, 2, 50, { coordinatesAlreadyRotated: true }),
      true,
    );
    assert.equal(
      isExcludedByAisleSectionGuardrails(rotatedPhoto, 50, 2, { coordinatesAlreadyRotated: true }),
      false,
    );
  });

  it("filters detections on aisle-section photos while exempting detail shots and non-section photos", () => {
    const candidates = [
      { id: "left", xPercent: 2, yPercent: 50 },
      { id: "center", xPercent: 50, yPercent: 50 },
      { id: "right", xPercent: 98, yPercent: 50 },
    ];

    const sectionResult = filterDetectionsByAisleSectionGuardrails(
      { aisle: "A", section: "1", isDetailShot: false, rotation: 0 },
      candidates,
    );
    assert.deepEqual(sectionResult.kept.map((item) => item.id), ["center"]);
    assert.equal(sectionResult.excludedCount, 2);

    const detailResult = filterDetectionsByAisleSectionGuardrails(
      { aisle: "A", section: "1", isDetailShot: true, rotation: 0 },
      candidates,
    );
    assert.deepEqual(detailResult.kept.map((item) => item.id), ["left", "center", "right"]);
    assert.equal(detailResult.excludedCount, 0);

    const nonSectionResult = filterDetectionsByAisleSectionGuardrails(
      { aisle: "A", section: "", isDetailShot: false, rotation: 0 },
      candidates,
    );
    assert.deepEqual(nonSectionResult.kept.map((item) => item.id), ["left", "center", "right"]);
    assert.equal(nonSectionResult.excludedCount, 0);
  });
});

describe("runGreenStickerScan guardrail enforcement", () => {
  it("excludes guardrail-zone detections on aisle-section photos and counts them in scan summary", async (t) => {
    const savedDraftPayloads: Array<{ pins: Array<{ xPercent: number; yPercent: number }> }> = [];
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url.includes("/detect-received")) {
        // 1000x1000 photo rotated 90 degrees:
        // - top edge (y=20 -> 2%) rotates to displayX=98% (right guardrail) -> excluded by client filter
        // - center (x=500, y=500 -> 50%, 50%) -> kept
        // Also simulate server already having excluded 1 other edge candidate via guardrailExcludedCount
        return new Response(JSON.stringify({
          sourceWidth: 1000,
          sourceHeight: 1000,
          overflowCount: 0,
          guardrailExcludedCount: 1,
          detections: [
            { leftPx: 480, topPx: 0, widthPx: 40, heightPx: 40, xPercent: 50, yPercent: 2 },
            { leftPx: 475, topPx: 485, widthPx: 50, heightPx: 30, xPercent: 50, yPercent: 50 },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "GET" && url.endsWith("/pins")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "GET" && url.endsWith("/scan-results")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "PUT" && url.endsWith("/draft-pins")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedDraftPayloads.push(body);
        const saved = body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 500 + idx,
          photoId: 42,
          entryId: null,
          ...pin,
        }));
        return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "POST" && url.endsWith("/analyze-labels")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const results = body.pins.map((pin: { pinId: number; pinLabel: string }) => ({
          pinId: pin.pinId,
          pinLabel: pin.pinLabel,
          rawText: "TEST-WIRE-100",
          readable: true,
        }));
        return new Response(JSON.stringify({ results }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-1", sessionId: 1, identityId: "user-1", cancelled: false };
    const result = await runGreenStickerScan({
      sessionId: 1,
      scope: "photo",
      run,
      photos: [{
        id: 42,
        rotation: 90,
        originalFilename: "aisle-a-1.jpg",
        aisle: "A",
        section: "1",
        isDetailShot: false,
      }],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      catalogSuggestionCount: () => 1,
      onProgress: () => {},
    });

    assert.equal(savedDraftPayloads.length, 1);
    assert.equal(savedDraftPayloads[0].pins.length, 1);
    assert.equal(savedDraftPayloads[0].pins[0].xPercent, 50);
    assert.equal(savedDraftPayloads[0].pins[0].yPercent, 50);
    assert.equal(result.summary.completed, 1);
    assert.equal(result.summary.guardrailExcluded, 2);
  });

  it("exempts detail shots from guardrail exclusion during green-sticker scanning", async (t) => {
    const savedDraftPayloads: Array<{ pins: Array<{ xPercent: number; yPercent: number }> }> = [];
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url.includes("/detect-received")) {
        return new Response(JSON.stringify({
          sourceWidth: 1000,
          sourceHeight: 1000,
          overflowCount: 0,
          guardrailExcludedCount: 0,
          detections: [
            { leftPx: 5, topPx: 475, widthPx: 30, heightPx: 50, xPercent: 2, yPercent: 50 },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "GET" && url.endsWith("/pins")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "GET" && url.endsWith("/scan-results")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "PUT" && url.endsWith("/draft-pins")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedDraftPayloads.push(body);
        const saved = body.pins.map((pin: Record<string, unknown>, idx: number) => ({
          id: 600 + idx,
          photoId: 43,
          entryId: null,
          ...pin,
        }));
        return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "POST" && url.endsWith("/analyze-labels")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const results = body.pins.map((pin: { pinId: number; pinLabel: string }) => ({
          pinId: pin.pinId,
          pinLabel: pin.pinLabel,
          rawText: "DETAIL-WIRE-200",
          readable: true,
        }));
        return new Response(JSON.stringify({ results }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const run: StickerScanRun = { id: "run-2", sessionId: 1, identityId: "user-1", cancelled: false };
    const result = await runGreenStickerScan({
      sessionId: 1,
      scope: "photo",
      run,
      photos: [{
        id: 43,
        rotation: 0,
        originalFilename: "detail-shot.jpg",
        aisle: "A",
        section: "1",
        isDetailShot: true,
      }],
      getLocalPins: () => [],
      onPinsSaved: () => {},
      catalogSuggestionCount: () => 1,
      onProgress: () => {},
    });

    assert.equal(savedDraftPayloads.length, 1);
    assert.equal(savedDraftPayloads[0].pins.length, 1);
    assert.equal(savedDraftPayloads[0].pins[0].xPercent, 2);
    assert.equal(result.summary.completed, 1);
    assert.equal(result.summary.guardrailExcluded, 0);
  });
});

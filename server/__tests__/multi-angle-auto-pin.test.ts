import assert from "node:assert/strict";
import { describe, test } from "node:test";
import sharp from "sharp";
import {
  consolidateMultiAngleCandidates,
  normalizeActiveZonePoint,
  partitionAutoPinPhotoGroups,
  type MultiAngleCandidateInput,
} from "../../shared/multiAngleAutoPin.js";
import {
  scoreDetectionsLabelClarity,
  type HybridAutoPinDetection,
} from "../lib/hybridAutoPin.js";

function makeCandidate(
  overrides: Partial<MultiAngleCandidateInput> & {
    photoId: number;
    candidateIndex: number;
    normX: number;
    normY: number;
  },
): MultiAngleCandidateInput {
  return {
    source: "green_sticker",
    xPercent: overrides.normX * 100,
    yPercent: overrides.normY * 100,
    confidence: 0.9,
    clarityScore: 0.8,
    labelHint: null,
    isAlternateViewpoint: false,
    isCommitted: false,
    ...overrides,
  };
}

describe("multi-angle best-label photo pinning", () => {
  test("partitionAutoPinPhotoGroups pairs primary + alternate viewpoint in same aisle/section and never merges normal wide-section shots", () => {
    const photos = [
      // Normal wide section (two primary shots, neither marked alternate) -> MUST NOT merge
      { id: 1, aisle: "A", section: "1", isDetailShot: false, isAlternateViewpoint: false },
      { id: 2, aisle: "A", section: "1", isDetailShot: false, isAlternateViewpoint: false },
      // Multi-angle section (primary + alternate viewpoint, with whitespace/case variation) -> MUST pair
      { id: 3, aisle: "A", section: "2", isDetailShot: false, isAlternateViewpoint: false },
      { id: 4, aisle: " a ", section: " 2 ", isDetailShot: false, isAlternateViewpoint: true },
      // Detail shot in same section -> MUST stay standalone
      { id: 5, aisle: "A", section: "2", isDetailShot: true, isAlternateViewpoint: true },
      // Different section -> MUST NOT pair with A/2
      { id: 6, aisle: "A", section: "3", isDetailShot: false, isAlternateViewpoint: true },
      // Missing section -> MUST NOT pair
      { id: 7, aisle: "Receiving", section: "", isDetailShot: false, isAlternateViewpoint: false },
      { id: 8, aisle: "Receiving", section: "", isDetailShot: false, isAlternateViewpoint: true },
    ];

    const units = partitionAutoPinPhotoGroups(photos);

    assert.equal(units.length, 7);
    assert.equal(units[0].kind, "single");
    assert.equal(units[0].kind === "single" && units[0].photo.id, 1);
    assert.equal(units[1].kind, "single");
    assert.equal(units[1].kind === "single" && units[1].photo.id, 2);

    assert.equal(units[2].kind, "multi_angle");
    if (units[2].kind === "multi_angle") {
      assert.deepEqual(units[2].photos.map((p) => p.id), [3, 4]);
      assert.equal(units[2].aisle, "A");
      assert.equal(units[2].section, "2");
    }

    assert.equal(units[3].kind, "single");
    assert.equal(units[3].kind === "single" && units[3].photo.id, 5);
    assert.equal(units[4].kind, "single");
    assert.equal(units[4].kind === "single" && units[4].photo.id, 6);
    assert.equal(units[5].kind, "single");
    assert.equal(units[5].kind === "single" && units[5].photo.id, 7);
    assert.equal(units[6].kind, "single");
    assert.equal(units[6].kind === "single" && units[6].photo.id, 8);
  });

  test("scoreDetectionsLabelClarity ranks crisp glare-free label crop higher than glared and flat blurry crops", async () => {
    const width = 300;
    const height = 100;
    const raw = Buffer.alloc(width * height * 3);

    // Region 1 (x: 10..70, y: 10..90): crisp high-contrast black-on-green checkerboard text proxy
    // Region 2 (x: 110..170, y: 10..90): glared-out blown-out white (255, 255, 255)
    // Region 3 (x: 210..270, y: 10..90): flat blurry low-contrast gray (120, 122, 120)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        if (x >= 10 && x < 70 && y >= 10 && y < 90) {
          const darkStripe = ((x >> 1) + (y >> 1)) % 2 === 0;
          raw[idx] = darkStripe ? 15 : 40;
          raw[idx + 1] = darkStripe ? 25 : 220;
          raw[idx + 2] = darkStripe ? 15 : 45;
        } else if (x >= 110 && x < 170 && y >= 10 && y < 90) {
          raw[idx] = 255;
          raw[idx + 1] = 255;
          raw[idx + 2] = 255;
        } else {
          raw[idx] = 120;
          raw[idx + 1] = 122;
          raw[idx + 2] = 120;
        }
      }
    }

    const buffer = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();

    const detections: HybridAutoPinDetection[] = [
      { source: "green_sticker", xPercent: 13.3, yPercent: 50, confidence: 0.9, leftPx: 10, topPx: 10, widthPx: 60, heightPx: 80 },
      { source: "green_sticker", xPercent: 46.6, yPercent: 50, confidence: 0.9, leftPx: 110, topPx: 10, widthPx: 60, heightPx: 80 },
      { source: "green_sticker", xPercent: 80.0, yPercent: 50, confidence: 0.9, leftPx: 210, topPx: 10, widthPx: 60, heightPx: 80 },
    ];

    const scored = await scoreDetectionsLabelClarity(buffer, detections, width, height);
    const [crisp, glared, blurry] = scored;

    assert.ok(crisp.clarityScore! > glared.clarityScore! + 0.35, `crisp (${crisp.clarityScore}) should clearly beat glared (${glared.clarityScore})`);
    assert.ok(crisp.clarityScore! > blurry.clarityScore! + 0.25, `crisp (${crisp.clarityScore}) should clearly beat blurry (${blurry.clarityScore})`);
    assert.ok(glared.clarityMetrics!.glareFree < 0.1, "glared crop must have near-zero glareFree score");
    assert.ok(crisp.clarityMetrics!.sharpness > 0.7, "crisp crop must have high sharpness");
    assert.ok(blurry.clarityMetrics!.sharpness < 0.1, "flat blurry crop must have near-zero sharpness");
  });

  test("selects clearest angle winner for glared vs clear reel and keeps non-overlapping reels on both photos", () => {
    const candidates: MultiAngleCandidateInput[] = [
      // Photo 10 (primary): Reel A has glare (clarity 0.25), Reel B is only on Photo 10
      makeCandidate({ photoId: 10, candidateIndex: 0, normX: 0.30, normY: 0.40, clarityScore: 0.25, labelHint: null, isAlternateViewpoint: false }),
      makeCandidate({ photoId: 10, candidateIndex: 1, normX: 0.75, normY: 0.40, clarityScore: 0.85, labelHint: "MC-12/2", isAlternateViewpoint: false }),
      // Photo 11 (alternate viewpoint): Reel A is clear (clarity 0.94, shifted +0.04 in X), Reel C is only on Photo 11 (lower shelf)
      makeCandidate({ photoId: 11, candidateIndex: 0, normX: 0.34, normY: 0.41, clarityScore: 0.94, labelHint: "THHN-12-BLK", isAlternateViewpoint: true }),
      makeCandidate({ photoId: 11, candidateIndex: 1, normX: 0.78, normY: 0.82, clarityScore: 0.88, labelHint: "ROMEX-14/2", isAlternateViewpoint: true }),
    ];

    const result = consolidateMultiAngleCandidates({
      candidates,
      visualScores: [
        { photoAId: 10, candidateAIndex: 0, photoBId: 11, candidateBIndex: 0, visualSimilarity: 0.91 },
      ],
    });

    assert.equal(result.consolidatedCount, 1);
    assert.equal(result.committedPrecedenceCount, 0);

    const byKey = new Map(result.decisions.map((d) => [`${d.photoId}:${d.candidateIndex}`, d]));
    assert.equal(byKey.get("10:0")?.status, "suppress_duplicate", "glared primary candidate should be suppressed");
    assert.equal(byKey.get("10:0")?.winnerPhotoId, 11);
    assert.equal(byKey.get("11:0")?.status, "keep", "clear alternate-viewpoint candidate should win");
    assert.equal(byKey.get("10:1")?.status, "keep", "non-overlapping reel on primary photo must stay");
    assert.equal(byKey.get("11:1")?.status, "keep", "non-overlapping reel on alternate photo must stay");
  });

  test("enforces committed-pin precedence without deleting or duplicating reviewed reels", () => {
    const candidates: MultiAngleCandidateInput[] = [
      // Photo 20 already has a committed pin on Reel 1
      makeCandidate({
        photoId: 20,
        candidateIndex: -1,
        source: "committed_pin",
        normX: 0.45,
        normY: 0.50,
        clarityScore: 0.4,
        labelHint: "THHN-10-RED",
        isAlternateViewpoint: false,
        isCommitted: true,
        committedPinId: 501,
      }),
      // Photo 21 (alternate viewpoint) detects the same reel with higher clarity
      makeCandidate({
        photoId: 21,
        candidateIndex: 0,
        normX: 0.47,
        normY: 0.51,
        clarityScore: 0.98,
        labelHint: "THHN-10-RED",
        isAlternateViewpoint: true,
        isCommitted: false,
      }),
    ];

    const result = consolidateMultiAngleCandidates({ candidates });
    assert.equal(result.consolidatedCount, 1);
    assert.equal(result.committedPrecedenceCount, 1);
    const altDecision = result.decisions.find((d) => d.photoId === 21 && d.candidateIndex === 0);
    assert.equal(altDecision?.status, "suppress_committed");
    assert.equal(altDecision?.winnerPhotoId, 20);
  });

  test("falls back conservatively on low-confidence, ambiguous, or conflicting-label matches", () => {
    // Low-confidence visual similarity -> keep both
    const lowConf = consolidateMultiAngleCandidates({
      candidates: [
        makeCandidate({ photoId: 30, candidateIndex: 0, normX: 0.50, normY: 0.50, clarityScore: 0.30 }),
        makeCandidate({ photoId: 31, candidateIndex: 0, normX: 0.52, normY: 0.50, clarityScore: 0.95, isAlternateViewpoint: true }),
      ],
      visualScores: [
        { photoAId: 30, candidateAIndex: 0, photoBId: 31, candidateBIndex: 0, visualSimilarity: 0.45 },
      ],
    });
    assert.equal(lowConf.consolidatedCount, 0);
    assert.ok(lowConf.decisions.every((d) => d.status === "keep"));

    // Ambiguous competing matches within margin -> keep all
    const ambiguous = consolidateMultiAngleCandidates({
      candidates: [
        makeCandidate({ photoId: 40, candidateIndex: 0, normX: 0.50, normY: 0.50, clarityScore: 0.30 }),
        makeCandidate({ photoId: 41, candidateIndex: 0, normX: 0.48, normY: 0.50, clarityScore: 0.90, isAlternateViewpoint: true }),
        makeCandidate({ photoId: 41, candidateIndex: 1, normX: 0.52, normY: 0.50, clarityScore: 0.92, isAlternateViewpoint: true }),
      ],
      visualScores: [
        { photoAId: 40, candidateAIndex: 0, photoBId: 41, candidateBIndex: 0, visualSimilarity: 0.89 },
        { photoAId: 40, candidateAIndex: 0, photoBId: 41, candidateBIndex: 1, visualSimilarity: 0.88 },
      ],
    });
    assert.equal(ambiguous.consolidatedCount, 0);
    assert.ok(ambiguous.decisions.every((d) => d.status === "keep"));

    // Contradicting readable label hints -> never merge even with high spatial overlap
    const conflict = consolidateMultiAngleCandidates({
      candidates: [
        makeCandidate({ photoId: 50, candidateIndex: 0, normX: 0.50, normY: 0.50, clarityScore: 0.80, labelHint: "THHN-12-BLK" }),
        makeCandidate({ photoId: 51, candidateIndex: 0, normX: 0.51, normY: 0.50, clarityScore: 0.95, labelHint: "ROMEX-14-WHT", isAlternateViewpoint: true }),
      ],
      visualScores: [
        { photoAId: 50, candidateAIndex: 0, photoBId: 51, candidateBIndex: 0, visualSimilarity: 0.99 },
      ],
    });
    assert.equal(conflict.consolidatedCount, 0);
    assert.ok(conflict.decisions.every((d) => d.status === "keep"));
  });

  test("normalizeActiveZonePoint projects rotated aisle-section coordinates within scroll-strip guardrails", () => {
    const point = normalizeActiveZonePoint(
      { aisle: "A", section: "1", isDetailShot: false, rotation: 0 },
      50,
      40,
    );
    assert.ok(Math.abs(point.normX - 0.5) < 0.01);
    assert.ok(Math.abs(point.normY - 0.4) < 0.01);
  });
});

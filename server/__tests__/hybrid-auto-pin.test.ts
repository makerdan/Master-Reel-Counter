import assert from "node:assert/strict";
import { describe, test } from "node:test";
import sharp from "sharp";
import {
  projectPhotoPointToDisplayPercent,
  unprojectDisplayPointToPhotoPercent,
} from "../../shared/autoPinGuardrails.js";
import { validateGreenStickerGeometry } from "../../shared/greenStickerGeometry.js";
import {
  buildHybridAutoPinPrompt,
  deduplicateDetectionsAgainstSiblingSectionPins,
  deduplicateMultiAngleSectionDetections,
  DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD,
  detectGreenStickerBlobs,
  getAutoPinSectionKey,
  MAX_AUTO_PIN_DETECTIONS,
  mergeHybridAutoPinResults,
  parseAutoPinConfidenceThreshold,
  prepareOrientedAutoPinImage,
  selectStickerCandidatesForVision,
  type IdentifiedStickerCandidate,
} from "../lib/hybridAutoPin.js";

function makeCandidate(
  id: string,
  leftPx: number,
  topPx: number,
  widthPx: number,
  heightPx: number,
  sourceWidth = 1000,
  sourceHeight = 1000,
): IdentifiedStickerCandidate {
  return {
    candidateId: id,
    leftPx,
    topPx,
    widthPx,
    heightPx,
    x1Percent: (leftPx / sourceWidth) * 100,
    y1Percent: (topPx / sourceHeight) * 100,
    x2Percent: ((leftPx + widthPx) / sourceWidth) * 100,
    y2Percent: ((topPx + heightPx) / sourceHeight) * 100,
    xPercent: ((leftPx + widthPx / 2) / sourceWidth) * 100,
    yPercent: ((topPx + heightPx / 2) / sourceHeight) * 100,
  };
}

describe("hybrid auto-pin helpers", () => {
  test("parseAutoPinConfidenceThreshold applies safe default and rejects out-of-range values", () => {
    assert.deepEqual(parseAutoPinConfidenceThreshold(undefined), {
      ok: true,
      value: DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD,
    });
    assert.deepEqual(parseAutoPinConfidenceThreshold(0.8), { ok: true, value: 0.8 });
    assert.equal(parseAutoPinConfidenceThreshold(-0.1).ok, false);
    assert.equal(parseAutoPinConfidenceThreshold(0).ok, false);
    assert.equal(parseAutoPinConfidenceThreshold(1.01).ok, false);
    assert.equal(parseAutoPinConfidenceThreshold(Number.NaN).ok, false);
    assert.equal(parseAutoPinConfidenceThreshold("0.7").ok, false);
  });

  test("unprojectDisplayPointToPhotoPercent is the exact inverse of projectPhotoPointToDisplayPercent across all quarter turns", () => {
    const samplePoints = [
      { x: 18.5, y: 72.25 },
      { x: 82.0, y: 14.0 },
      { x: 50.0, y: 50.0 },
      { x: 9.2, y: 91.4 },
    ];
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const point of samplePoints) {
        const display = projectPhotoPointToDisplayPercent(point.x, point.y, rotation);
        const restored = unprojectDisplayPointToPhotoPercent(display.xPercent, display.yPercent, rotation);
        assert.ok(
          Math.abs(restored.xPercent - point.x) < 1e-9 &&
            Math.abs(restored.yPercent - point.y) < 1e-9,
          `rotation ${rotation} round-trip failed for (${point.x}, ${point.y})`,
        );
      }
    }
  });

  test("rejects background and false_positive stickers, preserves calibrated foreground sticker geometry, and merges unstickered reels", () => {
    const photo = { aisle: "A", section: "12", isDetailShot: false, rotation: 0 };
    const candidates = [
      makeCandidate("S1", 200, 300, 60, 100), // foreground high confidence
      makeCandidate("S2", 450, 300, 60, 100), // background sticker showing through rack
      makeCandidate("S3", 600, 300, 60, 100), // false_positive green sign
      makeCandidate("S4", 750, 300, 60, 100), // foreground but below confidence threshold
    ];

    const merged = mergeHybridAutoPinResults({
      photo,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: candidates,
      initialGuardrailExcluded: 1,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [
          { candidateId: "S1", verdict: "foreground", confidence: 0.94 },
          { candidateId: "S2", verdict: "background", confidence: 0.91 },
          { candidateId: "S3", verdict: "false_positive", confidence: 0.88 },
          { candidateId: "S4", verdict: "foreground", confidence: 0.42 },
        ],
        additionalReels: [
          { xPercent: 52, yPercent: 75, confidence: 0.86 }, // kept unstickered reel
          { xPercent: 23, yPercent: 35, confidence: 0.90 }, // overlaps S1 box -> duplicate skipped
          { xPercent: 35, yPercent: 80, confidence: 0.50 }, // below threshold -> rejected
          { xPercent: 2.0, yPercent: 50, confidence: 0.95 }, // left guardrail -> excluded
        ],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    assert.equal(merged.detections.length, 2);
    assert.equal(merged.detections[0].source, "green_sticker");
    assert.equal(merged.detections[0].confidence, 0.94);
    assert.ok(merged.detections[0].stickerGeometry);
    // Calibrated sticker geometry must satisfy shared validator
    const validated = validateGreenStickerGeometry(merged.detections[0].stickerGeometry);
    assert.equal(validated.sticker.left, 200);
    assert.equal(validated.sticker.width, 60);
    assert.equal(validated.sticker.height, 100);

    assert.equal(merged.detections[1].source, "vision_reel");
    assert.equal(merged.detections[1].xPercent, 52);
    assert.equal(merged.detections[1].yPercent, 75);
    assert.equal(merged.detections[1].confidence, 0.86);

    assert.deepEqual(merged.summary, {
      totalKept: 2,
      foregroundStickersKept: 1,
      unstickeredReelsKept: 1,
      rejectedBackgroundStickers: 1,
      rejectedFalsePositiveStickers: 1,
      rejectedLowConfidence: 2,
      guardrailExcluded: 2,
      duplicateSkipped: 1,
      crossPhotoDuplicateSkipped: 0,
      overflowCount: 0,
    });
  });

  test("normalizes vision coordinates across manual 90/180/270 rotations and enforces rotated guardrails", () => {
    const photo = { aisle: "B", section: "4", isDetailShot: false, rotation: 90 };
    const merged = mergeHybridAutoPinResults({
      photo,
      sourceWidth: 1000,
      sourceHeight: 800,
      stickerCandidates: [],
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [],
        additionalReels: [
          // Upright (displayX=30, displayY=20) on 90° rotated photo -> EXIF (x=20, y=70)
          { xPercent: 30, yPercent: 20, confidence: 0.9 },
          // Upright right guardrail (displayX=97) -> excluded
          { xPercent: 97, yPercent: 50, confidence: 0.95 },
        ],
      },
      confidenceThreshold: 0.65,
      model: "GPT-4.1",
    });

    assert.equal(merged.rotation, 90);
    assert.equal(merged.detections.length, 1);
    assert.equal(merged.detections[0].xPercent, 20);
    assert.equal(merged.detections[0].yPercent, 70);
    assert.equal(merged.summary.guardrailExcluded, 1);
  });

  test("caps total merged detections at 50 and reports overflow", () => {
    const photo = { aisle: "A", section: null, isDetailShot: false, rotation: 0 };
    const candidates = Array.from({ length: 30 }, (_, i) =>
      makeCandidate(`S${i + 1}`, 100 + (i % 6) * 140, 100 + Math.floor(i / 6) * 160, 40, 60),
    );
    const additionalReels = Array.from({ length: 30 }, (_, i) => ({
      xPercent: 12 + (i % 6) * 15,
      yPercent: 5 + Math.floor(i / 6) * 18,
      confidence: 0.8,
    }));

    const merged = mergeHybridAutoPinResults({
      photo,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: candidates,
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 4,
      visionResult: {
        stickerVerdicts: candidates.map((c) => ({
          candidateId: c.candidateId,
          verdict: "foreground" as const,
          confidence: 0.9,
        })),
        additionalReels,
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    assert.equal(merged.detections.length, MAX_AUTO_PIN_DETECTIONS);
    assert.equal(merged.summary.totalKept, MAX_AUTO_PIN_DETECTIONS);
    assert.equal(merged.summary.foregroundStickersKept, 30);
    assert.equal(merged.summary.unstickeredReelsKept, 20);
    assert.ok(merged.summary.overflowCount >= 4);
  });

  test("detectGreenStickerBlobs and prepareOrientedAutoPinImage align EXIF orientation 6 with manual rotation", async () => {
    // Raw buffer 400x200 with EXIF orientation 6 (90° CW) => EXIF-oriented dimensions are 200x400.
    // Place a green square at raw (x=40..80, y=40..80). After EXIF 90° CW, it lands near
    // EXIF x ≈ 120..160 (60..80%), y ≈ 40..80 (10..20%).
    const greenOverlay = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 0, g: 255, b: 0 } },
    }).png().toBuffer();

    const exifRotatedJpeg = await sharp({
      create: { width: 400, height: 200, channels: 3, background: { r: 210, g: 210, b: 210 } },
    })
      .composite([{ input: greenOverlay, left: 40, top: 40 }])
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 95 })
      .toBuffer();

    const { candidates, sourceWidth, sourceHeight } = await detectGreenStickerBlobs(exifRotatedJpeg, {
      manualRotation: 90,
      applyManualRotation: false,
    });
    assert.equal(sourceWidth, 200);
    assert.equal(sourceHeight, 400);
    assert.equal(candidates.length, 1);
    assert.ok(candidates[0].xPercent > 55 && candidates[0].xPercent < 85);
    assert.ok(candidates[0].yPercent > 8 && candidates[0].yPercent < 25);

    const oriented = await prepareOrientedAutoPinImage(exifRotatedJpeg, 90);
    // EXIF-oriented 200x400 rotated manually by 90° becomes 400x200 upright
    assert.equal(oriented.width, 400);
    assert.equal(oriented.height, 200);

    const { candidates: selected } = selectStickerCandidatesForVision(
      { aisle: "A", section: "1", isDetailShot: false, rotation: 90 },
      candidates,
    );
    assert.equal(selected.length, 1);
    const prompt = buildHybridAutoPinPrompt(
      { aisle: "A", section: "1", isDetailShot: false, rotation: 90 },
      selected,
    );
    assert.match(prompt, /S1:\(/);
    assert.match(prompt, /Active zone guardrail/);
  });

  test("multi-angle section deduplication suppresses overlapping reels across same-section photos and preserves distinct reels", () => {
    const photo1 = { id: 101, aisle: "A", section: "12", isDetailShot: false, parentPhotoId: null, rotation: 0 };
    const photo2 = { id: 102, aisle: " a ", section: "12", isDetailShot: false, parentPhotoId: null, rotation: 0 };
    const otherSectionPhoto = { id: 103, aisle: "A", section: "13", isDetailShot: false, parentPhotoId: null, rotation: 0 };
    const detailPhoto = { id: 104, aisle: "A", section: "12", isDetailShot: true, parentPhotoId: 101, rotation: 0 };

    assert.equal(getAutoPinSectionKey(photo1), getAutoPinSectionKey(photo2));
    assert.notEqual(getAutoPinSectionKey(photo1), getAutoPinSectionKey(otherSectionPhoto));
    assert.equal(getAutoPinSectionKey(detailPhoto), null);
    assert.equal(getAutoPinSectionKey({ aisle: "A", section: null, isDetailShot: false, parentPhotoId: null }), null);

    // Photo 1 sees 3 reels at (20, 35) [green_sticker 0.94], (50, 35) [vision_reel 0.78], (78, 35) [vision_reel 0.85]
    const response1 = mergeHybridAutoPinResults({
      photo: photo1,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: [makeCandidate("S1", 170, 300, 60, 100)], // center (20, 35)
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [{ candidateId: "S1", verdict: "foreground", confidence: 0.94 }],
        additionalReels: [
          { xPercent: 50, yPercent: 35, confidence: 0.78 },
          { xPercent: 78, yPercent: 35, confidence: 0.85 },
        ],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    // Photo 2 captures the same section shifted by (+10%, +2%):
    // - Reel 1 at (30, 37) as vision_reel (0.88) -> loses to Photo 1's green_sticker
    // - Reel 2 at (60, 37) as green_sticker (0.93) -> beats Photo 1's vision_reel
    // - Reel 3 at (88, 37) as vision_reel (0.72) -> loses to Photo 1's higher-confidence vision_reel
    // - Distinct Reel 4 at (22, 78) as vision_reel (0.89) -> preserved!
    const response2 = mergeHybridAutoPinResults({
      photo: photo2,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: [makeCandidate("S1", 570, 320, 60, 100)], // center (60, 37)
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [{ candidateId: "S1", verdict: "foreground", confidence: 0.93 }],
        additionalReels: [
          { xPercent: 30, yPercent: 37, confidence: 0.88 },
          { xPercent: 88, yPercent: 37, confidence: 0.72 },
          { xPercent: 22, yPercent: 78, confidence: 0.89 },
        ],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    // Different section and detail shot at identical coordinates must NOT be deduplicated
    const responseOther = mergeHybridAutoPinResults({
      photo: otherSectionPhoto,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: [],
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [],
        additionalReels: [{ xPercent: 20, yPercent: 35, confidence: 0.9 }],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    const responseDetail = mergeHybridAutoPinResults({
      photo: detailPhoto,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: [],
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [],
        additionalReels: [{ xPercent: 20, yPercent: 35, confidence: 0.9 }],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    const deduped = deduplicateMultiAngleSectionDetections([
      { photo: photo1, response: response1 },
      { photo: photo2, response: response2 },
      { photo: otherSectionPhoto, response: responseOther },
      { photo: detailPhoto, response: responseDetail },
    ]);

    assert.equal(deduped.summary.sectionsDeduplicated, 1);
    assert.equal(deduped.summary.totalCrossPhotoDuplicatesSkipped, 3);
    assert.equal(deduped.summary.totalKept, 6); // 2 on photo1 + 2 on photo2 + 1 other + 1 detail

    // Photo 1 keeps green_sticker at (20,35) and vision_reel at (78,35); loses (50,35) to Photo 2's sticker
    const out1 = deduped.results[0].response;
    assert.equal(out1.detections.length, 2);
    assert.equal(out1.summary.crossPhotoDuplicateSkipped, 1);
    assert.equal(out1.summary.duplicateSkipped, 1);
    assert.equal(out1.summary.foregroundStickersKept, 1);
    assert.equal(out1.summary.unstickeredReelsKept, 1);
    assert.ok(out1.detections.some((d) => d.source === "green_sticker" && d.xPercent === 20));
    assert.ok(out1.detections.some((d) => d.source === "vision_reel" && d.xPercent === 78));

    // Photo 2 keeps green_sticker at (60,37) and distinct vision_reel at (22,78); loses 2 duplicates
    const out2 = deduped.results[1].response;
    assert.equal(out2.detections.length, 2);
    assert.equal(out2.summary.crossPhotoDuplicateSkipped, 2);
    assert.equal(out2.summary.duplicateSkipped, 2);
    assert.equal(out2.summary.foregroundStickersKept, 1);
    assert.equal(out2.summary.unstickeredReelsKept, 1);
    assert.ok(out2.detections.some((d) => d.source === "green_sticker" && d.xPercent === 60));
    assert.ok(out2.detections.some((d) => d.source === "vision_reel" && d.xPercent === 22 && d.yPercent === 78));

    // Other section and detail shot are untouched
    assert.equal(deduped.results[2].response.detections.length, 1);
    assert.equal(deduped.results[2].response.summary.crossPhotoDuplicateSkipped, 0);
    assert.equal(deduped.results[3].response.detections.length, 1);
    assert.equal(deduped.results[3].response.summary.crossPhotoDuplicateSkipped, 0);
  });

  test("deduplicateDetectionsAgainstSiblingSectionPins aligns rotated frames and avoids false single-reel collisions", () => {
    // Sibling photo is rotated 90° CW: EXIF pin at (30, 75) projects to display (25, 30)
    const siblingPhoto = { id: 201, aisle: "B", section: "4", isDetailShot: false, parentPhotoId: null, rotation: 90 };
    const targetPhoto = { id: 202, aisle: "B", section: "4", isDetailShot: false, parentPhotoId: null, rotation: 0 };

    const targetResponse = mergeHybridAutoPinResults({
      photo: targetPhoto,
      sourceWidth: 1000,
      sourceHeight: 1000,
      stickerCandidates: [],
      initialGuardrailExcluded: 0,
      stickerOverflowCount: 0,
      visionResult: {
        stickerVerdicts: [],
        additionalReels: [
          { xPercent: 27, yPercent: 32, confidence: 0.91 }, // within direct radius of rotated sibling pin (25, 30)
          { xPercent: 50, yPercent: 30, confidence: 0.88 }, // distinct reel (25% away, single pin -> no false shift)
        ],
      },
      confidenceThreshold: 0.65,
      model: "Claude-Sonnet-4.6",
    });

    const deduped = deduplicateDetectionsAgainstSiblingSectionPins({
      targetPhoto,
      response: targetResponse,
      siblingPhotos: [
        { photo: siblingPhoto, pins: [{ xPercent: 30, yPercent: 75 }] },
      ],
    });

    assert.equal(deduped.detections.length, 1);
    assert.equal(deduped.detections[0].xPercent, 50);
    assert.equal(deduped.detections[0].yPercent, 30);
    assert.equal(deduped.summary.crossPhotoDuplicateSkipped, 1);
    assert.equal(deduped.summary.duplicateSkipped, 1);
    assert.equal(deduped.summary.totalKept, 1);
  });
});

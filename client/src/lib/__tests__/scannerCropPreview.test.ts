import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createGreenStickerGeometry,
  validateGreenStickerGeometry,
  type GreenStickerGeometry,
} from "../../../../shared/greenStickerGeometry";
import {
  computeCalibratedCanvasDraw,
  computeCalibratedPreviewCrop,
  computeManualPreviewSourceRect,
} from "../scannerCropPreview";

describe("scannerCropPreview calibrated green-sticker math", () => {
  it("matches server/lib/cropPhoto.ts intersection for an unclipped 45-inch reading box", () => {
    const geometry = createGreenStickerGeometry(
      { left: 1875, top: 1425, width: 250, height: 150 },
      4000,
      3000,
      "center-45",
      "rev-1",
    );
    // scale = 50 px/in -> 45-inch reading box = 2250x2250 centered at (2000, 1500)
    const crop = computeCalibratedPreviewCrop(geometry.reading, 4000, 3000, 0);
    assert.ok(crop);
    assert.deepEqual(crop.sourceRect, {
      left: 875,
      top: 375,
      width: 2250,
      height: 2250,
    });
    assert.equal(crop.rotationDegrees, 0);
    assert.equal(crop.rotatedWidth, 2250);
    assert.equal(crop.rotatedHeight, 2250);

    const draw = computeCalibratedCanvasDraw(crop, 180);
    assert.deepEqual(draw, {
      drawWidth: 180,
      drawHeight: 180,
      outputWidth: 180,
      outputHeight: 180,
      rotationDegrees: 0,
    });
  });

  it("clips a 45-inch reading box at photo edges without shifting center and matches floor/ceil bounds", () => {
    const geometry = createGreenStickerGeometry(
      { left: 0, top: 250, width: 250, height: 150 },
      4000,
      3000,
      "edge-45",
      "rev-2",
    );
    // reading: left = -1000, top = -800, width = 2250, height = 2250 -> right = 1250, bottom = 1450
    const crop = computeCalibratedPreviewCrop(geometry.reading, 4000, 3000, 0);
    assert.ok(crop);
    assert.deepEqual(crop.sourceRect, {
      left: 0,
      top: 0,
      width: 1250,
      height: 1450,
    });

    // Fractional bounds must use Math.floor(left/top) and Math.ceil(left+width/top+height)
    // exactly like server/lib/cropPhoto.ts.
    const fractional = computeCalibratedPreviewCrop(
      { left: 10.7, top: 20.2, width: 100.4, height: 200.9 },
      4000,
      3000,
      0,
    );
    assert.ok(fractional);
    assert.deepEqual(fractional.sourceRect, {
      left: 10,
      top: 20,
      width: 102, // ceil(111.1) - floor(10.7) = 112 - 10
      height: 202, // ceil(221.1) - floor(20.2) = 222 - 20
    });
  });

  it("matches server/lib/cropPhoto.ts intersection for legacy 30-inch reading boxes (unclipped and clipped)", () => {
    const legacyUnclipped: GreenStickerGeometry = validateGreenStickerGeometry({
      version: 1,
      regionId: "legacy-center",
      revision: "legacy-rev-1",
      coordinateFrame: "exif-oriented-photo-pixels",
      sourceWidth: 4000,
      sourceHeight: 3000,
      rotationDegrees: 90,
      sticker: { left: 800, top: 800, width: 250, height: 150 },
      scalePixelsPerInch: 50,
      calibrationConfidence: "high",
      needsCorrection: false,
      reading: { left: 175, top: 125, width: 1500, height: 1500 },
      clippedEdges: { top: false, right: false, bottom: false, left: false },
    });

    const unclippedCrop = computeCalibratedPreviewCrop(legacyUnclipped.reading, 4000, 3000, 0);
    assert.ok(unclippedCrop);
    assert.deepEqual(unclippedCrop.sourceRect, {
      left: 175,
      top: 125,
      width: 1500,
      height: 1500,
    });

    // Legacy 30-inch box clipped at bottom-right edge (center = (3800, 2850), side = 1500 -> [3050..4550] x [2100..3600])
    const legacyClipped: GreenStickerGeometry = validateGreenStickerGeometry({
      version: 1,
      regionId: "legacy-edge",
      revision: "legacy-rev-2",
      coordinateFrame: "exif-oriented-photo-pixels",
      sourceWidth: 4000,
      sourceHeight: 3000,
      rotationDegrees: 0,
      sticker: { left: 3675, top: 2775, width: 250, height: 150 },
      scalePixelsPerInch: 50,
      calibrationConfidence: "high",
      needsCorrection: false,
      reading: { left: 3050, top: 2100, width: 1500, height: 1500 },
      clippedEdges: { top: false, right: true, bottom: true, left: false },
    });

    const clippedCrop = computeCalibratedPreviewCrop(legacyClipped.reading, 4000, 3000, 0);
    assert.ok(clippedCrop);
    assert.deepEqual(clippedCrop.sourceRect, {
      left: 3050,
      top: 2100,
      width: 950,
      height: 900,
    });
  });

  it("respects 90/180/270 photo rotations and preserves aspect ratio inside the square preview canvas", () => {
    // Matches server/__tests__/green-sticker-geometry.test.ts:
    // 3000x2000 image, sourceRect { left: -1250, top: -125, width: 2250, height: 2250 }
    // -> intersects [0..1000] x [0..2000] (1000x2000).
    const reading = { left: -1250, top: -125, width: 2250, height: 2250 };

    const crop0 = computeCalibratedPreviewCrop(reading, 3000, 2000, 0);
    assert.ok(crop0);
    assert.deepEqual(crop0.sourceRect, { left: 0, top: 0, width: 1000, height: 2000 });
    assert.equal(crop0.rotatedWidth, 1000);
    assert.equal(crop0.rotatedHeight, 2000);
    assert.deepEqual(computeCalibratedCanvasDraw(crop0, 180), {
      drawWidth: 90,
      drawHeight: 180,
      outputWidth: 90,
      outputHeight: 180,
      rotationDegrees: 0,
    });

    const crop90 = computeCalibratedPreviewCrop(reading, 3000, 2000, 90);
    assert.ok(crop90);
    assert.deepEqual(crop90.sourceRect, { left: 0, top: 0, width: 1000, height: 2000 });
    assert.equal(crop90.rotationDegrees, 90);
    assert.equal(crop90.rotatedWidth, 2000);
    assert.equal(crop90.rotatedHeight, 1000);
    assert.deepEqual(computeCalibratedCanvasDraw(crop90, 180), {
      drawWidth: 90,
      drawHeight: 180,
      outputWidth: 180,
      outputHeight: 90,
      rotationDegrees: 90,
    });

    const crop180 = computeCalibratedPreviewCrop(reading, 3000, 2000, 180);
    assert.ok(crop180);
    assert.equal(crop180.rotationDegrees, 180);
    assert.equal(crop180.rotatedWidth, 1000);
    assert.equal(crop180.rotatedHeight, 2000);

    const crop270 = computeCalibratedPreviewCrop(reading, 3000, 2000, -90);
    assert.ok(crop270);
    assert.equal(crop270.rotationDegrees, 270);
    assert.equal(crop270.rotatedWidth, 2000);
    assert.equal(crop270.rotatedHeight, 1000);
  });

  it("returns null for non-intersecting or invalid calibrated reading boxes", () => {
    assert.equal(
      computeCalibratedPreviewCrop({ left: 4500, top: 0, width: 500, height: 500 }, 4000, 3000, 0),
      null,
    );
    assert.equal(
      computeCalibratedPreviewCrop({ left: 100, top: 100, width: 0, height: 500 }, 4000, 3000, 0),
      null,
    );
    assert.equal(
      computeCalibratedPreviewCrop({ left: Number.NaN, top: 0, width: 500, height: 500 }, 4000, 3000, 0),
      null,
    );
  });

  it("keeps manual zoom/pan source-rect calculation unchanged for non-sticker pins", () => {
    const centered = computeManualPreviewSourceRect(4000, 3000, 50, 50, 0.15, 0, 0);
    assert.deepEqual(centered, {
      left: 1700,
      top: 1275,
      width: 600,
      height: 450,
    });

    // Edge clamping and pan offset behave identically to the previous manual preview
    const pannedEdge = computeManualPreviewSourceRect(4000, 3000, 5, 95, 0.15, -200, 300);
    assert.deepEqual(pannedEdge, {
      left: 0,
      top: 2550,
      width: 600,
      height: 450,
    });
  });
});

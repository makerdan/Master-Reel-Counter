import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import {
  createGreenStickerGeometry,
  validateGreenStickerGeometry,
  type GreenStickerGeometry,
} from "../../shared/greenStickerGeometry";
import { cropPhoto } from "../lib/cropPhoto";

test("3-by-5 sticker calibration produces a centered 2250-pixel (45-inch) reading square in both orientations", () => {
  for (const sticker of [
    { left: 20, top: 30, width: 250, height: 150 },
    { left: 30, top: 20, width: 150, height: 250 },
  ]) {
    const geometry = createGreenStickerGeometry(sticker, 4000, 3000, "region-a", "revision-a");
    assert.equal(geometry.scalePixelsPerInch, 50);
    assert.equal(geometry.reading.width, 2250);
    assert.equal(geometry.reading.height, 2250);
    assert.equal(geometry.reading.left + geometry.reading.width / 2,
      sticker.left + sticker.width / 2);
    assert.equal(geometry.reading.top + geometry.reading.height / 2,
      sticker.top + sticker.height / 2);
    assert.equal(geometry.needsCorrection, false);
    assert.deepEqual(validateGreenStickerGeometry(geometry), geometry);
  }
});

test("reading squares retain their center and report clipping instead of shifting at photo edges", () => {
  const geometry = createGreenStickerGeometry(
    { left: 0, top: 250, width: 250, height: 150 },
    4000, 3000, "edge-region", "revision-a",
  );
  assert.equal(geometry.reading.left, -1000);
  assert.equal(geometry.reading.top, -800);
  assert.equal(geometry.clippedEdges.left, true);
  assert.equal(geometry.clippedEdges.top, true);
  assert.equal(geometry.clippedEdges.right, false);
  assert.equal(geometry.clippedEdges.bottom, false);
  assert.equal(geometry.reading.left + geometry.reading.width / 2, 125);
  assert.equal(geometry.reading.top + geometry.reading.height / 2, 325);
});

test("legacy persisted 30-inch sticker geometry remains valid while tampered legacy bounds are rejected", () => {
  const legacy: GreenStickerGeometry = {
    version: 1,
    regionId: "legacy-region",
    revision: "legacy-revision",
    coordinateFrame: "exif-oriented-photo-pixels",
    sourceWidth: 4000,
    sourceHeight: 3000,
    rotationDegrees: 90,
    sticker: { left: 800, top: 800, width: 250, height: 150 },
    scalePixelsPerInch: 50,
    calibrationConfidence: "high",
    needsCorrection: false,
    // Center is (925, 875). A 30-inch square (1500px) fits inside 4000x3000 with no clipping,
    // whereas the expanded 45-inch square (2250px) would clip the left and top edges.
    reading: { left: 175, top: 125, width: 1500, height: 1500 },
    clippedEdges: { top: false, right: false, bottom: false, left: false },
  };
  assert.deepEqual(validateGreenStickerGeometry(legacy), legacy);

  // Mismatched clippedEdges (e.g. 45-inch clipping flags paired with a 30-inch rect) must be rejected.
  assert.throws(() => validateGreenStickerGeometry({
    ...legacy,
    clippedEdges: { top: true, right: false, bottom: false, left: true },
  }), /calibration is inconsistent/);

  // Arbitrary intermediate sizes (neither 30-inch nor 45-inch) must be rejected.
  assert.throws(() => validateGreenStickerGeometry({
    ...legacy,
    reading: { left: 50, top: 0, width: 1750, height: 1750 },
  }), /calibration is inconsistent/);
});

test("calibrated source crops intersect at the edge and preserve orientation across rotations", async () => {
  const svg = `<svg width="3000" height="2000" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="2000" fill="#cc2020"/>
    <rect x="1000" width="1000" height="2000" fill="#20cc20"/>
    <rect x="2000" width="1000" height="2000" fill="#2020cc"/>
  </svg>`;
  const input = await sharp(Buffer.from(svg)).png().toBuffer();
  const result = await cropPhoto(input, [{
    pinId: 7,
    x: 0,
    y: 50,
    zoomLevel: 1,
    sourceRect: { left: -1250, top: -125, width: 2250, height: 2250 },
    rotationDegrees: 0,
  }, {
    pinId: 8,
    x: 0,
    y: 50,
    zoomLevel: 1,
    sourceRect: { left: -1250, top: -125, width: 2250, height: 2250 },
    rotationDegrees: 90,
  }, {
    pinId: 9,
    x: 95,
    y: 50,
    zoomLevel: 1,
    sourceRect: { left: 2000, top: -125, width: 2250, height: 2250 },
    rotationDegrees: 270,
  }]);
  assert.equal(result.results.length, 3);

  // Unrotated: intersects [0..1000] x [0..2000] -> 1000x2000 -> resized inside 600x600 = 300x600.
  const unrotated = await sharp(Buffer.from(result.results[0].base64, "base64"))
    .raw().toBuffer({ resolveWithObject: true });
  assert.equal(unrotated.info.width, 300);
  assert.equal(unrotated.info.height, 600);
  for (let offset = 0; offset < unrotated.data.length; offset += unrotated.info.channels) {
    assert.ok(unrotated.data[offset] > 100 && unrotated.data[offset + 1] < 100 && unrotated.data[offset + 2] < 100,
      "clipped output contains only the source pixels on the intended left-edge intersection");
  }

  // Rotated 90°: extracted 1000x2000 rotates to 2000x1000 -> resized inside 600x600 = 600x300.
  const rotated = await sharp(Buffer.from(result.results[1].base64, "base64"))
    .raw().toBuffer({ resolveWithObject: true });
  assert.equal(rotated.info.width, 600);
  assert.equal(rotated.info.height, 300);
  for (let offset = 0; offset < rotated.data.length; offset += rotated.info.channels) {
    assert.ok(rotated.data[offset] > 100 && rotated.data[offset + 1] < 100 && rotated.data[offset + 2] < 100,
      "rotated clipped output retains only the intended left-edge pixels");
  }

  // Right-edge crop rotated 270°: extracts [2000..3000] x [0..2000] (blue strip) before rotating.
  const rightEdgeRotated = await sharp(Buffer.from(result.results[2].base64, "base64"))
    .raw().toBuffer({ resolveWithObject: true });
  assert.equal(rightEdgeRotated.info.width, 600);
  assert.equal(rightEdgeRotated.info.height, 300);
  for (let offset = 0; offset < rightEdgeRotated.data.length; offset += rightEdgeRotated.info.channels) {
    assert.ok(rightEdgeRotated.data[offset] < 100 && rightEdgeRotated.data[offset + 1] < 100 && rightEdgeRotated.data[offset + 2] > 100,
      "right-edge rotated crop extracts from EXIF-oriented coordinates before applying rotation");
  }
  assert.equal(result.truncated, false);
});

test("sticker calibration rejects malformed or inconsistent persisted bounds", () => {
  const geometry = createGreenStickerGeometry(
    { left: 100, top: 100, width: 250, height: 150 },
    4000, 3000, "region-a", "revision-a",
  );
  assert.throws(() => validateGreenStickerGeometry({
    ...geometry,
    reading: { ...geometry.reading, left: geometry.reading.left + 2 },
  }), /calibration is inconsistent/);
  assert.throws(() => createGreenStickerGeometry(
    { left: 3990, top: 100, width: 250, height: 150 },
    4000, 3000, "region-b", "revision-b",
  ), /outside the supported photo area/);
});

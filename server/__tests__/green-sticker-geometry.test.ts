import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import {
  createGreenStickerGeometry,
  validateGreenStickerGeometry,
} from "../../shared/greenStickerGeometry";
import { cropPhoto } from "../lib/cropPhoto";

test("3-by-5 sticker calibration produces a centered 1500-pixel reading square in both orientations", () => {
  for (const sticker of [
    { left: 20, top: 30, width: 250, height: 150 },
    { left: 30, top: 20, width: 150, height: 250 },
  ]) {
    const geometry = createGreenStickerGeometry(sticker, 4000, 3000, "region-a", "revision-a");
    assert.equal(geometry.scalePixelsPerInch, 50);
    assert.equal(geometry.reading.width, 1500);
    assert.equal(geometry.reading.height, 1500);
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
  assert.equal(geometry.reading.left, -625);
  assert.equal(geometry.reading.top, -425);
  assert.equal(geometry.clippedEdges.left, true);
  assert.equal(geometry.clippedEdges.top, true);
  assert.equal(geometry.reading.left + geometry.reading.width / 2, 125);
  assert.equal(geometry.reading.top + geometry.reading.height / 2, 325);
});

test("calibrated source crops intersect at the edge before bounded resizing", async () => {
  const svg = `<svg width="3000" height="2000" xmlns="http://www.w3.org/2000/svg">
    <rect width="750" height="2000" fill="#cc2020"/>
    <rect x="750" width="750" height="2000" fill="#20cc20"/>
    <rect x="1500" width="1500" height="2000" fill="#2020cc"/>
  </svg>`;
  const input = await sharp(Buffer.from(svg)).png().toBuffer();
  const result = await cropPhoto(input, [{
    pinId: 7,
    x: 0,
    y: 50,
    zoomLevel: 1,
    sourceRect: { left: -750, top: 250, width: 1500, height: 1500 },
  }]);
  assert.equal(result.results.length, 1);
  const { data, info } = await sharp(Buffer.from(result.results[0].base64, "base64"))
    .raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 300);
  assert.equal(info.height, 600);
  for (let offset = 0; offset < data.length; offset += info.channels) {
    assert.ok(data[offset] > 100 && data[offset + 1] < 100 && data[offset + 2] < 100,
      "clipped output contains only the source pixels on the intended left-edge intersection");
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

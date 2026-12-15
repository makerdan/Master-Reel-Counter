import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import sharp from "sharp";
import { objectStorageClient } from "../replit_integrations/object_storage";
import {
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_UPLOAD_MAX_BYTES,
} from "../lib/imageUpload";

type Context = { baseUrl: string; photoId: number; cleanup(): Promise<void> };

export function registerDetectReceivedTests(buildContext: () => Promise<Context>) {
  test("detect-received bounds stored bytes and pixels and rate-limits before reads", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    let image = Buffer.alloc(IMAGE_UPLOAD_MAX_BYTES + 1);
    let reads = 0;
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => {
          reads++;
          return Readable.from([image]);
        },
      }),
    })) as any);
    const request = () => fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    const oversized = await request();
    assert.equal(oversized.status, 413);

    image = await sharp({
      create: { width: 5000, height: IMAGE_DECODE_MAX_PIXELS / 5000 + 1, channels: 3, background: "red" },
    }).png().toBuffer();
    const tooManyPixels = await request();
    assert.equal(tooManyPixels.status, 413);
    assert.match((await tooManyPixels.json()).message, /20 million pixel/);

    image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 255, b: 0 } },
    }).png().toBuffer();
    const valid = await request();
    assert.equal(valid.status, 200, "failed bounded work must release its slot");
    assert.equal((await valid.json()).detections.length, 1);
    assert.equal((await request()).status, 200);
    assert.equal((await request()).status, 200);
    const limited = await request();
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("Retry-After"));
    assert.equal(reads, 5, "rate-limited requests must not read the stored image");
  });

  test("detect-received rejects overlapping work before loading and releases its slot", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);
    const image = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "green" },
    }).png().toBuffer();
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let reads = 0;
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => {
          reads++;
          return Readable.from((async function* () {
            entered();
            await held;
            yield image;
          })());
        },
      }),
    })) as any);
    const request = () => fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });

    const first = request();
    try {
      await started;
      assert.equal((await request()).status, 429);
      assert.equal(reads, 1, "overlapping work must not start another storage read");
    } finally {
      release();
    }
    assert.equal((await first).status, 200);
    assert.equal((await request()).status, 200, "completed work must release the concurrency slot");
    assert.equal(reads, 2);
  });

  const buildGreenBlobImage = async (
    boxes: Array<{ left: number; top: number; width: number; height: number }>,
  ) => {
    const overlays = await Promise.all(
      boxes.map(async (box) => ({
        input: await sharp({
          create: { width: box.width, height: box.height, channels: 3, background: { r: 0, g: 255, b: 0 } },
        }).png().toBuffer(),
        left: box.left,
        top: box.top,
      })),
    );
    return sharp({
      create: { width: 1000, height: 1000, channels: 3, background: { r: 220, g: 220, b: 220 } },
    })
      .composite(overlays)
      .png()
      .toBuffer();
  };

  test("detect-received excludes left and right scroll-strip blobs on aisle-section photos", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    const patchRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aisle: "A", section: "1", isDetailShot: false, rotation: 0 }),
    });
    assert.equal(patchRes.status, 200);

    const image = await buildGreenBlobImage([
      { left: 10, top: 480, width: 20, height: 40 },   // center x = 2.0% (left guardrail)
      { left: 480, top: 480, width: 40, height: 40 },  // center x = 50.0% (interior)
      { left: 970, top: 480, width: 20, height: 40 },  // center x = 98.0% (right guardrail)
    ]);
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);

    const calibratedRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received?calibrated=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(calibratedRes.status, 200);
    const calibratedBody = await calibratedRes.json();
    assert.equal(calibratedBody.detections.length, 1);
    assert.equal(calibratedBody.guardrailExcludedCount, 2);
    assert.ok(calibratedBody.detections[0].xPercent > 40 && calibratedBody.detections[0].xPercent < 60);

    const uncalibratedRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(uncalibratedRes.status, 200);
    const uncalibratedBody = await uncalibratedRes.json();
    assert.equal(uncalibratedBody.detections.length, 1);
    assert.equal(uncalibratedBody.guardrailExcludedCount, 2);
  });

  test("detect-received aligns guardrail exclusion with rotated aisle-section photos", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    const patchRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aisle: "A", section: "1", isDetailShot: false, rotation: 90 }),
    });
    assert.equal(patchRes.status, 200);

    const image = await buildGreenBlobImage([
      { left: 480, top: 10, width: 40, height: 20 },   // center (50%, 2%) -> rotated 90° displayX = 98% (excluded)
      { left: 480, top: 970, width: 40, height: 20 },  // center (50%, 98%) -> rotated 90° displayX = 2% (excluded)
      { left: 10, top: 480, width: 20, height: 40 },   // center (2%, 50%) -> rotated 90° displayX = 50% (kept)
    ]);
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);

    const calibratedRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received?calibrated=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(calibratedRes.status, 200);
    const calibratedBody = await calibratedRes.json();
    assert.equal(calibratedBody.detections.length, 1);
    assert.equal(calibratedBody.guardrailExcludedCount, 2);
    assert.ok(calibratedBody.detections[0].xPercent < 5);

    const uncalibratedRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(uncalibratedRes.status, 200);
    const uncalibratedBody = await uncalibratedRes.json();
    assert.equal(uncalibratedBody.detections.length, 1);
    assert.equal(uncalibratedBody.guardrailExcludedCount, 2);
    assert.ok(uncalibratedBody.detections[0].xPercent > 40 && uncalibratedBody.detections[0].xPercent < 60);
  });

  test("detect-received exempts detail shots and non-section photos from aisle-section guardrails", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    const image = await buildGreenBlobImage([
      { left: 10, top: 480, width: 20, height: 40 },
      { left: 480, top: 480, width: 40, height: 40 },
      { left: 970, top: 480, width: 20, height: 40 },
    ]);
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);

    // Default fixture photo has section: null (non-section photo) -> exempt
    const nonSectionRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received?calibrated=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(nonSectionRes.status, 200);
    const nonSectionBody = await nonSectionRes.json();
    assert.equal(nonSectionBody.detections.length, 3);
    assert.equal(nonSectionBody.guardrailExcludedCount, 0);

    // Mark as detail shot on aisle section -> still exempt
    const patchRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aisle: "A", section: "1", isDetailShot: true }),
    });
    assert.equal(patchRes.status, 200);

    const detailRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/detect-received?calibrated=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.detections.length, 3);
    assert.equal(detailBody.guardrailExcludedCount, 0);
  });
}

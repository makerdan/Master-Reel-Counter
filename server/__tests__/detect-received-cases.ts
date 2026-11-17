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
}

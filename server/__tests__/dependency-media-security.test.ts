import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { PassThrough } from "node:stream";
import { deflateSync } from "node:zlib";
import express from "express";
import multer from "multer";
import sharp from "sharp";
import { cropPhoto } from "../lib/cropPhoto";
import {
  createImageUpload,
  IMAGE_MULTIPART_FIELD_MAX_BYTES,
  IMAGE_MULTIPART_FIELDS_MAX,
  IMAGE_MULTIPART_MAX_BODY_BYTES,
  IMAGE_MULTIPART_PARTS_MAX,
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_UPLOAD_MAX_BYTES,
  INVALID_IMAGE_CONTENT_MESSAGE,
  InvalidImageContentError,
  releaseImageUploadAdmission,
  validateImageContent,
  withImageUploadAdmission,
} from "../lib/imageUpload";
import { createApiErrorHandler } from "../middlewares/apiErrorHandler";

const consumer = createRequire(new URL("../routes.ts", import.meta.url));
const requirements = { sharp: "0.35.5", multer: "2.5.0" };

function installedVersion(name: string): string {
  let directory = dirname(consumer.resolve(name));
  for (;;) {
    try {
      const metadata = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      if (metadata.name === name) return metadata.version;
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = dirname(directory);
    assert.notEqual(parent, directory, `missing package metadata: ${name}`);
    directory = parent;
  }
}

function assertPatched(name: string, version: string, minimum: string) {
  assert.match(version, /^\d+\.\d+\.\d+$/, "stable releases only");
  const [major, minor, patch] = version.split(".").map(Number);
  const [floorMajor, floorMinor, floorPatch] = minimum.split(".").map(Number);
  assert.equal(major, floorMajor, `${name}: compatible major`);
  if (major === 0) assert.equal(minor, floorMinor, `${name}: compatible minor`);
  assert.ok(minor > floorMinor || (minor === floorMinor && patch >= floorPatch),
    `${name} requires >=${minimum}; found ${version}`);
}

function assertInstalledMulterCopies(directory: string): number {
  let copies = 0;
  if (!existsSync(directory)) return copies;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.name.startsWith("@")) {
      copies += assertInstalledMulterCopies(path);
      continue;
    }
    if (entry.name === "multer") {
      const metadata = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
      // @types/multer shares the directory basename, but is not the parser.
      if (metadata.name === "multer") {
        assertPatched("multer", metadata.version, requirements.multer);
        copies++;
      }
    }
    copies += assertInstalledMulterCopies(join(path, "node_modules"));
  }
  return copies;
}

test("portable locked install resolves only patched Multer copies", { timeout: 180_000 }, () => {
  const directory = mkdtempSync(join(tmpdir(), "multer-locked-install-"));
  try {
    for (const name of ["package.json", "package-lock.json"]) {
      copyFileSync(new URL(`../../${name}`, import.meta.url), join(directory, name));
    }
    const lock = JSON.parse(readFileSync(join(directory, "package-lock.json"), "utf8"));
    assert.equal(lock.packages["node_modules/multer"].resolved,
      `https://registry.npmjs.org/multer/-/multer-${lock.packages["node_modules/multer"].version}.tgz`);
    // Resolution-only clean install; native build compatibility is covered by
    // the existing sharp and full app/browser tests in the installed workspace.
    const installed = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: directory, encoding: "utf8", timeout: 150_000, maxBuffer: 2 * 1024 * 1024,
    });
    assert.ifError(installed.error);
    assert.equal(installed.status, 0, installed.stderr);
    const cleanConsumer = createRequire(join(directory, "consumer.cjs"));
    assertPatched("multer", cleanConsumer("multer/package.json").version, requirements.multer);
    assert.ok(assertInstalledMulterCopies(join(directory, "node_modules")) > 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function multipart(bytes: Buffer, mime = "image/png", field = "file", filename = "exact-original.png") {
  return Buffer.concat([
    Buffer.from(`--fixture\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
    bytes, Buffer.from("\r\n--fixture--\r\n"),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of chunk) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([header, chunk, checksum]);
}

function pngWithDimensions(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

type Outcome = { status: number; body: any };
async function post(url: string, body: Buffer, contentType = "multipart/form-data; boundary=fixture", authenticated = true): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: "POST", headers: { "content-type": contentType, "content-length": body.length,
        ...(authenticated ? { authorization: "Bearer isolated-test-user" } : {}) },
    }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.setTimeout(2_000, () => req.destroy(new Error("fixture request hung")));
    req.on("error", reject);
    req.end(body);
  });
}

async function deadline<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("upload resources did not settle")), 2_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Uses the production parser/policy and public error handler. Storage is a
// disposable in-memory sink, never the application's database or object bucket.
async function withUploadFixture(run: (fixture: {
  url: string;
  blobs: Map<string, Buffer>;
  rows: string[];
  callbacks: () => number;
  removals: () => number;
  startedFile: Promise<void>;
  closedFile: Promise<void>;
  releaseFilter: () => void;
  filterStarted: Promise<void>;
  parserClosed: Promise<void>;
}) => Promise<void>, pendingFilter = false, maxBodyBytes = IMAGE_MULTIPART_MAX_BODY_BYTES) {
  const app = express();
  const upload = createImageUpload(1_024);
  let callbacks = 0;
  let removals = 0;
  const blobs = new Map<string, Buffer>();
  const rows: string[] = [];
  const memory = (upload as any).storage;
  let releaseFilter = () => {};
  let filterStarted!: () => void;
  let parserClosed!: () => void;
  const filterStartedPromise = new Promise<void>(resolve => { filterStarted = resolve; });
  const parserClosedPromise = new Promise<void>(resolve => { parserClosed = resolve; });
  if (pendingFilter) {
    const originalFilter = (upload as any).fileFilter;
    (upload as any).fileFilter = (req: any, file: any, cb: any) => {
      // Only the first request parks; later requests use the real MIME policy.
      (upload as any).fileFilter = originalFilter;
      releaseFilter = () => originalFilter(req, file, cb);
      filterStarted();
    };
    (upload as any).streamHandler = (req: any, parser: any) => {
      parser.once("close", parserClosed);
      req.pipe(parser);
    };
  }
  let started!: () => void;
  let closed!: () => void;
  const startedFile = new Promise<void>(resolve => { started = resolve; });
  const closedFile = new Promise<void>(resolve => { closed = resolve; });
  const handle = memory._handleFile.bind(memory);
  memory._handleFile = (req: any, file: any, cb: any) => {
    started();
    file.stream.once("close", closed);
    handle(req, file, cb);
  };
  const remove = memory._removeFile.bind(memory);
  memory._removeFile = (req: any, file: any, cb: any) => {
    removals++;
    remove(req, file, cb);
  };
  // Isolated fixture identity, not a replacement for real Clerk/browser coverage.
  app.use((req, res, next) => {
    if (req.headers.authorization !== "Bearer isolated-test-user") {
      res.status(401).json({ message: "Unauthorized" });
    } else next();
  });
  app.post("/", withImageUploadAdmission(upload.single("file"), maxBodyBytes), async (req: any, res) => {
    callbacks++;
    try {
      if (!req.file) return res.status(400).json({ rejected: req._rejectedMimetype ?? "missing" });
      const verified = await validateImageContent(req.file.buffer, req.file.mimetype);
      // Same rotate/resize/encode order as the avatar handler. Direct upload
      // stores its original bytes only after the production content gate passes.
      const output = await sharp(req.file.buffer).rotate()
        .resize(256, 256, { fit: "cover", position: "center" }).jpeg({ quality: 85 }).toBuffer();
      blobs.set(req.file.originalname, output);
      rows.push(req.file.originalname);
      res.json({
        name: req.file.originalname,
        size: req.file.size,
        mimetype: req.file.mimetype,
        contentType: verified.contentType,
        extension: verified.extension,
      });
    } catch {
      res.status(400).json({ message: INVALID_IMAGE_CONTENT_MESSAGE });
    } finally {
      releaseImageUploadAdmission(req);
    }
  });
  app.use(createApiErrorHandler(() => {}));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    await run({ url, blobs, rows, callbacks: () => callbacks, removals: () => removals,
      startedFile, closedFile, releaseFilter: () => releaseFilter(),
      filterStarted: filterStartedPromise, parserClosed: parserClosedPromise });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

describe("image dependency security and compatibility", { timeout: 20_000 }, () => {
  test("consumer-resolved versions and every lockfile copy are patched", () => {
    const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    for (const [name, minimum] of Object.entries(requirements)) {
      const installed = installedVersion(name);
      assertPatched(name, installed, minimum);
      assert.equal(lock.packages[""].dependencies[name], pkg.dependencies[name]);
      const copies = Object.entries(lock.packages).filter(([key]) => key.endsWith(`node_modules/${name}`));
      assert.ok(copies.length > 0);
      for (const [key, metadata] of copies) {
        const version = (metadata as { version: string }).version;
        assertPatched(name, version, minimum);
        assert.equal(JSON.parse(readFileSync(new URL(`../../${key}/package.json`, import.meta.url), "utf8")).version, version);
      }
    }
    assert.equal(sharp.versions.sharp, installedVersion("sharp"));
    assert.ok(sharp.versions.vips, "native image library must load");
    assert.ok(assertInstalledMulterCopies(join(process.cwd(), "node_modules")) > 0,
      "include nested or extraneous installed copies, not only lockfile entries");
    const sandbox = JSON.parse(readFileSync(new URL("../../artifacts/mockup-sandbox/package-lock.json", import.meta.url), "utf8"));
    for (const [key, metadata] of Object.entries(sandbox.packages)) {
      if (key.endsWith("node_modules/multer")) {
        assertPatched("multer", (metadata as { version: string }).version, requirements.multer);
      }
    }
    assertInstalledMulterCopies(join(process.cwd(), "artifacts/mockup-sandbox/node_modules"));
  });

  test("version guard rejects the affected releases without installing them", () => {
    assert.throws(() => assertPatched("sharp", "0.35.4", requirements.sharp), /requires >=0.35.5/);
    for (const affected of ["2.0.0", "2.3.0", "2.4.0"]) {
      assert.throws(() => assertPatched("multer", affected, requirements.multer), /requires >=2.5.0/);
    }
    assert.throws(() => assertPatched("sharp", "0.35.5-rc.1", requirements.sharp), /stable/);
  });

  test("pending asynchronous fileFilter cannot resume storage after request teardown", () => {
    // An unhandled parser error in a vulnerable version must fail only this
    // bounded child, not crash or hang the parent test worker.
    const result = spawnSync(process.execPath, [
      new URL("../../scripts/__tests__/fixtures/multer-pending-filter.mjs", import.meta.url).pathname,
    ], { timeout: 8_000, encoding: "utf8", maxBuffer: 64 * 1024 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /pending-filter-teardown:ok/);
  });

  test("production memory-storage and byte-limit defaults remain unchanged", () => {
    assert.equal(IMAGE_UPLOAD_MAX_BYTES, 50 * 1024 * 1024);
    assert.equal((createImageUpload() as any).limits.fileSize, IMAGE_UPLOAD_MAX_BYTES);
    assert.equal((createImageUpload() as any).limits.fields, IMAGE_MULTIPART_FIELDS_MAX);
    assert.equal((createImageUpload() as any).limits.parts, IMAGE_MULTIPART_PARTS_MAX);
    assert.equal((createImageUpload() as any).limits.fieldSize, IMAGE_MULTIPART_FIELD_MAX_BYTES);
    assert.equal((createImageUpload() as any).storage.constructor.name, "MemoryStorage");
    assert.equal(IMAGE_MULTIPART_FIELDS_MAX, 4);
    assert.equal(IMAGE_MULTIPART_PARTS_MAX, 5);
    assert.equal(IMAGE_MULTIPART_MAX_BODY_BYTES, IMAGE_UPLOAD_MAX_BYTES + 256 * 1024);
  });

  test("multipart parser bounds field counts and chunked aggregate request bytes", async () => {
    await withUploadFixture(async ({ url, callbacks }) => {
      const fields = Array.from({ length: IMAGE_MULTIPART_FIELDS_MAX + 1 }, (_, index) =>
        `--fixture\r\nContent-Disposition: form-data; name="field${index}"\r\n\r\nvalue\r\n`,
      ).join("") + "--fixture--\r\n";
      const tooManyFields = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer isolated-test-user",
          "Content-Type": "multipart/form-data; boundary=fixture",
        },
        body: fields,
      });
      assert.equal(tooManyFields.status, 400);
      await tooManyFields.arrayBuffer();
      assert.equal(callbacks(), 0, "field-count overflow never reaches upload work");

      const largeField = Buffer.from(
        `--fixture\r\nContent-Disposition: form-data; name="notes"\r\n\r\n${"x".repeat(3_000)}\r\n--fixture--\r\n`,
      );
      const streamedResponse = new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
        const request = http.request(url, {
          method: "POST",
          headers: {
            Authorization: "Bearer isolated-test-user",
            "Content-Type": "multipart/form-data; boundary=fixture",
          },
        }, response => {
          const chunks: Buffer[] = [];
          response.on("data", chunk => chunks.push(Buffer.from(chunk)));
          response.on("end", () => resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks),
          }));
        });
        request.on("error", reject);
        request.end(largeField);
      });
      const streamed = await streamedResponse;
      assert.equal(streamed.status, 413);
      assert.match(streamed.body.toString("utf8"), /Multipart request body is too large/);
      assert.equal(callbacks(), 0, "streamed aggregate overflow never reaches upload work");

      const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "green" } }).png().toBuffer();
      const valid = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer isolated-test-user",
          "Content-Type": "multipart/form-data; boundary=fixture",
        },
        body: multipart(png),
      });
      assert.equal(valid.status, 200, "the admission slot recovers after both parser limits reject");
      assert.equal(callbacks(), 1);
    }, false, 2_048);
  });

  test("pending asynchronous filter resumed after teardown cannot emit an unhandled parser error", async () => {
    // Reproduces upstream 80a2d9d ordering: a truncated second part rejects
    // while the first filter parks busboy's write. Do not attach an error
    // listener: doing so would hide the exact pre-2.5.0 crash.
    const req = new PassThrough() as PassThrough & { headers: Record<string, string | number>; files?: unknown[] };
    const rejected = new Error("file rejected");
    let release!: multer.FileFilterCallback;
    let parser: any;
    let nextCalls = 0;
    let storageCalls = 0;
    const streams: any[] = [];
    const body = [
      "--fixture", 'Content-Disposition: form-data; name="first"; filename="first.png"',
      "Content-Type: image/png", "", "a", "--fixture",
      'Content-Disposition: form-data; name="second"; filename="second.png"',
      "Content-Type: image/png", "", "b",
    ].join("\r\n");
    req.headers = { "content-type": "multipart/form-data; boundary=fixture", "content-length": Buffer.byteLength(body) };
    const upload = multer({
      fileHwm: 1,
      storage: {
        _handleFile() { storageCalls++; },
        _removeFile(_req: any, _file: any, cb: any) { cb(null); },
      },
      streamHandler(request: any, busboy: any) {
        parser = busboy;
        parser.on("file", (_name: string, stream: any) => streams.push(stream));
        request.pipe(parser);
      },
      fileFilter(_req: any, file: any, cb: multer.FileFilterCallback) {
        if (file.fieldname === "first") release = cb;
        else req.once("end", () => setImmediate(() => cb(rejected)));
      },
    } as any).any();
    try {
      await deadline(new Promise<void>((resolve, reject) => {
        upload(req as any, null as any, error => {
          nextCalls++;
          try { assert.equal(error, rejected); } catch (err) { reject(err); return; }
          setImmediate(() => {
            parser.once("close", resolve);
            release(null, true);
          });
        });
        req.end(body);
      }));
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(nextCalls, 1);
      assert.equal(storageCalls, 0, "late callback must never enter storage");
      assert.deepEqual(req.files, [], "no temporary file placeholders remain");
      assert.equal(parser.destroyed, true);
      assert.equal(streams.length, 2);
      assert.ok(streams.every(stream => stream.destroyed), "all owned streams closed");
    } finally {
      req.destroy();
      parser?.destroy();
    }
  });

  test("client teardown during a pending filter releases resources and allows a later authenticated upload", async () => {
    await withUploadFixture(async fixture => {
      const request = http.request(fixture.url, { method: "POST", headers: {
        authorization: "Bearer isolated-test-user",
        "content-type": "multipart/form-data; boundary=fixture", "content-length": 4096,
      } });
      const closed = new Promise<void>((resolve, reject) => {
        request.once("close", resolve);
        request.on("error", error => {
          if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error);
        });
      });
      try {
        request.write(multipart(Buffer.alloc(128)).subarray(0, -17));
        await deadline(fixture.filterStarted);
        request.destroy();
        await deadline(Promise.all([closed, fixture.parserClosed]));
        fixture.releaseFilter();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(fixture.callbacks(), 0);
        assert.equal(fixture.blobs.size, 0);
        assert.deepEqual(fixture.rows, []);
        const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
        assert.equal((await post(fixture.url, multipart(png), undefined, false)).status, 401);
        assert.equal(fixture.blobs.size, 0);
        assert.equal((await post(fixture.url, multipart(png))).status, 200);
        assert.equal(fixture.blobs.size, 1);
        assert.deepEqual(fixture.rows, ["exact-original.png"]);
      } finally {
        request.destroy();
      }
    }, true);
  });

  for (const format of ["jpeg", "png", "webp"] as const) {
    test(`${format}: multipart keeps original name and MIME, conversion and crops decode`, async () => {
      const source = await sharp({
        create: { width: 40, height: 24, channels: 3, background: "#c74423" },
      })[format]().toBuffer();
      const metadata = await sharp(source).metadata();
      assert.equal(metadata.width, 40);
      assert.equal(metadata.height, 24);
      const rotated = await sharp(source).rotate(90).toBuffer({ resolveWithObject: true });
      assert.equal(rotated.info.width, 24);
      assert.equal(rotated.info.height, 40);
      const thumbnail = await sharp(source).resize(20, 20, { fit: "inside" }).jpeg().toBuffer();
      const thumbMeta = await sharp(thumbnail).metadata();
      assert.equal(thumbMeta.width, 20);
      assert.equal(thumbMeta.height, 12);
      const crops = await cropPhoto(source, [{ pinId: 7, x: 100, y: 0, zoomLevel: 0.5 }]);
      assert.equal(crops.truncated, false);
      assert.equal(crops.skippedCount, 0);
      assert.equal(crops.results[0].pinId, 7);
      const crop = await sharp(Buffer.from(crops.results[0].base64, "base64")).metadata();
      assert.equal(crop.format, "jpeg");
      assert.equal(crop.width, 20);
      assert.equal(crop.height, 12);
      await withUploadFixture(async fixture => {
        const response = await post(fixture.url, multipart(source, `image/${format}`));
        assert.equal(response.status, 200);
        assert.deepEqual(response.body, {
          name: "exact-original.png",
          size: source.length,
          mimetype: `image/${format}`,
          contentType: `image/${format}`,
          extension: format === "jpeg" ? ".jpg" : `.${format}`,
        });
        assert.deepEqual(fixture.rows, ["exact-original.png"]);
        assert.equal(fixture.blobs.size, 1);
        const avatar = await sharp(fixture.blobs.get("exact-original.png")!).metadata();
        assert.equal(avatar.width, 256);
        assert.equal(avatar.height, 256);
        assert.equal(avatar.format, "jpeg");
      });
    });
  }

  test("EXIF auto-rotation swaps dimensions and strips orientation", async () => {
    const source = await sharp({ create: { width: 40, height: 24, channels: 3, background: "#123456" } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const rotated = await sharp(source).rotate().toBuffer();
    const metadata = await sharp(rotated).metadata();
    assert.equal(metadata.width, 24);
    assert.equal(metadata.height, 40);
    assert.equal(metadata.orientation, undefined);
  });

  test("small trusted SVG fixture still decodes with the patched native library", async () => {
    const output = await sharp(Buffer.from('<svg width="4" height="3" xmlns="http://www.w3.org/2000/svg"><rect width="4" height="3" fill="red"/></svg>'))
      .png().toBuffer();
    assert.equal((await sharp(output).metadata()).width, 4);
  });

  test("malformed multipart and unexpected fields never reach persistence", async () => {
    await withUploadFixture(async fixture => {
      for (const [body, type] of [
        [Buffer.from("--fixture\r\ninvalid"), "multipart/form-data; boundary=fixture"],
        [Buffer.from("not a multipart body"), "multipart/form-data"],
        [multipart(Buffer.from("bytes"), "image/png", "unexpected"), "multipart/form-data; boundary=fixture"],
      ] as const) {
        const result = await post(fixture.url, body, type);
        assert.ok(result.status >= 400);
      }
      assert.equal(fixture.callbacks(), 0);
      assert.equal(fixture.blobs.size, 0);
      assert.deepEqual(fixture.rows, []);
    });
  });

  test("unsupported multipart MIME types are rejected without side effects", async () => {
    await withUploadFixture(async fixture => {
      for (const mime of ["image/svg+xml", "image/gif", "application/octet-stream"]) {
        const result = await post(fixture.url, multipart(Buffer.from("untrusted"), mime));
        assert.equal(result.status, 400);
        assert.equal(result.body.rejected, mime);
      }
      assert.equal(fixture.blobs.size, 0);
      assert.deepEqual(fixture.rows, []);
    });
  });

  test("bytes above the limit are rejected and partial memory files are removed", async () => {
    await withUploadFixture(async fixture => {
      for (const size of [1_025, 4_096]) {
        const result = await post(fixture.url, multipart(Buffer.alloc(size)));
        assert.equal(result.status, 413);
      }
      assert.equal(fixture.callbacks(), 0);
      assert.equal(fixture.removals(), 2);
      assert.equal(fixture.blobs.size, 0);
      assert.deepEqual(fixture.rows, []);
    });
  });

  test("valid images just below and exactly at the configured limit succeed", async () => {
    const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
    for (const size of [1_023, 1_024]) {
      await withUploadFixture(async fixture => {
        const padded = Buffer.concat([png, Buffer.alloc(size - png.length)]);
        const result = await post(fixture.url, multipart(padded));
        assert.equal(result.status, 200);
        assert.equal(result.body.size, size);
        assert.equal(fixture.blobs.size, 1);
        assert.deepEqual(fixture.rows, ["exact-original.png"]);
      });
    }
  });

  test("production content gate rejects deceptive and malformed images before persistence", async () => {
    const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
    const jpeg = await sharp({ create: { width: 4, height: 3, channels: 3, background: "blue" } }).jpeg().toBuffer();
    const webp = await sharp({ create: { width: 4, height: 3, channels: 3, background: "green" } }).webp().toBuffer();
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00");
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>');
    const oversized = pngWithDimensions(5_000, 5_000);
    assert.equal(IMAGE_DECODE_MAX_PIXELS, 20_000_000);
    await assert.rejects(
      sharp(oversized, { limitInputPixels: IMAGE_DECODE_MAX_PIXELS }).metadata(),
      /pixel limit/i,
    );

    const invalidInputs = [
      ["arbitrary bytes", Buffer.from("not an image"), "image/png"],
      ["SVG disguised as PNG", svg, "image/png"],
      ["GIF disguised as PNG", gif, "image/png"],
      ["JPEG declared as PNG", jpeg, "image/png"],
      ["PNG declared as WebP", png, "image/webp"],
      ["WebP declared as JPEG", webp, "image/jpeg"],
      ["zero bytes", Buffer.alloc(0), "image/png"],
      ["short signature", png.subarray(0, 8), "image/png"],
      ["truncated image", png.subarray(0, png.length - 8), "image/png"],
      ["corrupt payload with valid signature", Buffer.concat([png.subarray(0, 32), Buffer.alloc(24, 0xff)]), "image/png"],
      ["decoder pixel limit", oversized, "image/png"],
    ] as const;

    for (const [name, bytes, mime] of invalidInputs) {
      await assert.rejects(validateImageContent(bytes, mime), (error: unknown) => {
        assert.ok(error instanceof InvalidImageContentError, name);
        assert.equal(error.message, INVALID_IMAGE_CONTENT_MESSAGE);
        return true;
      });
      await withUploadFixture(async fixture => {
        const response = await post(fixture.url, multipart(bytes, mime, "file", "renamed-valid.png"));
        assert.equal(response.status, 400, name);
        assert.deepEqual(response.body, { message: INVALID_IMAGE_CONTENT_MESSAGE }, name);
        assert.equal(fixture.callbacks(), 1, "the upload handler must reach the shared content gate");
        assert.equal(fixture.blobs.size, 0);
        assert.deepEqual(fixture.rows, []);
      });
    }
  });

  test("valid JPEG, PNG and WebP return trusted facts while retaining upload bytes", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const bytes = await sharp({
        create: { width: 9, height: 7, channels: 3, background: "#5a7640" },
      })[format]().toBuffer();
      const contentType = `image/${format}`;
      const verified = await validateImageContent(bytes, contentType);
      assert.deepEqual(verified, {
        format,
        contentType,
        extension: format === "jpeg" ? ".jpg" : `.${format}`,
      });
      await withUploadFixture(async fixture => {
        const response = await post(fixture.url, multipart(bytes, contentType, "file", "misleading.svg"));
        assert.equal(response.status, 200);
        assert.equal(response.body.name, "misleading.svg");
        assert.equal(response.body.contentType, contentType);
        assert.equal(response.body.extension, verified.extension);
        assert.equal(fixture.blobs.size, 1);
        assert.deepEqual(fixture.rows, ["misleading.svg"]);
      });
    }
  });

  test("corrupt allowed image is a safe client error before storage; crop rejects too", async () => {
    const corrupt = Buffer.from("not an image");
    await assert.rejects(cropPhoto(corrupt, [{ pinId: 1, x: 50, y: 50, zoomLevel: 1 }]));
    await withUploadFixture(async fixture => {
      const response = await post(fixture.url, multipart(corrupt));
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { message: INVALID_IMAGE_CONTENT_MESSAGE });
      assert.equal(fixture.blobs.size, 0);
      assert.deepEqual(fixture.rows, []);
    });
  });

  test("aborting an in-flight multipart request closes it without persistence", async () => {
    await withUploadFixture(async fixture => {
      await new Promise<void>((resolve, reject) => {
        const req = http.request(fixture.url, {
          method: "POST",
          headers: { authorization: "Bearer isolated-test-user",
            "content-type": "multipart/form-data; boundary=fixture", "content-length": 4_096 },
        });
        req.on("error", error => {
          if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error);
        });
        req.on("close", resolve);
        req.setTimeout(2_000, () => req.destroy(new Error("abort fixture hung")));
        req.flushHeaders();
        req.write(multipart(Buffer.alloc(128)).subarray(0, -17));
        void fixture.startedFile.then(() => req.destroy()).catch(reject);
      });
      // Observe actual parser stream cleanup, not a fixed sleep or a client-only
      // abort that could happen before the server receives any upload bytes.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          fixture.closedFile,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("aborted file stream did not close")), 2_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      assert.equal(fixture.callbacks(), 0);
      assert.equal(fixture.blobs.size, 0);
      assert.deepEqual(fixture.rows, []);
      assert.equal((await post(fixture.url, multipart(Buffer.from("bad"), "image/svg+xml"))).status, 400,
        "server remains responsive after abort");
    });
  });
});

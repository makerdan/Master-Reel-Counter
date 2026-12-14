import type { Request, RequestHandler } from "express";
import multer from "multer";
import sharp from "sharp";
import { Transform } from "node:stream";

export const IMAGE_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const IMAGE_MULTIPART_FIELD_MAX_BYTES = 8 * 1024;
export const IMAGE_MULTIPART_FIELDS_MAX = 4;
export const IMAGE_MULTIPART_PARTS_MAX = IMAGE_MULTIPART_FIELDS_MAX + 1;
export const IMAGE_MULTIPART_MAX_BODY_BYTES = IMAGE_UPLOAD_MAX_BYTES + 256 * 1024;
export const IMAGE_DECODE_MAX_PIXELS = 20_000_000;
export const IMAGE_DECODE_TIMEOUT_SECONDS = 10;
export const IMAGE_STORAGE_WRITE_TIMEOUT_MS = 10_000;
// A single admitted request bounds native decoding to one 20 MP image at a time.
export const IMAGE_UPLOAD_CONCURRENCY_LIMIT = 1;
export const IMAGE_UPLOAD_BUSY_MESSAGE = "Image uploads are busy. Please retry shortly.";
export const INVALID_IMAGE_CONTENT_MESSAGE =
  "Invalid image content. Upload an intact JPEG, PNG, or WebP image with a matching content type.";

const IMAGE_FORMATS = {
  jpeg: { contentType: "image/jpeg", extension: ".jpg" },
  png: { contentType: "image/png", extension: ".png" },
  webp: { contentType: "image/webp", extension: ".webp" },
} as const;
const ALLOWED_IMAGE_MIMETYPES = new Set<string>(
  Object.values(IMAGE_FORMATS).map(({ contentType }) => contentType),
);

export class InvalidImageContentError extends Error {
  constructor() {
    super(INVALID_IMAGE_CONTENT_MESSAGE);
    this.name = "InvalidImageContentError";
  }
}

type ImageUploadAdmissionRequest = Request & {
  _releaseImageUploadAdmission?: () => void;
  _imageUploadSignal?: AbortSignal;
};

let activeImageUploads = 0;

function acquireImageUploadAdmission(): (() => void) | undefined {
  if (activeImageUploads >= IMAGE_UPLOAD_CONCURRENCY_LIMIT) return undefined;

  activeImageUploads++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeImageUploads--;
  };
}

/**
 * Holds one process-wide image-upload slot from before multipart buffering
 * through the route's response, preventing bursts from multiplying decode
 * memory or memoryStorage buffers.
 */
export function withImageUploadAdmission(
  uploadParser: RequestHandler,
  maxBodyBytes = IMAGE_MULTIPART_MAX_BODY_BYTES,
): RequestHandler {
  return (req, res, next) => {
    const releaseSlot = acquireImageUploadAdmission();
    if (!releaseSlot) {
      return res.status(503).json({ message: IMAGE_UPLOAD_BUSY_MESSAGE });
    }

    const admittedReq = req as ImageUploadAdmissionRequest;
    const originalPipe = req.pipe;
    const controller = new AbortController();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseSlot();
      req.pipe = originalPipe;
      req.off("aborted", abortRequest);
      res.off("close", abortResponse);
    };
    const abortUpload = (reason: Error) => {
      if (!controller.signal.aborted) controller.abort(reason);
      releaseImageUploadAdmission(req);
    };
    const abortRequest = () => abortUpload(new Error("Image upload request was aborted"));
    const abortResponse = () => {
      if (!res.writableEnded) abortUpload(new Error("Image upload response was closed"));
    };
    admittedReq._releaseImageUploadAdmission = release;
    admittedReq._imageUploadSignal = controller.signal;
    req.once("aborted", abortRequest);
    res.once("close", abortResponse);

    let bodyLimitExceeded = false;
    if (req.is("multipart/form-data")) {
      const contentLength = Number(req.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
        releaseImageUploadAdmission(req);
        res.status(413).json({ message: "Multipart request body is too large." });
        res.once("finish", () => req.destroy());
        return;
      }

      let receivedBytes = 0;
      req.pipe = function (destination: NodeJS.WritableStream, options?: { end?: boolean }) {
        const limiter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            receivedBytes += chunk.length;
            if (receivedBytes > maxBodyBytes) {
              bodyLimitExceeded = true;
              req.unpipe(limiter);
              req.pause();
              const error = Object.assign(new Error("Multipart request body is too large."), {
                type: "entity.too.large",
              });
              (destination as any).destroy(error);
              res.status(413).json({ message: "Multipart request body is too large." });
              res.once("finish", () => req.destroy());
              callback();
              return;
            }
            callback(null, chunk);
          },
        });
        limiter.on("error", () => {});
        originalPipe.call(req, limiter);
        limiter.pipe(destination, options);
        return destination as any;
      } as typeof req.pipe;
    }

    uploadParser(req, res, (error?: unknown) => {
      if (bodyLimitExceeded || res.headersSent) {
        releaseImageUploadAdmission(req);
        return;
      }
      if (error) {
        releaseImageUploadAdmission(req);
        return next(error);
      }
      return next();
    });
  };
}

export function releaseImageUploadAdmission(req: Request): void {
  const admittedReq = req as ImageUploadAdmissionRequest;
  admittedReq._releaseImageUploadAdmission?.();
  delete admittedReq._releaseImageUploadAdmission;
  delete admittedReq._imageUploadSignal;
}

export function getImageUploadSignal(req: Request): AbortSignal | undefined {
  return (req as ImageUploadAdmissionRequest)._imageUploadSignal;
}

/**
 * Runs one cancellable upload operation with a deadline and optional request
 * cancellation. The underlying I/O receives the same signal as the deadline.
 */
export async function runBoundedImageUploadOperation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
  timeoutMs = IMAGE_STORAGE_WRITE_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const aborted = new Promise<never>((_resolve, reject) => {
    if (controller.signal.aborted) {
      reject(controller.signal.reason ?? new Error("Image upload operation was cancelled"));
      return;
    }
    controller.signal.addEventListener("abort", () => {
      reject(controller.signal.reason ?? new Error("Image upload operation was cancelled"));
    }, { once: true });
  });

  timeout = setTimeout(() => {
    controller.abort(new Error("Image upload storage operation timed out"));
  }, timeoutMs);
  try {
    return await Promise.race([
      Promise.resolve().then(() => operation(controller.signal)),
      aborted,
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

export interface ValidatedImageContent {
  format: keyof typeof IMAGE_FORMATS;
  contentType: (typeof IMAGE_FORMATS)[keyof typeof IMAGE_FORMATS]["contentType"];
  extension: (typeof IMAGE_FORMATS)[keyof typeof IMAGE_FORMATS]["extension"];
}

const PNG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return crc >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ PNG_CRC_TABLE[(crc ^ byte) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertCompletePng(bytes: Buffer): void {
  let offset = 8;
  let sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const dataLength = bytes.readUInt32BE(offset);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > bytes.length) throw new InvalidImageContentError();
    const chunkType = bytes.toString("ascii", offset + 4, offset + 8);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + dataLength);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + dataLength)) !== expectedCrc) {
      throw new InvalidImageContentError();
    }
    if (chunkType === "IEND") {
      if (dataLength !== 0) throw new InvalidImageContentError();
      sawEnd = true;
      break;
    }
    offset = chunkEnd;
  }
  if (!sawEnd) throw new InvalidImageContentError();
}

function assertCompleteContainer(bytes: Buffer, format: keyof typeof IMAGE_FORMATS): void {
  if (format === "png") {
    assertCompletePng(bytes);
    return;
  }
  if (format === "jpeg") {
    if (
      bytes.length < 4 ||
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8 ||
      bytes[bytes.length - 2] !== 0xff ||
      bytes[bytes.length - 1] !== 0xd9
    ) {
      throw new InvalidImageContentError();
    }
    return;
  }

  if (
    bytes.length < 20 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP" ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  ) {
    throw new InvalidImageContentError();
  }
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new InvalidImageContentError();
    const chunkLength = bytes.readUInt32LE(offset + 4);
    const next = offset + 8 + chunkLength + (chunkLength % 2);
    if (next > bytes.length) throw new InvalidImageContentError();
    offset = next;
  }
}

/**
 * Confirms both Sharp's detected container and a complete bounded raster decode.
 * The resized output remains one pixel; original upload bytes are untouched.
 */
export async function validateImageContent(
  bytes: Buffer,
  declaredContentType: string,
): Promise<ValidatedImageContent> {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new InvalidImageContentError();
  }

  const declaredFormat = Object.entries(IMAGE_FORMATS).find(
    ([, details]) => details.contentType === declaredContentType,
  )?.[0] as keyof typeof IMAGE_FORMATS | undefined;
  if (!declaredFormat) throw new InvalidImageContentError();

  const decoderOptions = {
    failOn: "warning" as const,
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  };

  try {
    const metadata = await sharp(bytes, decoderOptions)
      .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
      .metadata();
    if (
      metadata.format !== declaredFormat ||
      !Number.isSafeInteger(metadata.width) ||
      !Number.isSafeInteger(metadata.height) ||
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > IMAGE_DECODE_MAX_PIXELS
    ) {
      throw new InvalidImageContentError();
    }

    assertCompleteContainer(bytes, declaredFormat);
    await sharp(bytes, decoderOptions)
      .resize({ width: 1, height: 1, fit: "inside" })
      .raw()
      .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
      .toBuffer();
  } catch (error) {
    if (error instanceof InvalidImageContentError) throw error;
    throw new InvalidImageContentError();
  }

  const verified = IMAGE_FORMATS[declaredFormat];
  return {
    format: declaredFormat,
    contentType: verified.contentType,
    extension: verified.extension,
  };
}

// The optional limit permits small, isolated boundary fixtures. Production uses
// the unchanged 50 MiB default, memory storage and route-owned MIME errors.
export function createImageUpload(maxBytes = IMAGE_UPLOAD_MAX_BYTES) {
  const imageFileFilter: multer.Options["fileFilter"] = (req: any, file, cb) => {
    if (ALLOWED_IMAGE_MIMETYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      req._rejectedMimetype = file.mimetype;
      cb(null, false);
    }
  };
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      fieldNameSize: 100,
      fieldSize: IMAGE_MULTIPART_FIELD_MAX_BYTES,
      fields: IMAGE_MULTIPART_FIELDS_MAX,
      files: 1,
      parts: IMAGE_MULTIPART_PARTS_MAX,
      headerPairs: 16,
    },
    fileFilter: imageFileFilter,
  });
}

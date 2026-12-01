import type { Readable } from "node:stream";
import sharp from "sharp";

export const PDF_PHOTO_READ_TIMEOUT_MS = 10_000;
const MAX_PHOTO_BYTES = 64 * 1024 * 1024;

export class PdfPhotoError extends Error {
  readonly photoId: number;

  constructor(photoId: number) {
    super(`Could not load report photo ${photoId}. Retry the export; if it still fails, replace or remove that photo before exporting.`);
    this.name = "PdfPhotoError";
    this.photoId = photoId;
  }
}

export type PdfPhotoSource = (signal: AbortSignal) => Readable | Promise<Readable>;

// The source must honor the signal during setup as well as body transfer.
// Destroying a wrapper stream alone does not cancel SDK authentication/requests.
export async function readPdfPhoto(
  open: PdfPhotoSource,
  timeoutMs = PDF_PHOTO_READ_TIMEOUT_MS,
): Promise<Buffer> {
  const controller = new AbortController();
  let stream: Readable | undefined;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream?.removeListener("data", onData);
      stream?.removeListener("end", onEnd);
      // Keep the error handler until close: cancelling a web body can emit a
      // late AbortError. The settled guard prevents a second promise result.
      stream?.destroy();
      controller.abort();
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const onData = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_PHOTO_BYTES) finish(new Error("Photo exceeds report read limit"));
      else chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onError = (error: Error) => finish(error);
    const onClose = () => {
      finish(new Error("Photo read closed before completion"));
      stream?.removeListener("error", onError);
    };
    const timer = setTimeout(() => finish(new Error("Photo read timed out")), timeoutMs);
    Promise.resolve().then(() => open(controller.signal)).then(opened => {
      if (settled) {
        opened.on("error", () => {});
        opened.destroy();
        return;
      }
      stream = opened;
      stream.on("error", onError);
      stream.once("close", onClose);
      stream.once("end", onEnd);
      stream.on("data", onData);
    }, finish);
  });
}

export async function loadPdfPhoto(
  photo: { id: number; rotation?: number | null },
  quality: "standard" | "full",
  cloud: PdfPhotoSource,
  local: PdfPhotoSource,
) {
  try {
    let raw: Buffer;
    try {
      raw = await readPdfPhoto(cloud);
    } catch {
      raw = await readPdfPhoto(local);
    }
    // Normalize to a PDFKit-supported encoding even for legacy WebP uploads.
    let image = sharp(raw).rotate();
    if (quality === "standard") {
      image = image.resize(1600, 1200, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 });
    } else if (!["jpeg", "png"].includes((await sharp(raw).metadata()).format ?? "")) {
      image = image.png();
    }
    const rotation = (photo.rotation ?? 0) % 360;
    if (rotation) image = image.rotate(rotation);
    const { data, info } = await image.timeout({ seconds: 10 }).toBuffer({ resolveWithObject: true });
    return { photo, buffer: data, imgW: info.width, imgH: info.height, origW: info.width, origH: info.height };
  } catch {
    throw new PdfPhotoError(photo.id);
  }
}

import sharp from "sharp";
import type { StickerRect } from "../../shared/greenStickerGeometry";

interface CropRequest {
  pinId: number;
  x: number;
  y: number;
  zoomLevel: number;
  sourceRect?: StickerRect;
  rotationDegrees?: number;
}

interface CropResult {
  pinId: number;
  base64: string;
}

export interface CropPhotoResult {
  results: CropResult[];
  truncated: boolean;
  skippedCount: number;
}

const MIN_ZOOM = 0.005;
const MAX_ZOOM = 1.0;
const MAX_CROP_PX = 600;

const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
// Explicitly cap native decode, including callers outside the session scanner.
const MAX_INPUT_PIXELS = 20_000_000;

export async function cropPhoto(
  photoBuffer: Buffer,
  pins: CropRequest[]
): Promise<CropPhotoResult> {
  const metadata = await sharp(photoBuffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  const imgWidth = metadata.width!;
  const imgHeight = metadata.height!;

  const results: CropResult[] = [];
  let accumulatedBytes = 0;
  let truncated = false;

  for (const pin of pins) {
    if (pin.sourceRect) {
      const rect = pin.sourceRect;
      if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) ||
          rect.width < 1 || rect.height < 1) {
        throw new Error("Invalid calibrated reading region.");
      }
      // Intersect the intended centered region with the image. Do not shift its
      // center to compensate for clipping: the missing field of view stays missing.
      const left = Math.max(0, Math.floor(rect.left));
      const top = Math.max(0, Math.floor(rect.top));
      const right = Math.min(imgWidth, Math.ceil(rect.left + rect.width));
      const bottom = Math.min(imgHeight, Math.ceil(rect.top + rect.height));
      const width = right - left;
      const height = bottom - top;
      if (width < 1 || height < 1) throw new Error("Calibrated reading region does not intersect the photo.");
      let pipeline = sharp(photoBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
        .extract({ left, top, width, height })
        .resize(MAX_CROP_PX, MAX_CROP_PX, { fit: "inside", withoutEnlargement: true });
      const rotation = ((Math.round((pin.rotationDegrees ?? 0) / 90) * 90) % 360 + 360) % 360;
      if (rotation) {
        // Sharp runs rotate() before extract() in a single pipeline; materialize
        // the extracted crop before applying the manual photo rotation.
        const { data, info } = await pipeline
          .raw()
          .timeout({ seconds: 10 })
          .toBuffer({ resolveWithObject: true });
        pipeline = sharp(data, {
          raw: { width: info.width, height: info.height, channels: info.channels },
          limitInputPixels: MAX_INPUT_PIXELS,
        }).rotate(rotation);
      }
      const croppedBuffer = await pipeline
        .jpeg({ quality: 85 })
        .timeout({ seconds: 10 })
        .toBuffer();
      accumulatedBytes += croppedBuffer.length;
      results.push({ pinId: pin.pinId, base64: croppedBuffer.toString("base64") });
      if (accumulatedBytes >= MAX_OUTPUT_BYTES) {
        truncated = true;
        break;
      }
      continue;
    }

    const fraction = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pin.zoomLevel));

    let cropW = Math.round(imgWidth * fraction);
    let cropH = Math.round(imgHeight * fraction);

    if (cropW > MAX_CROP_PX) cropW = MAX_CROP_PX;
    if (cropH > MAX_CROP_PX) cropH = MAX_CROP_PX;

    cropW = Math.min(cropW, imgWidth);
    cropH = Math.min(cropH, imgHeight);

    if (cropW < 1) cropW = 1;
    if (cropH < 1) cropH = 1;

    const centerX = Math.round((pin.x / 100) * imgWidth);
    const centerY = Math.round((pin.y / 100) * imgHeight);

    let left = centerX - Math.round(cropW / 2);
    let top = centerY - Math.round(cropH / 2);

    if (left < 0) left = 0;
    if (top < 0) top = 0;
    if (left + cropW > imgWidth) left = imgWidth - cropW;
    if (top + cropH > imgHeight) top = imgHeight - cropH;

    const croppedBuffer = await sharp(photoBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .extract({ left, top, width: cropW, height: cropH })
      .jpeg({ quality: 85 })
      .timeout({ seconds: 10 })
      .toBuffer();

    accumulatedBytes += croppedBuffer.length;
    results.push({
      pinId: pin.pinId,
      base64: croppedBuffer.toString("base64"),
    });

    if (accumulatedBytes >= MAX_OUTPUT_BYTES) {
      truncated = true;
      break;
    }
  }

  return { results, truncated, skippedCount: pins.length - results.length };
}

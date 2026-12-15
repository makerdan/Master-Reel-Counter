import type { StickerRect } from "@shared/greenStickerGeometry";

export interface CalibratedPreviewCrop {
  sourceRect: StickerRect;
  rotationDegrees: number;
  rotatedWidth: number;
  rotatedHeight: number;
}

export interface CalibratedCanvasDraw {
  drawWidth: number;
  drawHeight: number;
  outputWidth: number;
  outputHeight: number;
  rotationDegrees: number;
}

export function normalizeQuarterTurnRotation(rotationDegrees = 0): number {
  if (!Number.isFinite(rotationDegrees)) return 0;
  return ((Math.round(rotationDegrees / 90) * 90) % 360 + 360) % 360;
}

/**
 * Intersects a calibrated green-sticker reading box with the EXIF-oriented
 * source photo using the exact floor/ceil edge math in server/lib/cropPhoto.ts.
 * Does not shift the center when the reading box clips a photo edge.
 */
export function computeCalibratedPreviewCrop(
  reading: StickerRect,
  imageWidth: number,
  imageHeight: number,
  rotationDegrees = 0,
): CalibratedPreviewCrop | null {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth < 1 ||
    imageHeight < 1 ||
    !reading ||
    ![reading.left, reading.top, reading.width, reading.height].every(Number.isFinite) ||
    reading.width < 1 ||
    reading.height < 1
  ) {
    return null;
  }

  const left = Math.max(0, Math.floor(reading.left));
  const top = Math.max(0, Math.floor(reading.top));
  const right = Math.min(imageWidth, Math.ceil(reading.left + reading.width));
  const bottom = Math.min(imageHeight, Math.ceil(reading.top + reading.height));
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) {
    return null;
  }

  const rotation = normalizeQuarterTurnRotation(rotationDegrees);
  const rotatedWidth = rotation === 90 || rotation === 270 ? height : width;
  const rotatedHeight = rotation === 90 || rotation === 270 ? width : height;

  return {
    sourceRect: { left, top, width, height },
    rotationDegrees: rotation,
    rotatedWidth,
    rotatedHeight,
  };
}

/**
 * Computes aspect-preserving fit-inside draw dimensions for a square preview
 * canvas, matching server/lib/cropPhoto.ts resize(..., { fit: "inside" }) +
 * rotate(rotation).
 */
export function computeCalibratedCanvasDraw(
  crop: CalibratedPreviewCrop,
  canvasSize: number,
): CalibratedCanvasDraw {
  const maxSide = Math.max(crop.rotatedWidth, crop.rotatedHeight);
  const scale = maxSide > 0 && canvasSize > 0 ? canvasSize / maxSide : 0;
  return {
    drawWidth: crop.sourceRect.width * scale,
    drawHeight: crop.sourceRect.height * scale,
    outputWidth: crop.rotatedWidth * scale,
    outputHeight: crop.rotatedHeight * scale,
    rotationDegrees: crop.rotationDegrees,
  };
}

export function computeManualPreviewSourceRect(
  imageWidth: number,
  imageHeight: number,
  xPercent: number,
  yPercent: number,
  zoomLevel: number,
  panX = 0,
  panY = 0,
  minZoom = 0.005,
  maxZoom = 1.0,
): StickerRect | null {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth < 1 ||
    imageHeight < 1
  ) {
    return null;
  }

  const fraction = Math.max(minZoom, Math.min(maxZoom, zoomLevel));
  const cropW = imageWidth * fraction;
  const cropH = imageHeight * fraction;

  const centerX = (xPercent / 100) * imageWidth + panX;
  const centerY = (yPercent / 100) * imageHeight + panY;

  let sx = centerX - cropW / 2;
  let sy = centerY - cropH / 2;
  if (sx < 0) sx = 0;
  if (sy < 0) sy = 0;
  if (sx + cropW > imageWidth) sx = imageWidth - cropW;
  if (sy + cropH > imageHeight) sy = imageHeight - cropH;

  return { left: sx, top: sy, width: cropW, height: cropH };
}

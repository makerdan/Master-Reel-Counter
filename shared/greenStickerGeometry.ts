export interface StickerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GreenStickerGeometry {
  version: 1;
  regionId: string;
  revision: string;
  coordinateFrame: "exif-oriented-photo-pixels";
  sourceWidth: number;
  sourceHeight: number;
  rotationDegrees: number;
  sticker: StickerRect;
  scalePixelsPerInch: number;
  calibrationConfidence: "high" | "uncertain";
  needsCorrection: boolean;
  reading: StickerRect;
  clippedEdges: { top: boolean; right: boolean; bottom: boolean; left: boolean };
}

const MAX_DIMENSION = 20_000;
const MAX_PIXELS = 20_000_000;
export const READING_BOX_INCHES = 45;
const LEGACY_READING_BOX_INCHES = 30;
const VALID_READING_BOX_INCHES = [READING_BOX_INCHES, LEGACY_READING_BOX_INCHES] as const;

function buildGreenStickerGeometry(
  sticker: StickerRect,
  sourceWidth: number,
  sourceHeight: number,
  regionId: string,
  revision: string,
  rotationDegrees: number,
  readingBoxInches: number,
): GreenStickerGeometry {
  const normalizedRotation = ((Math.round(rotationDegrees / 90) * 90) % 360 + 360) % 360;
  const checked = validateStickerRect(sticker, sourceWidth, sourceHeight);
  if (!regionId || regionId.length > 128 || !revision || revision.length > 128) {
    throw new Error("Sticker region identity is invalid.");
  }

  const shortSide = Math.min(checked.width, checked.height);
  const longSide = Math.max(checked.width, checked.height);
  // Each known sticker edge independently estimates pixels/inch. The geometric
  // mean treats their ratio error symmetrically; >30% disagreement or very small
  // bounds are flagged for correction instead of implying reliable calibration.
  const shortEstimate = shortSide / 3;
  const longEstimate = longSide / 5;
  const scalePixelsPerInch = Math.sqrt(shortEstimate * longEstimate);
  const relativeDifference = Math.abs(shortEstimate - longEstimate) /
    Math.max(shortEstimate, longEstimate);
  const needsCorrection = relativeDifference > 0.3 || shortSide < 12 || longSide < 20;
  const readingSide = scalePixelsPerInch * readingBoxInches;
  const centerX = checked.left + checked.width / 2;
  const centerY = checked.top + checked.height / 2;
  const reading = {
    left: centerX - readingSide / 2,
    top: centerY - readingSide / 2,
    width: readingSide,
    height: readingSide,
  };

  return {
    version: 1,
    regionId,
    revision,
    coordinateFrame: "exif-oriented-photo-pixels",
    sourceWidth,
    sourceHeight,
    rotationDegrees: normalizedRotation,
    sticker: checked,
    scalePixelsPerInch,
    calibrationConfidence: needsCorrection ? "uncertain" : "high",
    needsCorrection,
    reading,
    clippedEdges: {
      top: reading.top < 0,
      right: reading.left + reading.width > sourceWidth,
      bottom: reading.top + reading.height > sourceHeight,
      left: reading.left < 0,
    },
  };
}

export function createGreenStickerGeometry(
  sticker: StickerRect,
  sourceWidth: number,
  sourceHeight: number,
  regionId: string,
  revision: string,
  rotationDegrees = 0,
): GreenStickerGeometry {
  return buildGreenStickerGeometry(
    sticker,
    sourceWidth,
    sourceHeight,
    regionId,
    revision,
    rotationDegrees,
    READING_BOX_INCHES,
  );
}

export function validateGreenStickerGeometry(value: unknown): GreenStickerGeometry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Sticker geometry must be an object.");
  }
  const input = value as Partial<GreenStickerGeometry>;
  if (input.version !== 1 || input.coordinateFrame !== "exif-oriented-photo-pixels" ||
      typeof input.regionId !== "string" || typeof input.revision !== "string" ||
      !Number.isInteger(input.sourceWidth) || !Number.isInteger(input.sourceHeight) ||
      !Number.isFinite(input.rotationDegrees)) {
    throw new Error("Sticker geometry header is invalid.");
  }
  const clipped = input.clippedEdges as GreenStickerGeometry["clippedEdges"] | undefined;
  for (const readingBoxInches of VALID_READING_BOX_INCHES) {
    const rebuilt = buildGreenStickerGeometry(
      input.sticker as StickerRect,
      input.sourceWidth!,
      input.sourceHeight!,
      input.regionId,
      input.revision,
      input.rotationDegrees!,
      readingBoxInches,
    );
    const scaleTolerance = Math.max(0.01, rebuilt.scalePixelsPerInch * 0.002);
    if (Number.isFinite(input.scalePixelsPerInch) &&
        input.rotationDegrees === rebuilt.rotationDegrees &&
        Math.abs(input.scalePixelsPerInch! - rebuilt.scalePixelsPerInch) <= scaleTolerance &&
        sameRect(input.reading, rebuilt.reading, 0.02) &&
        input.needsCorrection === rebuilt.needsCorrection &&
        input.calibrationConfidence === rebuilt.calibrationConfidence &&
        !!clipped &&
        clipped.top === rebuilt.clippedEdges.top &&
        clipped.right === rebuilt.clippedEdges.right &&
        clipped.bottom === rebuilt.clippedEdges.bottom &&
        clipped.left === rebuilt.clippedEdges.left) {
      return rebuilt;
    }
  }
  throw new Error("Sticker geometry calibration is inconsistent.");
}

export function validateStickerRect(
  rect: StickerRect,
  sourceWidth: number,
  sourceHeight: number,
): StickerRect {
  if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) ||
      sourceWidth < 1 || sourceHeight < 1 ||
      sourceWidth > MAX_DIMENSION || sourceHeight > MAX_DIMENSION ||
      sourceWidth * sourceHeight > MAX_PIXELS ||
      !rect || ![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) ||
      rect.left < 0 || rect.top < 0 || rect.width < 1 || rect.height < 1 ||
      rect.left + rect.width > sourceWidth || rect.top + rect.height > sourceHeight) {
    throw new Error("Sticker bounds are outside the supported photo area.");
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sameRect(a: unknown, b: StickerRect, tolerance: number): boolean {
  if (!a || typeof a !== "object") return false;
  const rect = a as Partial<StickerRect>;
  return Math.abs((rect.left ?? NaN) - b.left) <= tolerance &&
    Math.abs((rect.top ?? NaN) - b.top) <= tolerance &&
    Math.abs((rect.width ?? NaN) - b.width) <= tolerance &&
    Math.abs((rect.height ?? NaN) - b.height) <= tolerance;
}

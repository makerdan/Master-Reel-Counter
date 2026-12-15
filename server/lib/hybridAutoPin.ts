import crypto from "node:crypto";
import sharp from "sharp";
import {
  AISLE_SECTION_AUTO_PIN_GUARDRAILS,
  filterDetectionsByAisleSectionGuardrails,
  isAisleSectionPhoto,
  isExcludedByAisleSectionGuardrails,
  normalizeQuarterTurnRotation,
  projectPhotoPointToDisplayPercent,
  unprojectDisplayPointToPhotoPercent,
  type GuardrailPhotoTarget,
} from "../../shared/autoPinGuardrails";
import {
  createGreenStickerGeometry,
  type GreenStickerGeometry,
} from "../../shared/greenStickerGeometry";
import type { LabelClarityMetrics } from "../../shared/multiAngleAutoPin";
import {
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_DECODE_TIMEOUT_SECONDS,
} from "./imageUpload";
import type { AutoPinVisionResult } from "../providers/poe";

export const MAX_AUTO_PIN_DETECTIONS = 50;
export const DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.65;
export const MIN_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.1;
export const MAX_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.99;
export const AUTO_PIN_VISION_MAX_DIMENSION = 1200;

const STICKER_DEDUPE_PROXIMITY_PERCENT = 3;
const REEL_DEDUPE_PROXIMITY_PERCENT = 2;

const CROSS_PHOTO_DIRECT_MATCH_RADIUS_PERCENT = 8;
const CROSS_PHOTO_TRANSLATION_RESIDUAL_PERCENT = 5;
const CROSS_PHOTO_MAX_SHIFT_X_PERCENT = 28;
const CROSS_PHOTO_MAX_SHIFT_Y_PERCENT = 20;
const CROSS_PHOTO_MIN_CONSENSUS_INLIERS = 2;
const CROSS_PHOTO_MAX_REFERENCES_PER_PHOTO = 100;

export interface GreenStickerBlobCandidate {
  xPercent: number;
  yPercent: number;
  x1Percent: number;
  y1Percent: number;
  x2Percent: number;
  y2Percent: number;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

export interface IdentifiedStickerCandidate extends GreenStickerBlobCandidate {
  candidateId: string;
}

export interface HybridAutoPinDetection {
  source: "green_sticker" | "vision_reel";
  xPercent: number;
  yPercent: number;
  confidence: number;
  clarityScore?: number;
  clarityMetrics?: LabelClarityMetrics;
  labelHint?: string;
  x1Percent?: number;
  y1Percent?: number;
  x2Percent?: number;
  y2Percent?: number;
  leftPx?: number;
  topPx?: number;
  widthPx?: number;
  heightPx?: number;
  stickerGeometry?: GreenStickerGeometry;
}

export interface HybridAutoPinSummary {
  totalKept: number;
  foregroundStickersKept: number;
  unstickeredReelsKept: number;
  rejectedBackgroundStickers: number;
  rejectedFalsePositiveStickers: number;
  rejectedLowConfidence: number;
  guardrailExcluded: number;
  duplicateSkipped: number;
  crossPhotoDuplicateSkipped: number;
  overflowCount: number;
}

export interface HybridAutoPinResponse {
  detections: HybridAutoPinDetection[];
  sourceWidth: number;
  sourceHeight: number;
  rotation: 0 | 90 | 180 | 270;
  confidenceThreshold: number;
  model: string;
  summary: HybridAutoPinSummary;
}

export function parseAutoPinConfidenceThreshold(
  raw: unknown,
): { ok: true; value: number } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD };
  }
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    raw < MIN_AUTO_PIN_CONFIDENCE_THRESHOLD ||
    raw > MAX_AUTO_PIN_CONFIDENCE_THRESHOLD
  ) {
    return {
      ok: false,
      message: `confidenceThreshold must be a number between ${MIN_AUTO_PIN_CONFIDENCE_THRESHOLD} and ${MAX_AUTO_PIN_CONFIDENCE_THRESHOLD}.`,
    };
  }
  return { ok: true, value: raw };
}

/**
 * Runs HSV green-sticker blob detection on a photo buffer.
 * When `applyManualRotation` is false (calibrated mode / hybrid auto-pin),
 * returned coordinates and pixel rects are in the canonical EXIF-oriented
 * source frame (`sourceWidth x sourceHeight`).
 */
export async function detectGreenStickerBlobs(
  photoBuffer: Buffer,
  options: {
    manualRotation?: number | null;
    applyManualRotation: boolean;
  },
): Promise<{
  candidates: GreenStickerBlobCandidate[];
  sourceWidth: number;
  sourceHeight: number;
}> {
  const rawMetadata = await sharp(photoBuffer, {
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  }).metadata();
  const isExifQuarterTurn =
    rawMetadata.orientation != null &&
    rawMetadata.orientation >= 5 &&
    rawMetadata.orientation <= 8;
  const sourceWidth = isExifQuarterTurn ? rawMetadata.height! : rawMetadata.width!;
  const sourceHeight = isExifQuarterTurn ? rawMetadata.width! : rawMetadata.height!;

  let pipeline = sharp(photoBuffer, {
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  }).rotate();
  const manualRotation = normalizeQuarterTurnRotation(options.manualRotation);
  if (options.applyManualRotation && manualRotation !== 0) {
    pipeline = pipeline.rotate(manualRotation);
  }
  pipeline = pipeline.resize(AUTO_PIN_VISION_MAX_DIMENSION, AUTO_PIN_VISION_MAX_DIMENSION, {
    fit: "inside",
    withoutEnlargement: true,
  });

  const { data, info } = await pipeline
    .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;

  // HSV green detection on raw pixels (hue ~90–160°, sat >40%, val >25%)
  const totalPixels = width * height;
  const greenMask = new Uint8Array(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    const rf = data[i * channels] / 255;
    const gf = data[i * channels + 1] / 255;
    const bf = data[i * channels + 2] / 255;
    const cmax = Math.max(rf, gf, bf);
    const cmin = Math.min(rf, gf, bf);
    const delta = cmax - cmin;

    const val = cmax;
    const sat = cmax === 0 ? 0 : delta / cmax;
    if (val < 0.25 || sat < 0.40 || delta === 0) continue;

    let hue = 0;
    if (cmax === rf) {
      hue = 60 * (((gf - bf) / delta) % 6);
      if (hue < 0) hue += 360;
    } else if (cmax === gf) {
      hue = 60 * ((bf - rf) / delta + 2);
    } else {
      hue = 60 * ((rf - gf) / delta + 4);
    }

    if (hue >= 90 && hue <= 160) {
      greenMask[i] = 1;
    }
  }

  const CELL = 20;
  const gridW = Math.ceil(width / CELL);
  const gridH = Math.ceil(height / CELL);
  const greenCells = new Uint8Array(gridW * gridH);

  for (let cy = 0; cy < gridH; cy++) {
    for (let cx = 0; cx < gridW; cx++) {
      let greenCount = 0;
      let totalCount = 0;
      const px0 = cx * CELL;
      const px1 = Math.min((cx + 1) * CELL, width);
      const py0 = cy * CELL;
      const py1 = Math.min((cy + 1) * CELL, height);
      for (let py = py0; py < py1; py++) {
        for (let px = px0; px < px1; px++) {
          greenCount += greenMask[py * width + px];
          totalCount++;
        }
      }
      if (totalCount > 0 && greenCount / totalCount > 0.08) {
        greenCells[cy * gridW + cx] = 1;
      }
    }
  }

  const visited = new Uint8Array(gridW * gridH);
  const blobs: Array<{
    count: number;
    minPixelX: number;
    maxPixelX: number;
    minPixelY: number;
    maxPixelY: number;
  }> = [];

  for (let cy = 0; cy < gridH; cy++) {
    for (let cx = 0; cx < gridW; cx++) {
      const idx = cy * gridW + cx;
      if (!greenCells[idx] || visited[idx]) continue;
      const queue: number[] = [idx];
      visited[idx] = 1;
      let count = 0;
      let minPixelX = width;
      let maxPixelX = -1;
      let minPixelY = height;
      let maxPixelY = -1;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        count++;
        const curX = cur % gridW;
        const curY = Math.floor(cur / gridW);
        for (let py = curY * CELL; py < Math.min((curY + 1) * CELL, height); py++) {
          for (let px = curX * CELL; px < Math.min((curX + 1) * CELL, width); px++) {
            if (!greenMask[py * width + px]) continue;
            if (px < minPixelX) minPixelX = px;
            if (px > maxPixelX) maxPixelX = px;
            if (py < minPixelY) minPixelY = py;
            if (py > maxPixelY) maxPixelY = py;
          }
        }
        const neighbors = [
          curY > 0 ? (curY - 1) * gridW + curX : -1,
          curY < gridH - 1 ? (curY + 1) * gridW + curX : -1,
          curX > 0 ? curY * gridW + (curX - 1) : -1,
          curX < gridW - 1 ? curY * gridW + (curX + 1) : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && greenCells[n] && !visited[n]) {
            visited[n] = 1;
            queue.push(n);
          }
        }
      }
      blobs.push({ count, minPixelX, maxPixelX, minPixelY, maxPixelY });
    }
  }

  // Known label: 3"x5". Accept aspect ratios 0.4–4.5 to cover portrait,
  // landscape, and perspective distortion. Reject obvious false positives.
  const MIN_ASPECT = 0.4;
  const MAX_ASPECT = 4.5;

  const orderedCandidates = blobs
    .filter((b) => {
      if (b.count < 1 || b.maxPixelX < b.minPixelX || b.maxPixelY < b.minPixelY) return false;
      const blobW = b.maxPixelX - b.minPixelX + 1;
      const blobH = b.maxPixelY - b.minPixelY + 1;
      const aspect = blobW / blobH;
      return aspect >= MIN_ASPECT && aspect <= MAX_ASPECT;
    })
    .sort((a, b) => b.count - a.count);

  const detectionScaleX = sourceWidth / width;
  const detectionScaleY = sourceHeight / height;

  const candidates: GreenStickerBlobCandidate[] = orderedCandidates.map((b) => ({
    xPercent: (((b.minPixelX + b.maxPixelX + 1) / 2) / width) * 100,
    yPercent: (((b.minPixelY + b.maxPixelY + 1) / 2) / height) * 100,
    x1Percent: (b.minPixelX / width) * 100,
    y1Percent: (b.minPixelY / height) * 100,
    x2Percent: ((b.maxPixelX + 1) / width) * 100,
    y2Percent: ((b.maxPixelY + 1) / height) * 100,
    leftPx: b.minPixelX * detectionScaleX,
    topPx: b.minPixelY * detectionScaleY,
    widthPx: (b.maxPixelX + 1 - b.minPixelX) * detectionScaleX,
    heightPx: (b.maxPixelY + 1 - b.minPixelY) * detectionScaleY,
  }));

  return { candidates, sourceWidth, sourceHeight };
}

/**
 * Produces a resized, upright (EXIF + manual rotation applied) JPEG buffer
 * suitable for whole-photo AI vision detection.
 */
export async function prepareOrientedAutoPinImage(
  photoBuffer: Buffer,
  manualRotation?: number | null,
): Promise<{ base64: string; width: number; height: number }> {
  let pipeline = sharp(photoBuffer, {
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  }).rotate();
  const rotation = normalizeQuarterTurnRotation(manualRotation);
  if (rotation !== 0) {
    pipeline = pipeline.rotate(rotation);
  }
  const { data, info } = await pipeline
    .resize(AUTO_PIN_VISION_MAX_DIMENSION, AUTO_PIN_VISION_MAX_DIMENSION, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80 })
    .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
    .toBuffer({ resolveWithObject: true });

  return {
    base64: data.toString("base64"),
    width: info.width,
    height: info.height,
  };
}

/**
 * Builds the structured prompt for whole-photo hybrid auto-pin detection.
 * All coordinates in the prompt are expressed in the upright display frame
 * matching the oriented photo sent to the vision model.
 */
export function buildHybridAutoPinPrompt(
  photo: GuardrailPhotoTarget,
  candidates: readonly IdentifiedStickerCandidate[],
): string {
  const rotation = normalizeQuarterTurnRotation(photo.rotation);
  const hasGuardrails = isAisleSectionPhoto(photo);
  const guardrailText = hasGuardrails
    ? `Active zone guardrail: ignore anything whose center xPercent is < ${AISLE_SECTION_AUTO_PIN_GUARDRAILS.leftPercent} or > ${(100 - AISLE_SECTION_AUTO_PIN_GUARDRAILS.rightPercent).toFixed(1)} (left/right scroll strips).`
    : "No left/right edge guardrail applies to this photo.";

  const candidateLines = candidates.length > 0
    ? candidates.map((c) => {
        const displayCenter = projectPhotoPointToDisplayPercent(c.xPercent, c.yPercent, rotation);
        const cornerA = projectPhotoPointToDisplayPercent(c.x1Percent, c.y1Percent, rotation);
        const cornerB = projectPhotoPointToDisplayPercent(c.x2Percent, c.y2Percent, rotation);
        const w = Math.abs(cornerB.xPercent - cornerA.xPercent);
        const h = Math.abs(cornerB.yPercent - cornerA.yPercent);
        return `${c.candidateId}:(${displayCenter.xPercent.toFixed(1)},${displayCenter.yPercent.toFixed(1)},${w.toFixed(1)}x${h.toFixed(1)})`;
      }).join("; ")
    : "NONE";

  return [
    "You are inspecting an upright warehouse wire-reel photo to place inventory pins on foreground reels in the target rack/section.",
    "Coordinates are percentages of this upright image: xPercent 0..100 (left to right), yPercent 0..100 (top to bottom).",
    guardrailText,
    `Green-sticker candidates detected by pixel color (id:(x,y,wx h)): ${candidateLines}.`,
    "Task 1: For EVERY listed green-sticker candidate, return a verdict in stickerVerdicts with its exact candidateId:",
    '- "foreground": green sticker attached to a wire reel on the target foreground rack/section.',
    '- "background": green sticker visible through rack gaps from an opposite aisle or a rack behind the target section.',
    '- "false_positive": non-reel green object (sign, tape, reflection, floor marking, etc.).',
    "Include a confidence score from 0.0 to 1.0 for each verdict.",
    "For foreground stickers, also include labelClarity (0.0 to 1.0 rating crop sharpness, straight-on viewing angle, absence of glare, and label text legibility) and labelHint (short readable wire/reel code on the label, or empty string if unreadable).",
    "Task 2: In additionalReels, list any UNSTICKERED foreground wire reels (or clearly labeled foreground reels not already covered by a listed candidate) on the target foreground rack/section within the active zone.",
    `Return at most ${MAX_AUTO_PIN_DETECTIONS} entries in additionalReels, each with xPercent (0..100), yPercent (0..100), confidence (0.0..1.0), labelClarity (0.0..1.0), and labelHint (short readable code or empty string).`,
    'Respond with ONLY raw JSON matching {"stickerVerdicts":[{"candidateId":"S1","verdict":"foreground","confidence":0.95,"labelClarity":0.9,"labelHint":"THHN-12"}],"additionalReels":[{"xPercent":42.5,"yPercent":61.0,"confidence":0.88,"labelClarity":0.82,"labelHint":""}]}. No markdown fences, prose, or extra keys.',
  ].join("\n");
}

function buildCalibratedGeometryForCandidate(
  candidate: GreenStickerBlobCandidate,
  sourceWidth: number,
  sourceHeight: number,
  rotation: 0 | 90 | 180 | 270,
): GreenStickerGeometry {
  const left = Math.max(0, Math.min(sourceWidth - 1, candidate.leftPx));
  const top = Math.max(0, Math.min(sourceHeight - 1, candidate.topPx));
  const width = Math.max(1, Math.min(sourceWidth - left, candidate.widthPx));
  const height = Math.max(1, Math.min(sourceHeight - top, candidate.heightPx));
  return createGreenStickerGeometry(
    { left, top, width, height },
    sourceWidth,
    sourceHeight,
    crypto.randomUUID(),
    crypto.randomUUID(),
    rotation,
  );
}

function isPointCoveredBySticker(
  xPercent: number,
  yPercent: number,
  sticker: GreenStickerBlobCandidate,
): boolean {
  const insideBox =
    xPercent >= sticker.x1Percent &&
    xPercent <= sticker.x2Percent &&
    yPercent >= sticker.y1Percent &&
    yPercent <= sticker.y2Percent;
  if (insideBox) return true;
  return (
    Math.abs(xPercent - sticker.xPercent) < STICKER_DEDUPE_PROXIMITY_PERCENT &&
    Math.abs(yPercent - sticker.yPercent) < STICKER_DEDUPE_PROXIMITY_PERCENT
  );
}

/**
 * Merges verified foreground green stickers and unstickered vision reels:
 * - Drops background and false_positive sticker verdicts.
 * - Filters out any candidate below `confidenceThreshold`.
 * - Enforces aisle-section scroll-strip guardrails on vision-detected reels.
 * - Unprojects vision reel coordinates from the upright display frame back to
 *   canonical EXIF-oriented photo percentages.
 * - Preserves calibrated sticker geometry for kept foreground green stickers.
 * - Deduplicates overlapping vision reels and enforces the 50-pin cap.
 */
export function mergeHybridAutoPinResults(args: {
  photo: GuardrailPhotoTarget;
  sourceWidth: number;
  sourceHeight: number;
  stickerCandidates: readonly IdentifiedStickerCandidate[];
  initialGuardrailExcluded: number;
  stickerOverflowCount: number;
  visionResult: AutoPinVisionResult;
  confidenceThreshold: number;
  model: string;
}): HybridAutoPinResponse {
  const rotation = normalizeQuarterTurnRotation(args.photo.rotation);
  const verdictById = new Map(
    args.visionResult.stickerVerdicts.map((v) => [v.candidateId, v]),
  );

  let rejectedBackgroundStickers = 0;
  let rejectedFalsePositiveStickers = 0;
  let rejectedLowConfidence = 0;
  let guardrailExcluded = args.initialGuardrailExcluded;
  let duplicateSkipped = 0;

  const keptStickers: HybridAutoPinDetection[] = [];
  const keptStickerBlobs: GreenStickerBlobCandidate[] = [];

  for (const candidate of args.stickerCandidates) {
    const verdict = verdictById.get(candidate.candidateId);
    if (!verdict) continue;
    if (verdict.verdict === "background") {
      rejectedBackgroundStickers++;
      continue;
    }
    if (verdict.verdict === "false_positive") {
      rejectedFalsePositiveStickers++;
      continue;
    }
    if (verdict.confidence < args.confidenceThreshold) {
      rejectedLowConfidence++;
      continue;
    }
    const stickerGeometry = buildCalibratedGeometryForCandidate(
      candidate,
      args.sourceWidth,
      args.sourceHeight,
      rotation,
    );
    keptStickerBlobs.push(candidate);
    const trimmedHint = verdict.labelHint?.trim();
    keptStickers.push({
      source: "green_sticker",
      xPercent: candidate.xPercent,
      yPercent: candidate.yPercent,
      confidence: verdict.confidence,
      ...(typeof verdict.labelClarity === "number" ? { clarityScore: verdict.labelClarity } : {}),
      ...(trimmedHint ? { labelHint: trimmedHint } : {}),
      x1Percent: candidate.x1Percent,
      y1Percent: candidate.y1Percent,
      x2Percent: candidate.x2Percent,
      y2Percent: candidate.y2Percent,
      leftPx: candidate.leftPx,
      topPx: candidate.topPx,
      widthPx: candidate.widthPx,
      heightPx: candidate.heightPx,
      stickerGeometry,
    });
  }

  keptStickers.sort((a, b) => b.confidence - a.confidence);

  const sortedAdditional = [...args.visionResult.additionalReels].sort(
    (a, b) => b.confidence - a.confidence,
  );
  const keptVisionReels: HybridAutoPinDetection[] = [];

  for (const reel of sortedAdditional) {
    if (
      isExcludedByAisleSectionGuardrails(args.photo, reel.xPercent, reel.yPercent, {
        coordinatesAlreadyRotated: true,
      })
    ) {
      guardrailExcluded++;
      continue;
    }
    if (reel.confidence < args.confidenceThreshold) {
      rejectedLowConfidence++;
      continue;
    }
    const normalized = unprojectDisplayPointToPhotoPercent(
      reel.xPercent,
      reel.yPercent,
      rotation,
    );
    const overlapsSticker = keptStickerBlobs.some((sticker) =>
      isPointCoveredBySticker(normalized.xPercent, normalized.yPercent, sticker),
    );
    if (overlapsSticker) {
      duplicateSkipped++;
      continue;
    }
    const overlapsReel = keptVisionReels.some(
      (existing) =>
        Math.abs(existing.xPercent - normalized.xPercent) < REEL_DEDUPE_PROXIMITY_PERCENT &&
        Math.abs(existing.yPercent - normalized.yPercent) < REEL_DEDUPE_PROXIMITY_PERCENT,
    );
    if (overlapsReel) {
      duplicateSkipped++;
      continue;
    }
    const trimmedHint = reel.labelHint?.trim();
    keptVisionReels.push({
      source: "vision_reel",
      xPercent: normalized.xPercent,
      yPercent: normalized.yPercent,
      confidence: reel.confidence,
      ...(typeof reel.labelClarity === "number" ? { clarityScore: reel.labelClarity } : {}),
      ...(trimmedHint ? { labelHint: trimmedHint } : {}),
    });
  }

  const merged = [...keptStickers, ...keptVisionReels];
  const detections = merged.slice(0, MAX_AUTO_PIN_DETECTIONS);
  const overflowCount =
    Math.max(0, merged.length - detections.length) + args.stickerOverflowCount;

  const foregroundStickersKept = detections.filter(
    (d) => d.source === "green_sticker",
  ).length;
  const unstickeredReelsKept = detections.length - foregroundStickersKept;

  return {
    detections,
    sourceWidth: args.sourceWidth,
    sourceHeight: args.sourceHeight,
    rotation,
    confidenceThreshold: args.confidenceThreshold,
    model: args.model,
    summary: {
      totalKept: detections.length,
      foregroundStickersKept,
      unstickeredReelsKept,
      rejectedBackgroundStickers,
      rejectedFalsePositiveStickers,
      rejectedLowConfidence,
      guardrailExcluded,
      duplicateSkipped,
      crossPhotoDuplicateSkipped: 0,
      overflowCount,
    },
  };
}

export function selectStickerCandidatesForVision(
  photo: GuardrailPhotoTarget,
  rawCandidates: readonly GreenStickerBlobCandidate[],
): {
  candidates: IdentifiedStickerCandidate[];
  guardrailExcludedCount: number;
  overflowCount: number;
} {
  const { kept, excludedCount } = filterDetectionsByAisleSectionGuardrails(
    photo,
    rawCandidates,
    { coordinatesAlreadyRotated: false },
  );
  const capped = kept.slice(0, MAX_AUTO_PIN_DETECTIONS);
  const candidates: IdentifiedStickerCandidate[] = capped.map((candidate, index) => ({
    ...candidate,
    candidateId: `S${index + 1}`,
  }));
  return {
    candidates,
    guardrailExcludedCount: excludedCount,
    overflowCount: Math.max(0, kept.length - capped.length),
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes deterministic pixel-level label clarity metrics (crop sharpness,
 * glare-free ratio, contrast, and viewing-angle geometry) for each kept
 * detection and combines them with any vision-supplied `labelClarity`.
 */
export async function scoreDetectionsLabelClarity(
  photoBuffer: Buffer,
  detections: readonly HybridAutoPinDetection[],
  sourceWidth: number,
  sourceHeight: number,
): Promise<HybridAutoPinDetection[]> {
  if (detections.length === 0) return [];

  const { data, info } = await sharp(photoBuffer, {
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  })
    .rotate()
    .resize(AUTO_PIN_VISION_MAX_DIMENSION, AUTO_PIN_VISION_MAX_DIMENSION, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  const scaleX = width / Math.max(1, sourceWidth);
  const scaleY = height / Math.max(1, sourceHeight);

  return detections.map((detection) => {
    const hasBox =
      typeof detection.leftPx === "number" &&
      typeof detection.topPx === "number" &&
      typeof detection.widthPx === "number" &&
      typeof detection.heightPx === "number" &&
      detection.widthPx > 0 &&
      detection.heightPx > 0;

    let x0: number;
    let y0: number;
    let x1: number;
    let y1: number;
    if (hasBox) {
      x0 = Math.max(0, Math.floor(detection.leftPx! * scaleX));
      y0 = Math.max(0, Math.floor(detection.topPx! * scaleY));
      x1 = Math.min(width, Math.ceil((detection.leftPx! + detection.widthPx!) * scaleX));
      y1 = Math.min(height, Math.ceil((detection.topPx! + detection.heightPx!) * scaleY));
    } else {
      const halfW = Math.max(4, Math.round(width * 0.05));
      const halfH = Math.max(4, Math.round(height * 0.05));
      const cx = Math.round((detection.xPercent / 100) * width);
      const cy = Math.round((detection.yPercent / 100) * height);
      x0 = Math.max(0, cx - halfW);
      y0 = Math.max(0, cy - halfH);
      x1 = Math.min(width, cx + halfW);
      y1 = Math.min(height, cy + halfH);
    }

    const cropW = Math.max(1, x1 - x0);
    const cropH = Math.max(1, y1 - y0);
    const pixelCount = cropW * cropH;
    const lum = new Float32Array(pixelCount);

    let sumY = 0;
    let sumY2 = 0;
    let glarePixels = 0;

    for (let py = 0; py < cropH; py++) {
      const imgY = y0 + py;
      for (let px = 0; px < cropW; px++) {
        const imgX = x0 + px;
        const offset = (imgY * width + imgX) * channels;
        const r = data[offset];
        const g = channels >= 2 ? data[offset + 1] : r;
        const b = channels >= 3 ? data[offset + 2] : r;
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        lum[py * cropW + px] = y;
        sumY += y;
        sumY2 += y * y;

        const cmax = Math.max(r, g, b);
        const cmin = Math.min(r, g, b);
        const sat = cmax === 0 ? 0 : (cmax - cmin) / cmax;
        if (y >= 242 && sat <= 0.12) {
          glarePixels++;
        }
      }
    }

    const meanY = sumY / pixelCount;
    const varianceY = Math.max(0, sumY2 / pixelCount - meanY * meanY);
    const stdY = Math.sqrt(varianceY);

    let lapSqSum = 0;
    let lapCount = 0;
    if (cropW >= 3 && cropH >= 3) {
      for (let py = 1; py < cropH - 1; py++) {
        for (let px = 1; px < cropW - 1; px++) {
          const idx = py * cropW + px;
          const lap =
            4 * lum[idx] -
            lum[idx - 1] -
            lum[idx + 1] -
            lum[idx - cropW] -
            lum[idx + cropW];
          lapSqSum += lap * lap;
          lapCount++;
        }
      }
    }
    const meanLapSq = lapCount > 0 ? lapSqSum / lapCount : 0;

    const sharpness = clamp01(1 - Math.exp(-meanLapSq / 900));
    const glareFraction = glarePixels / pixelCount;
    const glareFree = clamp01(1 - glareFraction * 2.4);
    const contrast = clamp01(stdY / 55);

    let angleScore = 0.75;
    if (hasBox) {
      const aspect = detection.widthPx! / Math.max(1, detection.heightPx!);
      // Ideal 3"x5" or 5"x3" sticker aspect ratios are 0.6 and 1.667.
      const distPortrait = Math.abs(Math.log(Math.max(0.1, aspect) / 0.6));
      const distLandscape = Math.abs(Math.log(Math.max(0.1, aspect) / (5 / 3)));
      const bestDist = Math.min(distPortrait, distLandscape);
      angleScore = clamp01(1 - bestDist / 1.4);
    }

    const pixelClarity = clamp01(
      0.35 * sharpness +
      0.35 * glareFree +
      0.20 * contrast +
      0.10 * angleScore,
    );
    const visionClarity = typeof detection.clarityScore === "number"
      ? clamp01(detection.clarityScore)
      : undefined;
    const combinedClarity = visionClarity !== undefined
      ? clamp01(0.55 * visionClarity + 0.45 * pixelClarity)
      : pixelClarity;

    const clarityMetrics: LabelClarityMetrics = {
      sharpness: round3(sharpness),
      glareFree: round3(glareFree),
      contrast: round3(contrast),
      angleScore: round3(angleScore),
      ...(visionClarity !== undefined ? { visionClarity: round3(visionClarity) } : {}),
    };

    return {
      ...detection,
      clarityScore: round3(combinedClarity),
      clarityMetrics,
    };
  });
}

/**
 * Extracts a bounded upright JPEG crop around a reel candidate for cross-angle
 * visual comparison.
 */
export async function extractAutoPinComparisonCrop(
  photoBuffer: Buffer,
  candidate: {
    xPercent: number;
    yPercent: number;
    leftPx?: number;
    topPx?: number;
    widthPx?: number;
    heightPx?: number;
  },
  sourceWidth: number,
  sourceHeight: number,
  manualRotation?: number | null,
): Promise<string> {
  const hasBox =
    typeof candidate.leftPx === "number" &&
    typeof candidate.topPx === "number" &&
    typeof candidate.widthPx === "number" &&
    typeof candidate.heightPx === "number" &&
    candidate.widthPx > 0 &&
    candidate.heightPx > 0;

  let left: number;
  let top: number;
  let width: number;
  let height: number;
  if (hasBox) {
    const padX = Math.round(candidate.widthPx! * 0.4);
    const padY = Math.round(candidate.heightPx! * 0.4);
    left = Math.max(0, Math.floor(candidate.leftPx! - padX));
    top = Math.max(0, Math.floor(candidate.topPx! - padY));
    const right = Math.min(sourceWidth, Math.ceil(candidate.leftPx! + candidate.widthPx! + padX));
    const bottom = Math.min(sourceHeight, Math.ceil(candidate.topPx! + candidate.heightPx! + padY));
    width = Math.max(1, right - left);
    height = Math.max(1, bottom - top);
  } else {
    const boxW = Math.max(16, Math.round(sourceWidth * 0.16));
    const boxH = Math.max(16, Math.round(sourceHeight * 0.16));
    const cx = Math.round((candidate.xPercent / 100) * sourceWidth);
    const cy = Math.round((candidate.yPercent / 100) * sourceHeight);
    left = Math.max(0, Math.min(sourceWidth - 1, cx - Math.floor(boxW / 2)));
    top = Math.max(0, Math.min(sourceHeight - 1, cy - Math.floor(boxH / 2)));
    width = Math.max(1, Math.min(sourceWidth - left, boxW));
    height = Math.max(1, Math.min(sourceHeight - top, boxH));
  }

  let pipeline = sharp(photoBuffer, {
    limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
  })
    .rotate()
    .extract({ left, top, width, height });

  const rotation = normalizeQuarterTurnRotation(manualRotation);
  if (rotation !== 0) {
    pipeline = pipeline.rotate(rotation);
  }

  const cropped = await pipeline
    .resize(320, 320, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
    .toBuffer();

  return cropped.toString("base64");
}

export interface AutoPinSectionPhotoTarget extends GuardrailPhotoTarget {
  id: number;
  parentPhotoId?: number | null;
}

export interface SiblingSectionPin {
  xPercent: number;
  yPercent: number;
}

export interface SiblingSectionPhotoPins {
  photo: AutoPinSectionPhotoTarget;
  pins: readonly SiblingSectionPin[];
}

export interface MultiAngleSectionAutoPinInput {
  photo: AutoPinSectionPhotoTarget;
  response: HybridAutoPinResponse;
}

export interface MultiAngleSectionDedupeSummary {
  totalKept: number;
  totalCrossPhotoDuplicatesSkipped: number;
  sectionsDeduplicated: number;
}

/**
 * Returns a canonical grouping key for non-detail photos that share both a
 * non-empty aisle and section. Detail shots and photos missing aisle/section
 * return null so they are never cross-photo deduplicated against unrelated shots.
 */
export function getAutoPinSectionKey(
  photo: Pick<AutoPinSectionPhotoTarget, "aisle" | "section" | "isDetailShot" | "parentPhotoId"> | null | undefined,
): string | null {
  if (!photo || photo.isDetailShot || photo.parentPhotoId != null) return null;
  const aisle = typeof photo.aisle === "string" ? photo.aisle.trim().toLowerCase() : "";
  const section = typeof photo.section === "string" ? photo.section.trim().toLowerCase() : "";
  if (!aisle || !section) return null;
  return JSON.stringify([aisle, section]);
}

interface DisplayPoint {
  xPercent: number;
  yPercent: number;
}

interface PointMatchPair {
  candidateIndex: number;
  referenceIndex: number;
  distance: number;
}

function greedyOneToOneMatch(
  candidates: readonly DisplayPoint[],
  references: readonly DisplayPoint[],
  dx: number,
  dy: number,
  maxRadius: number,
): { pairs: PointMatchPair[]; meanDistance: number } {
  const edges: PointMatchPair[] = [];
  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const cand = candidates[cIdx];
    for (let rIdx = 0; rIdx < references.length; rIdx++) {
      const ref = references[rIdx];
      const dist = Math.hypot(
        cand.xPercent - (ref.xPercent + dx),
        cand.yPercent - (ref.yPercent + dy),
      );
      if (dist <= maxRadius) {
        edges.push({ candidateIndex: cIdx, referenceIndex: rIdx, distance: dist });
      }
    }
  }
  edges.sort((a, b) =>
    a.distance - b.distance ||
    a.candidateIndex - b.candidateIndex ||
    a.referenceIndex - b.referenceIndex,
  );

  const usedCandidates = new Set<number>();
  const usedReferences = new Set<number>();
  const pairs: PointMatchPair[] = [];
  let totalDistance = 0;

  for (const edge of edges) {
    if (usedCandidates.has(edge.candidateIndex) || usedReferences.has(edge.referenceIndex)) {
      continue;
    }
    usedCandidates.add(edge.candidateIndex);
    usedReferences.add(edge.referenceIndex);
    pairs.push(edge);
    totalDistance += edge.distance;
  }

  return {
    pairs,
    meanDistance: pairs.length > 0 ? totalDistance / pairs.length : Number.POSITIVE_INFINITY,
  };
}

/**
 * Matches upright display-frame reel points across two photos of the same aisle
 * section. Evaluates direct proximity (zero-shift) as well as consensus 2D
 * translation shifts supported by at least 2 inlier correspondences so camera
 * angle shifts are deduplicated without falsely colliding single distinct reels.
 */
function matchMultiAngleDisplayPoints(
  candidates: readonly DisplayPoint[],
  references: readonly DisplayPoint[],
): PointMatchPair[] {
  if (candidates.length === 0 || references.length === 0) return [];
  const boundedReferences = references.length > CROSS_PHOTO_MAX_REFERENCES_PER_PHOTO
    ? references.slice(0, CROSS_PHOTO_MAX_REFERENCES_PER_PHOTO)
    : references;

  let best = greedyOneToOneMatch(
    candidates,
    boundedReferences,
    0,
    0,
    CROSS_PHOTO_DIRECT_MATCH_RADIUS_PERCENT,
  );

  if (
    candidates.length >= CROSS_PHOTO_MIN_CONSENSUS_INLIERS &&
    boundedReferences.length >= CROSS_PHOTO_MIN_CONSENSUS_INLIERS
  ) {
    for (const cand of candidates) {
      for (const ref of boundedReferences) {
        const dx = cand.xPercent - ref.xPercent;
        const dy = cand.yPercent - ref.yPercent;
        if (
          Math.abs(dx) > CROSS_PHOTO_MAX_SHIFT_X_PERCENT ||
          Math.abs(dy) > CROSS_PHOTO_MAX_SHIFT_Y_PERCENT
        ) {
          continue;
        }
        const initial = greedyOneToOneMatch(
          candidates,
          boundedReferences,
          dx,
          dy,
          CROSS_PHOTO_TRANSLATION_RESIDUAL_PERCENT,
        );
        if (initial.pairs.length < CROSS_PHOTO_MIN_CONSENSUS_INLIERS) continue;

        const refinedDx = initial.pairs.reduce(
          (sum, p) => sum + (candidates[p.candidateIndex].xPercent - boundedReferences[p.referenceIndex].xPercent),
          0,
        ) / initial.pairs.length;
        const refinedDy = initial.pairs.reduce(
          (sum, p) => sum + (candidates[p.candidateIndex].yPercent - boundedReferences[p.referenceIndex].yPercent),
          0,
        ) / initial.pairs.length;
        if (
          Math.abs(refinedDx) > CROSS_PHOTO_MAX_SHIFT_X_PERCENT ||
          Math.abs(refinedDy) > CROSS_PHOTO_MAX_SHIFT_Y_PERCENT
        ) {
          continue;
        }

        const refined = greedyOneToOneMatch(
          candidates,
          boundedReferences,
          refinedDx,
          refinedDy,
          CROSS_PHOTO_TRANSLATION_RESIDUAL_PERCENT,
        );
        if (refined.pairs.length < CROSS_PHOTO_MIN_CONSENSUS_INLIERS) continue;

        if (
          refined.pairs.length > best.pairs.length ||
          (refined.pairs.length === best.pairs.length && refined.meanDistance + 1e-6 < best.meanDistance)
        ) {
          best = refined;
        }
      }
    }
  }

  return best.pairs;
}

function rebuildResponseWithSuppressedDetections(
  response: HybridAutoPinResponse,
  suppressedIndices: ReadonlySet<number>,
): HybridAutoPinResponse {
  if (suppressedIndices.size === 0) return response;
  const keptDetections = response.detections.filter((_, idx) => !suppressedIndices.has(idx));
  const foregroundStickersKept = keptDetections.filter((d) => d.source === "green_sticker").length;
  const unstickeredReelsKept = keptDetections.length - foregroundStickersKept;
  const crossPhotoSkipped = suppressedIndices.size;

  return {
    ...response,
    detections: keptDetections,
    summary: {
      ...response.summary,
      totalKept: keptDetections.length,
      foregroundStickersKept,
      unstickeredReelsKept,
      duplicateSkipped: response.summary.duplicateSkipped + crossPhotoSkipped,
      crossPhotoDuplicateSkipped:
        (response.summary.crossPhotoDuplicateSkipped ?? 0) + crossPhotoSkipped,
    },
  };
}

/**
 * Suppresses hybrid auto-pin detections on `targetPhoto` that correspond to
 * reels already pinned on sibling photos sharing the same session aisle and
 * section. Operates in upright display coordinates so rotated photos align.
 */
export function deduplicateDetectionsAgainstSiblingSectionPins(args: {
  targetPhoto: AutoPinSectionPhotoTarget;
  response: HybridAutoPinResponse;
  siblingPhotos: readonly SiblingSectionPhotoPins[];
}): HybridAutoPinResponse {
  const sectionKey = getAutoPinSectionKey(args.targetPhoto);
  if (!sectionKey || args.response.detections.length === 0 || args.siblingPhotos.length === 0) {
    return args.response;
  }

  const targetRotation = normalizeQuarterTurnRotation(args.targetPhoto.rotation);
  const suppressedIndices = new Set<number>();

  for (const sibling of args.siblingPhotos) {
    if (sibling.photo.id === args.targetPhoto.id) continue;
    if (getAutoPinSectionKey(sibling.photo) !== sectionKey) continue;
    if (sibling.pins.length === 0) continue;

    const activeIndices: number[] = [];
    const activeDisplayPoints: DisplayPoint[] = [];
    for (let idx = 0; idx < args.response.detections.length; idx++) {
      if (suppressedIndices.has(idx)) continue;
      const det = args.response.detections[idx];
      activeIndices.push(idx);
      activeDisplayPoints.push(
        projectPhotoPointToDisplayPercent(det.xPercent, det.yPercent, targetRotation),
      );
    }
    if (activeDisplayPoints.length === 0) break;

    const siblingRotation = normalizeQuarterTurnRotation(sibling.photo.rotation);
    const siblingDisplayPoints = sibling.pins.map((pin) =>
      projectPhotoPointToDisplayPercent(pin.xPercent, pin.yPercent, siblingRotation),
    );

    const matches = matchMultiAngleDisplayPoints(activeDisplayPoints, siblingDisplayPoints);
    for (const match of matches) {
      suppressedIndices.add(activeIndices[match.candidateIndex]);
    }
  }

  return rebuildResponseWithSuppressedDetections(args.response, suppressedIndices);
}

function preferFirstDetection(
  first: HybridAutoPinDetection,
  second: HybridAutoPinDetection,
): boolean {
  if (first.source !== second.source) {
    return first.source === "green_sticker";
  }
  if (Math.abs(first.confidence - second.confidence) > 1e-9) {
    return first.confidence > second.confidence;
  }
  return true;
}

/**
 * Batch-level multi-angle deduplication across multiple photos' hybrid auto-pin
 * responses. Photos sharing a normalized non-detail (aisle, section) key are
 * matched in upright display coordinates; when two photos detect the same
 * physical reel, the higher-quality detection (foreground green sticker over
 * vision reel, then higher confidence, then earlier photo) is kept and the
 * duplicate is suppressed with updated cross-photo deduplication counts.
 */
export function deduplicateMultiAngleSectionDetections(
  items: readonly MultiAngleSectionAutoPinInput[],
): {
  results: MultiAngleSectionAutoPinInput[];
  summary: MultiAngleSectionDedupeSummary;
} {
  const suppressedByItem = items.map(() => new Set<number>());
  const groups = new Map<string, number[]>();

  for (let i = 0; i < items.length; i++) {
    const key = getAutoPinSectionKey(items[i].photo);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  }

  let sectionsDeduplicated = 0;

  for (const itemIndices of groups.values()) {
    if (itemIndices.length < 2) continue;
    let sectionHadDuplicate = false;

    for (let aPos = 0; aPos < itemIndices.length; aPos++) {
      const idxA = itemIndices[aPos];
      const itemA = items[idxA];
      const rotA = normalizeQuarterTurnRotation(itemA.photo.rotation);

      for (let bPos = aPos + 1; bPos < itemIndices.length; bPos++) {
        const idxB = itemIndices[bPos];
        const itemB = items[idxB];
        const rotB = normalizeQuarterTurnRotation(itemB.photo.rotation);

        const activeAIndices: number[] = [];
        const activeADisplay: DisplayPoint[] = [];
        for (let dIdx = 0; dIdx < itemA.response.detections.length; dIdx++) {
          if (suppressedByItem[idxA].has(dIdx)) continue;
          const det = itemA.response.detections[dIdx];
          activeAIndices.push(dIdx);
          activeADisplay.push(projectPhotoPointToDisplayPercent(det.xPercent, det.yPercent, rotA));
        }

        const activeBIndices: number[] = [];
        const activeBDisplay: DisplayPoint[] = [];
        for (let dIdx = 0; dIdx < itemB.response.detections.length; dIdx++) {
          if (suppressedByItem[idxB].has(dIdx)) continue;
          const det = itemB.response.detections[dIdx];
          activeBIndices.push(dIdx);
          activeBDisplay.push(projectPhotoPointToDisplayPercent(det.xPercent, det.yPercent, rotB));
        }

        if (activeADisplay.length === 0 || activeBDisplay.length === 0) continue;

        const matches = matchMultiAngleDisplayPoints(activeBDisplay, activeADisplay);
        for (const match of matches) {
          const detIdxA = activeAIndices[match.referenceIndex];
          const detIdxB = activeBIndices[match.candidateIndex];
          const detA = itemA.response.detections[detIdxA];
          const detB = itemB.response.detections[detIdxB];
          if (preferFirstDetection(detA, detB)) {
            suppressedByItem[idxB].add(detIdxB);
          } else {
            suppressedByItem[idxA].add(detIdxA);
          }
          sectionHadDuplicate = true;
        }
      }
    }

    if (sectionHadDuplicate) {
      sectionsDeduplicated++;
    }
  }

  let totalKept = 0;
  let totalCrossPhotoDuplicatesSkipped = 0;

  const results = items.map((item, idx) => {
    const updatedResponse = rebuildResponseWithSuppressedDetections(
      item.response,
      suppressedByItem[idx],
    );
    totalKept += updatedResponse.detections.length;
    totalCrossPhotoDuplicatesSkipped += suppressedByItem[idx].size;
    return {
      photo: item.photo,
      response: updatedResponse,
    };
  });

  return {
    results,
    summary: {
      totalKept,
      totalCrossPhotoDuplicatesSkipped,
      sectionsDeduplicated,
    },
  };
}

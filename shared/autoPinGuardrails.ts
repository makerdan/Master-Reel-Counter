export interface AutoPinGuardrailBounds {
  /** Normalized left scroll-strip exclusion width in percent of viewer width (0–100). */
  readonly leftPercent: number;
  /** Normalized right scroll-strip exclusion width in percent of viewer width (0–100). */
  readonly rightPercent: number;
}

/**
 * Shared percentage-based width contract for the Reel IDs left and right
 * page-scroll strips (`.photo-scroll-strip.left` and `.photo-scroll-strip.right`).
 * Used by CSS layout, server-side detection filtering, and client-side scan
 * filtering so visual strips and exclusion math stay aligned across viewports.
 */
export const AISLE_SECTION_AUTO_PIN_GUARDRAILS: AutoPinGuardrailBounds = Object.freeze({
  leftPercent: 4.8,
  rightPercent: 4.8,
});

export interface GuardrailPhotoTarget {
  isDetailShot?: boolean | null;
  aisle?: string | null;
  section?: string | null;
  rotation?: number | null;
}

export function normalizeQuarterTurnRotation(rotationDegrees?: number | null): 0 | 90 | 180 | 270 {
  const finite = typeof rotationDegrees === "number" && Number.isFinite(rotationDegrees)
    ? rotationDegrees
    : 0;
  const normalized = ((Math.round(finite / 90) * 90) % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) return normalized;
  return 0;
}

/**
 * Returns true when a photo is a non-detail aisle-section photo subject to
 * left/right scroll-strip auto-pin guardrails.
 * Detail shots (`isDetailShot = true`) and non-section photos are exempt.
 */
export function isAisleSectionPhoto(
  photo: Pick<GuardrailPhotoTarget, "isDetailShot" | "aisle" | "section"> | null | undefined,
): boolean {
  if (!photo || photo.isDetailShot) return false;
  return typeof photo.section === "string" && photo.section.trim().length > 0;
}

/**
 * Projects a normalized photo-frame point (0–100% in EXIF-oriented photo
 * coordinates) into the displayed viewer frame (0–100%) after applying
 * clockwise CSS `rotate(rotationDegrees)` around `(50%, 50%)`.
 */
export function projectPhotoPointToDisplayPercent(
  xPercent: number,
  yPercent: number,
  rotationDegrees?: number | null,
): { xPercent: number; yPercent: number } {
  const rotation = normalizeQuarterTurnRotation(rotationDegrees);
  switch (rotation) {
    case 90:
      return { xPercent: 100 - yPercent, yPercent: xPercent };
    case 180:
      return { xPercent: 100 - xPercent, yPercent: 100 - yPercent };
    case 270:
      return { xPercent: yPercent, yPercent: 100 - xPercent };
    case 0:
    default:
      return { xPercent, yPercent };
  }
}

/**
 * Inverse of `projectPhotoPointToDisplayPercent`: maps a normalized point
 * `(displayXPercent, displayYPercent)` in the manually rotated upright viewer
 * frame (0–100%) back into the canonical EXIF-oriented photo frame (0–100%).
 */
export function unprojectDisplayPointToPhotoPercent(
  displayXPercent: number,
  displayYPercent: number,
  rotationDegrees?: number | null,
): { xPercent: number; yPercent: number } {
  const rotation = normalizeQuarterTurnRotation(rotationDegrees);
  switch (rotation) {
    case 90:
      return { xPercent: displayYPercent, yPercent: 100 - displayXPercent };
    case 180:
      return { xPercent: 100 - displayXPercent, yPercent: 100 - displayYPercent };
    case 270:
      return { xPercent: 100 - displayYPercent, yPercent: displayXPercent };
    case 0:
    default:
      return { xPercent: displayXPercent, yPercent: displayYPercent };
  }
}

export type GuardrailExclusionZone = "left" | "right" | null;

/**
 * Determines whether a point falls inside the left or right scroll-strip
 * guardrail zone in viewer coordinates.
 */
export function getGuardrailExclusionZone(
  displayXPercent: number,
  bounds: AutoPinGuardrailBounds = AISLE_SECTION_AUTO_PIN_GUARDRAILS,
): GuardrailExclusionZone {
  if (!Number.isFinite(displayXPercent)) return null;
  if (displayXPercent < bounds.leftPercent) return "left";
  if (displayXPercent > 100 - bounds.rightPercent) return "right";
  return null;
}

/**
 * Evaluates whether an auto-created pin center at `(xPercent, yPercent)` should
 * be excluded by aisle-section scroll-strip guardrails.
 *
 * Pass `coordinatesAlreadyRotated: true` when `(xPercent, yPercent)` are
 * already expressed in the rotated viewer frame (e.g. uncalibrated detection
 * output that already applied `photo.rotation`).
 */
export function isExcludedByAisleSectionGuardrails(
  photo: GuardrailPhotoTarget | null | undefined,
  xPercent: number,
  yPercent: number,
  options?: {
    bounds?: AutoPinGuardrailBounds;
    coordinatesAlreadyRotated?: boolean;
  },
): boolean {
  if (!isAisleSectionPhoto(photo)) return false;
  const display = options?.coordinatesAlreadyRotated
    ? { xPercent, yPercent }
    : projectPhotoPointToDisplayPercent(xPercent, yPercent, photo?.rotation ?? 0);
  return getGuardrailExclusionZone(display.xPercent, options?.bounds) !== null;
}

/**
 * Filters a list of detection candidates against aisle-section guardrails,
 * returning both the kept candidates and the count of excluded detections.
 */
export function filterDetectionsByAisleSectionGuardrails<
  T extends { xPercent: number; yPercent: number },
>(
  photo: GuardrailPhotoTarget | null | undefined,
  detections: readonly T[],
  options?: {
    bounds?: AutoPinGuardrailBounds;
    coordinatesAlreadyRotated?: boolean;
  },
): { kept: T[]; excludedCount: number } {
  if (!isAisleSectionPhoto(photo)) {
    return { kept: [...detections], excludedCount: 0 };
  }
  const kept: T[] = [];
  let excludedCount = 0;
  for (const detection of detections) {
    if (isExcludedByAisleSectionGuardrails(photo, detection.xPercent, detection.yPercent, options)) {
      excludedCount++;
    } else {
      kept.push(detection);
    }
  }
  return { kept, excludedCount };
}

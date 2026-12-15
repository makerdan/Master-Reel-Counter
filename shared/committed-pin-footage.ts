// undefined editedPerReelFeet means untouched:
// - when reelCount is also unchanged, omission preserves the server's exact total
//   without display-unit rounding drift.
// - when reelCount changed, recalculate total footage from the pin's original
//   per-reel length while preserving null and zero values.
export function committedPinFootagePatch(
  editedPerReelFeet: number | null | undefined,
  reelCount: number,
  originalPerReelFeet?: number | null,
  originalReelCount?: number,
) {
  if (editedPerReelFeet !== undefined) {
    return { footage: editedPerReelFeet === null ? null : Math.round(editedPerReelFeet * reelCount) };
  }
  if (originalReelCount === undefined || reelCount === originalReelCount || originalPerReelFeet === undefined) {
    return {};
  }
  return { footage: originalPerReelFeet === null ? null : Math.round(originalPerReelFeet * reelCount) };
}

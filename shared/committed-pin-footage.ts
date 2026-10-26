// undefined means untouched: omission preserves the server's exact total,
// including null, and lets count-only PATCH derive a new per-reel pin length.
export function committedPinFootagePatch(perReelFeet: number | null | undefined, reelCount: number) {
  if (perReelFeet === undefined) return {};
  return { footage: perReelFeet === null ? null : perReelFeet * reelCount };
}

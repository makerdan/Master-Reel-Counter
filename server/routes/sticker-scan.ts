import { storage } from "../storage";
import { validateGreenStickerGeometry, type GreenStickerGeometry } from "@shared/greenStickerGeometry";

export const MAX_PINS_PER_CROP_REQUEST = 50;

export class StaleStickerGeometryError extends Error {}
export class StickerNeedsCorrectionError extends Error {}

export async function resolveStickerScanPins(
  pinData: any[],
  forcedPhotoId?: number,
  expectedSessionId?: number,
) {
  const resolved = [];
  for (const pin of pinData) {
    const pinId = Number(pin?.pinId);
    const stored = Number.isInteger(pinId) ? await storage.getPin(pinId) : undefined;
    const photoId = forcedPhotoId ?? Number(pin?.photoId);
    const storedPhoto = stored ? await storage.getPhoto(stored.photoId) : undefined;
    const inScope = !!stored && stored.photoId === photoId &&
      (!expectedSessionId || storedPhoto?.sessionId === expectedSessionId);
    let geometry: GreenStickerGeometry | null = null;
    if (inScope && stored?.stickerGeometry) {
      geometry = validateGreenStickerGeometry(stored.stickerGeometry);
      if (pin.geometryRevision !== undefined && pin.geometryRevision !== geometry.revision) {
        throw new StaleStickerGeometryError("Sticker region changed. Refresh it before scanning.");
      }
      if (geometry.needsCorrection) {
        throw new StickerNeedsCorrectionError("Sticker calibration is uncertain. Correct its box before scanning.");
      }
    } else if (inScope && pin.geometryRevision !== undefined && pin.geometryRevision !== null) {
      throw new StaleStickerGeometryError("Sticker region was removed. Refresh it before scanning.");
    }
    resolved.push({
      ...pin,
      photoId,
      sourceRect: geometry?.reading,
      sourceWidth: geometry?.sourceWidth,
      sourceHeight: geometry?.sourceHeight,
      geometryRevision: geometry?.revision ?? null,
    });
  }
  return resolved;
}

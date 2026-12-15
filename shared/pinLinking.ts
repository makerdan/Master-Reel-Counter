export interface PinLinkPhotoRef {
  id: number;
  sessionId?: number;
  isDetailShot?: boolean | null;
  parentPhotoId?: number | null;
  linkedPinLabel?: string | null;
}

export interface PinLinkPinRef {
  id?: number;
  photoId: number;
  entryId?: number | null;
  parentPinId?: number | null;
  label?: string | null;
}

export interface PinBlueShadeResolver {
  /**
   * Returns a deterministic non-negative blue shade index for a committed pin,
   * or `undefined` if the pin is not linked (should use the standard committed color).
   *
   * Parent pins and their linked child pins always receive the exact same shade index.
   * Unlinked committed pins on a child photo without a legacy photo-level `linkedPinLabel`
   * return `undefined`.
   */
  getShadeIndex(pin: { id?: number; label?: string | null; parentPinId?: number | null }, photo: PinLinkPhotoRef): number | undefined;
  /** Returns whether a parent photo has any linked pin matching a given pin id or label. */
  isParentPinLinked(photoId: number, pin: { id?: number; label?: string | null }): boolean;
}

function compareLabels(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function buildPinBlueShadeResolver(
  photos: readonly PinLinkPhotoRef[],
  pins: readonly PinLinkPinRef[],
): PinBlueShadeResolver {
  const photoById = new Map<number, PinLinkPhotoRef>();
  for (const photo of photos) {
    photoById.set(photo.id, photo);
  }

  const pinById = new Map<number, PinLinkPinRef>();
  for (const pin of pins) {
    if (typeof pin.id === "number") {
      pinById.set(pin.id, pin);
    }
  }

  // Per parent photo: map parentPinId -> shadeIndex, and parentLabel -> shadeIndex
  const parentPinIdShades = new Map<number, Map<number, number>>();
  const parentLabelShades = new Map<number, Map<string, number>>();

  // Collect all parent photos (non-detail photos, or photos referenced as parentPhotoId)
  const parentPhotoIds = new Set<number>();
  for (const photo of photos) {
    if (!photo.isDetailShot && !photo.parentPhotoId) {
      parentPhotoIds.add(photo.id);
    }
    if (photo.parentPhotoId != null && photoById.has(photo.parentPhotoId)) {
      parentPhotoIds.add(photo.parentPhotoId);
    }
  }

  for (const parentPhotoId of parentPhotoIds) {
    const childPhotoIds = new Set<number>();
    const legacyLabels = new Set<string>();
    for (const photo of photos) {
      if (photo.parentPhotoId === parentPhotoId) {
        childPhotoIds.add(photo.id);
        const trimmedLabel = photo.linkedPinLabel?.trim();
        if (photo.isDetailShot && trimmedLabel) {
          legacyLabels.add(trimmedLabel);
        }
      }
    }

    // Collect all parent pin IDs directly referenced by pins on child photos
    const linkedParentPinIds = new Set<number>();
    for (const pin of pins) {
      if (pin.parentPinId == null) continue;
      if (!childPhotoIds.has(pin.photoId)) continue;
      const target = pinById.get(pin.parentPinId);
      if (target && target.photoId === parentPhotoId) {
        linkedParentPinIds.add(pin.parentPinId);
      }
    }

    if (linkedParentPinIds.size === 0 && legacyLabels.size === 0) continue;

    // Build unified sorted list of shade slots for this parent photo.
    // A parent pin with label L and a legacy linkedPinLabel L share the same slot.
    type Slot = { label: string; pinIds: number[]; isLegacyOnly: boolean };
    const slotByLabel = new Map<string, Slot>();
    const unlabeledSlots: Slot[] = [];

    const sortedPinIds = [...linkedParentPinIds].sort((a, b) => a - b);
    for (const pid of sortedPinIds) {
      const target = pinById.get(pid);
      const label = target?.label?.trim() || "";
      if (label) {
        const existing = slotByLabel.get(label);
        if (existing) {
          existing.pinIds.push(pid);
        } else {
          slotByLabel.set(label, { label, pinIds: [pid], isLegacyOnly: false });
        }
      } else {
        unlabeledSlots.push({ label: "", pinIds: [pid], isLegacyOnly: false });
      }
    }

    for (const label of [...legacyLabels].sort(compareLabels)) {
      if (!slotByLabel.has(label)) {
        slotByLabel.set(label, { label, pinIds: [], isLegacyOnly: true });
      }
    }

    const orderedSlots: Slot[] = [
      ...[...slotByLabel.values()].sort((a, b) => compareLabels(a.label, b.label)),
      ...unlabeledSlots.sort((a, b) => (a.pinIds[0] ?? 0) - (b.pinIds[0] ?? 0)),
    ];

    const idMap = new Map<number, number>();
    const labelMap = new Map<string, number>();
    orderedSlots.forEach((slot, idx) => {
      for (const pid of slot.pinIds) {
        idMap.set(pid, idx);
      }
      if (slot.label) {
        labelMap.set(slot.label, idx);
      }
    });

    parentPinIdShades.set(parentPhotoId, idMap);
    parentLabelShades.set(parentPhotoId, labelMap);
  }

  return {
    getShadeIndex(pin, photo) {
      // Child (detail) photo pin
      if (photo.isDetailShot && photo.parentPhotoId != null) {
        const parentId = photo.parentPhotoId;
        if (pin.parentPinId != null) {
          const idShade = parentPinIdShades.get(parentId)?.get(pin.parentPinId);
          if (idShade !== undefined) return idShade;
        }
        // Fallback ONLY for legacy photo-level linkedPinLabel when pin has no parentPinId
        if (pin.parentPinId == null) {
          const legacyLabel = photo.linkedPinLabel?.trim();
          if (legacyLabel) {
            const labelShade = parentLabelShades.get(parentId)?.get(legacyLabel);
            if (labelShade !== undefined) return labelShade;
          }
        }
        return undefined;
      }

      // Parent photo pin
      if (typeof pin.id === "number") {
        const idShade = parentPinIdShades.get(photo.id)?.get(pin.id);
        if (idShade !== undefined) return idShade;
      }
      const label = pin.label?.trim();
      if (label) {
        const labelShade = parentLabelShades.get(photo.id)?.get(label);
        if (labelShade !== undefined) return labelShade;
      }
      return undefined;
    },

    isParentPinLinked(photoId, pin) {
      if (typeof pin.id === "number" && parentPinIdShades.get(photoId)?.has(pin.id)) {
        return true;
      }
      const label = pin.label?.trim();
      if (label && parentLabelShades.get(photoId)?.has(label)) {
        return true;
      }
      return false;
    },
  };
}

/**
 * Deterministically picks the primary pin for an inventory entry when multiple
 * pins (e.g. a parent pin and one or more linked child pins) share the same entryId.
 *
 * Order of preference:
 * 1. Non-detail (parent/overview) photo pin before detail (child) photo pin
 * 2. Pin without parentPinId before pin with parentPinId
 * 3. Pin matching `entryPhotoId`
 * 4. Lowest numeric `pin.id` ascending
 */
export function selectPrimaryPinForEntry<TPin extends PinLinkPinRef & { id: number }>(
  pinsForEntry: readonly TPin[],
  photoById: ReadonlyMap<number, PinLinkPhotoRef>,
  entryPhotoId?: number | null,
): TPin | undefined {
  if (pinsForEntry.length === 0) return undefined;
  if (pinsForEntry.length === 1) return pinsForEntry[0];

  const sorted = [...pinsForEntry].sort((a, b) => {
    const aPhoto = photoById.get(a.photoId);
    const bPhoto = photoById.get(b.photoId);
    const aIsDetail = aPhoto?.isDetailShot ? 1 : 0;
    const bIsDetail = bPhoto?.isDetailShot ? 1 : 0;
    if (aIsDetail !== bIsDetail) return aIsDetail - bIsDetail;

    const aHasParent = a.parentPinId != null ? 1 : 0;
    const bHasParent = b.parentPinId != null ? 1 : 0;
    if (aHasParent !== bHasParent) return aHasParent - bHasParent;

    if (entryPhotoId != null) {
      const aMatches = a.photoId === entryPhotoId ? 0 : 1;
      const bMatches = b.photoId === entryPhotoId ? 0 : 1;
      if (aMatches !== bMatches) return aMatches - bMatches;
    }

    return a.id - b.id;
  });

  return sorted[0];
}

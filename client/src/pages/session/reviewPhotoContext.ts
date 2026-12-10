import type { Entry, Photo, Pin } from "@shared/schema";
import { flaggedDetailCaption, orderFlaggedDetailPhotos } from "./flaggedDetailPhotos";

export interface ReviewFlagNavigationContext {
  entryId: number;
  photoId: number;
  pinId?: number;
  pinLabel?: string | null;
  reasons: Array<{ username: string; flagReason: string | null }>;
  combinedReason: string | null;
}

export type ReviewContextPhotoCategory =
  | "primary"
  | "detail"
  | "same-section"
  | "prev-section"
  | "next-section";

export interface ReviewContextPhotoItem {
  photo: Photo;
  category: ReviewContextPhotoCategory;
  label: string;
  isPinPhoto: boolean;
}

function normalizeLocationPart(value?: string | null): string {
  return (value || "").trim().toLowerCase();
}

function isParentOverviewPhoto(photo: Photo): boolean {
  return !photo.isDetailShot && !photo.parentPhotoId;
}

function sortPhotosDeterministically(photos: Photo[]): Photo[] {
  return [...photos].sort((a, b) => {
    const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.id - b.id;
  });
}

export function buildReviewContextPhotos({
  entry,
  matchingPin,
  sessionPhotos,
}: {
  entry: Entry;
  matchingPin?: Pin;
  sessionPhotos: Photo[];
}): {
  items: ReviewContextPhotoItem[];
  primaryPhoto?: Photo;
  parentPhoto?: Photo;
} {
  const validPhotos = sessionPhotos.filter((p) => Boolean(p.objectStorageKey));
  const primaryPhoto = entry.photoId
    ? validPhotos.find((p) => p.id === entry.photoId)
    : undefined;
  const pinPhoto = matchingPin
    ? validPhotos.find((p) => p.id === matchingPin.photoId)
    : undefined;

  const parentPhoto =
    (primaryPhoto?.parentPhotoId
      ? validPhotos.find((p) => p.id === primaryPhoto.parentPhotoId)
      : undefined) ??
    pinPhoto ??
    primaryPhoto;

  const items: ReviewContextPhotoItem[] = [];
  const addedIds = new Set<number>();

  const pushUnique = (
    photo: Photo | undefined,
    category: ReviewContextPhotoCategory,
    label: string,
  ) => {
    if (!photo || addedIds.has(photo.id)) return;
    addedIds.add(photo.id);
    items.push({
      photo,
      category,
      label,
      isPinPhoto: Boolean(matchingPin && matchingPin.photoId === photo.id),
    });
  };

  const trimmedPinLabel = matchingPin?.label?.trim();

  if (primaryPhoto) {
    const primaryLabel =
      matchingPin && matchingPin.photoId === primaryPhoto.id && trimmedPinLabel
        ? `Primary · P${trimmedPinLabel}`
        : "Primary";
    pushUnique(primaryPhoto, "primary", primaryLabel);
  }

  if (pinPhoto && pinPhoto.id !== primaryPhoto?.id) {
    const overviewLabel = trimmedPinLabel ? `Overview · P${trimmedPinLabel}` : "Overview";
    pushUnique(pinPhoto, "primary", overviewLabel);
  }

  if (parentPhoto) {
    const rawDetails = validPhotos.filter(
      (p) => p.parentPhotoId === parentPhoto.id && !addedIds.has(p.id),
    );
    const orderedDetails = orderFlaggedDetailPhotos(rawDetails, matchingPin?.label ?? "");
    for (const detail of orderedDetails) {
      pushUnique(detail, "detail", flaggedDetailCaption(detail));
    }
  }

  const targetAisleRaw = (parentPhoto?.aisle || entry.aisle || "").trim();
  const targetSectionRaw = (parentPhoto?.section || entry.section || "").trim();
  const targetAisleNorm = normalizeLocationPart(targetAisleRaw);
  const targetSectionNorm = normalizeLocationPart(targetSectionRaw);

  if (targetAisleNorm && targetSectionNorm) {
    const aisleParentPhotos = validPhotos.filter(
      (p) => isParentOverviewPhoto(p) && normalizeLocationPart(p.aisle) === targetAisleNorm,
    );

    const sameSectionPhotos = sortPhotosDeterministically(
      aisleParentPhotos.filter(
        (p) => normalizeLocationPart(p.section) === targetSectionNorm && !addedIds.has(p.id),
      ),
    );
    for (const photo of sameSectionPhotos) {
      const secLabel = (photo.section || targetSectionRaw).trim();
      pushUnique(photo, "same-section", `Same Sec ${secLabel}`);
    }

    const sectionDisplayByNorm = new Map<string, string>();
    for (const photo of aisleParentPhotos) {
      const secRaw = (photo.section || "").trim();
      const secNorm = normalizeLocationPart(secRaw);
      if (secNorm && !sectionDisplayByNorm.has(secNorm)) {
        sectionDisplayByNorm.set(secNorm, secRaw);
      }
    }
    if (!sectionDisplayByNorm.has(targetSectionNorm)) {
      sectionDisplayByNorm.set(targetSectionNorm, targetSectionRaw);
    }

    const sortedSectionNorms = Array.from(sectionDisplayByNorm.keys()).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    );
    const currentSectionIndex = sortedSectionNorms.indexOf(targetSectionNorm);

    if (currentSectionIndex > 0) {
      const prevSectionNorm = sortedSectionNorms[currentSectionIndex - 1];
      const prevPhotos = sortPhotosDeterministically(
        aisleParentPhotos.filter(
          (p) => normalizeLocationPart(p.section) === prevSectionNorm && !addedIds.has(p.id),
        ),
      );
      for (const photo of prevPhotos) {
        const secLabel = (photo.section || sectionDisplayByNorm.get(prevSectionNorm) || "").trim();
        pushUnique(photo, "prev-section", `Prev · Sec ${secLabel}`);
      }
    }

    if (currentSectionIndex >= 0 && currentSectionIndex < sortedSectionNorms.length - 1) {
      const nextSectionNorm = sortedSectionNorms[currentSectionIndex + 1];
      const nextPhotos = sortPhotosDeterministically(
        aisleParentPhotos.filter(
          (p) => normalizeLocationPart(p.section) === nextSectionNorm && !addedIds.has(p.id),
        ),
      );
      for (const photo of nextPhotos) {
        const secLabel = (photo.section || sectionDisplayByNorm.get(nextSectionNorm) || "").trim();
        pushUnique(photo, "next-section", `Next · Sec ${secLabel}`);
      }
    }
  }

  return { items, primaryPhoto, parentPhoto };
}

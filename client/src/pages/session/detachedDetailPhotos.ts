import type { Photo } from "@shared/schema";

export interface DetachedDetailPhotoSummary {
  count: number;
  warning: string;
  movedNotice: string;
}

function photoCountLabel(count: number): string {
  return `${count} linked detail photo${count === 1 ? "" : "s"}`;
}

function formatLocation(photo: Photo): string {
  const aisle = photo.aisle?.trim() || "";
  const section = photo.section?.trim() || "";
  if (!aisle && !section) return "Unassigned";
  return `Aisle ${aisle || "Unassigned"}, Section ${section || "Unassigned"}`;
}

export function buildDetachedDetailPhotoSummaries(
  photos: readonly Photo[],
): Map<number, DetachedDetailPhotoSummary> {
  const detailsByParent = new Map<number, Photo[]>();
  for (const photo of photos) {
    if (photo.parentPhotoId == null) continue;
    const details = detailsByParent.get(photo.parentPhotoId) ?? [];
    details.push(photo);
    detailsByParent.set(photo.parentPhotoId, details);
  }

  const summaries = new Map<number, DetachedDetailPhotoSummary>();
  for (const [parentId, details] of detailsByParent) {
    const locations = [...new Set(details.map(formatLocation))];
    const photoLabel = photoCountLabel(details.length);
    const locationLabel = locations.join("; ");
    const pronoun = details.length === 1 ? "It" : "They";
    const standaloneLabel = details.length === 1 ? "a standalone photo" : "standalone photos";
    summaries.set(parentId, {
      count: details.length,
      warning: `This photo has ${photoLabel}. ${pronoun} will not be deleted; ${pronoun.toLowerCase()} will be detached as ${standaloneLabel} and appear in ${locationLabel}.`,
      movedNotice: `${photoLabel} ${details.length === 1 ? "was" : "were"} detached as ${standaloneLabel}. Find them in ${locationLabel}.`,
    });
  }
  return summaries;
}

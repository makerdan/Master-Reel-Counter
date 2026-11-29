import type { Photo } from "@shared/schema";
import { formatPinLabel } from "./utils";

/** Exact stored-label association only; never infer links for historical photos. */
export function orderFlaggedDetailPhotos(photos: Photo[], pinLabel: string): Photo[] {
  const matches = photos.filter(photo => !!pinLabel && photo.linkedPinLabel === pinLabel);
  matches.sort((a, b) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id);
  return [...matches, ...photos.filter(photo => !pinLabel || photo.linkedPinLabel !== pinLabel)];
}

export function flaggedDetailCaption(photo: Photo): string {
  // Keep the pin first so thumbnail truncation never hides it behind a long reason.
  return [photo.linkedPinLabel ? formatPinLabel(photo.linkedPinLabel) : "", photo.linkReason]
    .filter(Boolean).join(" · ") || "Detail";
}

import type { Pin } from "@shared/schema";

export const PHOTO_PIN_CACHE_LIMIT = 12;

/** Only fetched server snapshots belong here; active drafts live separately. */
export class PhotoPinCache {
  private readonly entries = new Map<number, Pin[]>();

  get size() { return this.entries.size; }
  has(photoId: number) { return this.entries.has(photoId); }
  delete(photoId: number) { return this.entries.delete(photoId); }
  clear() { this.entries.clear(); }

  get(photoId: number): Pin[] | undefined {
    const pins = this.entries.get(photoId);
    if (pins !== undefined) {
      this.entries.delete(photoId);
      this.entries.set(photoId, pins);
    }
    return pins;
  }

  set(photoId: number, pins: Pin[]) {
    this.entries.delete(photoId);
    this.entries.set(photoId, pins);
    while (this.entries.size > PHOTO_PIN_CACHE_LIMIT) {
      const oldest = this.entries.keys().next().value!;
      this.entries.delete(oldest);
    }
  }
}

import {
  FLAGGED_PHOTO_CACHE_DB_NAME,
  FLAGGED_PHOTO_CACHE_DB_VERSION,
  FLAGGED_PHOTO_CACHE_STORE_NAME,
} from "@/lib/storageKeys";

export const MAX_FLAGGED_PHOTO_CACHE_ENTRIES = 40;
export const MAX_FLAGGED_PHOTO_CACHE_BYTES = 64 * 1024 * 1024;

interface CachedFlaggedPhoto {
  cacheKey: string;
  identityId: string;
  url: string;
  blob: Blob;
  byteLength: number;
  lastAccessedAt: number;
}

let cacheGeneration = 0;
const inFlightLoads = new Map<string, Promise<Blob | null>>();

function openFlaggedPhotoCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(
      FLAGGED_PHOTO_CACHE_DB_NAME,
      FLAGGED_PHOTO_CACHE_DB_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(FLAGGED_PHOTO_CACHE_STORE_NAME)) {
        database.createObjectStore(FLAGGED_PHOTO_CACHE_STORE_NAME, {
          keyPath: "cacheKey",
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Flagged photo cache upgrade was blocked"));
  });
}

function canonicalPhotoUrl(photoUrl: string): string | null {
  try {
    const url = new URL(photoUrl, window.location.origin);
    if (
      url.origin !== window.location.origin ||
      !["/uploads/", "/objects/"].some(prefix => url.pathname.startsWith(prefix))
    ) {
      return null;
    }
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function cacheKey(identityId: string, url: string): string {
  return `${encodeURIComponent(identityId)}:${url}`;
}

async function readCachedPhoto(
  key: string,
  identityId: string,
  url: string,
): Promise<Blob | null> {
  const database = await openFlaggedPhotoCache();
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const transaction = database.transaction(
        FLAGGED_PHOTO_CACHE_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME);
      const request = store.get(key);
      let blob: Blob | null = null;
      request.onsuccess = () => {
        const record = request.result as CachedFlaggedPhoto | undefined;
        if (
          record?.identityId === identityId &&
          record.url === url &&
          record.blob instanceof Blob &&
          record.byteLength === record.blob.size
        ) {
          blob = record.blob;
          store.put({ ...record, lastAccessedAt: Date.now() });
        } else if (record) {
          store.delete(key);
        }
      };
      transaction.oncomplete = () => resolve(blob);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache read aborted"));
    });
  } finally {
    database.close();
  }
}

async function writeCachedPhoto(
  record: CachedFlaggedPhoto,
): Promise<boolean> {
  if (record.byteLength <= 0 || record.byteLength > MAX_FLAGGED_PHOTO_CACHE_BYTES) {
    return false;
  }
  const database = await openFlaggedPhotoCache();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(
        FLAGGED_PHOTO_CACHE_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME);
      const request = store.getAll();
      let stored = false;
      request.onsuccess = () => {
        const records = (request.result as CachedFlaggedPhoto[])
          .filter(existing => existing.cacheKey !== record.cacheKey)
          .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
        let retainedBytes = records.reduce((total, existing) => total + existing.byteLength, 0);
        while (
          records.length >= MAX_FLAGGED_PHOTO_CACHE_ENTRIES ||
          retainedBytes + record.byteLength > MAX_FLAGGED_PHOTO_CACHE_BYTES
        ) {
          const oldest = records.shift();
          if (!oldest) break;
          retainedBytes -= oldest.byteLength;
          store.delete(oldest.cacheKey);
        }
        if (
          records.length < MAX_FLAGGED_PHOTO_CACHE_ENTRIES &&
          retainedBytes + record.byteLength <= MAX_FLAGGED_PHOTO_CACHE_BYTES
        ) {
          store.put(record);
          stored = true;
        }
      };
      transaction.oncomplete = () => resolve(stored);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache write aborted"));
    });
  } finally {
    database.close();
  }
}

/**
 * Return a protected parent photo only when its blob is safely persisted.
 * Any storage or network failure leaves rendering to the ordinary authenticated
 * image request.
 */
async function fetchAndCachePhoto(
  identityId: string,
  url: string,
  key: string,
  generation: number,
): Promise<Blob | null> {
  try {
    const cached = await readCachedPhoto(key, identityId, url);
    if (cached) return generation === cacheGeneration ? cached : null;
  } catch {
    return null;
  }

  try {
    const response = await fetch(url, {
      credentials: "include",
      cache: "no-store",
    });
    if (
      !response.ok ||
      !response.headers.get("content-type")?.toLowerCase().startsWith("image/")
    ) return null;
    const blob = await response.blob();
    if (!blob.size || generation !== cacheGeneration) return null;
    const stored = await writeCachedPhoto({
      cacheKey: key,
      identityId,
      url,
      blob,
      byteLength: blob.size,
      lastAccessedAt: Date.now(),
    });
    return stored && generation === cacheGeneration ? blob : null;
  } catch {
    return null;
  }
}

export function loadFlaggedParentPhoto(
  identityId: string | null | undefined,
  photoUrl: string,
): Promise<Blob | null> {
  if (!identityId) return Promise.resolve(null);
  const url = canonicalPhotoUrl(photoUrl);
  if (!url) return Promise.resolve(null);
  const key = cacheKey(identityId, url);
  const pending = inFlightLoads.get(key);
  if (pending) return pending;
  const generation = cacheGeneration;
  const load = fetchAndCachePhoto(identityId, url, key, generation);
  inFlightLoads.set(key, load);
  void load.finally(() => {
    if (inFlightLoads.get(key) === load) inFlightLoads.delete(key);
  });
  return load;
}

/** Clear all protected parent-photo blobs during logout or identity changes. */
export async function clearFlaggedParentPhotoCache(): Promise<void> {
  cacheGeneration++;
  inFlightLoads.clear();
  try {
    const database = await openFlaggedPhotoCache();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(
          FLAGGED_PHOTO_CACHE_STORE_NAME,
          "readwrite",
        );
        transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME).clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache clear aborted"));
      });
    } finally {
      database.close();
    }
  } catch {
    // Identity is also part of every cache key, so a failed cleanup cannot
    // make one account's image available to another account.
  }
}

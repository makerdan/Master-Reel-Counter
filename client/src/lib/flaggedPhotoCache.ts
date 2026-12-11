import {
  FLAGGED_PHOTO_CACHE_DB_NAME,
  FLAGGED_PHOTO_CACHE_DB_VERSION,
  FLAGGED_PHOTO_CACHE_STORE_NAME,
} from "@/lib/storageKeys";

export const MAX_FLAGGED_PHOTO_CACHE_ENTRIES = 40;
export const MAX_FLAGGED_PHOTO_CACHE_BYTES = 64 * 1024 * 1024;
export const FLAGGED_PHOTO_CACHE_IDB_TIMEOUT_MS = 2500;

interface CachedFlaggedPhoto {
  cacheKey: string;
  identityId: string;
  url: string;
  bytes: ArrayBuffer;
  mimeType: string;
  byteLength: number;
  lastAccessedAt: number;
}

interface LegacyCachedFlaggedPhoto {
  cacheKey: string;
  identityId: string;
  url: string;
  blob: Blob;
  byteLength: number;
  lastAccessedAt: number;
}

type StoredFlaggedPhotoRecord = CachedFlaggedPhoto | LegacyCachedFlaggedPhoto;

type CachedReadResult =
  | { kind: "bytes"; bytes: ArrayBuffer; mimeType: string }
  | { kind: "legacy"; blob: Blob; byteLength: number }
  | null;

let cacheGeneration = 0;
const inFlightLoads = new Map<string, Promise<Blob | null>>();

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Flagged photo cache ${label} timed out`));
    }, FLAGGED_PHOTO_CACHE_IDB_TIMEOUT_MS);

    promise.then(
      value => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function withTransactionTimeout<T>(
  transaction: IDBTransaction,
  label: string,
  promise: Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        transaction.abort();
      } catch {
        // Transaction may already be inactive.
      }
      reject(new Error(`Flagged photo cache ${label} timed out`));
    }, FLAGGED_PHOTO_CACHE_IDB_TIMEOUT_MS);

    promise.then(
      value => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isArrayBufferRecord(record: StoredFlaggedPhotoRecord): record is CachedFlaggedPhoto {
  return (
    "bytes" in record &&
    record.bytes instanceof ArrayBuffer &&
    record.bytes.byteLength > 0 &&
    record.byteLength === record.bytes.byteLength &&
    typeof record.mimeType === "string" &&
    record.mimeType.toLowerCase().startsWith("image/")
  );
}

function isLegacyBlobRecord(record: StoredFlaggedPhotoRecord): record is LegacyCachedFlaggedPhoto {
  return (
    "blob" in record &&
    record.blob instanceof Blob &&
    record.blob.size > 0 &&
    record.byteLength === record.blob.size
  );
}

function openFlaggedPhotoCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Flagged photo cache open timed out"));
    }, FLAGGED_PHOTO_CACHE_IDB_TIMEOUT_MS);

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      fn();
    };

    const request = indexedDB.open(
      FLAGGED_PHOTO_CACHE_DB_NAME,
      FLAGGED_PHOTO_CACHE_DB_VERSION,
    );
    request.onupgradeneeded = () => {
      try {
        const database = request.result;
        if (!database.objectStoreNames.contains(FLAGGED_PHOTO_CACHE_STORE_NAME)) {
          database.createObjectStore(FLAGGED_PHOTO_CACHE_STORE_NAME, {
            keyPath: "cacheKey",
          });
        }
      } catch (error) {
        try {
          request.transaction?.abort();
        } catch {
          // Transaction may already be inactive.
        }
        settle(() => reject(error));
      }
    };
    request.onsuccess = () => {
      if (settled) {
        try {
          request.result.close();
        } catch {
          // Ignore close errors for late open completions after timeout.
        }
        return;
      }
      settle(() => resolve(request.result));
    };
    request.onerror = () => settle(() => reject(request.error));
    request.onblocked = () => settle(() => reject(new Error("Flagged photo cache upgrade was blocked")));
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

async function deleteCachedPhotoRecord(key: string): Promise<void> {
  const database = await openFlaggedPhotoCache();
  try {
    const transaction = database.transaction(
      FLAGGED_PHOTO_CACHE_STORE_NAME,
      "readwrite",
    );
    const txPromise = new Promise<void>((resolve, reject) => {
      transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache delete aborted"));
    });
    await withTransactionTimeout(transaction, "delete", txPromise);
  } finally {
    database.close();
  }
}

async function readCachedPhoto(
  key: string,
  identityId: string,
  url: string,
): Promise<Blob | null> {
  const database = await openFlaggedPhotoCache();
  let readResult: CachedReadResult = null;
  try {
    const transaction = database.transaction(
      FLAGGED_PHOTO_CACHE_STORE_NAME,
      "readwrite",
    );
    const txPromise = new Promise<CachedReadResult>((resolve, reject) => {
      const store = transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME);
      const request = store.get(key);
      let result: CachedReadResult = null;
      request.onsuccess = () => {
        try {
          const record = request.result as StoredFlaggedPhotoRecord | undefined;
          if (record?.identityId === identityId && record.url === url) {
            if (isArrayBufferRecord(record)) {
              result = {
                kind: "bytes",
                bytes: record.bytes,
                mimeType: record.mimeType,
              };
              store.put({ ...record, lastAccessedAt: Date.now() });
            } else if (isLegacyBlobRecord(record)) {
              result = {
                kind: "legacy",
                blob: record.blob,
                byteLength: record.byteLength,
              };
            } else {
              store.delete(key);
            }
          } else if (record) {
            store.delete(key);
          }
        } catch (error) {
          try {
            transaction.abort();
          } catch {
            // Transaction may already be inactive.
          }
          reject(error);
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache read aborted"));
    });
    readResult = await withTransactionTimeout(transaction, "read", txPromise);
  } finally {
    database.close();
  }

  if (!readResult) return null;
  if (readResult.kind === "bytes") {
    return new Blob([readResult.bytes], { type: readResult.mimeType });
  }

  // Legacy Blob record: materialize bytes into a fresh in-memory Blob and
  // migrate the stored record away from file-backed Blobs.
  try {
    const bytes = await withTimeout(readResult.blob.arrayBuffer(), "legacy blob read");
    const mimeType = readResult.blob.type?.trim() || "image/jpeg";
    if (!bytes.byteLength || bytes.byteLength !== readResult.byteLength) {
      await deleteCachedPhotoRecord(key).catch(() => {});
      return null;
    }
    if (mimeType.toLowerCase().startsWith("image/")) {
      await writeCachedPhoto({
        cacheKey: key,
        identityId,
        url,
        bytes,
        mimeType,
        byteLength: bytes.byteLength,
        lastAccessedAt: Date.now(),
      }).catch(() => {});
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    await deleteCachedPhotoRecord(key).catch(() => {});
    return null;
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
    const transaction = database.transaction(
      FLAGGED_PHOTO_CACHE_STORE_NAME,
      "readwrite",
    );
    const txPromise = new Promise<boolean>((resolve, reject) => {
      const store = transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME);
      const request = store.getAll();
      let stored = false;
      request.onsuccess = () => {
        try {
          const records = (request.result as StoredFlaggedPhotoRecord[])
            .filter(existing => existing.cacheKey !== record.cacheKey)
            .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
          let retainedBytes = records.reduce(
            (total, existing) => total + (Number.isFinite(existing.byteLength) ? existing.byteLength : 0),
            0,
          );
          while (
            records.length >= MAX_FLAGGED_PHOTO_CACHE_ENTRIES ||
            retainedBytes + record.byteLength > MAX_FLAGGED_PHOTO_CACHE_BYTES
          ) {
            const oldest = records.shift();
            if (!oldest) break;
            retainedBytes -= Number.isFinite(oldest.byteLength) ? oldest.byteLength : 0;
            store.delete(oldest.cacheKey);
          }
          if (
            records.length < MAX_FLAGGED_PHOTO_CACHE_ENTRIES &&
            retainedBytes + record.byteLength <= MAX_FLAGGED_PHOTO_CACHE_BYTES
          ) {
            store.put(record);
            stored = true;
          }
        } catch (error) {
          try {
            transaction.abort();
          } catch {
            // Transaction may already be inactive.
          }
          reject(error);
        }
      };
      transaction.oncomplete = () => resolve(stored);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache write aborted"));
    });
    return await withTransactionTimeout(transaction, "write", txPromise);
  } finally {
    database.close();
  }
}

/**
 * Return a protected parent photo only when its bytes are safely persisted.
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
    const contentType = response.headers.get("content-type")?.trim() ?? "";
    if (
      !response.ok ||
      !contentType.toLowerCase().startsWith("image/")
    ) return null;
    const bytes = await response.arrayBuffer();
    if (!bytes.byteLength || generation !== cacheGeneration) return null;
    const stored = await writeCachedPhoto({
      cacheKey: key,
      identityId,
      url,
      bytes,
      mimeType: contentType,
      byteLength: bytes.byteLength,
      lastAccessedAt: Date.now(),
    });
    return stored && generation === cacheGeneration
      ? new Blob([bytes], { type: contentType })
      : null;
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

/** Remove a single cached parent-photo entry (for example after an image decode failure). */
export async function evictFlaggedParentPhoto(
  identityId: string | null | undefined,
  photoUrl: string,
): Promise<void> {
  if (!identityId) return;
  const url = canonicalPhotoUrl(photoUrl);
  if (!url) return;
  const key = cacheKey(identityId, url);
  inFlightLoads.delete(key);
  try {
    await deleteCachedPhotoRecord(key);
  } catch {
    // Best-effort eviction; rendering still falls back to the direct URL.
  }
}

/** Clear all protected parent-photo blobs during logout or identity changes. */
export async function clearFlaggedParentPhotoCache(): Promise<void> {
  cacheGeneration++;
  inFlightLoads.clear();
  try {
    const database = await openFlaggedPhotoCache();
    try {
      const transaction = database.transaction(
        FLAGGED_PHOTO_CACHE_STORE_NAME,
        "readwrite",
      );
      const txPromise = new Promise<void>((resolve, reject) => {
        transaction.objectStore(FLAGGED_PHOTO_CACHE_STORE_NAME).clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error("Flagged photo cache clear aborted"));
      });
      await withTransactionTimeout(transaction, "clear", txPromise);
    } finally {
      database.close();
    }
  } catch {
    // Identity is also part of every cache key, so a failed cleanup cannot
    // make one account's image available to another account.
  }
}

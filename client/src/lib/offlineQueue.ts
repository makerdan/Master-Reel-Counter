import { reserveAutoSectionRange } from "./autoSection";

const DB_NAME = "reel-counter-offline";
const DB_VERSION = 4;
const PHOTO_STORE = "photo-queue";
const ENTRY_STORE = "entry-queue";
const PHOTO_COOLDOWN_STORE = "photo-upload-cooldowns";
const AUTO_SECTION_STORE = "auto-section-counters";

const QUEUE_CHANGE_EVENT = "offline-queue-change";

const photosBeingDiscarded = new Set<string>();
const discardedPhotosWithActiveConsumers = new Set<string>();
const activePhotoConsumerCounts = new Map<string, number>();

export function beginQueuedPhotoDiscard(ids: readonly string[]): void {
  for (const id of ids) photosBeingDiscarded.add(id);
}

export function completeQueuedPhotoDiscard(ids: readonly string[]): void {
  for (const id of ids) {
    photosBeingDiscarded.delete(id);
    if ((activePhotoConsumerCounts.get(id) ?? 0) > 0) {
      discardedPhotosWithActiveConsumers.add(id);
    }
  }
}

export function cancelQueuedPhotoDiscard(ids: readonly string[]): void {
  for (const id of ids) {
    photosBeingDiscarded.delete(id);
    discardedPhotosWithActiveConsumers.delete(id);
  }
}

export function isQueuedPhotoDiscardRequested(id: string): boolean {
  return photosBeingDiscarded.has(id) || discardedPhotosWithActiveConsumers.has(id);
}

/** Keeps a successful discard fence alive until this local queue consumer exits. */
export function trackQueuedPhotoConsumer(id: string): () => void {
  activePhotoConsumerCounts.set(id, (activePhotoConsumerCounts.get(id) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (activePhotoConsumerCounts.get(id) ?? 1) - 1;
    if (remaining > 0) {
      activePhotoConsumerCounts.set(id, remaining);
      return;
    }
    activePhotoConsumerCounts.delete(id);
    discardedPhotosWithActiveConsumers.delete(id);
  };
}

function notifyQueueChange() {
  window.dispatchEvent(new Event(QUEUE_CHANGE_EVENT));
}

export function onQueueChange(callback: () => void): () => void {
  window.addEventListener(QUEUE_CHANGE_EVENT, callback);
  return () => window.removeEventListener(QUEUE_CHANGE_EVENT, callback);
}

export interface QueuedPhoto {
  id: string;
  registrationKey: string;
  sessionId: number;
  userId?: string;
  blob: Blob;
  originalFilename?: string;
  uploadFilename?: string;
  width?: number;
  height?: number;
  photoQuality?: number;
  aisle: string;
  section: string;
  notes: string;
  isReceiving: boolean;
  isOnFloor: boolean;
  autoSection?: boolean;
  autoSectionStep?: number;
  createdAt: number;
  inFlight?: boolean;
  claimedAt?: number;
  uploadedObjectPath?: string;
  isDetailShot?: boolean;
  isAlternateViewpoint?: boolean;
  parentPhotoId?: number;
  linkedPinLabel?: string;
  /**
   * Epoch ms before which no consumer may claim this photo. Set when the
   * server answered a direct upload with a temporary busy/429 reply.
   */
  retryNotBefore?: number;
  /** Consecutive busy/429 waits, used for the capped backoff step. */
  uploadWaitCount?: number;
}

export interface QueuedEntry {
  id: string;
  sessionId: number;
  userId?: string;
  data: Record<string, unknown>;
  createdAt: number;
  placeholderId?: number;
  inFlight?: boolean;
  claimedAt?: number;
  permanentlyFailed?: boolean;
  failureReason?: string;
}

interface PhotoUploadCooldown {
  ownerId: string;
  retryNotBefore: number;
  updatedAt: number;
}

interface AutoSectionCounter {
  key: string;
  nextSection: number;
}

export function dispatchEntrySynced(
  placeholderId: number,
  realId: number,
  sessionId: number,
  pinId?: number,
): void {
  window.dispatchEvent(
    new CustomEvent("reelcounter:entry-synced", {
      detail: { placeholderId, realId, sessionId, pinId },
    }),
  );
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PHOTO_STORE)) {
        db.createObjectStore(PHOTO_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(ENTRY_STORE)) {
        db.createObjectStore(ENTRY_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(PHOTO_COOLDOWN_STORE)) {
        db.createObjectStore(PHOTO_COOLDOWN_STORE, { keyPath: "ownerId" });
      }
      if (!db.objectStoreNames.contains(AUTO_SECTION_STORE)) {
        db.createObjectStore(AUTO_SECTION_STORE, { keyPath: "key" });
      }
    };
    req.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Offline storage upgrade is blocked by another open tab. Close other app tabs and retry."));
    };
    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      reject(req.error);
    };
  });
}

/**
 * Reserves a section range in a single IndexedDB read/write transaction.
 * Read/write transactions on this store serialize across same-origin tabs.
 */
export async function reserveAutoSections(
  sessionId: number,
  userId: string,
  aisle: string,
  minimumNextSection: number,
  count: number,
  step = 1,
): Promise<string[]> {
  if (!userId) throw new Error("Cannot reserve photo sections without an authenticated application identity");
  const normalizedAisle = aisle.trim().toLowerCase();
  if (!normalizedAisle) throw new Error("Cannot reserve photo sections without an aisle");
  const key = JSON.stringify([userId, sessionId, normalizedAisle]);
  const db = await openDB();

  return new Promise((resolve, reject) => {
    let settled = false;
    let sections: string[] = [];
    let allocationError: unknown;
    const tx = db.transaction(AUTO_SECTION_STORE, "readwrite");
    const store = tx.objectStore(AUTO_SECTION_STORE);
    const request = store.get(key);

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      db.close();
      reject(error instanceof Error ? error : new Error("Could not reserve automatic photo sections"));
    };

    request.onsuccess = () => {
      try {
        const counter = request.result as AutoSectionCounter | undefined;
        const reservation = reserveAutoSectionRange(
          counter?.nextSection,
          minimumNextSection,
          count,
          step,
        );
        sections = reservation.sections;
        store.put({ key, nextSection: reservation.nextSection } satisfies AutoSectionCounter);
      } catch (error) {
        allocationError = error;
        tx.abort();
      }
    };
    request.onerror = () => {
      allocationError = request.error;
      tx.abort();
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      db.close();
      resolve(sections);
    };
    tx.onerror = () => fail(allocationError ?? tx.error);
    tx.onabort = () => fail(allocationError ?? tx.error);
  });
}

export async function saveToQueue(item: QueuedPhoto): Promise<void> {
  if (!item.userId) {
    throw new Error("Cannot queue an offline photo without an authenticated application identity");
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    tx.objectStore(PHOTO_STORE).put(item);
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

export async function ensurePhotoRegistrationKey(item: QueuedPhoto): Promise<string> {
  if (item.registrationKey) return item.registrationKey;
  const registrationKey = item.id;
  await patchPhotoRecord(item.id, { registrationKey });
  return registrationKey;
}

export async function persistPhotoUploadedObjectPath(id: string, uploadedObjectPath: string, expectedOwner?: string): Promise<void> {
  return patchPhotoRecord(id, { uploadedObjectPath }, expectedOwner);
}
export async function removeFromQueue(id: string, expectedOwner?: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    const store = tx.objectStore(PHOTO_STORE);
    const req = store.get(id);
    req.onsuccess = () => {
      const item = req.result as QueuedPhoto | undefined;
      if (item && (!expectedOwner || item.userId === expectedOwner)) store.delete(id);
    };
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Returns queued photos, optionally filtered by session and/or user.
 *
 * **Always pass `userId` in UI contexts.** Omitting it returns items for ALL
 * users on this device, which inflates any count or list shown to the current
 * user. The only legitimate callers without a userId are internal migration and
 * admin helpers that intentionally operate on the full store.
 */
export async function getQueuedPhotos(sessionId?: number, userId?: string): Promise<QueuedPhoto[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readonly");
    const req = tx.objectStore(PHOTO_STORE).getAll();
    req.onsuccess = () => {
      let results = req.result as QueuedPhoto[];
      if (sessionId !== undefined) {
        results = results.filter(r => r.sessionId === sessionId);
      }
      if (userId !== undefined) {
        // Ownerless records are legacy data and must never be adopted by the
        // current identity. They are purged during startup migration below.
        results = results.filter(r => r.userId === userId);
      }
      resolve(results.sort((a, b) => a.createdAt - b.createdAt));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearQueue(sessionId?: number, userId?: string): Promise<void> {
  const items = await getQueuedPhotos(sessionId, userId);
  if (sessionId !== undefined || userId !== undefined) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, "readwrite");
      const store = tx.objectStore(PHOTO_STORE);
      for (const item of items) {
        store.delete(item.id);
      }
      tx.oncomplete = () => { resolve(); notifyQueueChange(); };
      tx.onerror = () => reject(tx.error);
    });
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    tx.objectStore(PHOTO_STORE).clear();
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Atomically deletes only the requested photo IDs that still belong to the
 * expected session and authenticated owner.
 */
export async function clearQueuedPhotos(
  ids: readonly string[],
  sessionId: number,
  userId: string,
): Promise<void> {
  return withPhotoRegistrationLock(sessionId, userId, () =>
    deleteConfirmedQueuedPhotos(ids, sessionId, userId));
}

/**
 * Serialize only registration (not the potentially long blob upload) with
 * discard across tabs. Holding this through the response makes a successful
 * registration precede discard; discard never deletes committed server photos.
 * Queue presence is the durable cancellation authority, even if a tab missed
 * every notification or was suspended while the other tab discarded the item.
 */
export async function registerQueuedPhoto<T>(
  photo: Pick<QueuedPhoto, "id" | "sessionId" | "userId" | "registrationKey">,
  register: () => Promise<T>,
): Promise<T | undefined> {
  if (!photo.userId) throw new Error("Cannot register a queued photo without an authenticated application identity");
  return withPhotoRegistrationLock(photo.sessionId, photo.userId, async () => {
    const db = await openDB();
    const current = await new Promise<QueuedPhoto | undefined>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, "readonly");
      const request = tx.objectStore(PHOTO_STORE).get(photo.id);
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
    if (!current || current.userId !== photo.userId || current.sessionId !== photo.sessionId
      || current.registrationKey !== photo.registrationKey
      || isQueuedPhotoDiscardRequested(photo.id)) return undefined;
    return register();
  });
}

function withPhotoRegistrationLock<T>(
  sessionId: number,
  userId: string,
  action: () => Promise<T>,
): Promise<T> {
  if (!userId) throw new Error("Cannot coordinate queued photos without an authenticated application identity");
  if (!navigator.locks) {
    throw new Error("This browser cannot safely coordinate queued photo registration across tabs");
  }
  return navigator.locks.request(
    JSON.stringify(["reel-counter-photo-registration", userId, sessionId]),
    action,
  );
}

async function deleteConfirmedQueuedPhotos(
  ids: readonly string[],
  sessionId: number,
  userId: string,
): Promise<void> {
  if (!userId) {
    throw new Error("Cannot discard queued photos without an authenticated application identity");
  }
  const uniqueIds = Array.from(new Set(ids));
  if (uniqueIds.length === 0) return;

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    const store = tx.objectStore(PHOTO_STORE);
    let scopeMismatch = false;
    for (const id of uniqueIds) {
      const request = store.get(id);
      request.onsuccess = () => {
        const item = request.result as QueuedPhoto | undefined;
        if (item && item.sessionId === sessionId && item.userId === userId) {
          store.delete(id);
        } else if (item) {
          scopeMismatch = true;
          tx.abort();
        }
      };
    }
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => {};
    tx.onabort = () => reject(
      scopeMismatch
        ? new Error("A queued photo no longer matches the confirmed session and owner")
        : tx.error ?? new Error("Could not discard queued photos"),
    );
  });
}

export async function saveEntryToQueue(item: QueuedEntry): Promise<void> {
  if (!item.userId) {
    throw new Error("Cannot queue an offline entry without an authenticated application identity");
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, "readwrite");
    tx.objectStore(ENTRY_STORE).put(item);
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

export async function removeEntryFromQueue(id: string, expectedOwner?: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, "readwrite");
    const store = tx.objectStore(ENTRY_STORE);
    const req = store.get(id);
    req.onsuccess = () => {
      const item = req.result as QueuedEntry | undefined;
      if (item && (!expectedOwner || item.userId === expectedOwner)) store.delete(id);
    };
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Returns queued entries, optionally filtered by session and/or user.
 *
 * **Always pass `userId` in UI contexts.** Omitting it returns items for ALL
 * users on this device, which inflates any count or list shown to the current
 * user. The only legitimate callers without a userId are internal migration and
 * admin helpers that intentionally operate on the full store.
 */
export async function getQueuedEntries(sessionId?: number, userId?: string): Promise<QueuedEntry[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, "readonly");
    const req = tx.objectStore(ENTRY_STORE).getAll();
    req.onsuccess = () => {
      let results = req.result as QueuedEntry[];
      if (sessionId !== undefined) {
        results = results.filter(r => r.sessionId === sessionId);
      }
      if (userId !== undefined) {
        // Ownerless records are not eligible for display or submission by any
        // authenticated identity.
        results = results.filter(r => r.userId === userId);
      }
      resolve(results.sort((a, b) => a.createdAt - b.createdAt));
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Returns the total number of queued items (photos + entries) pending sync.
 *
 * **Always pass `userId` in UI contexts.** Omitting it counts items for ALL
 * users on this device and will show an inflated badge number to the current
 * user. The only legitimate callers without a userId are internal diagnostics
 * or admin helpers that need the full device-wide total.
 */
export async function getPendingCount(userId?: string): Promise<number> {
  const photos = await getQueuedPhotos(undefined, userId);
  const entries = await getQueuedEntries(undefined, userId);
  return photos.length + entries.length;
}

export interface QueueReconciliationResult {
  reassignedPhotos: number;
  reassignedEntries: number;
  ownerlessPhotos: number;
  ownerlessEntries: number;
}

const identityInitializationPromises = new Map<string, Promise<QueueReconciliationResult>>();

/**
 * Reassign records only when their existing owner is a server-verified alias
 * of the current account. Both stores are updated in one transaction so queue
 * filtering and cleanup cannot observe a partially migrated identity.
 */
export async function reconcileQueueOwnership(
  canonicalUserId: string,
  verifiedAliases: readonly string[],
): Promise<QueueReconciliationResult> {
  const aliases = new Set(
    verifiedAliases.filter(alias => alias.length > 0 && alias !== canonicalUserId),
  );
  const result: QueueReconciliationResult = {
    reassignedPhotos: 0,
    reassignedEntries: 0,
    ownerlessPhotos: 0,
    ownerlessEntries: 0,
  };
  if (aliases.size === 0) return result;

  const db = await openDB();
  let cooldownReassigned = false;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([PHOTO_STORE, ENTRY_STORE, PHOTO_COOLDOWN_STORE], "readwrite");
    const reconcileStore = (
      storeName: string,
      reassignedKey: "reassignedPhotos" | "reassignedEntries",
      ownerlessKey: "ownerlessPhotos" | "ownerlessEntries",
    ) => {
      const store = tx.objectStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => {
        for (const item of request.result as Array<{ userId?: unknown }>) {
          if (typeof item.userId !== "string" || item.userId.length === 0) {
            result[ownerlessKey]++;
          } else if (aliases.has(item.userId)) {
            store.put({ ...item, userId: canonicalUserId });
            result[reassignedKey]++;
          }
        }
      };
    };
    reconcileStore(PHOTO_STORE, "reassignedPhotos", "ownerlessPhotos");
    reconcileStore(ENTRY_STORE, "reassignedEntries", "ownerlessEntries");
    const cooldownStore = tx.objectStore(PHOTO_COOLDOWN_STORE);
    const cooldownRequest = cooldownStore.getAll();
    cooldownRequest.onsuccess = () => {
      const now = Date.now();
      const cooldowns = cooldownRequest.result as PhotoUploadCooldown[];
      const ownerCooldowns = cooldowns.filter(item => item.ownerId === canonicalUserId);
      const aliasCooldowns = cooldowns.filter(item => aliases.has(item.ownerId));
      if (aliasCooldowns.length === 0) return;
      let retryNotBefore = Math.max(
        ...ownerCooldowns
          .filter(item => isPhotoWaiting({ retryNotBefore: item.retryNotBefore }, now))
          .map(item => item.retryNotBefore),
        now,
      );
      for (const cooldown of aliasCooldowns) {
        if (isPhotoWaiting({ retryNotBefore: cooldown.retryNotBefore }, now)) {
          retryNotBefore = Math.max(retryNotBefore, cooldown.retryNotBefore);
        }
        cooldownStore.delete(cooldown.ownerId);
      }
      if (retryNotBefore > now) {
        cooldownStore.put({ ownerId: canonicalUserId, retryNotBefore, updatedAt: now });
      }
      cooldownReassigned = true;
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  if (result.reassignedPhotos > 0 || result.reassignedEntries > 0 || cooldownReassigned) {
    notifyQueueChange();
  }
  return result;
}

/**
 * Shared startup barrier for every identity-scoped queue consumer.
 * Reconciliation must finish before owner-filtered reads or claim recovery.
 */
export function initializeOfflineQueueIdentity(
  canonicalUserId: string,
  verifiedAliases: readonly string[],
): Promise<QueueReconciliationResult> {
  const key = JSON.stringify([
    canonicalUserId,
    ...Array.from(new Set(verifiedAliases)).sort(),
  ]);
  let pending = identityInitializationPromises.get(key);
  if (!pending) {
    pending = reconcileQueueOwnership(canonicalUserId, verifiedAliases);
    identityInitializationPromises.set(key, pending);
    pending.catch(() => identityInitializationPromises.delete(key));
  }
  return pending;
}

export async function clearAllQueuedPhotos(userId?: string): Promise<void> {
  if (userId !== undefined) {
    return clearQueue(undefined, userId);
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    tx.objectStore(PHOTO_STORE).clear();
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

// ─── In-flight claim helpers ──────────────────────────────────────────────────
// Each queue item is marked inFlight=true before the drain loop submits it.
// The drain loop skips any item already marked inFlight, preventing
// double-submission when two drainers run concurrently (e.g. rapid reconnect
// events or multiple tabs open simultaneously).
// clearAllInFlight() resets stale inFlight flags left by interrupted page
// sessions and must be called once on startup.

// Atomically claims an item by setting inFlight=true only if it is currently
// false (or absent).  Returns true if the claim succeeded, false if another
// drainer already holds the claim.
//
// IDB guarantees that only one readwrite transaction can hold the lock on a
// given object store at a time, so the get→check→put sequence inside a single
// readwrite transaction is effectively atomic even under concurrent drainers
// (e.g. multiple browser tabs or rapid online/offline events).

export async function claimPhotoInFlight(id: string, expectedOwner?: string): Promise<boolean> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([PHOTO_STORE, PHOTO_COOLDOWN_STORE], "readwrite");
    const store = tx.objectStore(PHOTO_STORE);
    const cooldownStore = tx.objectStore(PHOTO_COOLDOWN_STORE);
    const req = store.get(id);
    let claimed = false;
    req.onsuccess = () => {
      const item = req.result as QueuedPhoto | undefined;
      if (!item || item.inFlight || (expectedOwner && item.userId !== expectedOwner)) return;
      const now = Date.now();
      if (isPhotoWaiting(item, now)) return;
      const ownerId = expectedOwner ?? item.userId;
      if (!ownerId) {
        store.put({ ...item, inFlight: true, claimedAt: now });
        claimed = true;
        return;
      }
      const cooldownReq = cooldownStore.get(ownerId);
      cooldownReq.onsuccess = () => {
        const cooldown = cooldownReq.result as PhotoUploadCooldown | undefined;
        // Check the durable owner-wide deadline in the same transaction as the
        // claim, so foreground/background tabs cannot race past a 429.
        if (cooldown && isPhotoWaiting({ retryNotBefore: cooldown.retryNotBefore }, now)) return;
        store.put({ ...item, inFlight: true, claimedAt: now });
        claimed = true;
      };
    };
    tx.oncomplete = () => resolve(claimed);
    tx.onerror = () => reject(tx.error);
  });
}

export async function claimEntryInFlight(id: string, expectedOwner?: string): Promise<boolean> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, "readwrite");
    const store = tx.objectStore(ENTRY_STORE);
    const req = store.get(id);
    let claimed = false;
    req.onsuccess = () => {
      const item = req.result as QueuedEntry | undefined;
      if (!item || item.inFlight || (expectedOwner && item.userId !== expectedOwner)) return;
      store.put({ ...item, inFlight: true, claimedAt: Date.now() });
      claimed = true;
    };
    tx.oncomplete = () => resolve(claimed);
    tx.onerror = () => reject(tx.error);
  });
}

// Non-atomic release helpers — safe to use because the caller already holds
// the claim (and is the only one mutating it at this point).

async function patchPhotoRecord(id: string, patch: Partial<QueuedPhoto>, expectedOwner?: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, "readwrite");
    const store = tx.objectStore(PHOTO_STORE);
    const req = store.get(id);
    req.onsuccess = () => {
      const item = req.result as QueuedPhoto | undefined;
      if (item && (!expectedOwner || item.userId === expectedOwner)) store.put({ ...item, ...patch });
    };
    tx.oncomplete = () => { resolve(); notifyQueueChange(); };
    tx.onerror = () => reject(tx.error);
  });
}

async function patchEntryRecord(id: string, patch: Partial<QueuedEntry>, expectedOwner?: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, "readwrite");
    const store = tx.objectStore(ENTRY_STORE);
    const req = store.get(id);
    req.onsuccess = () => {
      const item = req.result as QueuedEntry | undefined;
      if (item && (!expectedOwner || item.userId === expectedOwner)) store.put({ ...item, ...patch });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearPhotoInFlight(id: string, expectedOwner?: string): Promise<void> {
  return patchPhotoRecord(id, { inFlight: false }, expectedOwner);
}

/**
 * Releases the caller's claim and records when the photo may next be tried.
 * The bytes, registration key and any uploaded object path are untouched.
 */
export async function deferPhotoUpload(
  id: string,
  retryNotBefore: number,
  uploadWaitCount: number,
  expectedOwner?: string,
): Promise<number> {
  if (!Number.isFinite(retryNotBefore) || !Number.isFinite(uploadWaitCount) || uploadWaitCount < 0) {
    throw new Error("Cannot defer a photo upload without a valid deadline");
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([PHOTO_STORE, PHOTO_COOLDOWN_STORE], "readwrite");
    const photos = tx.objectStore(PHOTO_STORE);
    const cooldowns = tx.objectStore(PHOTO_COOLDOWN_STORE);
    const photoReq = photos.get(id);
    let durableDeadline: number | undefined;
    photoReq.onsuccess = () => {
      const item = photoReq.result as QueuedPhoto | undefined;
      const ownerId = expectedOwner ?? item?.userId;
      if (!item || !ownerId || item.userId !== ownerId) {
        tx.abort();
        return;
      }
      const cooldownReq = cooldowns.get(ownerId);
      cooldownReq.onsuccess = () => {
        const now = Date.now();
        const existing = cooldownReq.result as PhotoUploadCooldown | undefined;
        const existingDeadline = existing
          && isPhotoWaiting({ retryNotBefore: existing.retryNotBefore }, now)
          ? existing.retryNotBefore
          : now;
        durableDeadline = Math.min(
          Math.max(now, retryNotBefore, existingDeadline),
          now + PHOTO_WAIT_MAX_HORIZON_MS,
        );
        cooldowns.put({ ownerId, retryNotBefore: durableDeadline, updatedAt: now });
        photos.put({
          ...item,
          inFlight: false,
          claimedAt: undefined,
          retryNotBefore: durableDeadline,
          uploadWaitCount,
        });
      };
    };
    tx.oncomplete = () => {
      if (durableDeadline === undefined) {
        reject(new Error("Photo upload cooldown was not saved"));
        return;
      }
      notifyQueueChange();
      resolve(durableDeadline);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Photo upload cooldown was not saved"));
  });
}

// Any persisted wait further out than this (for example after the device clock
// moved backwards) is ignored so a photo can never be parked indefinitely.
export const PHOTO_WAIT_MAX_HORIZON_MS = 6 * 60 * 1000;

/** True while a persisted busy/429 wait has not yet elapsed. */
export function isPhotoWaiting(item: Pick<QueuedPhoto, "retryNotBefore">, now = Date.now()): boolean {
  return typeof item.retryNotBefore === "number"
    && Number.isFinite(item.retryNotBefore)
    && item.retryNotBefore > now
    && item.retryNotBefore - now <= PHOTO_WAIT_MAX_HORIZON_MS;
}

/** Returns the current owner's shared cooldown, if it has not expired. */
export async function getPhotoUploadCooldown(ownerId: string, now = Date.now()): Promise<number | undefined> {
  if (!ownerId) return undefined;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTO_COOLDOWN_STORE, "readonly");
    const req = tx.objectStore(PHOTO_COOLDOWN_STORE).get(ownerId);
    let deadline: number | undefined;
    req.onsuccess = () => {
      const cooldown = req.result as PhotoUploadCooldown | undefined;
      if (cooldown && isPhotoWaiting({ retryNotBefore: cooldown.retryNotBefore }, now)) {
        deadline = cooldown.retryNotBefore;
      }
    };
    tx.oncomplete = () => resolve(deadline);
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearEntryInFlight(id: string, expectedOwner?: string): Promise<void> {
  return patchEntryRecord(id, { inFlight: false }, expectedOwner);
}

// How long a claim is considered "fresh" (i.e. likely still being processed).
// Any inFlight claim stamped within this window is preserved so that a second
// tab or rapid-reconnect event cannot reset a claim that is actively in use.
// Chosen to be comfortably longer than a realistic single-item submit cycle
// (upload + record create).  Crashed-page claims expire after this period.
export const CLAIM_STALENESS_MS = 2 * 60 * 1000; // 2 minutes
export const CLAIM_FUTURE_SKEW_MS = 30 * 1000;

// Resets inFlight flags ONLY for claims that are demonstrably stale (older
// than CLAIM_STALENESS_MS or missing a claimedAt timestamp).
// Call once on app startup so items stranded by a previous page crash are
// retried, without disturbing active claims from another tab.
export async function clearStaleInFlight(userId: string): Promise<void> {
  const db = await openDB();
  const now = Date.now();

  const resetStore = (storeName: string) =>
    new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      let resetAny = false;
      req.onsuccess = () => {
        for (const item of req.result as Array<Record<string, unknown>>) {
          if (item.userId !== userId) continue;
          if (!item.inFlight) continue;
          const claimedAt = item.claimedAt;
          const validClaimTime =
            typeof claimedAt === "number"
            && Number.isFinite(claimedAt)
            && claimedAt <= now + CLAIM_FUTURE_SKEW_MS;
          const age = validClaimTime ? now - claimedAt : Infinity;
          if (age >= CLAIM_STALENESS_MS) {
            store.put({ ...item, inFlight: false, claimedAt: undefined });
            resetAny = true;
          }
        }
      };
      tx.oncomplete = () => resolve(resetAny);
      tx.onerror = () => reject(tx.error);
    });

  const photoReset = await resetStore(PHOTO_STORE);
  const entryReset = await resetStore(ENTRY_STORE);
  if (photoReset || entryReset) notifyQueueChange();
}

// ─── Permanently-failed entry helpers ────────────────────────────────────────
// These persist the failure state to IDB so that the warning panel is
// restored immediately after a page reload, without having to exhaust retries
// again.

export async function markEntryPermanentlyFailed(id: string, reason: string, expectedOwner?: string): Promise<void> {
  return patchEntryRecord(id, { permanentlyFailed: true, failureReason: reason }, expectedOwner);
}

export async function clearEntryPermanentlyFailed(id: string, expectedOwner?: string): Promise<void> {
  return patchEntryRecord(id, { permanentlyFailed: false, failureReason: undefined }, expectedOwner);
}

export async function getFailedQueuedEntries(userId?: string): Promise<QueuedEntry[]> {
  const all = await getQueuedEntries(undefined, userId);
  return all.filter(e => e.permanentlyFailed === true);
}

export async function clearLegacyQueueItems(): Promise<void> {
  // Ownerless records cannot be safely attributed to the signed-in account.
  // Keep them quarantined by strict owner filtering rather than deleting data
  // that may be recoverable through a future, trustworthy ownership mechanism.
  await openDB();
}

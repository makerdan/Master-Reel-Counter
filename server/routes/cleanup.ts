import path from "node:path";
import { canonicalPhysicalObjectKey } from "../replit_integrations/object_storage";

export function resolveLocalUploadPath(
  uploadsDir: string,
  objectStorageKey: string,
): { filename: string; path: string } | undefined {
  const physicalKey = canonicalPhysicalObjectKey(objectStorageKey);
  if (!physicalKey.startsWith("/uploads/")) return undefined;

  const filename = physicalKey.slice("/uploads/".length);
  if (
    filename.length === 0
    || filename.length > 255
    || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename)
  ) {
    return undefined;
  }

  const root = path.resolve(uploadsDir);
  const localPath = path.resolve(root, filename);
  if (path.dirname(localPath) !== root) return undefined;
  return { filename, path: localPath };
}

/**
 * Injectable dependencies for executePhotoDeletion. Database deletion happens
 * before storage cleanup; storage failures become retry work.
 */
export interface PhotoDeletionDeps {
  deletePhotoFromDb: (photoId: number) => Promise<void>;
  isObjectKeyShared: (key: string, excludePhotoId: number) => Promise<boolean>;
  deleteStorageFile: (key: string) => Promise<void>;
  recordStorageCleanupRetry: (key: string) => Promise<void>;
}

export async function executePhotoDeletion(
  photo: { id: number; objectStorageKey: string },
  deps: PhotoDeletionDeps,
  keepFile: boolean = false,
): Promise<void> {
  await deps.deletePhotoFromDb(photo.id);

  if (!keepFile) {
    try {
      const key = photo.objectStorageKey;
      const shared = await deps.isObjectKeyShared(key, photo.id);
      if (!shared) await deps.deleteStorageFile(key);
    } catch (err) {
      console.warn("Orphaned storage blob after DB delete (photo %d, key %s):", photo.id, photo.objectStorageKey, err);
      try {
        await deps.recordStorageCleanupRetry(canonicalPhysicalObjectKey(photo.objectStorageKey));
      } catch (queueError) {
        console.error("Could not record photo storage cleanup retry (photo %d, key %s):", photo.id, photo.objectStorageKey, queueError);
      }
    }
  }
}

export interface SessionPhotoFileCleanupDeps {
  isObjectKeyShared: (key: string, excludePhotoIds: number[]) => Promise<boolean>;
  deleteStorageFile: (key: string) => Promise<void>;
  recordStorageCleanupRetry: (key: string) => Promise<void>;
}

export async function executeSessionPhotoFileCleanup(
  sessionPhotos: Array<{ id: number; objectStorageKey: string }>,
  deps: SessionPhotoFileCleanupDeps,
): Promise<void> {
  const excludedPhotoIds = sessionPhotos.map((photo) => photo.id);
  const uniquePhysicalKeys = new Set(
    sessionPhotos.map((photo) => canonicalPhysicalObjectKey(photo.objectStorageKey)),
  );

  for (const key of uniquePhysicalKeys) {
    try {
      const shared = await deps.isObjectKeyShared(key, excludedPhotoIds);
      if (!shared) await deps.deleteStorageFile(key);
    } catch (err) {
      console.warn("Could not delete session photo file:", err);
      try {
        await deps.recordStorageCleanupRetry(key);
      } catch (queueError) {
        console.error("Could not record session photo storage cleanup retry:", queueError);
      }
    }
  }
}

export interface StorageCleanupRetryDeps {
  isObjectKeyReferenced: (key: string) => Promise<boolean>;
  deleteStorageFile: (key: string) => Promise<void>;
  deferRetry: (key: string) => Promise<void>;
  completeRetry: (key: string) => Promise<void>;
}

export async function executeStorageCleanupRetries(
  retries: Array<{ objectPath: string }>,
  deps: StorageCleanupRetryDeps,
): Promise<{ removed: number; deferred: number }> {
  let removed = 0;
  let deferred = 0;
  for (const retry of retries) {
    const key = canonicalPhysicalObjectKey(retry.objectPath);
    try {
      if (await deps.isObjectKeyReferenced(key)) {
        await deps.deferRetry(key);
        deferred += 1;
        continue;
      }
      await deps.deleteStorageFile(key);
      await deps.completeRetry(key);
      removed += 1;
    } catch (error) {
      console.warn("Photo storage cleanup retry failed for %s:", key, error);
      try {
        await deps.deferRetry(key);
      } catch (queueError) {
        console.error("Could not defer photo storage cleanup retry for %s:", key, queueError);
      }
      deferred += 1;
    }
  }
  return { removed, deferred };
}

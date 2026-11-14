import type { ProfileImageCleanupJob } from "@shared/schema";

export interface ProfileImageCleanupStore {
  isStorageKeyReferenced(objectPath: string): Promise<boolean>;
  enqueueProfileImageCleanup(objectPath: string): Promise<void>;
  getDueProfileImageCleanupJobs(now?: Date): Promise<ProfileImageCleanupJob[]>;
  recordProfileImageCleanupFailure(job: ProfileImageCleanupJob, now?: Date): Promise<void>;
  deleteProfileImageCleanupJob(id: number): Promise<void>;
  deleteProfileImageCleanupJobForKey(objectPath: string): Promise<void>;
}

export async function cleanupSupersededProfileImage(
  objectPath: string | null | undefined,
  dependencies: {
    store: ProfileImageCleanupStore;
    deleteObject: (key: string) => Promise<void>;
    logError?: (message: string, error: unknown) => void;
  },
): Promise<void> {
  if (!objectPath) return;
  try {
    if (await dependencies.store.isStorageKeyReferenced(objectPath)) {
      await dependencies.store.deleteProfileImageCleanupJobForKey(objectPath);
      return;
    }
    await dependencies.deleteObject(objectPath);
    await dependencies.store.deleteProfileImageCleanupJobForKey(objectPath);
  } catch (error) {
    try {
      await dependencies.store.enqueueProfileImageCleanup(objectPath);
    } catch (queueError) {
      dependencies.logError?.("Could not persist profile image cleanup retry work", queueError);
    }
    dependencies.logError?.("Profile image cleanup failed; retry work was retained", error);
  }
}

export async function retryProfileImageCleanup(
  dependencies: {
    store: ProfileImageCleanupStore;
    deleteObject: (key: string) => Promise<void>;
    now?: Date;
    logError?: (message: string, error: unknown) => void;
  },
): Promise<{ processed: number; deleted: number; failed: number }> {
  const jobs = await dependencies.store.getDueProfileImageCleanupJobs(dependencies.now);
  let deleted = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      if (!await dependencies.store.isStorageKeyReferenced(job.objectPath)) {
        await dependencies.deleteObject(job.objectPath);
        deleted++;
      }
      await dependencies.store.deleteProfileImageCleanupJob(job.id);
    } catch (error) {
      failed++;
      try {
        await dependencies.store.recordProfileImageCleanupFailure(job, dependencies.now);
      } catch (recordError) {
        dependencies.logError?.("Could not update profile image cleanup retry work", recordError);
      }
      dependencies.logError?.("Profile image cleanup retry failed", error);
    }
  }
  return { processed: jobs.length, deleted, failed };
}

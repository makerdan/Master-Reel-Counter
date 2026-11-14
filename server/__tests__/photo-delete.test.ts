/**
 * Integration tests for the photo deletion failure modes.
 *
 * Tests import and call the REAL `executePhotoDeletion` function from routes.ts
 * (not a synthetic re-implementation), so any regression in the production
 * sequencing logic will be caught here.
 *
 * The two failure branches under test:
 *
 *   Scenario 1 — DB cascade fails
 *     The storage file must not be touched. The photo remains fully accessible
 *     so the UI shows no broken reference.
 *
 *   Scenario 2 — Storage file removal fails after a successful DB cascade
 *     The function must resolve (not re-throw), recording retry work after a
 *     transient storage failure. The photo row is gone, so the UI has no
 *     broken reference. Verified against the real DB after the call.
 */

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import http from "node:http";

import {
  executePhotoDeletion,
  executeSessionPhotoFileCleanup,
  executeStorageCleanupRetries,
  registerRoutes,
  resolveLocalUploadPath,
  type PhotoDeletionDeps,
} from "../routes.js";
import { physicalObjectKeyAliases, storage } from "../storage.js";
import { db, pool } from "../db.js";
import { countingSessions, photos, uploadIntents, storageCleanupRetries, users } from "@shared/schema";
import { eq } from "drizzle-orm";
import { canonicalPhysicalObjectKey } from "../replit_integrations/object_storage/index.js";
import { authStorage } from "../replit_integrations/auth/storage.js";
import { objectStorageClient } from "../replit_integrations/object_storage/objectStorageClient.mjs";

// ---------------------------------------------------------------------------
// Scenario 1: DB failure — storage must NOT be called
// ---------------------------------------------------------------------------

describe("executePhotoDeletion — DB cascade failure", () => {
  test("re-throws the DB error so the caller can return 500", async () => {
    const deps: PhotoDeletionDeps = {
      deletePhotoFromDb: async () => {
        throw new Error("Simulated DB constraint failure");
      },
      isObjectKeyShared: async () => false,
      deleteStorageFile: async () => {
        throw new Error("deleteStorageFile must NOT have been called");
      },
      recordStorageCleanupRetry: async () => {},
    };

    await assert.rejects(
      () => executePhotoDeletion({ id: 999, objectStorageKey: "/uploads/test.jpg" }, deps),
      (err: Error) => {
        assert.equal(err.message, "Simulated DB constraint failure");
        return true;
      }
    );
  });

  test("storage deleteStorageFile is never invoked when the DB cascade throws", async () => {
    let storageDeleteInvoked = false;

    const deps: PhotoDeletionDeps = {
      deletePhotoFromDb: async () => {
        throw new Error("Simulated DB constraint failure");
      },
      isObjectKeyShared: async () => {
        storageDeleteInvoked = true;
        return false;
      },
      deleteStorageFile: async () => {
        storageDeleteInvoked = true;
      },
      recordStorageCleanupRetry: async () => {},
    };

    await assert.rejects(
      () => executePhotoDeletion({ id: 999, objectStorageKey: "/uploads/test.jpg" }, deps)
    );

    assert.equal(
      storageDeleteInvoked,
      false,
      "neither isObjectKeyShared nor deleteStorageFile must be called when deletePhotoFromDb throws — " +
      "the storage file must remain intact so the photo stays accessible in the UI"
    );
  });
});

describe("canonical physical object identity", () => {
  test("maps direct and legacy upload paths to the same key", () => {
    assert.equal(canonicalPhysicalObjectKey("/uploads/shared.jpg"), "/uploads/shared.jpg");
    assert.equal(canonicalPhysicalObjectKey("/objects/uploads/shared.jpg"), "/uploads/shared.jpg");
    assert.equal(canonicalPhysicalObjectKey("uploads/shared.jpg"), "/uploads/shared.jpg");
  });

  test("produces only the two indexed database lookup aliases", () => {
    assert.deepEqual(
      physicalObjectKeyAliases("/objects/uploads/shared.jpg"),
      ["/uploads/shared.jpg", "/objects/uploads/shared.jpg"],
    );
  });
});

describe("safe local upload paths", () => {
  test("accepts direct and legacy aliases only when they identify one upload filename", () => {
    assert.deepEqual(
      resolveLocalUploadPath("/tmp/uploads", "/uploads/photo-1.jpg"),
      { filename: "photo-1.jpg", path: "/tmp/uploads/photo-1.jpg" },
    );
    assert.deepEqual(
      resolveLocalUploadPath("/tmp/uploads", "/objects/uploads/photo-1.jpg"),
      { filename: "photo-1.jpg", path: "/tmp/uploads/photo-1.jpg" },
    );
  });

  test("rejects traversal, nested paths, and keys outside the upload namespace", () => {
    for (const key of [
      "/uploads/../../etc/passwd",
      "/uploads/subdirectory/photo.jpg",
      "/uploads/..",
      "/objects/private/secret.txt",
      "/uploads/..\\..\\secret.txt",
    ]) {
      assert.equal(resolveLocalUploadPath("/tmp/uploads", key), undefined, key);
    }
  });
});

describe("photo upload intent ownership", () => {
  test("only the intent owner can register the upload, and retries remain idempotent", async () => {
    const ownerUserId = `photo-upload-owner-${randomUUID()}`;
    const otherUserId = `photo-upload-other-${randomUUID()}`;
    const objectPath = `/uploads/${randomUUID()}.jpg`;
    const [session] = await db.insert(countingSessions).values({
      userId: ownerUserId,
      name: `__photo-upload-intent-${ownerUserId}__`,
    }).returning();

    try {
      await db.insert(uploadIntents).values({ objectPath, userId: ownerUserId });
      const registrationKey = randomUUID();
      const otherUserPhoto = {
        sessionId: session.id,
        userId: otherUserId,
        objectStorageKey: objectPath,
        originalFilename: "photo.jpg",
        registrationKey,
      };

      await assert.rejects(
        storage.atomicCreatePhoto(otherUserPhoto, ".jpg"),
        /upload intent is invalid or expired/i,
      );
      assert.equal(
        (await db.select().from(photos).where(eq(photos.sessionId, session.id))).length,
        0,
        "failed ownership checks must roll back the photo row",
      );

      const ownerPhoto = { ...otherUserPhoto, userId: ownerUserId };
      const created = await storage.atomicCreatePhoto(ownerPhoto, ".jpg");
      const retry = await storage.atomicCreatePhoto(ownerPhoto, ".jpg");
      assert.equal(retry.id, created.id);
      assert.equal(
        (await db.select().from(uploadIntents).where(eq(uploadIntents.objectPath, objectPath))).length,
        0,
        "successful registration consumes the matching intent",
      );
    } finally {
      await db.delete(uploadIntents).where(eq(uploadIntents.objectPath, objectPath)).catch(() => {});
      await db.delete(countingSessions).where(eq(countingSessions.id, session.id)).catch(() => {});
    }
  });
});

// ---------------------------------------------------------------------------
// Scenario 2: Storage failure after successful DB cascade — must return 200
//
// Uses real DB fixtures so the DB-row-absence assertion is authoritative:
// we insert an actual photo row, let executePhotoDeletion delete it via the
// real storage.deletePhoto, then query the DB to confirm the row is gone.
// ---------------------------------------------------------------------------

describe("executePhotoDeletion — storage failure after successful DB delete", () => {
  type PhotoFixture = {
    userId: string;
    sessionId: number;
    photo: { id: number; objectStorageKey: string };
  };

  async function createPhotoFixture(label: string): Promise<PhotoFixture> {
    const userId = `photo-delete-${randomUUID()}`;
    let sessionId = 0;
    try {
      const [session] = await db
        .insert(countingSessions)
        .values({ userId, name: `__photo-delete-${label}-${userId}__` })
        .returning();
      sessionId = session.id;

      const [photo] = await db
        .insert(photos)
        .values({
          sessionId,
          userId,
          objectStorageKey: `/uploads/${userId}.jpg`,
        })
        .returning();
      return { userId, sessionId, photo };
    } catch (error) {
      if (sessionId) {
        await db.delete(countingSessions).where(eq(countingSessions.id, sessionId)).catch(() => {});
      }
      throw error;
    }
  }

  async function cleanupPhotoFixture(fixture: PhotoFixture): Promise<void> {
    await storage.completeStorageCleanupRetry(fixture.photo.objectStorageKey).catch(() => {});
    await db
      .delete(uploadIntents)
      .where(eq(uploadIntents.userId, fixture.userId))
      .catch(() => {});
    await db
      .delete(countingSessions)
      .where(eq(countingSessions.id, fixture.sessionId))
      .catch(() => {});
  }

  async function withPhotoFixture<T>(
    label: string,
    callback: (fixture: PhotoFixture) => Promise<T>,
  ): Promise<T> {
    const fixture = await createPhotoFixture(label);
    try {
      return await callback(fixture);
    } finally {
      await cleanupPhotoFixture(fixture);
    }
  }

  test("ordinary deletion issues no restore proof; keep-file deletion binds proof to the authenticated deleter", async () => {
    await withPhotoFixture("no-restore-proof", async ({ photo }) => {
      await storage.deletePhoto(photo.id);
      assert.deepEqual(await db.select().from(uploadIntents)
        .where(eq(uploadIntents.objectPath, photo.objectStorageKey)), []);
    });
    await withPhotoFixture("restore-proof", async ({ photo, sessionId }) => {
      const deleter = `photo-undo-editor-${randomUUID()}`;
      try {
        await storage.deletePhoto(photo.id, deleter);
        const [intent] = await db.select().from(uploadIntents)
          .where(eq(uploadIntents.objectPath, photo.objectStorageKey));
        assert.equal(intent.userId, deleter, "an editor may undo their deletion of another uploader's photo");
        await assert.rejects(storage.atomicCreatePhoto({
          sessionId, userId: "unrelated-user", objectStorageKey: `/objects${photo.objectStorageKey}`,
        }, ".jpg"), /upload intent is invalid/i);
        const restored = await storage.atomicCreatePhoto({
          sessionId, userId: deleter, objectStorageKey: `/objects${photo.objectStorageKey}`,
        }, ".jpg");
        assert.equal(restored.userId, deleter);
      } finally {
        await db.delete(uploadIntents).where(eq(uploadIntents.userId, deleter));
      }
    });
  });

  test("resolves without throwing even when deleteStorageFile throws", async () => {
    await withPhotoFixture("storage-failure", async ({ photo }) => {
      let storageDeleteAttempted = false;

      const deps: PhotoDeletionDeps = {
        // Use the real storage.deletePhoto so the DB row is actually removed.
        deletePhotoFromDb: (id) => storage.deletePhoto(id),
        isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
        deleteStorageFile: async () => {
          storageDeleteAttempted = true;
          throw new Error("Simulated GCS / object-storage outage");
        },
        recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
      };

      // Must NOT throw — the storage failure must be swallowed.
      await executePhotoDeletion(photo, deps);

      assert.equal(
        storageDeleteAttempted,
        true,
        "deleteStorageFile must have been attempted even though it fails"
      );
    });
  });

  test("photo row no longer exists in the DB after executePhotoDeletion resolves", async () => {
    await withPhotoFixture("row-absence", async ({ photo }) => {
      await executePhotoDeletion(photo, {
        deletePhotoFromDb: (id) => storage.deletePhoto(id),
        isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
        deleteStorageFile: async () => {},
        recordStorageCleanupRetry: async () => {},
      });

      const row = await storage.getPhoto(photo.id);
      assert.equal(
        row,
        undefined,
        "photo row must be absent from the DB after executePhotoDeletion returns — " +
        "the UI must not be able to serve a broken reference"
      );
    });
  });

  test("session cleanup preserves a file referenced through a legacy alias", async () => {
    await withPhotoFixture("legacy-alias", async ({ userId, sessionId }) => {
      const [retainedSession] = await db
        .insert(countingSessions)
        .values({ userId, name: `__photo-delete-retained-${userId}__` })
        .returning();
      try {
        const [direct, legacy] = await db
          .insert(photos)
          .values([
            {
              sessionId,
              userId,
              objectStorageKey: "/uploads/shared-alias.jpg",
            },
            {
              sessionId: retainedSession.id,
              userId,
              objectStorageKey: "/objects/uploads/shared-alias.jpg",
            },
          ])
          .returning();
        let storageDeleteAttempted = false;

        await executePhotoDeletion(direct, {
          deletePhotoFromDb: (id) => storage.deletePhoto(id),
          isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
          deleteStorageFile: async () => {
            storageDeleteAttempted = true;
          },
          recordStorageCleanupRetry: async () => {},
        });

        assert.equal(storageDeleteAttempted, false);
        assert.ok(await storage.getPhoto(legacy.id));
      } finally {
        await db.delete(countingSessions).where(eq(countingSessions.id, retainedSession.id)).catch(() => {});
      }
    });
  });

  test("whole-session cleanup deletes direct and legacy candidates exactly once", async () => {
    const candidates = [
      { id: 901, objectStorageKey: "/uploads/session-alias.jpg" },
      { id: 902, objectStorageKey: "/objects/uploads/session-alias.jpg" },
    ];
    const sharedChecks: Array<{ key: string; excludedIds: number[] }> = [];
    const deletedKeys: string[] = [];

    await executeSessionPhotoFileCleanup(candidates, {
      isObjectKeyShared: async (key, excludedIds) => {
        sharedChecks.push({ key, excludedIds });
        return false;
      },
      deleteStorageFile: async (key) => {
        deletedKeys.push(key);
      },
      recordStorageCleanupRetry: async () => {},
    });

    assert.deepEqual(sharedChecks, [{
      key: "/uploads/session-alias.jpg",
      excludedIds: [901, 902],
    }]);
    assert.deepEqual(deletedKeys, ["/uploads/session-alias.jpg"]);
  });

  test("whole-session cleanup queues one retry when deletion fails for aliased candidates", async () => {
    const physicalKey = `/uploads/${randomUUID()}-session-retry.jpg`;
    const legacyAlias = `/objects${physicalKey}`;
    try {
      await executeSessionPhotoFileCleanup([
        { id: 901, objectStorageKey: physicalKey },
        { id: 902, objectStorageKey: legacyAlias },
      ], {
        isObjectKeyShared: async () => false,
        deleteStorageFile: async () => {
          throw new Error("temporary storage outage");
        },
        recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
      });

      const [retry] = await db.select({ objectPath: storageCleanupRetries.objectPath })
        .from(storageCleanupRetries)
        .where(eq(storageCleanupRetries.objectPath, physicalKey));
      assert.equal(retry?.objectPath, physicalKey, "aliased candidates record one canonical retry");
    } finally {
      await storage.completeStorageCleanupRetry(physicalKey).catch(() => {});
    }
  });

  test("photo deletion retains an object referenced by a profile avatar through a legacy alias", async () => {
    await withPhotoFixture("profile-avatar-alias", async ({ photo }) => {
      const profileId = `photo-delete-avatar-${randomUUID()}`;
      const avatarAlias = `/objects${photo.objectStorageKey}`;
      await db.insert(users).values({ id: profileId, customAvatarKey: avatarAlias });
      let storageDeleteAttempted = false;
      try {
        await executePhotoDeletion(photo, {
          deletePhotoFromDb: (id) => storage.deletePhoto(id),
          isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
          deleteStorageFile: async () => {
            storageDeleteAttempted = true;
          },
          recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
        });

        const [profile] = await db.select({ customAvatarKey: users.customAvatarKey })
          .from(users)
          .where(eq(users.id, profileId));
        assert.equal(storageDeleteAttempted, false, "the shared physical object must not be deleted");
        assert.equal(profile?.customAvatarKey, avatarAlias, "the remaining profile-image reference stays intact");
        assert.equal(await storage.isStorageKeyReferenced(photo.objectStorageKey), true);
      } finally {
        await db.delete(users).where(eq(users.id, profileId)).catch(() => {});
      }
    });
  });

  test("failed cleanup is retried durably, preserves references, and tolerates an absent object", async () => {
    await withPhotoFixture("durable-cleanup-retry", async ({ photo }) => {
      const profileId = `photo-delete-retry-avatar-${randomUUID()}`;
      const retainedKey = `/uploads/${randomUUID()}-retained.jpg`;
      const retainedAlias = `/objects${retainedKey}`;
      await db.insert(users).values({ id: profileId, customAvatarKey: retainedAlias });
      const deletedObjectKeys = new Set([photo.objectStorageKey, retainedKey]);

      try {
        await executePhotoDeletion(photo, {
          deletePhotoFromDb: (id) => storage.deletePhoto(id),
          isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
          deleteStorageFile: async () => {
            throw new Error("temporary storage outage");
          },
          recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
        });
        await storage.recordStorageCleanupRetry(retainedKey);
        assert.equal(await storage.getPhoto(photo.id), undefined);

        const expectedRetryKeys = new Set([photo.objectStorageKey, retainedKey]);
        const pending = (await storage.getDueStorageCleanupRetries(100))
          .filter((retry) => expectedRetryKeys.has(retry.objectPath));
        assert.deepEqual(
          new Set(pending.map((retry) => retry.objectPath)),
          new Set([photo.objectStorageKey, retainedKey]),
          "retry work is persisted once per canonical object path",
        );
        const recovered = await executeStorageCleanupRetries(pending, {
          isObjectKeyReferenced: (key) => storage.isStorageKeyReferenced(key),
          deleteStorageFile: async (key) => { deletedObjectKeys.delete(key); },
          deferRetry: (key) => storage.deferStorageCleanupRetry(key),
          completeRetry: (key) => storage.completeStorageCleanupRetry(key),
        });
        assert.deepEqual(recovered, { removed: 1, deferred: 1 });
        assert.equal(deletedObjectKeys.has(photo.objectStorageKey), false, "recovery removes the orphaned object");
        assert.equal(deletedObjectKeys.has(retainedKey), true, "the profile image keeps its referenced object");
        assert.deepEqual(
          (await db.select({ objectPath: storageCleanupRetries.objectPath }).from(storageCleanupRetries))
            .filter((retry) => expectedRetryKeys.has(retry.objectPath))
            .map((retry) => retry.objectPath),
          [retainedKey],
          "referenced files remain queued for a later reference check",
        );

        // Re-enqueueing a previously completed object models a duplicate retry
        // delivery after storage has already removed it. Deletion is idempotent.
        await storage.completeStorageCleanupRetry(retainedKey);
        await db.delete(users).where(eq(users.id, profileId));
        await storage.recordStorageCleanupRetry(photo.objectStorageKey);
        const absentRetry = (await storage.getDueStorageCleanupRetries(100))
          .filter((retry) => retry.objectPath === photo.objectStorageKey);
        const absentResult = await executeStorageCleanupRetries(absentRetry, {
          isObjectKeyReferenced: (key) => storage.isStorageKeyReferenced(key),
          deleteStorageFile: async (key) => { deletedObjectKeys.delete(key); },
          deferRetry: (key) => storage.deferStorageCleanupRetry(key),
          completeRetry: (key) => storage.completeStorageCleanupRetry(key),
        });
        assert.deepEqual(absentResult, { removed: 1, deferred: 0 });
        assert.deepEqual(
          (await db.select({ objectPath: storageCleanupRetries.objectPath }).from(storageCleanupRetries))
            .filter((retry) => expectedRetryKeys.has(retry.objectPath)),
          [],
        );
      } finally {
        await db.delete(users).where(eq(users.id, profileId)).catch(() => {});
        await storage.completeStorageCleanupRetry(photo.objectStorageKey).catch(() => {});
        await storage.completeStorageCleanupRetry(retainedKey).catch(() => {});
      }
    });
  });

  test("orphan cleanup does not return a legacy intent whose direct key is referenced", async () => {
    await withPhotoFixture("orphan-intent", async ({ userId, sessionId }) => {
      const objectPath = "/objects/uploads/referenced-intent-alias.jpg";
      await db.insert(photos).values({
        sessionId,
        userId,
        objectStorageKey: "/uploads/referenced-intent-alias.jpg",
      });
      await db.insert(uploadIntents).values({
        objectPath,
        userId,
        createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      });

      const expired = await storage.getExpiredUploadIntents(60 * 60 * 1000);

      assert.equal(
        expired.some((intent) => intent.objectPath === objectPath),
        false,
        "a referenced legacy alias must not be purged as an orphan",
      );
    });
  });
});

type PhotoDeleteRouteFixture = {
  userId: string;
  sessionId: number;
  photo: { id: number; userId: string; objectStorageKey: string };
};

type DeletedObjectCall = { bucketName: string; objectName: string };

type PhotoDeleteRouteContext = {
  baseUrl: string;
  deletedObjects: DeletedObjectCall[];
  waitForActivityLogs: () => Promise<void>;
  cleanup: () => Promise<void>;
};

async function createPhotoDeleteRouteFixture(
  userId: string,
  objectStorageKey: string,
): Promise<PhotoDeleteRouteFixture> {
  const [session] = await db.insert(countingSessions).values({
    userId,
    name: `__photo-delete-route-${randomUUID()}__`,
  }).returning();
  try {
    const [photo] = await db.insert(photos).values({
      sessionId: session.id,
      userId,
      objectStorageKey,
    }).returning();
    return { userId, sessionId: session.id, photo };
  } catch (error) {
    await db.delete(countingSessions).where(eq(countingSessions.id, session.id)).catch(() => {});
    throw error;
  }
}

async function cleanupPhotoDeleteRouteFixture(fixture: PhotoDeleteRouteFixture): Promise<void> {
  await db.delete(countingSessions)
    .where(eq(countingSessions.id, fixture.sessionId))
    .catch(() => {});
}

async function buildPhotoDeleteRouteContext(userIds: string[]): Promise<PhotoDeleteRouteContext> {
  const app = express();
  app.use(express.json());

  const testUsers = new Map(userIds.map((id) => [id, {
    id,
    approved: true,
    rejected: false,
    role: "User" as const,
    capabilities: {
      session_create: true,
      session_delete: true,
      exports: true,
      photo_management: true,
      ai_scanning: true,
      collaborator_management: true,
      statistics: true,
      account_settings: true,
    },
  }]));
  const originalGetUserByClerkUserId = authStorage.getUserByClerkUserId;
  const originalGetUser = authStorage.getUser;
  const originalCreateActivityLog = storage.createActivityLog;
  const originalBucket = (objectStorageClient as any).bucket;
  const pendingActivityLogs = new Set<Promise<unknown>>();
  const deletedObjects: DeletedObjectCall[] = [];
  let server: http.Server | undefined;
  let methodsPatched = false;
  let cleanedUp = false;

  const waitForActivityLogs = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    while (pendingActivityLogs.size > 0) {
      await Promise.allSettled([...pendingActivityLogs]);
    }
  };

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      if (server?.listening) {
        await new Promise<void>((resolve, reject) => {
          server!.close((error) => error ? reject(error) : resolve());
        });
      }
      await waitForActivityLogs();
    } finally {
      if (methodsPatched) {
        authStorage.getUserByClerkUserId = originalGetUserByClerkUserId;
        authStorage.getUser = originalGetUser;
        storage.createActivityLog = originalCreateActivityLog;
        (objectStorageClient as any).bucket = originalBucket;
        methodsPatched = false;
      }
    }
  };

  try {
    methodsPatched = true;
    authStorage.getUserByClerkUserId = async (clerkUserId: string) =>
      testUsers.get(clerkUserId) as any
        ?? originalGetUserByClerkUserId.call(authStorage, clerkUserId);
    authStorage.getUser = async (userId: string) =>
      testUsers.get(userId) as any
        ?? originalGetUser.call(authStorage, userId);
    storage.createActivityLog = (log) => {
      const pending = originalCreateActivityLog.call(storage, log);
      pendingActivityLogs.add(pending);
      pending.then(
        () => pendingActivityLogs.delete(pending),
        () => pendingActivityLogs.delete(pending),
      );
      return pending;
    };
    (objectStorageClient as any).bucket = (bucketName: string) => ({
      file: (objectName: string) => ({
        delete: async () => {
          deletedObjects.push({ bucketName, objectName });
        },
      }),
    });

    app.use((req, _res, next) => {
      const userId = req.headers["x-test-identity"] as string | undefined;
      (req as any).auth = Object.assign(
        () => ({
          userId: userId ?? null,
          sessionClaims: userId ? { sub: userId } : null,
          tokenType: "session_token",
        }),
        { [Symbol.for("@clerk/express.auth")]: true },
      );
      next();
    });

    server = http.createServer(app);
    await registerRoutes(server, app);
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      deletedObjects,
      waitForActivityLogs,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function deletePhotoRequest(
  baseUrl: string,
  photoId: number,
  userId: string,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api/photos/${photoId}`, {
    method: "DELETE",
    headers: { "x-test-identity": userId },
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json() };
}

test("mounted authenticated photo DELETE authorizes ownership and removes its row and object", {
  timeout: 60000,
}, async () => {
  const ownerId = `photo-delete-route-owner-${randomUUID()}`;
  const otherId = `photo-delete-route-other-${randomUUID()}`;
  const context = await buildPhotoDeleteRouteContext([ownerId, otherId]);
  const objectKey = `/uploads/${randomUUID()}.jpg`;
  let fixture: PhotoDeleteRouteFixture | undefined;
  try {
    fixture = await createPhotoDeleteRouteFixture(ownerId, objectKey);

    const denied = await deletePhotoRequest(context.baseUrl, fixture.photo.id, otherId);
    assert.equal(denied.status, 404);
    assert.deepEqual(denied.body, { message: "Photo not found" });
    assert.ok(await storage.getPhoto(fixture.photo.id), "a different account cannot delete the photo row");
    assert.deepEqual(context.deletedObjects, [], "unauthorized deletion must not remove the storage object");

    const deleted = await deletePhotoRequest(context.baseUrl, fixture.photo.id, ownerId);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { success: true });
    await context.waitForActivityLogs();
    assert.equal(await storage.getPhoto(fixture.photo.id), undefined, "the owned photo row is removed");
    assert.equal(context.deletedObjects.length, 1, "the owned object is cleaned up exactly once");
    const ownedCleanup = context.deletedObjects[0] as DeletedObjectCall | undefined;
    assert.ok(ownedCleanup);
    assert.ok(
      ownedCleanup.objectName.endsWith(objectKey.slice("/uploads".length)),
      "cleanup targets the owned physical object",
    );
  } finally {
    if (fixture) {
      await context.waitForActivityLogs();
      await cleanupPhotoDeleteRouteFixture(fixture);
    }
    await context.cleanup();
  }
});

test("concurrent photo DELETE requests isolate distinct objects and preserve aliased references", {
  timeout: 60000,
}, async () => {
  const firstOwnerId = `photo-delete-concurrent-a-${randomUUID()}`;
  const secondOwnerId = `photo-delete-concurrent-b-${randomUUID()}`;
  const retainedOwnerId = `photo-delete-concurrent-retained-${randomUUID()}`;
  const context = await buildPhotoDeleteRouteContext([firstOwnerId, secondOwnerId]);
  const distinctKey = `/uploads/${randomUUID()}-distinct.jpg`;
  const sharedName = `${randomUUID()}-shared.jpg`;
  const sharedAliasKey = `/objects/uploads/${sharedName}`;
  const retainedSharedKey = `/uploads/${sharedName}`;
  const fixtures: PhotoDeleteRouteFixture[] = [];
  try {
    fixtures.push(await createPhotoDeleteRouteFixture(firstOwnerId, distinctKey));
    fixtures.push(await createPhotoDeleteRouteFixture(secondOwnerId, sharedAliasKey));
    fixtures.push(await createPhotoDeleteRouteFixture(retainedOwnerId, retainedSharedKey));

    const [firstResponse, secondResponse] = await Promise.all([
      deletePhotoRequest(context.baseUrl, fixtures[0].photo.id, firstOwnerId),
      deletePhotoRequest(context.baseUrl, fixtures[1].photo.id, secondOwnerId),
    ]);
    assert.equal(firstResponse.status, 200);
    assert.deepEqual(firstResponse.body, { success: true });
    assert.equal(secondResponse.status, 200);
    assert.deepEqual(secondResponse.body, { success: true });
    await context.waitForActivityLogs();

    assert.equal(await storage.getPhoto(fixtures[0].photo.id), undefined, "the first account's intended row is removed");
    assert.equal(await storage.getPhoto(fixtures[1].photo.id), undefined, "the second account's intended row is removed");
    const retained = await storage.getPhoto(fixtures[2].photo.id);
    assert.equal(retained?.userId, retainedOwnerId, "the unrelated account's aliased reference remains");
    assert.equal(retained?.objectStorageKey, retainedSharedKey);

    assert.equal(context.deletedObjects.length, 1, "only the exclusively owned physical object is removed");
    assert.ok(
      context.deletedObjects[0].objectName.endsWith(distinctKey.slice("/uploads".length)),
      "the distinct object belonging only to the first account is removed",
    );
    assert.equal(
      context.deletedObjects.some((call) => call.objectName.endsWith(`uploads/${sharedName}`)),
      false,
      "the shared object is retained when another account references its legacy alias",
    );
  } finally {
    await context.waitForActivityLogs();
    await Promise.all(fixtures.map(cleanupPhotoDeleteRouteFixture));
    await context.cleanup();
  }
});

after(async () => {
  await pool.end().catch(() => {});
});

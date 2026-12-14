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

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import http from "node:http";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { setTimeout as delay } from "node:timers/promises";

import {
  executePhotoDeletion,
  executeSessionPhotoFileCleanup,
  executeStorageCleanupRetries,
  registerRoutes,
  resolveLocalUploadPath,
  type PhotoDeletionDeps,
} from "../routes.js";
import {
  PhotoRegistrationAccessError,
  PhotoStorageQuotaExceededError,
  physicalObjectKeyAliases,
  storage,
} from "../storage.js";
import { db, pool } from "../db.js";
import { countingSessions, photos, uploadIntents, storageCleanupRetries, users, sessionCollaborators } from "@shared/schema";
import { eq } from "drizzle-orm";
import { canonicalPhysicalObjectKey } from "../replit_integrations/object_storage/index.js";
import { authStorage } from "../replit_integrations/auth/storage.js";
import { objectStorageClient } from "../replit_integrations/object_storage/objectStorageClient.mjs";
import { createIsolatedTestSchema } from "./helpers/isolated-test-schema.js";
import { IMAGE_UPLOAD_MAX_BYTES } from "../lib/imageUpload.js";
import { PHOTO_STORAGE_QUOTA_BYTES } from "@shared/storage-limits";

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
  test("photo quota atomically reserves pending bytes and rejects over-cap registration", async () => {
    const userId = `photo-quota-${randomUUID()}`;
    const otherUserId = `photo-quota-other-${randomUUID()}`;
    const reservationKeys = [`/uploads/${randomUUID()}.jpg`, `/uploads/${randomUUID()}.jpg`];
    const legacyKey = `/uploads/${randomUUID()}.jpg`;
    let sessionId: number | undefined;
    try {
      const [session] = await db.insert(countingSessions).values({
        userId,
        name: `__photo-quota-${userId}__`,
      }).returning();
      sessionId = session.id;
      await db.insert(photos).values(Array.from({ length: 5 }, (_, index) => ({
        sessionId: session.id,
        userId,
        objectStorageKey: `/uploads/${userId}-${index}.jpg`,
        fileSize: 2_147_483_647,
      })));
      assert.equal(5 * 2_147_483_647, PHOTO_STORAGE_QUOTA_BYTES - 5);

      const outcomes = await Promise.allSettled(reservationKeys.map((objectPath) =>
        storage.reservePhotoUploadIntent(objectPath, userId, 3),
      ));
      assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
      const rejected = outcomes.find(result => result.status === "rejected");
      assert.ok(rejected?.status === "rejected");
      assert.ok(rejected.reason instanceof PhotoStorageQuotaExceededError);

      let copiedPhoto = false;
      await assert.rejects(
        storage.duplicateSession(session.id, userId, null, undefined, async () => {
          copiedPhoto = true;
          return `/uploads/${randomUUID()}.jpg`;
        }),
        (error: unknown) => error instanceof PhotoStorageQuotaExceededError,
      );
      assert.equal(copiedPhoto, false, "session copies reserve their full quota before copying any object");
      assert.equal((await db.select().from(countingSessions).where(eq(countingSessions.userId, userId))).length, 1);

      await storage.reservePhotoUploadIntent(`/uploads/${randomUUID()}.jpg`, otherUserId, IMAGE_UPLOAD_MAX_BYTES);
      await db.insert(uploadIntents).values({ objectPath: legacyKey, userId });
      await assert.rejects(
        storage.atomicCreatePhoto({
          sessionId: session.id,
          userId,
          objectStorageKey: legacyKey,
          originalFilename: "over-quota.jpg",
        }, ".jpg"),
        (error: unknown) => error instanceof PhotoStorageQuotaExceededError,
      );
      assert.equal(
        (await db.select().from(photos).where(eq(photos.sessionId, session.id))).length,
        5,
        "quota failure rolls back the attempted photo row",
      );
      assert.equal(
        (await db.select().from(uploadIntents).where(eq(uploadIntents.objectPath, legacyKey))).length,
        1,
        "quota failure does not consume the upload intent",
      );
    } finally {
      await db.delete(uploadIntents).where(eq(uploadIntents.userId, userId)).catch(() => {});
      await db.delete(uploadIntents).where(eq(uploadIntents.userId, otherUserId)).catch(() => {});
      if (sessionId) await db.delete(countingSessions).where(eq(countingSessions.id, sessionId)).catch(() => {});
    }
  });

  test("only the intent owner can register the upload, and retries remain idempotent", async () => {
    const ownerUserId = `photo-upload-owner-${randomUUID()}`;
    const otherUserId = `photo-upload-other-${randomUUID()}`;
    const objectPath = `/uploads/${randomUUID()}.jpg`;
    const [session] = await db.insert(countingSessions).values({
      userId: ownerUserId,
      name: `__photo-upload-intent-${ownerUserId}__`,
    }).returning();

    try {
      await db.insert(sessionCollaborators).values({ sessionId: session.id, userId: otherUserId, role: "editor" });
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

test("current-authority photo registration serializes with access reductions", { timeout: 45000 }, async (t) => {
  const schema = `photo_authority_${randomUUID().replaceAll("-", "")}`;
  const setup = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  const isolatedPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    application_name: schema,
    options: `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=8000`,
    connectionTimeoutMillis: 5000,
  });
  t.after(async () => {
    t.mock.restoreAll();
    await isolatedPool.end();
    try { await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await setup.end(); }
  });
  await setup.query(`CREATE SCHEMA "${schema}"`);
  // Copy column/index contracts, but never advance development sequences.
  for (const table of ["counting_sessions", "session_collaborators", "photos", "upload_intents"]) {
    await setup.query(`CREATE TABLE "${schema}"."${table}" (LIKE "${table}" INCLUDING ALL)`);
    await setup.query(`ALTER TABLE "${schema}"."${table}" ALTER COLUMN id DROP DEFAULT,
      ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY`);
  }
  const isolatedDb = drizzle(isolatedPool);
  t.mock.method(db, "transaction", isolatedDb.transaction.bind(isolatedDb));
  t.mock.method(db, "update", isolatedDb.update.bind(isolatedDb));
  // No real object storage is permitted in registration, including denial.
  t.mock.method(objectStorageClient, "bucket", () => { throw new Error("Registration must not access image bytes"); });

  const fixture = async () => {
    const owner = `owner-${randomUUID()}`;
    const editor = `editor-${randomUUID()}`;
    const room = await isolatedPool.query(
      "INSERT INTO counting_sessions (user_id,name) VALUES ($1,'photo authority fixture') RETURNING id", [owner]);
    const sessionId = room.rows[0].id as number;
    const member = await isolatedPool.query(
      "INSERT INTO session_collaborators (session_id,user_id,role) VALUES ($1,$2,'editor') RETURNING id", [sessionId, editor]);
    const objectStorageKey = `/uploads/${randomUUID()}.jpg`;
    await isolatedPool.query("INSERT INTO upload_intents (object_path,user_id) VALUES ($1,$2)", [objectStorageKey, editor]);
    return {
      owner, editor, sessionId, memberId: member.rows[0].id as number,
      photo: { sessionId, userId: editor, uploadedBy: "Original Editor", objectStorageKey, registrationKey: randomUUID() },
    };
  };
  const waitForWaiters = async (expected: number) => {
    const deadline = Date.now() + 5000;
    let actual = 0;
    while (Date.now() < deadline) {
      const result = await setup.query(`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE application_name=$1 AND wait_event_type='Lock' AND query ILIKE '%counting_sessions%'`, [schema]);
      actual = result.rows[0].count;
      if (actual === expected) return;
      await delay(10);
    }
    assert.fail(`Expected ${expected} fixture session-lock waiters, observed ${actual}`);
  };
  for (const reduction of ["removal", "downgrade", "lock", "trash"] as const) {
    for (const winner of ["reduction", "registration"] as const) {
      await t.test(`${reduction}: ${winner} wins at the real session-row boundary`, async () => {
        const f = await fixture();
        const intentsBefore = (await isolatedPool.query("SELECT * FROM upload_intents WHERE object_path=$1",
          [f.photo.objectStorageKey])).rows;
        const blocker = await isolatedPool.connect();
        let pendingPhoto: Promise<{ photo?: Awaited<ReturnType<typeof storage.atomicCreatePhoto>>; error?: unknown }> | undefined;
        let pendingReduction: Promise<unknown> | undefined;
        const startPhoto = () => {
          pendingPhoto = storage.atomicCreatePhoto(f.photo, ".jpg").then(photo => ({ photo }), error => ({ error }));
        };
        const startReduction = () => {
          pendingReduction = reduction === "removal" ? storage.removeCollaborator(f.memberId, f.sessionId)
            : reduction === "downgrade" ? storage.updateCollaboratorRole(f.memberId, f.sessionId, "viewer")
            : reduction === "lock" ? storage.updateSession(f.sessionId, { isLocked: true })
            : storage.softDeleteSession(f.sessionId);
          // Attach immediately so teardown can always settle a failed operation.
          void pendingReduction.catch(() => {});
        };
        try {
          await blocker.query("BEGIN");
          await blocker.query("SELECT id FROM counting_sessions WHERE id=$1 FOR UPDATE", [f.sessionId]);
          if (winner === "reduction") startReduction(); else startPhoto();
          await waitForWaiters(1);
          if (winner === "reduction") startPhoto(); else startReduction();
          await waitForWaiters(2);
          await blocker.query("COMMIT");
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
          await Promise.allSettled([pendingPhoto, pendingReduction]);
        }
        await pendingReduction;
        const result = await pendingPhoto!;
        const rows = (await isolatedPool.query("SELECT * FROM photos WHERE session_id=$1", [f.sessionId])).rows;
        const intents = (await isolatedPool.query("SELECT * FROM upload_intents WHERE object_path=$1",
          [f.photo.objectStorageKey])).rows;
        const membership = (await isolatedPool.query("SELECT role FROM session_collaborators WHERE id=$1", [f.memberId])).rows;
        const session = (await isolatedPool.query("SELECT is_locked,deleted_at FROM counting_sessions WHERE id=$1", [f.sessionId])).rows[0];
        if (reduction === "removal") assert.deepEqual(membership, []);
        if (reduction === "downgrade") assert.equal(membership[0].role, "viewer");
        if (reduction === "lock") assert.equal(session.is_locked, true);
        if (reduction === "trash") assert.ok(session.deleted_at);
        if (winner === "reduction") {
          assert.ok(result.error instanceof PhotoRegistrationAccessError);
          assert.equal(result.error.reason, reduction === "removal" || reduction === "trash" ? "session_not_found"
            : reduction === "downgrade" ? "forbidden" : "locked");
          assert.deepEqual(rows, [], "a stale authority snapshot cannot commit metadata");
          assert.deepEqual(intents, intentsBefore, "denial leaves the original pending intent untouched");
        } else {
          assert.equal(result.error, undefined);
          assert.equal(rows.length, 1);
          assert.equal(rows[0].id, result.photo!.id);
          assert.equal(rows[0].user_id, f.editor);
          assert.equal(rows[0].uploaded_by, "Original Editor");
          assert.equal(rows[0].object_storage_key, f.photo.objectStorageKey);
          assert.deepEqual(intents, [], "the winning registration consumes its intent");
          // Even a retry for an existing photo must use current authority.
          await assert.rejects(storage.atomicCreatePhoto(f.photo, ".jpg"), PhotoRegistrationAccessError);
          assert.deepEqual((await isolatedPool.query("SELECT * FROM photos WHERE session_id=$1", [f.sessionId])).rows, rows);
        }
      });
    }
  }
  await t.test("a collaborator owner label does not grant the actual owner's lock bypass", async () => {
    const f = await fixture();
    await storage.updateCollaboratorRole(f.memberId, f.sessionId, "owner");
    await storage.updateSession(f.sessionId, { isLocked: true });
    const intentsBefore = (await isolatedPool.query("SELECT * FROM upload_intents WHERE object_path=$1",
      [f.photo.objectStorageKey])).rows;
    await assert.rejects(storage.atomicCreatePhoto(f.photo, ".jpg"),
      (error: unknown) => error instanceof PhotoRegistrationAccessError && error.reason === "locked");
    assert.deepEqual((await isolatedPool.query("SELECT * FROM photos WHERE session_id=$1", [f.sessionId])).rows, []);
    assert.deepEqual((await isolatedPool.query("SELECT * FROM upload_intents WHERE object_path=$1",
      [f.photo.objectStorageKey])).rows, intentsBefore);
  });
  await t.test("authorized retries, independent callbacks and owner lock bypass preserve ownership", async () => {
    const f = await fixture();
    const [created, retry] = await Promise.all([
      storage.atomicCreatePhoto(f.photo, ".jpg"), storage.atomicCreatePhoto(f.photo, ".jpg"),
    ]);
    assert.equal(retry.id, created.id);
    assert.equal(created.userId, f.editor);
    assert.equal(created.uploadedBy, "Original Editor");
    const ownerKey = `/uploads/${randomUUID()}.jpg`;
    const editorKey = `/uploads/${randomUUID()}.jpg`;
    await isolatedPool.query("INSERT INTO upload_intents (object_path,user_id) VALUES ($1,$2),($3,$4)",
      [ownerKey, f.owner, editorKey, f.editor]);
    const intentsBefore = (await isolatedPool.query("SELECT * FROM upload_intents ORDER BY id")).rows;
    await assert.rejects(storage.atomicCreatePhoto({ ...f.photo, userId: f.owner }, ".jpg"), /upload intent is invalid/i);
    await assert.rejects(storage.atomicCreatePhoto({ ...f.photo, objectStorageKey: editorKey }, ".jpg"), /upload intent is invalid/i);
    await assert.rejects(storage.atomicCreatePhoto({
      ...f.photo, registrationKey: randomUUID(), objectStorageKey: ownerKey,
    }, ".jpg"), /upload intent is invalid/i);
    assert.deepEqual((await isolatedPool.query("SELECT * FROM upload_intents ORDER BY id")).rows, intentsBefore);
    assert.deepEqual((await isolatedPool.query("SELECT id FROM photos WHERE session_id=$1", [f.sessionId])).rows, [{ id: created.id }]);
    const second = await storage.atomicCreatePhoto({
      ...f.photo, registrationKey: randomUUID(), objectStorageKey: editorKey,
    }, ".jpg");
    assert.notEqual(second.id, created.id, "independent multi-file callbacks register independent photos");
    await storage.updateSession(f.sessionId, { isLocked: true });
    const ownerPhoto = await storage.atomicCreatePhoto({
      ...f.photo, userId: f.owner, uploadedBy: "Owner", registrationKey: randomUUID(), objectStorageKey: ownerKey,
    }, ".jpg");
    assert.equal(ownerPhoto.userId, f.owner);
    assert.equal(ownerPhoto.uploadedBy, "Owner");
    assert.equal(ownerPhoto.objectStorageKey, ownerKey);
    assert.equal((await isolatedPool.query("SELECT * FROM upload_intents WHERE object_path=ANY($1::text[])",
      [[ownerKey, editorKey, f.photo.objectStorageKey]])).rows.length, 0);
    await storage.updateSession(f.sessionId, { deletedAt: new Date() });
    await assert.rejects(storage.atomicCreatePhoto(ownerPhoto, ".jpg"), PhotoRegistrationAccessError);
    assert.equal((await isolatedPool.query("SELECT id FROM photos WHERE session_id=$1", [f.sessionId])).rows.length, 3);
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
  let disposeIsolatedSchema: (() => Promise<void>) | undefined;

  before(async () => {
    const isolated = await createIsolatedTestSchema({ prefix: "photo_delete" });
    disposeIsolatedSchema = isolated.dispose;
  });

  after(async () => {
    await disposeIsolatedSchema?.();
    disposeIsolatedSchema = undefined;
  });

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
        await db.insert(sessionCollaborators).values([
          { sessionId, userId: deleter, role: "editor" },
          { sessionId, userId: "unrelated-user", role: "editor" },
        ]);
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
  keepFile = false,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api/photos/${photoId}${keepFile ? "?keepFile=1" : ""}`, {
    method: "DELETE",
    headers: { "x-test-identity": userId },
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: await response.json() };
}

async function restorePhotoRequest(
  baseUrl: string,
  sessionId: number,
  userId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api/sessions/${sessionId}/photos/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-identity": userId },
    body: JSON.stringify(body),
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

test("Undo restores one or multiple linked detail photos, and Redo detaches them once", {
  timeout: 60000,
}, async (t) => {
  const isolated = await createIsolatedTestSchema({ prefix: "photo_undo_restore" });
  t.after(async () => { await isolated.dispose(); });
  for (const detailCount of [1, 2]) {
    const ownerId = `photo-delete-undo-owner-${detailCount}-${randomUUID()}`;
    const context = await buildPhotoDeleteRouteContext([ownerId]);
    const parentKey = `/uploads/${randomUUID()}-parent.jpg`;
    let fixture: PhotoDeleteRouteFixture | undefined;
    try {
      fixture = await createPhotoDeleteRouteFixture(ownerId, parentKey);
      const [parent] = await db.select().from(photos).where(eq(photos.id, fixture.photo.id));
      const [children, unrelated] = await Promise.all([
        db.insert(photos).values(Array.from({ length: detailCount }, (_, index) => ({
          sessionId: fixture!.sessionId,
          userId: ownerId,
          objectStorageKey: `/uploads/${randomUUID()}-detail-${index}.jpg`,
          isDetailShot: true,
          parentPhotoId: fixture!.photo.id,
        }))).returning(),
        db.insert(photos).values({
          sessionId: fixture.sessionId,
          userId: ownerId,
          objectStorageKey: `/uploads/${randomUUID()}-unrelated.jpg`,
        }).returning(),
      ]);

      const deleted = await deletePhotoRequest(context.baseUrl, fixture.photo.id, ownerId, true);
      assert.equal(deleted.status, 200);
      assert.equal(await storage.getPhoto(fixture.photo.id), undefined);
      for (const child of children) {
        const detached = await storage.getPhoto(child.id);
        assert.equal(detached?.parentPhotoId, null);
        assert.equal(detached?.isDetailShot, false);
      }

      const undo = await restorePhotoRequest(context.baseUrl, fixture.sessionId, ownerId, {
        objectStorageKey: parentKey,
        oldPhotoId: parent.id,
        originalFilename: parent.originalFilename,
        mimeType: parent.mimeType,
        width: parent.width,
        height: parent.height,
      });
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      const restoredParentId = undo.body.id as number;
      assert.notEqual(restoredParentId, parent.id, "restoring creates a new parent photo row");
      for (const child of children) {
        const restoredChild = await storage.getPhoto(child.id);
        assert.equal(restoredChild?.parentPhotoId, restoredParentId);
        assert.equal(restoredChild?.isDetailShot, true);
      }
      assert.deepEqual(await storage.getPhoto(unrelated[0].id), unrelated[0],
        "restoring linked photos leaves unrelated photos unchanged");

      const redone = await deletePhotoRequest(context.baseUrl, restoredParentId, ownerId, true);
      assert.equal(redone.status, 200);
      for (const child of children) {
        const detachedAgain = await storage.getPhoto(child.id);
        assert.equal(detachedAgain?.parentPhotoId, null);
        assert.equal(detachedAgain?.isDetailShot, false);
      }
      assert.equal(await storage.getPhoto(restoredParentId), undefined);
      assert.equal(
        (await storage.getSessionPhotos(fixture.sessionId)).length,
        detailCount + 1,
        "Redo removes only the parent; it does not duplicate or remove the detail and unrelated photos",
      );
      assert.deepEqual(await storage.getPhoto(unrelated[0].id), unrelated[0]);
    } finally {
      if (fixture) await cleanupPhotoDeleteRouteFixture(fixture);
      await context.cleanup();
    }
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

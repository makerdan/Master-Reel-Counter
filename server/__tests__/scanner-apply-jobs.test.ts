import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import http from "node:http";
import express from "express";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import { db, pool } from "../db";
import { storage } from "../storage";
import { authStorage } from "../replit_integrations/auth/storage";
import { registerRoutes } from "../routes";
import {
  countingSessions,
  entries,
  photos,
  pins,
  scannerApplyJobs,
  sessionCollaborators,
  userSettings,
} from "@shared/schema";
import { decryptEntry, deriveKEK, generateDataKey, generateSalt, wrapKey } from "../encryption";
import { scannerApplyJobRepository } from "../lib/scannerApplyJobRepository";
import { taskTracker } from "../lib/taskTracker";

after(async () => {
  await pool.end().catch(() => {});
});

async function createTestServer(resolveTestUser: (req: express.Request) => string) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const sub = resolveTestUser(req);
    req.auth = Object.assign(
      () => ({
        userId: sub,
        sessionClaims: sub ? { sub, email: `${sub}@example.com`, first_name: sub } : null,
        tokenType: "session_token",
      }),
      { [Symbol.for("@clerk/express.auth")]: true },
    );
    req.user = {
      claims: {
        sub,
        email: `${sub}@example.com`,
        first_name: sub,
      },
    };
    req.isAuthenticated = () => true;
    next();
  });

  const originalGetUser = authStorage.getUser;
  const originalGetUserByClerkId = authStorage.getUserByClerkUserId;

  (authStorage as any).getUser = async (id: string) => ({
    id,
    approved: true,
    rejected: false,
    role: "User",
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
  });
  (authStorage as any).getUserByClerkUserId = async (id: string) => (authStorage as any).getUser(id);

  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    async close() {
      (authStorage as any).getUser = originalGetUser;
      (authStorage as any).getUserByClerkUserId = originalGetUserByClerkId;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("Server-side AI Scan Apply jobs", () => {
  test(
    "completes multi-card batch in background after immediate 202, promotes drafts atomically with encryption and detail-shot resolution, isolates duplicate-label failures, and reconciles via /latest",
    { timeout: 30000 },
    async (t) => {
      const ownerId = `scan-apply-owner-${randomUUID()}`;
      const viewerId = `scan-apply-viewer-${randomUUID()}`;
      const editorId = `scan-apply-editor-${randomUUID()}`;
      const outsiderId = `scan-apply-outsider-${randomUUID()}`;

      const srv = await createTestServer((req) => req.get("x-test-user") || ownerId);

      // Enable encryption for the owner to verify encrypted entry writes.
      const salt = generateSalt();
      const dataKey = generateDataKey();
      const kek = deriveKEK(salt);
      const wrappedKey = wrapKey(dataKey, kek);

      await db.insert(userSettings).values({
        userId: ownerId,
        encodingEnabled: true,
        encryptionKey: wrappedKey,
        encryptionSalt: salt,
      });

      const [session] = await db
        .insert(countingSessions)
        .values({
          userId: ownerId,
          name: "AI Scan Apply Test Session",
          status: "active",
          isLocked: false,
        })
        .returning();

      const [otherSession] = await db
        .insert(countingSessions)
        .values({
          userId: ownerId,
          name: "Other Session",
          status: "active",
          isLocked: false,
        })
        .returning();

      await db.insert(sessionCollaborators).values([
        { sessionId: session.id, userId: viewerId, username: "viewer", role: "viewer" },
        { sessionId: session.id, userId: editorId, username: "editor", role: "editor" },
      ]);

      t.after(async () => {
        // Wait for any background job to finish before tearing down rows.
        const deadline = Date.now() + 5000;
        while (taskTracker.count() > 0 && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        await db.delete(countingSessions).where(eq(countingSessions.id, session.id)).catch(() => {});
        await db.delete(countingSessions).where(eq(countingSessions.id, otherSession.id)).catch(() => {});
        await db.delete(userSettings).where(eq(userSettings.userId, ownerId)).catch(() => {});
        await srv.close();
      });

      // Overview photo with an uncommitted parent pin P010.
      const [overviewPhoto] = await db
        .insert(photos)
        .values({
          sessionId: session.id,
          userId: ownerId,
          objectStorageKey: `/uploads/test-overview-${randomUUID()}.jpg`,
          aisle: "A1",
          section: "S2",
        })
        .returning();

      const [parentPin] = await db
        .insert(pins)
        .values({
          photoId: overviewPhoto.id,
          xPercent: 25,
          yPercent: 25,
          label: "10",
        })
        .returning();

      // Detail photo linked to overviewPhoto's pin "10".
      const [detailPhoto] = await db
        .insert(photos)
        .values({
          sessionId: session.id,
          userId: ownerId,
          objectStorageKey: `/uploads/test-detail-${randomUUID()}.jpg`,
          aisle: "A1",
          section: "S2",
          isDetailShot: true,
          parentPhotoId: overviewPhoto.id,
          linkedPinLabel: "10",
        })
        .returning();

      // 1) Draft pin on detailPhoto (should commit atomically, promote in-place, and resolve parentPin).
      const [draftPin] = await db
        .insert(pins)
        .values({
          photoId: detailPhoto.id,
          xPercent: 50,
          yPercent: 50,
          label: "10d1",
          reelCount: 2,
          draftClientId: `draft-${randomUUID()}`,
        })
        .returning();

      // 2) Existing committed pin + entry on overviewPhoto (should update both atomically).
      const [existingEntry] = await db
        .insert(entries)
        .values({
          sessionId: session.id,
          userId: ownerId,
          photoId: overviewPhoto.id,
          aisle: "A1",
          section: "S2",
          position: "20",
          reelTag: "OLD-TAG",
          manufacturer: "OLD",
          footage: 100,
          reelCount: 2,
        })
        .returning();

      const [existingPin] = await db
        .insert(pins)
        .values({
          photoId: overviewPhoto.id,
          entryId: existingEntry.id,
          xPercent: 60,
          yPercent: 60,
          label: "20",
          reelCount: 2,
          wireDetails: "OLD-TAG",
          vendorCode: "OLD",
          footage: 50,
        })
        .returning();

      // 3) Conflicting draft pin attempting to use label "20" already committed on overviewPhoto.
      const [conflictingDraftPin] = await db
        .insert(pins)
        .values({
          photoId: overviewPhoto.id,
          xPercent: 75,
          yPercent: 75,
          label: null,
          draftClientId: `draft-conflict-${randomUUID()}`,
        })
        .returning();

      const idempotencyKey = `apply-batch-${randomUUID()}`;
      const batchPayload = {
        items: [
          {
            pinId: draftPin.id,
            photoId: detailPhoto.id,
            isDraft: true,
            xPercent: 50,
            yPercent: 50,
            label: "10d1",
            reelCount: 2,
            entryId: null,
            draftClientId: draftPin.draftClientId,
            flagged: false,
            wireDetails: "thhn12bk500",
            vendorCode: "sw",
            footage: 500,
            wireType: "THHN",
            gauge: "12",
            color: "BK",
            conductors: "1",
          },
          {
            pinId: conflictingDraftPin.id,
            photoId: overviewPhoto.id,
            isDraft: true,
            xPercent: 75,
            yPercent: 75,
            label: "20", // Collides with existingPin's committed label "20"
            reelCount: 1,
            entryId: null,
            draftClientId: conflictingDraftPin.draftClientId,
            flagged: false,
            wireDetails: "XHHW10RD250",
            vendorCode: "ENC",
            footage: 250,
            wireType: "XHHW",
            gauge: "10",
            color: "RD",
            conductors: "1",
          },
          {
            pinId: existingPin.id,
            photoId: overviewPhoto.id,
            isDraft: false,
            xPercent: 60,
            yPercent: 60,
            label: "20",
            reelCount: 2,
            entryId: existingEntry.id,
            draftClientId: null,
            flagged: false,
            wireDetails: "thhn10wh300",
            vendorCode: "cer",
            footage: 300,
            wireType: "THHN",
            gauge: "10",
            color: "WH",
            conductors: "1",
          },
        ],
        blocked: ["P099"],
      };

      // Submit batch and verify immediate 202 response before background work finishes.
      const createRes = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
          "x-test-user": ownerId,
        },
        body: JSON.stringify(batchPayload),
      });
      assert.equal(createRes.status, 202);
      const createdJob = (await createRes.json()) as any;
      assert.equal(createdJob.status, "queued");
      assert.equal(createdJob.totalItems, 3);
      assert.equal(createdJob.processedItems, 0);
      assert.deepEqual(createdJob.blocked, ["P099"]);

      // Resubmitting with the same Idempotency-Key returns the exact same job ID.
      const replayRes = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
          "x-test-user": ownerId,
        },
        body: JSON.stringify(batchPayload),
      });
      assert.ok(replayRes.status === 200 || replayRes.status === 202);
      const replayJob = (await replayRes.json()) as any;
      assert.equal(replayJob.id, createdJob.id);

      // Simulate client disconnect & later reconnect by polling /latest.
      let finalJob: any = null;
      const pollDeadline = Date.now() + 10_000;
      while (Date.now() < pollDeadline) {
        const latestRes = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs/latest`, {
          headers: { "x-test-user": ownerId },
        });
        assert.equal(latestRes.status, 200);
        const candidate = (await latestRes.json()) as any;
        if (candidate && (candidate.status === "completed" || candidate.status === "failed")) {
          finalJob = candidate;
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }

      assert.ok(finalJob, "Expected background apply job to complete");
      assert.equal(finalJob.id, createdJob.id);
      assert.equal(finalJob.status, "completed");
      assert.equal(finalJob.processedItems, 3);
      assert.equal(finalJob.successCount, 2);
      assert.deepEqual(finalJob.succeededPinIds, [draftPin.id, existingPin.id]);
      assert.deepEqual(finalJob.failures, ["20 (label already taken)"]);
      assert.deepEqual(finalJob.blocked, ["P099"]);

      // Verify draftPin was promoted in-place with zero leftover duplicate draft rows.
      const detailPins = await db.select().from(pins).where(eq(pins.photoId, detailPhoto.id));
      assert.equal(detailPins.length, 1);
      assert.equal(detailPins[0].id, draftPin.id);
      assert.ok(detailPins[0].entryId != null, "Draft pin should be linked to its newly created entry");
      assert.equal(detailPins[0].wireDetails, "THHN12BK500");
      assert.equal(detailPins[0].vendorCode, "SW");
      assert.equal(detailPins[0].footage, 500);

      // Verify the newly created entry is encrypted at rest and decrypts accurately.
      const [createdEntry] = await db
        .select()
        .from(entries)
        .where(eq(entries.id, detailPins[0].entryId!));
      assert.ok(createdEntry);
      assert.notEqual(createdEntry.reelTag, "THHN12BK500", "Entry reelTag should be encrypted at rest");
      const decryptedCreated = decryptEntry(createdEntry, dataKey);
      assert.equal(decryptedCreated.reelTag, "THHN12BK500");
      assert.equal(decryptedCreated.manufacturer, "SW");
      assert.equal(decryptedCreated.wireType, "THHN");
      assert.equal(decryptedCreated.gauge, "12");
      assert.equal(decryptedCreated.color, "BK");
      assert.equal(decryptedCreated.conductors, "1");
      assert.equal(decryptedCreated.footage, 1000); // 500 * reelCount 2

      // Verify detail-shot parent pin was resolved to the new entry.
      const [updatedParentPin] = await db.select().from(pins).where(eq(pins.id, parentPin.id));
      assert.equal(updatedParentPin.entryId, createdEntry.id);

      // Verify NO orphaned entry was created for the conflicting label "20".
      const allSessionEntries = await db.select().from(entries).where(eq(entries.sessionId, session.id));
      assert.equal(allSessionEntries.length, 2, "Only existingEntry + 1 valid draft entry should exist");

      // Verify existingPin and its linked entry were both updated atomically.
      const [updatedExistingPin] = await db.select().from(pins).where(eq(pins.id, existingPin.id));
      assert.equal(updatedExistingPin.wireDetails, "THHN10WH300");
      assert.equal(updatedExistingPin.vendorCode, "CER");
      assert.equal(updatedExistingPin.footage, 300);

      const [updatedExistingEntry] = await db.select().from(entries).where(eq(entries.id, existingEntry.id));
      const decryptedUpdated = decryptEntry(updatedExistingEntry, dataKey);
      assert.equal(decryptedUpdated.reelTag, "THHN10WH300");
      assert.equal(decryptedUpdated.manufacturer, "CER");
      assert.equal(decryptedUpdated.footage, 600); // 300 * reelCount 2

      // Verify authorization & lock enforcement:
      // 1) Outsider gets 404 on POST, /latest, and /:jobId
      const outsiderPost = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-test-user": outsiderId },
        body: JSON.stringify(batchPayload),
      });
      assert.equal(outsiderPost.status, 404);

      const outsiderLatest = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs/latest`, {
        headers: { "x-test-user": outsiderId },
      });
      assert.equal(outsiderLatest.status, 404);

      // 2) Cross-session job lookup returns 404
      const crossSessionGet = await fetch(
        `${srv.baseUrl}/api/sessions/${otherSession.id}/scanner-apply-jobs/${finalJob.id}`,
        { headers: { "x-test-user": ownerId } },
      );
      assert.equal(crossSessionGet.status, 404);

      // 3) Viewer gets 403 on POST, but can read /latest
      const viewerPost = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-test-user": viewerId },
        body: JSON.stringify(batchPayload),
      });
      assert.equal(viewerPost.status, 403);

      const viewerLatest = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs/latest`, {
        headers: { "x-test-user": viewerId },
      });
      assert.equal(viewerLatest.status, 200);

      // 4) Editor gets 403 when session is locked
      await storage.updateSession(session.id, { isLocked: true });
      const lockedEditorPost = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-test-user": editorId },
        body: JSON.stringify(batchPayload),
      });
      assert.equal(lockedEditorPost.status, 403);
    },
  );

  test("rejects duplicate concurrent runs with 409 and prunes expired jobs", { timeout: 20000 }, async (t) => {
    const ownerId = `scan-apply-conflict-${randomUUID()}`;
    const srv = await createTestServer(() => ownerId);

    const [session] = await db
      .insert(countingSessions)
      .values({
        userId: ownerId,
        name: "Conflict & Prune Session",
        status: "active",
        isLocked: false,
      })
      .returning();

    t.after(async () => {
      await db.delete(countingSessions).where(eq(countingSessions.id, session.id)).catch(() => {});
      await srv.close();
    });

    // Seed an active running job directly so we can deterministically test 409 conflict.
    const activeJobId = randomUUID();
    await db.insert(scannerApplyJobs).values({
      id: activeJobId,
      sessionId: session.id,
      userId: ownerId,
      status: "running",
      totalItems: 2,
      processedItems: 1,
      successCount: 1,
      items: [],
      succeededPinIds: [1],
      failures: [],
      blocked: [],
      expiresAt: new Date(Date.now() + 60_000),
    });

    const conflictRes = await fetch(`${srv.baseUrl}/api/sessions/${session.id}/scanner-apply-jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `different-key-${randomUUID()}`,
      },
      body: JSON.stringify({
        items: [
          {
            pinId: 99,
            photoId: 99,
            isDraft: true,
            xPercent: 10,
            yPercent: 10,
            wireDetails: "THHN12BK500",
          },
        ],
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = (await conflictRes.json()) as any;
    assert.equal(conflictBody.job.id, activeJobId);

    // Seed an expired completed job and an expired stuck running job, then prune.
    const expiredDoneId = randomUUID();
    const expiredRunningId = randomUUID();
    await db.insert(scannerApplyJobs).values([
      {
        id: expiredDoneId,
        sessionId: session.id,
        userId: ownerId,
        status: "completed",
        totalItems: 1,
        processedItems: 1,
        successCount: 1,
        items: [],
        succeededPinIds: [],
        failures: [],
        blocked: [],
        expiresAt: new Date(Date.now() - 1000),
      },
      {
        id: expiredRunningId,
        sessionId: session.id,
        userId: ownerId,
        status: "running",
        totalItems: 1,
        processedItems: 0,
        successCount: 0,
        items: [],
        succeededPinIds: [],
        failures: [],
        blocked: [],
        expiresAt: new Date(Date.now() - 1000),
      },
    ]);

    const pruned = await scannerApplyJobRepository.pruneExpired();
    assert.ok(pruned.deleted >= 1);
    assert.ok(pruned.timedOut >= 1);

    const deletedLookup = await db
      .select()
      .from(scannerApplyJobs)
      .where(eq(scannerApplyJobs.id, expiredDoneId));
    assert.equal(deletedLookup.length, 0);

    const [timedOutRow] = await db
      .select()
      .from(scannerApplyJobs)
      .where(eq(scannerApplyJobs.id, expiredRunningId));
    assert.equal(timedOutRow.status, "failed");
    assert.equal(timedOutRow.errorMessage, "Apply job timed out");
  });
});

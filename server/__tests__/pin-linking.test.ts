import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import http from "node:http";
import { eq } from "drizzle-orm";

import { db } from "../db.js";
import { storage } from "../storage.js";
import { registerEntryPinRoutes } from "../routes/entries-pins.js";
import { countingSessions, entries, photos, pins, users } from "@shared/schema";
import { buildPinBlueShadeResolver, selectPrimaryPinForEntry } from "@shared/pinLinking";

describe("shared/pinLinking — deterministic blue shading and primary pin resolution", () => {
  test("assigns matching blue shades to linked parent and child pins and leaves unlinked child pins unshaded", () => {
    const photoList = [
      { id: 10, isDetailShot: false, parentPhotoId: null, linkedPinLabel: null },
      { id: 20, isDetailShot: true, parentPhotoId: 10, linkedPinLabel: null },
    ];
    const pinList = [
      { id: 101, photoId: 10, label: "001", parentPinId: null, entryId: 1 },
      { id: 102, photoId: 10, label: "002", parentPinId: null, entryId: 2 },
      { id: 103, photoId: 10, label: "003", parentPinId: null, entryId: 3 },
      { id: 201, photoId: 20, label: "001-A", parentPinId: 101, entryId: 1 },
      { id: 202, photoId: 20, label: "002-A", parentPinId: 102, entryId: 2 },
      { id: 203, photoId: 20, label: "004", parentPinId: null, entryId: 4 },
    ];

    const forward = buildPinBlueShadeResolver(photoList, pinList);
    const reversed = buildPinBlueShadeResolver([...photoList].reverse(), [...pinList].reverse());

    // Parent 101 and child 201 match and are order-independent
    assert.equal(forward.getShadeIndex(pinList[0], photoList[0]), 0);
    assert.equal(forward.getShadeIndex(pinList[3], photoList[1]), 0);
    assert.equal(reversed.getShadeIndex(pinList[0], photoList[0]), 0);
    assert.equal(reversed.getShadeIndex(pinList[3], photoList[1]), 0);

    // Parent 102 and child 202 match with distinct shade 1
    assert.equal(forward.getShadeIndex(pinList[1], photoList[0]), 1);
    assert.equal(forward.getShadeIndex(pinList[4], photoList[1]), 1);

    // Unlinked parent 103 and unlinked child 203 stay unshaded (undefined)
    assert.equal(forward.getShadeIndex(pinList[2], photoList[0]), undefined);
    assert.equal(forward.getShadeIndex(pinList[5], photoList[1]), undefined);
  });

  test("preserves legacy photo-level linkedPinLabel shading for child pins without parentPinId", () => {
    const photoList = [
      { id: 10, isDetailShot: false, parentPhotoId: null, linkedPinLabel: null },
      { id: 21, isDetailShot: true, parentPhotoId: 10, linkedPinLabel: "005" },
    ];
    const pinList = [
      { id: 105, photoId: 10, label: "005", parentPinId: null, entryId: 5 },
      { id: 205, photoId: 21, label: "005-1", parentPinId: null, entryId: 5 },
    ];

    const resolver = buildPinBlueShadeResolver(photoList, pinList);
    assert.equal(resolver.getShadeIndex(pinList[0], photoList[0]), 0);
    assert.equal(resolver.getShadeIndex(pinList[1], photoList[1]), 0);
  });

  test("selectPrimaryPinForEntry deterministically prefers parent overview pin regardless of input order", () => {
    const photoMap = new Map([
      [10, { id: 10, isDetailShot: false, parentPhotoId: null }],
      [20, { id: 20, isDetailShot: true, parentPhotoId: 10 }],
    ]);
    const parentPin = { id: 50, photoId: 10, parentPinId: null, entryId: 9, label: "001" };
    const childPin = { id: 12, photoId: 20, parentPinId: 50, entryId: 9, label: "001-A" };

    assert.equal(selectPrimaryPinForEntry([childPin, parentPin], photoMap, 20)?.id, parentPin.id);
    assert.equal(selectPrimaryPinForEntry([parentPin, childPin], photoMap, 20)?.id, parentPin.id);
  });
});

describe("Pin-to-pin linking API integration", () => {
  const userId = `pin-link-test-${randomUUID()}`;
  let server: http.Server;
  let baseUrl: string;
  let sessionId: number;
  let otherSessionId: number;
  let parentPhotoId: number;
  let childPhotoId: number;
  let unrelatedPhotoId: number;
  let otherSessionPhotoId: number;

  async function req(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(headers || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, body: json };
  }

  before(async () => {
    await db.insert(users).values({
      id: userId,
      clerkUserId: userId,
      email: `${userId}@example.com`,
      firstName: "Pin",
      lastName: "Tester",
      approved: true,
    }).onConflictDoNothing();

    const [session] = await db.insert(countingSessions).values({
      userId,
      name: `Pin Link Test ${Date.now()}`,
      status: "active",
    }).returning();
    sessionId = session.id;

    const [otherSession] = await db.insert(countingSessions).values({
      userId,
      name: `Pin Link Other ${Date.now()}`,
      status: "active",
    }).returning();
    otherSessionId = otherSession.id;

    const [parentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/test-parent-${randomUUID()}.jpg`,
      aisle: "A1",
      section: "S1",
      isDetailShot: false,
    }).returning();
    parentPhotoId = parentPhoto.id;

    const [childPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/test-child-${randomUUID()}.jpg`,
      aisle: "A1",
      section: "S1",
      isDetailShot: true,
      parentPhotoId: parentPhoto.id,
    }).returning();
    childPhotoId = childPhoto.id;

    const [unrelatedPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/test-unrelated-${randomUUID()}.jpg`,
      aisle: "A2",
      section: "S2",
      isDetailShot: false,
    }).returning();
    unrelatedPhotoId = unrelatedPhoto.id;

    const [otherPhoto] = await db.insert(photos).values({
      sessionId: otherSessionId,
      userId,
      objectStorageKey: `/uploads/test-other-${randomUUID()}.jpg`,
      aisle: "B1",
      section: "S1",
      isDetailShot: false,
    }).returning();
    otherSessionPhotoId = otherPhoto.id;

    const app = express();
    app.use(express.json());
    app.use((r: any, _res, next) => {
      r.auth = Object.assign(
        () => ({
          userId,
          sessionId: "test-session",
          sessionClaims: { sub: userId, email: `${userId}@example.com`, first_name: "Pin" },
          tokenType: "session_token",
        }),
        { [Symbol.for("@clerk/express.auth")]: true },
      );
      next();
    });
    registerEntryPinRoutes(app);

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await db.delete(countingSessions).where(eq(countingSessions.id, sessionId));
    await db.delete(countingSessions).where(eq(countingSessions.id, otherSessionId));
    await db.delete(users).where(eq(users.id, userId));
  });

  test("link-parent endpoints support undo and redo for link and unlink without deleting entries", async () => {
    const parentPin = await storage.createPin({
      photoId: parentPhotoId,
      xPercent: 20,
      yPercent: 30,
      label: `UNDO-P-${randomUUID().slice(0, 8)}`,
      reelCount: 1,
    });
    const childPin = await storage.createPin({
      photoId: childPhotoId,
      xPercent: 40,
      yPercent: 50,
      label: `UNDO-C-${randomUUID().slice(0, 8)}`,
      reelCount: 1,
    });

    const link = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(link.status, 200);
    assert.equal(link.body.deletedEntryId, null);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, parentPin.id);

    // Undo the link, then redo it through the same public pin endpoints.
    const undoLink = await req("DELETE", `/api/pins/${childPin.id}/link-parent`);
    assert.equal(undoLink.status, 200);
    assert.equal(undoLink.body.pin.parentPinId, null);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, null);
    const redoLink = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(redoLink.status, 200);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, parentPin.id);

    // Unlink, undo that unlink by restoring the parent, and redo the unlink.
    const unlink = await req("DELETE", `/api/pins/${childPin.id}/link-parent`);
    assert.equal(unlink.status, 200);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, null);
    const undoUnlink = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(undoUnlink.status, 200);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, parentPin.id);
    const redoUnlink = await req("DELETE", `/api/pins/${childPin.id}/link-parent`);
    assert.equal(redoUnlink.status, 200);
    assert.equal((await storage.getPin(childPin.id))?.parentPinId, null);
  });

  test("draft-to-draft linking auto-commits counterpart when child or parent is committed", async () => {
    const parentPin = await storage.createPin({
      photoId: parentPhotoId,
      xPercent: 25,
      yPercent: 25,
      label: "D1",
      draftClientId: `draft-p1-${randomUUID()}`,
      reelCount: 1,
    });
    const childPin = await storage.createPin({
      photoId: childPhotoId,
      xPercent: 50,
      yPercent: 50,
      label: "D1-C",
      draftClientId: `draft-c1-${randomUUID()}`,
      reelCount: 1,
    });

    const linkRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(linkRes.status, 200);
    assert.equal(linkRes.body.childPin.parentPinId, parentPin.id);
    assert.equal(linkRes.body.childPin.entryId, null);
    assert.equal(linkRes.body.parentPin.entryId, null);

    // Commit the child pin -> parent pin must auto-commit to the same entry
    const commitRes = await req(
      "POST",
      `/api/sessions/${sessionId}/entries`,
      {
        aisle: "A1",
        section: "S1",
        position: "D1-C",
        reelTag: "THHN-12-BLK",
        manufacturer: "SOU",
        footage: 500,
        reelCount: 1,
        photoId: childPhotoId,
        pinCommit: {
          photoId: childPhotoId,
          draftClientId: childPin.draftClientId,
          xPercent: 50,
          yPercent: 50,
          label: "D1-C",
          reelCount: 1,
          wireDetails: "THHN-12-BLK",
          vendorCode: "SOU",
          footage: 500,
        },
      },
      { "Idempotency-Key": `op-child-${randomUUID()}` },
    );
    assert.equal(commitRes.status, 200);
    const sharedEntryId = commitRes.body.id;

    const refreshedParent = await storage.getPin(parentPin.id);
    const refreshedChild = await storage.getPin(childPin.id);
    assert.equal(refreshedChild?.entryId, sharedEntryId);
    assert.equal(refreshedParent?.entryId, sharedEntryId);
    assert.equal(refreshedParent?.wireDetails, "THHN-12-BLK");

    // Reverse: link a second draft pair and commit the PARENT pin -> child must auto-commit
    const parentPin2 = await storage.createPin({
      photoId: parentPhotoId,
      xPercent: 30,
      yPercent: 30,
      label: "D2",
      draftClientId: `draft-p2-${randomUUID()}`,
      reelCount: 1,
    });
    const childPin2 = await storage.createPin({
      photoId: childPhotoId,
      xPercent: 60,
      yPercent: 60,
      label: "D2-C",
      draftClientId: `draft-c2-${randomUUID()}`,
      reelCount: 1,
    });
    const linkRes2 = await req("POST", `/api/pins/${childPin2.id}/link-parent`, {
      parentPinId: parentPin2.id,
    });
    assert.equal(linkRes2.status, 200);

    const commitParentRes = await req(
      "POST",
      `/api/sessions/${sessionId}/entries`,
      {
        aisle: "A1",
        section: "S1",
        position: "D2",
        reelTag: "XHHW-10-RED",
        manufacturer: "ENC",
        footage: 1000,
        reelCount: 1,
        photoId: parentPhotoId,
        pinCommit: {
          photoId: parentPhotoId,
          draftClientId: parentPin2.draftClientId,
          xPercent: 30,
          yPercent: 30,
          label: "D2",
          reelCount: 1,
          wireDetails: "XHHW-10-RED",
          vendorCode: "ENC",
          footage: 1000,
        },
      },
      { "Idempotency-Key": `op-parent-${randomUUID()}` },
    );
    assert.equal(commitParentRes.status, 200);
    const sharedEntryId2 = commitParentRes.body.id;

    const refreshedChild2 = await storage.getPin(childPin2.id);
    assert.equal(refreshedChild2?.entryId, sharedEntryId2);
    assert.equal(refreshedChild2?.wireDetails, "XHHW-10-RED");
  });

  test("draft-to-committed linking commits the draft side to the existing entry in both directions", async () => {
    const [entryA] = await db.insert(entries).values({
      sessionId,
      userId,
      photoId: childPhotoId,
      aisle: "A1",
      section: "S1",
      reelTag: "CHILD-COMMITTED",
      footage: 300,
      reelCount: 1,
    }).returning();

    const committedChild = await storage.createPin({
      photoId: childPhotoId,
      entryId: entryA.id,
      xPercent: 15,
      yPercent: 15,
      label: "DC1-C",
      wireDetails: "CHILD-COMMITTED",
      footage: 300,
      reelCount: 1,
    });
    const draftParent = await storage.createPin({
      photoId: parentPhotoId,
      xPercent: 15,
      yPercent: 15,
      label: "DC1-P",
      reelCount: 1,
    });

    const res1 = await req("POST", `/api/pins/${committedChild.id}/link-parent`, {
      parentPinId: draftParent.id,
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.body.parentPin.entryId, entryA.id);
    assert.equal(res1.body.childPin.parentPinId, draftParent.id);

    // Opposite direction: draft child -> committed parent
    const [entryB] = await db.insert(entries).values({
      sessionId,
      userId,
      photoId: parentPhotoId,
      aisle: "A1",
      section: "S1",
      reelTag: "PARENT-COMMITTED",
      footage: 450,
      reelCount: 1,
    }).returning();

    const committedParent = await storage.createPin({
      photoId: parentPhotoId,
      entryId: entryB.id,
      xPercent: 20,
      yPercent: 20,
      label: "DC2-P",
      wireDetails: "PARENT-COMMITTED",
      footage: 450,
      reelCount: 1,
    });
    const draftChild = await storage.createPin({
      photoId: childPhotoId,
      xPercent: 20,
      yPercent: 20,
      label: "DC2-C",
      reelCount: 1,
    });

    const res2 = await req("POST", `/api/pins/${draftChild.id}/link-parent`, {
      parentPinId: committedParent.id,
    });
    assert.equal(res2.status, 200);
    assert.equal(res2.body.childPin.entryId, entryB.id);
    assert.equal(res2.body.childPin.parentPinId, committedParent.id);
  });

  test("committed-to-committed linking requires keepEntry choice, merges onto chosen entry, and deletes duplicate", async () => {
    const [childEntry] = await db.insert(entries).values({
      sessionId,
      userId,
      photoId: childPhotoId,
      aisle: "A1",
      section: "S1",
      reelTag: "KEEP-CHILD-TAG",
      footage: 750,
      reelCount: 1,
    }).returning();
    const [parentEntry] = await db.insert(entries).values({
      sessionId,
      userId,
      photoId: parentPhotoId,
      aisle: "A1",
      section: "S1",
      reelTag: "DROP-PARENT-TAG",
      footage: 500,
      reelCount: 1,
    }).returning();

    const parentPin = await storage.createPin({
      photoId: parentPhotoId,
      entryId: parentEntry.id,
      xPercent: 40,
      yPercent: 40,
      label: "CC1-P",
      wireDetails: "DROP-PARENT-TAG",
      footage: 500,
      reelCount: 1,
    });
    const childPin = await storage.createPin({
      photoId: childPhotoId,
      entryId: childEntry.id,
      xPercent: 40,
      yPercent: 40,
      label: "CC1-C",
      wireDetails: "KEEP-CHILD-TAG",
      footage: 750,
      reelCount: 1,
    });

    // Without keepEntry -> 409 prompting choice
    const promptRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(promptRes.status, 409);
    assert.equal(promptRes.body.code, "DUPLICATE_ENTRY_CHOICE_REQUIRED");
    assert.equal(promptRes.body.childEntryId, childEntry.id);
    assert.equal(promptRes.body.parentEntryId, parentEntry.id);

    // With keepEntry: "child" -> merges onto childEntry, deletes parentEntry
    const mergeRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
      keepEntry: "child",
    });
    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.body.keptEntryId, childEntry.id);
    assert.equal(mergeRes.body.deletedEntryId, parentEntry.id);
    assert.equal(mergeRes.body.parentPin.entryId, childEntry.id);
    assert.equal(mergeRes.body.childPin.entryId, childEntry.id);
    assert.equal(mergeRes.body.childPin.parentPinId, parentPin.id);

    assert.equal(await storage.getEntry(parentEntry.id), undefined);
    assert.ok(await storage.getEntry(childEntry.id));
  });

  test("unlinking clears parentPinId without removing the entry, and deleting one pin preserves shared entry until last pin is deleted", async () => {
    const [sharedEntry] = await db.insert(entries).values({
      sessionId,
      userId,
      photoId: parentPhotoId,
      aisle: "A1",
      section: "S1",
      reelTag: "SHARED-DELETE-TEST",
      footage: 600,
      reelCount: 1,
    }).returning();

    const parentPin = await storage.createPin({
      photoId: parentPhotoId,
      entryId: sharedEntry.id,
      xPercent: 70,
      yPercent: 70,
      label: "DEL-P",
      wireDetails: "SHARED-DELETE-TEST",
      footage: 600,
      reelCount: 1,
    });
    const childPin = await storage.createPin({
      photoId: childPhotoId,
      entryId: sharedEntry.id,
      parentPinId: parentPin.id,
      xPercent: 70,
      yPercent: 70,
      label: "DEL-C",
      wireDetails: "SHARED-DELETE-TEST",
      footage: 600,
      reelCount: 1,
    });

    // Unlink first and verify parentPinId cleared while entry stays
    const unlinkRes = await req("DELETE", `/api/pins/${childPin.id}/link-parent`);
    assert.equal(unlinkRes.status, 200);
    assert.equal(unlinkRes.body.pin.parentPinId, null);
    assert.ok(await storage.getEntry(sharedEntry.id));

    // Re-link (both already share the same entryId -> succeeds without conflict)
    const relinkRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: parentPin.id,
    });
    assert.equal(relinkRes.status, 200);
    assert.equal(relinkRes.body.childPin.parentPinId, parentPin.id);

    // Delete parent pin first -> child pin survives with parentPinId=null (ON DELETE SET NULL) and shared entry remains!
    const delParent = await req("DELETE", `/api/pins/${parentPin.id}`);
    assert.equal(delParent.status, 200);
    assert.equal(delParent.body.deletedEntryId, null);

    const survivingChild = await storage.getPin(childPin.id);
    assert.ok(survivingChild);
    assert.equal(survivingChild.parentPinId, null);
    assert.equal(survivingChild.entryId, sharedEntry.id);
    const survivingEntry = await storage.getEntry(sharedEntry.id);
    assert.ok(survivingEntry);
    assert.equal(survivingEntry.photoId, childPhotoId);

    // Now delete the last referencing pin -> shared entry is finally deleted
    const delChild = await req("DELETE", `/api/pins/${childPin.id}`);
    assert.equal(delChild.status, 200);
    assert.equal(delChild.body.deletedEntryId, sharedEntry.id);
    assert.equal(await storage.getEntry(sharedEntry.id), undefined);
  });

  test("rejects linking pins across unrelated photos or different sessions", async () => {
    const childPin = await storage.createPin({
      photoId: childPhotoId,
      xPercent: 80,
      yPercent: 80,
      label: "SCOPE-C",
      reelCount: 1,
    });
    const unrelatedPin = await storage.createPin({
      photoId: unrelatedPhotoId,
      xPercent: 80,
      yPercent: 80,
      label: "SCOPE-U",
      reelCount: 1,
    });
    const otherSessionPin = await storage.createPin({
      photoId: otherSessionPhotoId,
      xPercent: 80,
      yPercent: 80,
      label: "SCOPE-O",
      reelCount: 1,
    });

    const badPhotoRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: unrelatedPin.id,
    });
    assert.equal(badPhotoRes.status, 400);

    const badSessionRes = await req("POST", `/api/pins/${childPin.id}/link-parent`, {
      parentPinId: otherSessionPin.id,
    });
    assert.equal(badSessionRes.status, 404);
  });
});

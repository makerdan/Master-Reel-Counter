import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import { db, pool } from "../db";
import { storage } from "../storage";
import { entries, photos, pins } from "../../shared/schema";
import { eq } from "drizzle-orm";
import { deriveKEK, generateDataKey, generateSalt, wrapKey } from "../encryption";

type Context = {
  baseUrl: string; entryId: number; pinId: number; photoId: number; userId: string;
  cleanup: () => Promise<void>;
};

export function registerEntryConflictTests(buildContext: () => Promise<Context>) {
  describe("atomic entry revisions through production PATCH and PostgreSQL", () => {
    async function patch(context: Context, body: object) {
      const response = await fetch(`${context.baseUrl}/api/entries/${context.entryId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
      });
      return { status: response.status, body: await response.json() as any };
    }

    async function deleteEntry(context: Context, body: object) {
      const response = await fetch(`${context.baseUrl}/api/entries/${context.entryId}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
      });
      return { status: response.status, body: await response.json() as any };
    }

    async function patchPin(context: Context, body: object) {
      const response = await fetch(`${context.baseUrl}/api/pins/${context.pinId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
      });
      return { status: response.status, body: await response.json() as any };
    }

    async function patchPinFlag(context: Context, body: object) {
      const response = await fetch(`${context.baseUrl}/api/pins/${context.pinId}/flag`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
      });
      return { status: response.status, body: await response.json() as any };
    }

    async function snapshot() {
      return {
        entries: await db.select().from(entries).orderBy(entries.id),
        pins: await db.select().from(pins).orderBy(pins.id),
        photos: await db.select().from(photos).orderBy(photos.id),
      };
    }

    // Observe live locks, not elapsed time, SQL mocks, or pg_stat_activity's
    // transaction-cached statistics snapshot on the blocking connection.
    async function waitForEntryWaiters(client: pg.PoolClient, count: number) {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        const result = await client.query(`
          SELECT count(DISTINCT waiting.pid)::int AS count
          FROM pg_locks waiting
          WHERE NOT waiting.granted AND waiting.pid IN (
            SELECT pid FROM pg_locks WHERE relation = 'entries'::regclass
          )
        `);
        if (result.rows[0].count >= count) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail(`Expected ${count} real entry requests waiting on PostgreSQL locks`);
    }

    async function waitForPinWaiters(client: pg.PoolClient, count: number) {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        const result = await client.query(`
          SELECT count(DISTINCT waiting.pid)::int AS count
          FROM pg_locks waiting
          WHERE NOT waiting.granted AND waiting.pid IN (
            SELECT pid FROM pg_locks WHERE relation = 'pins'::regclass
          )
        `);
        if (result.rows[0].count >= count) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail(`Expected ${count} real pin requests waiting on PostgreSQL locks`);
    }

    async function lockEntry(id: number) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '8s'");
        await client.query("SELECT id FROM entries WHERE id=$1 FOR UPDATE", [id]);
        return client;
      } catch (error) {
        await client.query("ROLLBACK");
        client.release();
        throw error;
      }
    }

    async function lockPin(id: number) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '8s'");
        await client.query("SELECT id FROM pins WHERE id=$1 FOR UPDATE", [id]);
        return client;
      } catch (error) {
        await client.query("ROLLBACK");
        client.release();
        throw error;
      }
    }

    test("one overlapping conditional edit wins and only its linked state changes", { timeout: 30000 }, async (t) => {
      const context = await buildContext();
      t.after(async () => { t.mock.restoreAll(); await context.cleanup(); });
      const original = (await storage.getEntry(context.entryId))!;
      await db.update(pins).set({ entryId: original.id, footage: 50, reelCount: 2 })
        .where(eq(pins.id, context.pinId));
      await db.update(entries).set({ footage: 100, reelCount: 2 }).where(eq(entries.id, original.id));
      const [detail] = await db.insert(photos).values({
        sessionId: original.sessionId, userId: context.userId,
        objectStorageKey: "/uploads/entry-conflict-detail.jpg", parentPhotoId: context.photoId,
        isDetailShot: true, aisle: "A", section: "1",
      }).returning();
      for (const photoId of [context.photoId, detail.id]) {
        const [sibling] = await db.insert(entries).values({
          sessionId: original.sessionId, userId: context.userId, photoId,
          aisle: "A", section: "1", notes: "untouched sibling metadata",
        }).returning();
        await db.insert(pins).values({ photoId, entryId: sibling.id, xPercent: 30, yPercent: 30 });
      }
      // A supported detail capture can link both the parent and detail pins to
      // the edited entry. Location sync must not stamp that same row a second time.
      await db.insert(pins).values({
        photoId: detail.id, entryId: original.id, xPercent: 60, yPercent: 60,
      });
      const originalGetSessionPins = storage.getSessionPins.bind(storage);
      t.mock.method(storage, "getSessionPins", async (sessionId: number) =>
        (await originalGetSessionPins(sessionId)).sort((a, b) => a.photoId - b.photoId || a.id - b.id));
      const locationWrites: object[] = [];
      let activities = 0;
      const originalCreateActivity = storage.createActivityLog.bind(storage);
      t.mock.method(storage, "createActivityLog", (...args: Parameters<typeof storage.createActivityLog>) => {
        activities++;
        return originalCreateActivity(...args);
      });
      const originalUpdatePhoto = storage.updatePhoto.bind(storage);
      const originalUpdateEntry = storage.updateEntry.bind(storage);
      t.mock.method(storage, "updatePhoto", async (...args: Parameters<typeof storage.updatePhoto>) => {
        locationWrites.push(args[1]);
        return originalUpdatePhoto(...args);
      });
      t.mock.method(storage, "updateEntry", async (...args: Parameters<typeof storage.updateEntry>) => {
        locationWrites.push(args[1]);
        return originalUpdateEntry(...args);
      });
      // Keep fixture mocks out of schema disposal and other suites.
      const contenderFields = [
        { reelTag: "edit-a", manufacturer: "vendor-a", footage: 300, reelCount: 3, aisle: "A-winner", section: "S-a" },
        { reelTag: "edit-b", manufacturer: "vendor-b", footage: 560, reelCount: 4, aisle: "B-winner", section: "S-b" },
      ];
      const blocker = await lockEntry(original.id);
      const pending = contenderFields.map(fields => patch(context, {
        ...fields, serverUpdatedAt: original.updatedAt.toISOString(),
      }));
      let replies: Awaited<ReturnType<typeof patch>>[];
      try {
        await waitForEntryWaiters(blocker, 2);
        await blocker.query("COMMIT");
        replies = await Promise.all(pending);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled(pending);
      }
      assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
      const winnerIndex = replies.findIndex(reply => reply.status === 200);
      const winner = contenderFields[winnerIndex];
      const winnerReply = replies[winnerIndex].body;
      assert.equal(replies[1 - winnerIndex].body.message,
        "This entry was modified by another user — undo skipped.");
      const state = await snapshot();
      const persisted = state.entries.find(row => row.id === original.id)!;
      for (const [key, value] of Object.entries(winner)) {
        assert.equal((persisted as any)[key], value);
        assert.equal(winnerReply[key], value);
      }
      assert.equal(persisted.updatedAt.toISOString(), winnerReply.updatedAt);
      const linked = state.pins.find(pin => pin.id === context.pinId)!;
      assert.equal(linked.wireDetails, winner.reelTag);
      assert.equal(linked.vendorCode, winner.manufacturer);
      assert.equal(linked.footage, winner.footage / winner.reelCount);
      assert.equal(linked.reelCount, winner.reelCount);
      for (const sharedPin of state.pins.filter(pin => pin.entryId === original.id)) {
        assert.equal(sharedPin.wireDetails, winner.reelTag);
        assert.equal(sharedPin.vendorCode, winner.manufacturer);
        assert.equal(sharedPin.footage, winner.footage / winner.reelCount);
        assert.equal(sharedPin.reelCount, winner.reelCount);
      }
      assert.equal(locationWrites.length, 4, "only winner updates parent, detail and two sibling entries");
      assert.equal(activities, 1, "loser must not emit an entry-updated activity");
      for (const write of locationWrites) assert.deepEqual(write, { aisle: winner.aisle, section: winner.section });
      for (const photo of state.photos) {
        assert.equal(photo.aisle, winner.aisle);
        assert.equal(photo.section, winner.section);
      }
      for (const sibling of state.entries.filter(row => row.id !== original.id)) {
        assert.equal(sibling.aisle, winner.aisle);
        assert.equal(sibling.section, winner.section);
        assert.equal(sibling.notes, "untouched sibling metadata");
      }
      const stale = await patch(context, { ...contenderFields[1 - winnerIndex], serverUpdatedAt: original.updatedAt.toISOString() });
      assert.equal(stale.status, 409);
      assert.deepEqual(await snapshot(), state, "stale undo cannot mutate any dependent row");
      assert.equal(locationWrites.length, 4);
      assert.equal(activities, 1);
      const next = await patch(context, { notes: "next valid edit", serverUpdatedAt: winnerReply.updatedAt });
      assert.equal(next.status, 200);
      assert.notEqual(next.body.updatedAt, winnerReply.updatedAt);
    });

    test("deletion while conditional or unversioned PATCH waits returns 404 without linked writes", { timeout: 30000 }, async (t) => {
      const context = await buildContext();
      t.after(() => context.cleanup());
      const original = (await storage.getEntry(context.entryId))!;
      await db.update(pins).set({ entryId: original.id, wireDetails: "keep", footage: 75 })
        .where(eq(pins.id, context.pinId));
      for (const conditional of [true, false]) {
        const [target] = await db.insert(entries).values({
          sessionId: original.sessionId, userId: context.userId, aisle: "A", section: "1",
        }).returning();
        context.entryId = target.id;
        await db.update(pins).set({ entryId: target.id }).where(eq(pins.id, context.pinId));
        const blocker = await lockEntry(target.id);
        const pending = patch(context, {
          footage: 500, reelTag: "must not persist", section: "must not propagate",
          ...(conditional ? { serverUpdatedAt: target.updatedAt.toISOString() } : {}),
        });
        try {
          await waitForEntryWaiters(blocker, 1);
          // Delete on the lock-owning connection while the route waits.
          await blocker.query("DELETE FROM entries WHERE id=$1", [target.id]);
          await blocker.query("COMMIT");
          const afterDeletion = await snapshot();
          const detached = afterDeletion.pins.find(pin => pin.id === context.pinId)!;
          assert.equal(detached.entryId, null, "normal FK deletion detaches the linked pin");
          assert.equal(detached.wireDetails, "keep");
          assert.equal(detached.footage, 75);
          const reply = await pending;
          assert.equal(reply.status, 404);
          assert.deepEqual(reply.body, { message: "Entry not found" });
          assert.deepEqual(await snapshot(), afterDeletion);
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
          await Promise.allSettled([pending]);
        }
      }
    });

    test("rapid encrypted partial edits advance revisions and preserve optional-token null and zero edits", { timeout: 30000 }, async (t) => {
      const context = await buildContext();
      t.after(() => context.cleanup());
      const salt = generateSalt();
      const key = generateDataKey();
      await storage.upsertUserSettings(context.userId, {
        encodingEnabled: true, encryptionSalt: salt, encryptionKey: wrapKey(key, deriveKEK(salt)),
      });
      const original = (await storage.getEntry(context.entryId))!;
      const clock = original.updatedAt.getTime();
      const clockMock = t.mock.method(Date, "now", () => clock);
      try {
        let revision = original.updatedAt.toISOString();
        for (let index = 1; index <= 4; index++) {
          const prior = revision;
          const reply = await patch(context, { notes: `encrypted ${index}`, serverUpdatedAt: revision });
          assert.equal(reply.status, 200);
          assert.equal(reply.body.notes, `encrypted ${index}`);
          assert.equal(reply.body.aisle, original.aisle);
          assert.equal(reply.body.section, original.section);
          revision = reply.body.updatedAt;
          assert.equal(Date.parse(revision), clock + index);
          const raw = (await db.select().from(entries).where(eq(entries.id, original.id)))[0];
          assert.match(raw.notes!, /^enc:/);
          const before = await snapshot();
          assert.equal((await patch(context, { notes: "stale undo", serverUpdatedAt: prior })).status, 409);
          assert.deepEqual(await snapshot(), before);
        }
        const unversioned = await patch(context, { footage: 0, notes: null });
        assert.equal(unversioned.status, 200);
        assert.equal(unversioned.body.footage, 0);
        assert.equal(unversioned.body.notes, null);
        assert.equal(Date.parse(unversioned.body.updatedAt), clock + 5);
        assert.equal((await patch(context, { notes: "stale before optional edit", serverUpdatedAt: revision })).status, 409);
        const next = await patch(context, { color: "blue", serverUpdatedAt: unversioned.body.updatedAt });
        assert.equal(next.status, 200);
        assert.equal(next.body.color, "blue");
        assert.equal(next.body.footage, 0);
        assert.equal(next.body.notes, null);
      } finally {
        clockMock.mock.restore();
      }
    });

    test("stale undo deletion conflicts when a newer entry PATCH commits first", { timeout: 30000 }, async (t) => {
      const context = await buildContext();
      t.after(() => context.cleanup());
      const original = (await storage.getEntry(context.entryId))!;
      const blocker = await lockEntry(original.id);
      const edit = patch(context, {
        notes: "newer committed entry",
        serverUpdatedAt: original.updatedAt.toISOString(),
      });
      let deletion: ReturnType<typeof deleteEntry> | undefined;
      try {
        await waitForEntryWaiters(blocker, 1);
        deletion = deleteEntry(context, { serverUpdatedAt: original.updatedAt.toISOString() });
        await waitForEntryWaiters(blocker, 2);
        await blocker.query("COMMIT");
        const [editReply, deleteReply] = await Promise.all([edit, deletion]);
        assert.equal(editReply.status, 200);
        assert.equal(deleteReply.status, 409);
        assert.deepEqual(deleteReply.body, {
          message: "This entry was modified by another user — undo skipped.",
        });
        const persisted = await storage.getEntry(original.id);
        assert.equal(persisted?.notes, "newer committed entry");
        assert.ok(persisted, "stale undo must not delete the newer entry");
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled([edit, ...(deletion ? [deletion] : [])]);
      }
    });

    test("pin and flag revision checks admit one same-revision writer and preserve optional tokens", { timeout: 30000 }, async (t) => {
      const context = await buildContext();
      t.after(() => context.cleanup());
      const revision = new Date(Date.now() - 60_000);

      for (const mode of ["pin", "flag"] as const) {
        await db.update(pins).set({
          xPercent: 10, yPercent: 20, wireDetails: "baseline",
          flagged: false, flagReason: null, updatedAt: revision,
        }).where(eq(pins.id, context.pinId));
        const original = (await storage.getPin(context.pinId))!;
        const blocker = await lockPin(original.id);
        const changes = mode === "pin"
          ? [{ xPercent: 31 }, { wireDetails: "winning partial update" }]
          : [
              { flagged: true, flagReason: "winning flag" },
              { flagged: false, flagReason: "must be normalized away" },
            ];
        const write = mode === "pin" ? patchPin : patchPinFlag;
        const pending: Array<ReturnType<typeof patchPin>> = [];
        try {
          pending.push(write(context, { ...changes[0], serverUpdatedAt: original.updatedAt.toISOString() }));
          await waitForPinWaiters(blocker, 1);
          pending.push(write(context, { ...changes[1], serverUpdatedAt: original.updatedAt.toISOString() }));
          await waitForPinWaiters(blocker, 2);
          await blocker.query("COMMIT");
          const replies = await Promise.all(pending);
          assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409], `${mode} writer statuses`);
          const winnerIndex = replies.findIndex(reply => reply.status === 200);
          const winner = await storage.getPin(context.pinId);
          assert.ok(winner);
          if (mode === "pin") {
            const savedChange = changes[winnerIndex] as { xPercent?: number; wireDetails?: string };
            assert.equal(winner.xPercent, savedChange.xPercent ?? 10);
            assert.equal(winner.wireDetails, savedChange.wireDetails ?? "baseline");
            assert.equal(replies[winnerIndex].body.updatedAt, winner.updatedAt.toISOString());
          } else {
            const savedChange = changes[winnerIndex] as { flagged: boolean; flagReason: string };
            assert.equal(winner.flagged, savedChange.flagged);
            assert.equal(winner.flagReason, savedChange.flagged ? savedChange.flagReason : null);
            assert.equal(replies[winnerIndex].body.flagReason, winner.flagReason);
          }
          assert.equal(replies[1 - winnerIndex].status, 409, `${mode} stale writer must conflict`);
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
          await Promise.allSettled(pending);
        }
      }

      // Older clients may omit revision tokens. Partial pin edits still leave
      // unrelated fields untouched, and unflagging still clears its reason.
      const partial = await patchPin(context, { xPercent: 44 });
      assert.equal(partial.status, 200);
      assert.equal(partial.body.xPercent, 44);
      assert.equal(partial.body.wireDetails, "baseline");
      const unflagged = await patchPinFlag(context, { flagged: false, flagReason: "ignored" });
      assert.equal(unflagged.status, 200);
      assert.equal(unflagged.body.flagged, false);
      assert.equal(unflagged.body.flagReason, null);
    });
  });
}

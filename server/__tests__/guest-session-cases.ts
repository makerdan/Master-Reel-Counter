import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test, before, after } from "node:test";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { countingSessions, sessionGuests, sessionInviteLinks, sessionCollaborators, uploadIntents } from "../../shared/schema";
import { GUEST_SESSION_UPLOAD_BYTES, guestNameSchema, findLiveGuest, reserveGuestUpload, createCollisionSafeInvite } from "../guest-sessions";
import { getSafeReturnPath } from "../../shared/auth-routing";
import WebSocket from "ws";
import { mkdirSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import sharp from "sharp";
import { request as httpRequest } from "node:http";

// The bounded gate summary may omit an early assertion. Keep safe, test-owned
// failure evidence without changing the workload or swallowing any failure.
const guestTest = (name: string, body: () => Promise<void>) => test(name, async () => {
  try { await body(); }
  catch (error) {
    mkdirSync(".local/guest-test-evidence", { recursive: true });
    writeFileSync(".local/guest-test-evidence/failure.json", JSON.stringify({
      name, message: error instanceof Error ? error.message : "Unknown failure",
      recordedAt: new Date().toISOString(),
      stack: error instanceof Error ? error.stack : undefined,
    }, null, 2));
    throw error;
  }
});

type Context = { baseUrl: string; userId: string; photoId: number; cleanup(): Promise<void> };
export function registerGuestSessionTests(buildContext: () => Promise<Context>) {
  describe("guest invitation security and persistence", () => {
    let context: Context;
    let sessionId: number;
    let otherId: number;
    let token: string;
    let inviteId: number;
    let cookie: string;
    let guestId: string;
    const call = (path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}): Promise<Response> => {
      const headers = {
        Origin: context.baseUrl, Cookie: cookie ?? "", "Content-Type": "application/json",
        ...(guestId ? { "X-Guest-Identity": guestId } : {}), ...extra,
      };
      // Node's fetch can discard a custom Host. Use the actual HTTP transport
      // for proxy-topology cases so the backend really receives the public Host.
      if (extra.Host) return new Promise((resolve, reject) => {
        const request = httpRequest(`${context.baseUrl}${path}`, { method, headers }, incoming => {
          const chunks: Buffer[] = [];
          incoming.on("data", chunk => chunks.push(Buffer.from(chunk)));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(incoming.headers)) {
              for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) responseHeaders.append(key, item);
            }
            resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers: responseHeaders }));
          });
        });
        request.on("error", reject);
        request.setTimeout(15_000, () => request.destroy(new Error("Guest fixture HTTP request timed out")));
        request.end(body === undefined ? undefined : JSON.stringify(body));
      });
      return fetch(`${context.baseUrl}${path}`, { method, headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000) });
    };
    before(async () => {
      context = await buildContext();
      const session = await storage.createSession({ name: "Invited warehouse", userId: context.userId });
      sessionId = session.id;
      otherId = (await storage.createSession({ name: "Not invited", userId: context.userId })).id;
      token = randomBytes(24).toString("base64url");
      inviteId = (await storage.createInviteLink({ sessionId, token, createdBy: context.userId, expiresAt: new Date(Date.now() + 3_600_000) })).id;
    });
    after(async () => { await context?.cleanup(); });
    guestTest("pinned HTTPS preview enrolls securely without trusting forwarded origins", async () => {
      const previousHost = process.env.REPLIT_DEV_DOMAIN;
      const previewHost = "guest-fixture.replit.dev";
      const httpsHeaders = { Host: previewHost, Origin: `https://${previewHost}`, Cookie: "" };
      process.env.REPLIT_DEV_DOMAIN = previewHost;
      try {
        const before = (await storage.getInviteLinkByToken(token))!.usedCount;
        // This is the observed topology: HTTP backend, exact public Host,
        // HTTPS browser Origin, and Express trust proxy left disabled.
        const initialized = await call("/api/guest/browser", "POST", undefined, httpsHeaders);
        assert.equal(initialized.status, 200);
        const setCookie = initialized.headers.get("set-cookie")!;
        assert.match(setCookie, /;\s*Secure/i);
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /SameSite=Strict/i);
        const credential = setCookie.split(";")[0];
        const headers = { ...httpsHeaders, Cookie: credential };
        const rejected = [
          { ...headers, Origin: "https://attacker.invalid", "X-Forwarded-Host": "attacker.invalid", "X-Forwarded-Proto": "https" },
          { ...headers, Origin: `http://${previewHost}` },
          { ...headers, "Sec-Fetch-Site": "cross-site" },
          { ...headers, Host: "untrusted.invalid", "X-Forwarded-Host": previewHost, "X-Forwarded-Proto": "https" },
        ];
        for (const forged of rejected) {
          assert.equal((await call("/api/guest/browser", "POST", undefined, forged)).status, 403);
          assert.equal((await call(`/api/guest/invites/${token}`, "POST", { displayName: "Preview fixture" }, forged)).status, 403);
        }
        assert.equal((await storage.getInviteLinkByToken(token))!.usedCount, before);
        assert.equal((await db.select().from(sessionGuests)).length, 0);
        const joined = await call(`/api/guest/invites/${token}`, "POST", { displayName: "Preview fixture" }, headers);
        assert.equal(joined.status, 200);
        const identity = await joined.json();
        assert.equal(identity.sessionId, sessionId);
        assert.equal(identity.displayName, "Preview fixture");
        const repeated = await call(`/api/guest/invites/${token}`, "POST", { displayName: "Changed" }, headers);
        assert.equal(repeated.status, 200);
        assert.equal((await repeated.json()).id, identity.id);
        assert.equal((await storage.getInviteLinkByToken(token))!.usedCount, before + 1);
        const exit = await call("/api/guest/exit", "POST", undefined, headers);
        assert.equal(exit.status, 200);
        assert.match(exit.headers.get("set-cookie")!, /;\s*Secure/i);
        // This test owns only its principal; leave the following local-HTTP
        // enrollment assertions with their original empty-fixture precondition.
        await db.delete(sessionCollaborators).where(eq(sessionCollaborators.userId, identity.id));
        await db.delete(sessionGuests).where(eq(sessionGuests.id, identity.id));
        await db.update(sessionInviteLinks).set({ usedCount: before }).where(eq(sessionInviteLinks.id, inviteId));
      } finally {
        if (previousHost === undefined) delete process.env.REPLIT_DEV_DOMAIN;
        else process.env.REPLIT_DEV_DOMAIN = previousHost;
      }
    });
    guestTest("GET previews do not enroll; explicit concurrent redemption persists one hashed principal", async () => {
      const preview = await call(`/api/guest/invites/${token}`);
      assert.equal(preview.status, 200);
      assert.deepEqual(await preview.json(), { sessionName: "Invited warehouse" });
      assert.equal((await db.select().from(sessionGuests)).length, 0);
      const browser = await call("/api/guest/browser", "POST");
      assert.equal(browser.status, 200);
      const setCookie = browser.headers.get("set-cookie")!;
      assert.match(setCookie, /HttpOnly/i); assert.match(setCookie, /SameSite=Strict/i);
      cookie = setCookie.split(";")[0];
      const results = await Promise.all([1, 2].map(() => call(`/api/guest/invites/${token}`, "POST", { displayName: "Warehouse guest" })));
      assert.deepEqual(results.map(result => result.status), [200, 200]);
      const identities = await Promise.all(results.map(result => result.json()));
      guestId = identities[0].id;
      assert.equal(identities[1].id, guestId);
      const [persisted] = await db.select().from(sessionGuests);
      assert.equal(persisted.displayName, "Warehouse guest");
      assert.match(persisted.credentialHash!, /^[a-f0-9]{64}$/);
      assert.notEqual(persisted.credentialHash, cookie.split("=")[1]);
      assert.ok(persisted.expiresAt <= (await storage.getInviteLinkByToken(token))!.expiresAt!);
      assert.equal((await storage.getInviteLinkByToken(token))!.usedCount, 1);
      assert.equal((await call("/api/guest/identity")).status, 200);
    });
    guestTest("expired revoked locked and invalid invitations cannot enroll a fresh browser", async () => {
      const before = (await storage.getInviteLinkByToken(token))!.usedCount;
      const principals = (await db.select().from(sessionGuests)).length;
      const freshBrowser = await call("/api/guest/browser", "POST", undefined, { Cookie: "" });
      assert.equal(freshBrowser.status, 200);
      const headers = { Cookie: freshBrowser.headers.get("set-cookie")!.split(";")[0] };
      assert.equal((await call(`/api/guest/invites/${token}`, "POST", { displayName: " " }, headers)).status, 400);
      assert.equal((await call("/api/guest/invites/invalid")).status, 404);
      assert.equal((await call("/api/guest/invites/invalid", "POST", { displayName: "Fresh guest" }, headers)).status, 400);
      const changes = [
        { stop: () => db.update(sessionInviteLinks).set({ expiresAt: new Date(0) }).where(eq(sessionInviteLinks.id, inviteId)),
          reset: () => db.update(sessionInviteLinks).set({ expiresAt: new Date(Date.now() + 3_600_000) }).where(eq(sessionInviteLinks.id, inviteId)) },
        { stop: () => db.update(sessionInviteLinks).set({ isActive: false }).where(eq(sessionInviteLinks.id, inviteId)),
          reset: () => db.update(sessionInviteLinks).set({ isActive: true }).where(eq(sessionInviteLinks.id, inviteId)) },
        { stop: () => db.update(countingSessions).set({ isLocked: true }).where(eq(countingSessions.id, sessionId)),
          reset: () => db.update(countingSessions).set({ isLocked: false }).where(eq(countingSessions.id, sessionId)) },
      ];
      for (const change of changes) {
        await change.stop();
        try {
          const preview = await call(`/api/guest/invites/${token}`);
          assert.equal(preview.status, 410);
          assert.match((await preview.json()).message, /expired, revoked, or session unavailable/i);
          const enrollment = await call(`/api/guest/invites/${token}`, "POST", { displayName: "Fresh guest" }, headers);
          assert.equal(enrollment.status, 403);
          assert.equal((await enrollment.json()).code, "guest_access_ended");
        } finally { await change.reset(); }
      }
      assert.equal((await storage.getInviteLinkByToken(token))!.usedCount, before);
      assert.equal((await db.select().from(sessionGuests)).length, principals);
    });
    guestTest("guest edits use stable attribution and deny cross-session/account operations", async () => {
      const added = await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "Guest A", section: "1", footage: 50, userId: context.userId });
      assert.equal(added.status, 200, await added.clone().text());
      const entry = await added.json();
      assert.equal(entry.userId, guestId);
      assert.equal((await call(`/api/entries/${entry.id}`, "PATCH", { footage: 75 })).status, 200);
      const rows = await (await call(`/api/sessions/${sessionId}/entries`)).json();
      assert.equal(rows.find((item: any) => item.id === entry.id).footage, 75);
      for (const path of [`/api/sessions/${otherId}`, "/api/sessions", "/api/settings", "/api/admin/users", `/api/sessions/${sessionId}/collaborators`, `/api/sessions/${sessionId}/export/excel`]) {
        assert.equal((await call(path)).status, 403, path);
      }
      assert.equal((await call(`/api/sessions/${otherId}/entries`, "POST", { aisle: "Forbidden", section: "1" })).status, 403);
      assert.equal((await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "Bad origin", section: "1" }, { Origin: "https://attacker.invalid" })).status, 403);
      assert.equal((await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "Wrong tab", section: "1" }, { "X-Guest-Identity": "guest_another" })).status, 409);
      assert.equal((await storage.getSessionEntries(otherId)).length, 0);
      const foreignPhoto = (await storage.getPhoto(context.photoId))!;
      assert.equal((await call(foreignPhoto.objectStorageKey)).status, 403);
      assert.equal((await call(`/objects${foreignPhoto.objectStorageKey}`)).status, 403);
    });
    guestTest("malformed photo bytes and forged upload targets create no photos or durable reservations", async () => {
      const upload = (target: number) => {
        const form = new FormData();
        form.append("file", new Blob(["not a valid JPEG"], { type: "image/jpeg" }), "bad.jpg");
        form.append("userId", context.userId);
        return fetch(`${context.baseUrl}/api/uploads/direct?sessionId=${target}`, {
          method: "POST", body: form, headers: { Cookie: cookie, Origin: context.baseUrl, "X-Guest-Identity": guestId },
          signal: AbortSignal.timeout(15_000),
        });
      };
      assert.equal((await upload(otherId)).status, 403);
      assert.equal((await upload(sessionId)).status, 400);
      for (let tries = 0; tries < 30; tries++) {
        if (!(await db.select().from(uploadIntents).where(eq(uploadIntents.guestId, guestId))).length) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal((await db.select().from(uploadIntents).where(eq(uploadIntents.guestId, guestId))).length, 0);
      assert.equal((await storage.getSessionPhotos(sessionId)).length, 0);
    });
    guestTest("revocation during storage keeps unregistered bytes charged and discoverable for safe cleanup", async () => {
      const originalFetch = globalThis.fetch;
      let revokedDuringStorage = false;
      globalThis.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith("/object-storage/signed-object-url")) {
          await db.update(sessionInviteLinks).set({ isActive: false }).where(eq(sessionInviteLinks.id, inviteId));
          revokedDuringStorage = true;
          // Exercise the production local-storage fallback with synthetic bytes.
          return new Response("test-owned storage unavailable", { status: 503 });
        }
        return originalFetch(input, init);
      };
      try {
        const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ac523b" } }).jpeg().toBuffer();
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "fixture.jpg");
        const response = await fetch(`${context.baseUrl}/api/uploads/direct?sessionId=${sessionId}`, {
          method: "POST", body: form, headers: { Cookie: cookie, Origin: context.baseUrl, "X-Guest-Identity": guestId },
          signal: AbortSignal.timeout(15_000),
        });
        assert.equal(revokedDuringStorage, true);
        assert.equal(response.status, 403);
        const owned = await db.select().from(uploadIntents).where(eq(uploadIntents.guestId, guestId));
        assert.equal(owned.length, 1, "a failed deletion or interrupted write must not erase orphan ownership");
        assert.equal(owned[0].sessionId, sessionId);
        assert.equal(owned[0].reservedBytes, bytes.length);
        assert.equal((await storage.getSessionPhotos(sessionId)).length, 0);
        assert.equal((await call(owned[0].objectPath)).status, 403);
      } finally {
        globalThis.fetch = originalFetch;
        const owned = await db.select().from(uploadIntents).where(eq(uploadIntents.guestId, guestId));
        for (const intent of owned) {
          await unlink(join(process.cwd(), "uploads", basename(intent.objectPath))).catch(() => {});
          await storage.resolveUploadIntent(intent.objectPath);
        }
        await db.update(sessionInviteLinks).set({ isActive: true }).where(eq(sessionInviteLinks.id, inviteId));
      }
    });
    guestTest("upload reservations bind live guest, session, bytes and expiry; registration is idempotent", async () => {
      const guest = (await findLiveGuest({ id: guestId }))!;
      assert.ok(guest.expiresAt instanceof Date, "raw PostgreSQL timestamps are normalized before using credential expiry");
      const key = await reserveGuestUpload(guest);
      const [intent] = await db.select().from(uploadIntents).where(eq(uploadIntents.objectPath, key));
      assert.equal(intent.guestId, guestId); assert.equal(intent.sessionId, sessionId);
      assert.ok(intent.reservedBytes! > 0); assert.ok(intent.expiresAt);
      const data = { sessionId, userId: guestId, registrationKey: "guest-lost-response", objectStorageKey: key, uploadedBy: guest.displayName };
      const photo = await storage.atomicCreatePhoto(data, ".jpg");
      assert.equal(photo.fileSize, intent.reservedBytes, "client metadata cannot reduce charged validated bytes");
      assert.equal((await storage.atomicCreatePhoto(data, ".jpg")).id, photo.id);
      assert.equal((await storage.getSessionPhotos(sessionId)).length, 1);
      await storage.deletePhoto(photo.id, guestId);
      const restore = await call(`/api/sessions/${sessionId}/photos/restore`, "POST", { ...photo, fileSize: 1, uploadedBy: "Spoofed" });
      assert.equal(restore.status, 200, await restore.clone().text());
      const restored = await restore.json();
      assert.equal(restored.fileSize, intent.reservedBytes);
      assert.equal(restored.uploadedBy, "Warehouse guest");
      assert.equal((await call(`/api/sessions/${sessionId}/photos/restore`, "POST", { objectStorageKey: "/uploads/forged.jpg" })).status, 400);
      await assert.rejects(storage.atomicCreatePhoto({ ...data, registrationKey: "forged", objectStorageKey: "/uploads/forged.jpg" }, ".jpg"));
      const second = await reserveGuestUpload(guest);
      await assert.rejects(storage.atomicCreatePhoto({ ...data, sessionId: otherId, objectStorageKey: second }, ".jpg"));
      await db.update(uploadIntents).set({ reservedBytes: GUEST_SESSION_UPLOAD_BYTES }).where(eq(uploadIntents.objectPath, second));
      await assert.rejects(reserveGuestUpload(guest), /budget is full/);
      await storage.resolveUploadIntent(second);
      const third = await reserveGuestUpload(guest);
      await db.update(sessionInviteLinks).set({ isActive: false }).where(eq(sessionInviteLinks.id, inviteId));
      await assert.rejects(storage.atomicCreatePhoto({ ...data, registrationKey: "after-revoke", objectStorageKey: third }, ".jpg"));
      assert.equal((await storage.getSessionPhotos(sessionId)).length, 1);
      await storage.resolveUploadIntent(third);
      await db.update(sessionInviteLinks).set({ isActive: true }).where(eq(sessionInviteLinks.id, inviteId));
    });
    guestTest("revocation, expiration, membership removal, lock and trash each stop HTTP and registration", async () => {
      const attempts = [
        { stop: () => db.update(sessionInviteLinks).set({ isActive: false }).where(eq(sessionInviteLinks.id, inviteId)), reset: () => db.update(sessionInviteLinks).set({ isActive: true }).where(eq(sessionInviteLinks.id, inviteId)) },
        { stop: () => db.update(sessionGuests).set({ expiresAt: new Date(0) }).where(eq(sessionGuests.id, guestId)), reset: () => db.update(sessionGuests).set({ expiresAt: new Date(Date.now() + 3_600_000) }).where(eq(sessionGuests.id, guestId)) },
        { stop: () => db.update(countingSessions).set({ isLocked: true }).where(eq(countingSessions.id, sessionId)), reset: () => db.update(countingSessions).set({ isLocked: false }).where(eq(countingSessions.id, sessionId)) },
        { stop: () => db.update(countingSessions).set({ deletedAt: new Date() }).where(eq(countingSessions.id, sessionId)), reset: () => db.update(countingSessions).set({ deletedAt: null }).where(eq(countingSessions.id, sessionId)) },
        { readStatus: 200, stop: () => db.update(sessionCollaborators).set({ role: "viewer" }).where(eq(sessionCollaborators.userId, guestId)), reset: () => db.update(sessionCollaborators).set({ role: "editor" }).where(eq(sessionCollaborators.userId, guestId)) },
        { stop: () => db.delete(sessionCollaborators).where(eq(sessionCollaborators.userId, guestId)), reset: () => db.insert(sessionCollaborators).values({ sessionId, userId: guestId, username: "Warehouse guest", role: "editor" }) },
      ];
      for (const attempt of attempts) {
        const key = await reserveGuestUpload((await findLiveGuest({ id: guestId }))!);
        await attempt.stop();
        assert.equal((await call(`/api/sessions/${sessionId}`)).status, "readStatus" in attempt ? attempt.readStatus : 403);
        assert.equal((await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "No", section: "1" })).status, 403);
        await assert.rejects(storage.atomicCreatePhoto({ sessionId, userId: guestId, objectStorageKey: key }, ".jpg"));
        await attempt.reset();
        await storage.resolveUploadIntent(key);
      }
    });
    guestTest("real guest sockets expose display-name presence, deny other rooms and close after revocation", async () => {
      const socket = () => new WebSocket(`${context.baseUrl.replace(/^http/, "ws")}/ws?guestIdentity=${guestId}`, {
        headers: { Cookie: cookie },
      });
      const waitFrame = (ws: WebSocket, matches: (frame: any) => boolean) => new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("Guest socket frame timed out")); }, 12_000);
        const onMessage = (raw: WebSocket.RawData) => {
          const frame = JSON.parse(raw.toString());
          if (matches(frame)) { clearTimeout(timer); ws.off("message", onMessage); resolve(frame); }
        };
        ws.on("message", onMessage); ws.once("error", reject);
      });
      const ws = socket();
      const presence = waitFrame(ws, frame => frame.type === "presence");
      ws.on("open", () => ws.send(JSON.stringify({ type: "join", sessionId })));
      try {
        const frame = await presence;
        assert.ok(frame.users.some((user: any) => user.userId === guestId && user.username === "Warehouse guest"));
        const closed = new Promise<number>(resolve => ws.once("close", code => resolve(code)));
        await db.update(sessionInviteLinks).set({ isActive: false }).where(eq(sessionInviteLinks.id, inviteId));
        assert.equal(await Promise.race([closed, new Promise(resolve => setTimeout(() => resolve(-1), 12_000))]), 1008);
      } finally {
        ws.terminate();
        await db.update(sessionInviteLinks).set({ isActive: true }).where(eq(sessionInviteLinks.id, inviteId));
      }
      const foreign = socket();
      const denied = waitFrame(foreign, frame => frame.type === "authorization_changed");
      foreign.on("open", () => foreign.send(JSON.stringify({ type: "join", sessionId: otherId })));
      try { assert.equal((await denied).outcome, "denied_join"); }
      finally { foreign.terminate(); }
    });
    guestTest("legacy format and safe shorter return paths remain valid; names are not authority", async () => {
      const candidates: string[] = [];
      const collisionSafe = await createCollisionSafeInvite(async candidate => {
        candidates.push(candidate);
        if (candidates.length === 1) throw Object.assign(new Error("collision"), { code: "23505", constraint: "session_invite_links_token_unique" });
        return candidate;
      });
      assert.equal(candidates.length, 2); assert.notEqual(candidates[0], candidates[1]);
      assert.match(collisionSafe, /^[A-Za-z0-9_-]{32}$/);
      assert.equal(token.length, 32); assert.match(token, /^[A-Za-z0-9_-]{32}$/);
      assert.equal(getSafeReturnPath(`/j/${token}`), `/j/${token}`);
      assert.equal(getSafeReturnPath("//attacker.invalid/j/abc"), null);
      assert.equal(guestNameSchema.safeParse("<script>").success, false);
      assert.equal(guestNameSchema.safeParse(" ").success, false);
      const legacy = randomBytes(24).toString("hex");
      await storage.createInviteLink({ sessionId, token: legacy, createdBy: context.userId, expiresAt: new Date(Date.now() + 60_000) });
      assert.equal((await call(`/api/guest/invites/${legacy}`)).status, 200);
      assert.equal((await call("/api/guest/exit", "POST")).status, 200);
      assert.equal((await call(`/api/sessions/${sessionId}`)).status, 403);
      const result = await db.execute(sql`SELECT count(*)::int AS count FROM session_guests WHERE id=${guestId} AND credential_hash IS NULL`);
      assert.equal(result.rows[0].count, 1);
    });
  });

  describe("production HTTPS guest origin boundary", () => {
    let context: Context;
    let sessionId: number;
    let token: string;
    const call = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<Response> => {
      const merged = { "Content-Type": "application/json", ...headers };
      return new Promise((resolve, reject) => {
        const request = httpRequest(`${context.baseUrl}${path}`, { method, headers: merged }, incoming => {
          const chunks: Buffer[] = [];
          incoming.on("data", chunk => chunks.push(Buffer.from(chunk)));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(incoming.headers)) {
              for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) responseHeaders.append(key, item);
            }
            resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers: responseHeaders }));
          });
        });
        request.on("error", reject);
        request.setTimeout(15_000, () => request.destroy(new Error("Guest production fixture HTTP request timed out")));
        request.end(body === undefined ? undefined : JSON.stringify(body));
      });
    };
    const withEnv = async (overrides: Record<string, string | undefined>, body: () => Promise<void>) => {
      const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
      for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try { await body(); }
      finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    };
    before(async () => {
      context = await buildContext();
      const session = await storage.createSession({ name: "Production warehouse", userId: context.userId });
      sessionId = session.id;
      token = randomBytes(24).toString("base64url");
      await storage.createInviteLink({ sessionId, token, createdBy: context.userId, expiresAt: new Date(Date.now() + 3_600_000) });
    });
    after(async () => { await context?.cleanup(); });

    guestTest("NODE_ENV=production enrolls, mutates, and exits over HTTPS for single REPLIT_DOMAINS host (case-insensitive)", async () => {
      await withEnv(
        { NODE_ENV: "production", REPLIT_DEPLOYMENT: undefined, REPLIT_DOMAINS: "Master-Reel.Replit.App" },
        async () => {
          const httpsHeaders = { Host: "MASTER-REEL.REPLIT.APP", Origin: "https://master-reel.replit.app" };
          const initialized = await call("/api/guest/browser", "POST", undefined, httpsHeaders);
          assert.equal(initialized.status, 200);
          const setCookie = initialized.headers.get("set-cookie")!;
          assert.match(setCookie, /;\s*Secure/i);
          assert.match(setCookie, /HttpOnly/i);
          assert.match(setCookie, /SameSite=Strict/i);
          const credential = setCookie.split(";")[0];
          const headers = { ...httpsHeaders, Cookie: credential };

          const joined = await call(`/api/guest/invites/${token}`, "POST", { displayName: "Prod guest" }, headers);
          assert.equal(joined.status, 200);
          const identity = await joined.json();
          assert.equal(identity.sessionId, sessionId);
          assert.equal(identity.displayName, "Prod guest");

          const authHeaders = { ...headers, "X-Guest-Identity": identity.id };
          const created = await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "Prod A", section: "1", footage: 42 }, authHeaders);
          assert.equal(created.status, 200, await created.clone().text());
          const entry = await created.json();
          assert.equal(entry.userId, identity.id);

          const rejectedMutations = [
            { ...authHeaders, Origin: "http://master-reel.replit.app" },
            { ...authHeaders, Origin: "https://attacker.invalid", Forwarded: "host=attacker.invalid;proto=https" },
            { ...authHeaders, "Sec-Fetch-Site": "same-site" },
          ];
          for (const forged of rejectedMutations) {
            assert.equal((await call(`/api/sessions/${sessionId}/entries`, "POST", { aisle: "Blocked", section: "2", footage: 10 }, forged)).status, 403);
          }
          assert.equal((await storage.getSessionEntries(sessionId)).length, 1);

          const exit = await call("/api/guest/exit", "POST", undefined, headers);
          assert.equal(exit.status, 200);
          const clearCookie = exit.headers.get("set-cookie")!;
          assert.match(clearCookie, /;\s*Secure/i);
          assert.match(clearCookie, /HttpOnly/i);
          assert.match(clearCookie, /SameSite=Strict/i);
        },
      );
    });

    guestTest("REPLIT_DEPLOYMENT=1 supports multi-domain REPLIT_DOMAINS and rejects downgrades, unlisted hosts, forged headers, and cross-site metadata", async () => {
      await withEnv(
        {
          NODE_ENV: "development",
          REPLIT_DEPLOYMENT: "1",
          REPLIT_DEV_DOMAIN: "stale-preview.replit.dev",
          REPLIT_DOMAINS: "app-prod.replit.app, custom.example.com, localhost, *.wildcard.invalid, https://with-scheme.invalid",
        },
        async () => {
          const beforeUsed = (await storage.getInviteLinkByToken(token))!.usedCount;
          const beforeGuests = (await db.select().from(sessionGuests)).length;
          const customHeaders = { Host: "custom.example.com", Origin: "https://custom.example.com" };

          const initialized = await call("/api/guest/browser", "POST", undefined, customHeaders);
          assert.equal(initialized.status, 200);
          const setCookie = initialized.headers.get("set-cookie")!;
          assert.match(setCookie, /;\s*Secure/i);
          assert.match(setCookie, /HttpOnly/i);
          assert.match(setCookie, /SameSite=Strict/i);
          const credential = setCookie.split(";")[0];
          const headers = { ...customHeaders, Cookie: credential };

          // Invalid entries in REPLIT_DOMAINS must not be pinned to HTTPS.
          assert.equal((await call("/api/guest/browser", "POST", undefined, { Host: "localhost", Origin: "https://localhost" })).status, 403);

          const rejected = [
            { ...headers, Origin: "http://custom.example.com" },
            { ...headers, Host: "unlisted.example.com", Origin: "https://unlisted.example.com" },
            { ...headers, Host: "stale-preview.replit.dev", Origin: "https://stale-preview.replit.dev" },
            { ...headers, Host: "unlisted.example.com", "X-Forwarded-Host": "custom.example.com", "X-Forwarded-Proto": "https" },
            { ...headers, Origin: "https://attacker.invalid", Forwarded: "host=attacker.invalid;proto=https" },
            { ...headers, "Sec-Fetch-Site": "cross-site" },
            { ...headers, "Sec-Fetch-Site": "same-site" },
          ];
          for (const forged of rejected) {
            assert.equal((await call("/api/guest/browser", "POST", undefined, forged)).status, 403);
            assert.equal((await call(`/api/guest/invites/${token}`, "POST", { displayName: "Blocked guest" }, forged)).status, 403);
          }
          assert.equal((await storage.getInviteLinkByToken(token))!.usedCount, beforeUsed);
          assert.equal((await db.select().from(sessionGuests)).length, beforeGuests);

          // Both .replit.app and custom domains in REPLIT_DOMAINS succeed.
          const replitAppInit = await call("/api/guest/browser", "POST", undefined, {
            Host: "app-prod.replit.app",
            Origin: "https://app-prod.replit.app",
          });
          assert.equal(replitAppInit.status, 200);
          assert.match(replitAppInit.headers.get("set-cookie")!, /;\s*Secure/i);

          const joined = await call(`/api/guest/invites/${token}`, "POST", { displayName: "Custom domain guest" }, headers);
          assert.equal(joined.status, 200);
          const identity = await joined.json();
          assert.equal(identity.sessionId, sessionId);

          const mutated = await call(
            `/api/sessions/${sessionId}/entries`,
            "POST",
            { aisle: "Custom B", section: "3", footage: 88 },
            { ...headers, "X-Guest-Identity": identity.id },
          );
          assert.equal(mutated.status, 200, await mutated.clone().text());

          const exit = await call("/api/guest/exit", "POST", undefined, headers);
          assert.equal(exit.status, 200);
          assert.match(exit.headers.get("set-cookie")!, /;\s*Secure/i);
        },
      );
    });
  });
}

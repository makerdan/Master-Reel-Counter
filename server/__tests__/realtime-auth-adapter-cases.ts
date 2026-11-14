import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import http from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import express from "express";
import { clerkMiddleware } from "@clerk/express";
import { buildPublishableKey } from "@clerk/shared/keys";
import WebSocket, { WebSocketServer } from "ws";
import { count, eq, or } from "drizzle-orm";
import { db, pool } from "../db";
import { ALL_USER_CAPABILITIES, users } from "../../shared/models/auth";
import { comments, countingSessions, sessionCollaborators } from "../../shared/schema";
import { registerRoutes } from "../routes";
import { isAuthenticated } from "../replit_integrations/auth/replitAuth";
import { authStorage } from "../replit_integrations/auth/storage";
import { resolveClerkEnvironmentPublishableKey } from "../../shared/clerk-config";

type Frame = { type: string; sessionId?: number; users?: Array<{ userId: string }>; outcome?: string };

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${description} timed out`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Registered by routes.test.ts so this runs in the canonical unit-tests step. */
export function registerRealtimeAuthAdapterTests(
  isolate: () => Promise<() => Promise<void>>,
): void {
  test("real WebSocket adapter authentication and room admission integration", { timeout: 150000 }, async (t) => {
    // Only issuer keys and provider profiles are fixtures: authentication, signature
    // verification, HTTP decoration, identity resolution and room admission
    // all execute production code. The browser guard separately uses Clerk's
    // real disposable sign-in. No private request branding or adapter mock.
    const dispose = await isolate();
    const envNames = ["NODE_ENV", "CLERK_PUBLISHABLE_KEY", "VITE_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "CLERK_JWT_KEY"] as const;
    const previousEnv = envNames.map((name) => [name, process.env[name]] as const);
    let server: http.Server | undefined;
    const sockets: WebSocket[] = [];
    const productionSockets: WebSocket[] = [];
    const productionRequests: http.IncomingMessage[] = [];
    let webSocketServer: WebSocketServer | undefined;
    let webSocketServerClosed = false;
    t.after(async () => {
      const teardownErrors: unknown[] = [];
      for (const socket of sockets) socket.terminate();
      if (webSocketServer && !webSocketServerClosed) {
        try {
          await withTimeout(new Promise<void>((resolve) => {
            webSocketServer!.close(() => {
              webSocketServerClosed = true;
              resolve();
            });
          }), 5000, "Closing the realtime WebSocket server");
        } catch (error) {
          teardownErrors.push(error);
        }
      }
      if (server?.listening) {
        server.closeAllConnections();
        try {
          await withTimeout(
            new Promise<void>((resolve) => server!.close(() => resolve())),
            5000,
            "Closing the realtime HTTP server",
          );
        } catch (error) {
          teardownErrors.push(error);
        }
      }
      for (const [name, value] of previousEnv) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      try {
        await withTimeout(dispose(), 5000, "Disposing the isolated realtime test schema");
      } catch (error) {
        teardownErrors.push(error);
      }
      if (teardownErrors.length > 0) {
        throw new AggregateError(teardownErrors, "Realtime test fixture teardown failed");
      }
    });

    try {
    const localId = `realtime-adapter-${randomUUID()}`;
    const clerkId = `user_${randomUUID().replaceAll("-", "")}`;
    const collaboratorId = `realtime-adapter-collaborator-${randomUUID()}`;
    const collaboratorClerkId = `user_${randomUUID().replaceAll("-", "")}`;
    const adminId = `realtime-adapter-admin-${randomUUID()}`;
    const adminClerkId = `user_${randomUUID().replaceAll("-", "")}`;
    const issuer = "realtime-fixture.clerk.accounts.dev";
    const publishableKey = buildPublishableKey(issuer);
    process.env.NODE_ENV = "test";
    process.env.CLERK_PUBLISHABLE_KEY = publishableKey;
    process.env.VITE_CLERK_PUBLISHABLE_KEY = publishableKey;
    process.env.CLERK_SECRET_KEY = "sk_test_realtime_fixture_not_a_provider_credential";
    delete process.env.CLERK_JWT_KEY;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const kid = `fixture-${randomUUID()}`;
    const profiles = new Map<string, { externalId: string | null; requests: number }>();
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname === "api.clerk.com" && url.pathname === "/v1/jwks") {
        return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }] });
      }
      if (url.hostname === "api.clerk.com" && url.pathname.startsWith("/v1/users/")) {
        const id = url.pathname.slice("/v1/users/".length);
        const profile = profiles.get(id);
        assert.ok(profile, "Only test-owned provider profiles may be requested");
        profile.requests++;
        // Wire-format provider data deliberately crosses the SDK's User
        // deserializer; do not stub resolveClerkAccount or authStorage.
        return Response.json({
          object: "user", id, external_id: profile.externalId,
          username: null, first_name: "Disposable", last_name: "FirstLogin",
          image_url: "", primary_email_address_id: null, email_addresses: [],
          external_accounts: [], private_metadata: {}, public_metadata: {}, unsafe_metadata: {},
        });
      }
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      throw new Error("Unexpected external request in realtime adapter fixture");
    });
    const makeToken = (lifetime: number, subject = clerkId) => {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const body = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode({
        sub: subject, sid: `sess_${randomUUID().replaceAll("-", "")}`,
        iss: `https://${issuer}`, iat: now - 120, nbf: now - 120, exp: now + lifetime,
      })}`;
      return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
    };
    const jwt = makeToken(600);
    const collaboratorJwt = makeToken(600, collaboratorClerkId);
    const adminJwt = makeToken(600, adminClerkId);
    // Development cookie authentication also requires the normal browser
    // state cookies. Their presence does not bypass JWT signature validation.
    const clientUat = Math.floor(Date.now() / 1000) - 180;
    const cookieHeader = (sessionToken: string) =>
      `__session=${sessionToken}; __client_uat=${clientUat}; __clerk_db_jwt=fixture-browser`;
    await db.insert(users).values({
      id: localId, clerkUserId: clerkId, approved: true, rejected: false, role: "User",
    });
    await db.insert(users).values({
      id: collaboratorId, clerkUserId: collaboratorClerkId, approved: true, rejected: false, role: "User",
    });
    await db.insert(users).values({
      id: adminId, clerkUserId: adminClerkId, approved: true, rejected: false, role: "Admin",
    });
    const [owned] = await db.insert(countingSessions).values({
      userId: localId, name: "Disposable realtime adapter room",
    }).returning();
    await db.insert(sessionCollaborators).values({
      sessionId: owned.id, userId: collaboratorId, username: "heartbeat-peer", role: "editor",
    });
    const [other] = await db.insert(countingSessions).values({
      userId: `other-${randomUUID()}`, name: "Disposable isolated room",
    }).returning();

    const app = express();
    app.use(express.json());
    app.use(clerkMiddleware({
      publishableKey: resolveClerkEnvironmentPublishableKey({
        serverPublishableKey: process.env.CLERK_PUBLISHABLE_KEY,
        clientPublishableKey: process.env.VITE_CLERK_PUBLISHABLE_KEY,
      }),
    }));
    app.get("/identity", isAuthenticated, (req, res) => res.json({
      id: (req as any).user.claims.sub,
    }));
    server = http.createServer(app);

    let heartbeat: (() => void) | undefined;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let ghostPruner: (() => void) | undefined;
    let ghostPrunerTimer: ReturnType<typeof setInterval> | undefined;
    let revalidate: (() => void) | undefined;
    const clearedIntervals = new Set<ReturnType<typeof setInterval>>();
    const originalInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    t.mock.method(globalThis, "setInterval", ((callback: (...args: any[]) => void, ms?: number, ...args: any[]) => {
      const timer = originalInterval(callback, ms, ...args);
      if (ms === 20_000) {
        heartbeat = callback;
        heartbeatTimer = timer;
      }
      if (ms === 5 * 60 * 1000) {
        ghostPruner = callback;
        ghostPrunerTimer = timer;
      }
      if (ms === 10 * 60 * 1000) revalidate = callback;
      return timer;
    }) as typeof setInterval);
    t.mock.method(globalThis, "clearInterval", ((timer: ReturnType<typeof setInterval>) => {
      clearedIntervals.add(timer);
      return originalClearInterval(timer);
    }) as typeof clearInterval);

    const originalHandleUpgrade = WebSocketServer.prototype.handleUpgrade;
    t.mock.method(WebSocketServer.prototype, "handleUpgrade", function(
      this: WebSocketServer,
      ...args: Parameters<typeof originalHandleUpgrade>
    ) {
      const [request, socket, head, callback] = args;
      return originalHandleUpgrade.call(this, request, socket, head, (serverSocket, upgradedRequest) => {
        if (!webSocketServer) {
          webSocketServer = this;
          this.once("close", () => { webSocketServerClosed = true; });
        }
        productionSockets.push(serverSocket);
        productionRequests.push(upgradedRequest);
        callback(serverSocket, upgradedRequest);
      });
    });

    await registerRoutes(server, app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // Use the normal session cookie, including on the actual HTTP upgrade.
    const headers = { Cookie: cookieHeader(jwt) };
    const response = await fetch(`${base}/identity`, { headers, signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: localId });

    const connect = (
      signedIn: boolean,
      sessionId: number,
      cookie = jwt,
      options: { autoPong?: boolean } = {},
    ) => {
      const serverSocketIndex = productionSockets.length;
      const socket = new WebSocket(base.replace("http:", "ws:") + "/ws", {
        headers: signedIn ? { Cookie: cookieHeader(cookie) } : {},
        ...options,
      });
      sockets.push(socket);
      const frames: Frame[] = [];
      let closed: { code: number; reason: string } | undefined;
      let socketError = false;
      let nativePingCount = 0;
      socket.on("message", (data) => frames.push(JSON.parse(data.toString())));
      socket.on("close", (code, reason) => { closed = { code, reason: reason.toString() }; });
      socket.on("error", () => { socketError = true; });
      socket.on("ping", () => { nativePingCount++; });
      socket.on("open", () => {
        socket.send(JSON.stringify({ type: "join", sessionId }));
        socket.send(JSON.stringify({ type: "ping" }));
      });
      const wait = async (predicate: () => boolean) => {
        const deadline = performance.now() + 12000;
        while (!predicate() && performance.now() < deadline && !socketError) await delay(10);
        // Do not include headers, JWTs or arbitrary provider errors in failures.
        assert.ok(predicate(), `Expected realtime event missing; types=${frames.map((f) => f.type).join(",")}; close=${closed?.code ?? "none"}`);
      };
      const serverSocket = () => {
        const connectedSocket = productionSockets[serverSocketIndex];
        assert.ok(connectedSocket, "Expected the mounted production WebSocket to be captured");
        return connectedSocket;
      };
      const serverRequest = () => {
        const upgradedRequest = productionRequests[serverSocketIndex];
        assert.ok(upgradedRequest, "Expected the mounted production WebSocket request to be captured");
        return upgradedRequest;
      };
      return {
        socket, frames, wait, closed: () => closed, nativePingCount: () => nativePingCount,
        serverSocket, serverRequest,
      };
    };

    await db.update(users).set({ capabilities: ALL_USER_CAPABILITIES }).where(eq(users.id, localId));

    const runCommentRevocationRace = async (
      subtest: import("node:test").TestContext,
      action: "create" | "delete",
      winner: "revocation" | "comment",
    ) => {
      const [commentRoom] = await db.insert(countingSessions).values({
        userId: localId,
        name: `Disposable ${action} comment race`,
      }).returning();
      const [membership] = await db.insert(sessionCollaborators).values({
        sessionId: commentRoom.id,
        userId: collaboratorId,
        username: "comment-editor",
        role: "editor",
      }).returning();
      const ownerObserver = connect(true, commentRoom.id, jwt);
      const editorSocket = connect(true, commentRoom.id, collaboratorJwt);
      subtest.after(() => {
        ownerObserver.socket.terminate();
        editorSocket.socket.terminate();
      });
      await Promise.all([
        ownerObserver.wait(() => ownerObserver.frames.some((frame) => frame.type === "joined")),
        editorSocket.wait(() => editorSocket.frames.some((frame) => frame.type === "joined")),
      ]);

      let targetCommentId: number | undefined;
      if (action === "delete") {
        const seededResponse = await fetch(`${base}/api/sessions/${commentRoom.id}/comments`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
          body: JSON.stringify({ text: "comment to delete" }),
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(seededResponse.status, 201);
        targetCommentId = (await seededResponse.json() as { id: number }).id;
        await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
          frame.type === "comment" && (frame as any).comment?.id === targetCommentId));
      }
      const eventCountBeforeRace = ownerObserver.frames.filter((frame) => frame.type === "comment").length;
      const blocker = await pool.connect();
      let blockerOpen = false;
      let mutationPromise: Promise<Response> | undefined;
      let removePromise: Promise<Response> | undefined;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5000;
        let waiting = 0;
        while (waiting < expected && Date.now() < deadline) {
          const result = await pool.query(
            "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%counting_sessions%for update%'",
          );
          waiting = result.rows[0].count as number;
          if (waiting < expected) await delay(10);
        }
        assert.ok(waiting >= expected, `expected ${expected} request(s) to wait on the session lock; observed ${waiting}`);
      };
      const startMutation = () => {
        mutationPromise = action === "create"
          ? fetch(`${base}/api/sessions/${commentRoom.id}/comments`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
            body: JSON.stringify({ text: "concurrent comment" }),
            signal: AbortSignal.timeout(20000),
          })
          : fetch(`${base}/api/comments/${targetCommentId}`, {
            method: "DELETE",
            headers: { Cookie: cookieHeader(collaboratorJwt) },
            signal: AbortSignal.timeout(20000),
          });
      };
      const startRevocation = () => {
        removePromise = fetch(
          `${base}/api/sessions/${commentRoom.id}/collaborators/${membership.id}`,
          { method: "DELETE", headers, signal: AbortSignal.timeout(20000) },
        );
      };

      try {
        await blocker.query("BEGIN");
        blockerOpen = true;
        await blocker.query("SELECT id FROM counting_sessions WHERE id = $1 FOR UPDATE", [commentRoom.id]);
        if (winner === "revocation") {
          startRevocation();
          await waitForLockWaiters(1);
          startMutation();
        } else {
          startMutation();
          await waitForLockWaiters(1);
          startRevocation();
        }
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        blockerOpen = false;
      } finally {
        if (blockerOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        await Promise.allSettled([mutationPromise, removePromise].filter(Boolean) as Promise<Response>[]);
      }

      const [mutationResponse, removedResponse] = await Promise.all([mutationPromise!, removePromise!]);
      assert.equal(removedResponse.status, 200);
      assert.equal(await db.select().from(sessionCollaborators).where(eq(sessionCollaborators.id, membership.id))
        .then((rows) => rows.length), 0);
      const mutationEvents = ownerObserver.frames.filter((frame) => frame.type === "comment");
      if (winner === "revocation") {
        assert.equal(mutationResponse.status, 404);
        assert.deepEqual(await mutationResponse.json(), { message: "Session not found" });
        assert.equal(mutationEvents.length, eventCountBeforeRace, "a request losing to revocation emits no comment event");
        if (action === "create") {
          assert.equal((await db.select().from(comments).where(eq(comments.sessionId, commentRoom.id))).length, 0);
        } else {
          assert.equal((await db.select().from(comments).where(eq(comments.id, targetCommentId!))).length, 1);
        }
      } else if (action === "create") {
        assert.equal(mutationResponse.status, 201);
        const created = await mutationResponse.json() as { id: number };
        assert.equal((await db.select().from(comments).where(eq(comments.id, created.id))).length, 1);
        await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
          frame.type === "comment" && (frame as any).action === "created" &&
          (frame as any).comment?.id === created.id));
        assert.equal(
          ownerObserver.frames.filter((frame) => frame.type === "comment").length,
          eventCountBeforeRace + 1,
          "the create that locks first emits one event before revocation commits",
        );
      } else {
        assert.equal(mutationResponse.status, 200);
        assert.equal((await db.select().from(comments).where(eq(comments.id, targetCommentId!))).length, 0);
        assert.equal(
          mutationEvents.filter((frame) =>
            (frame as any).action === "deleted" && (frame as any).commentId === targetCommentId).length,
          1,
          "the delete that locks first emits one event before revocation commits",
        );
        assert.equal(mutationEvents.length, eventCountBeforeRace + 1);
      }
      await editorSocket.wait(() => editorSocket.closed() !== undefined);
      ownerObserver.socket.close();
      await ownerObserver.wait(() => ownerObserver.closed() !== undefined);
    };

    await t.test("revocation wins races against comment creation and deletion", { timeout: 60000 }, async (subtest) => {
      await runCommentRevocationRace(subtest, "create", "revocation");
      await runCommentRevocationRace(subtest, "delete", "revocation");
    });

    await t.test("comment creation and deletion win races before revocation", { timeout: 60000 }, async (subtest) => {
      await runCommentRevocationRace(subtest, "create", "comment");
      await runCommentRevocationRace(subtest, "delete", "comment");
    });

    await t.test("revoked editor cannot patch a comment or notify room clients", async (subtest) => {
      const [commentRoom] = await db.insert(countingSessions).values({
        userId: localId, name: "Disposable comment revocation room",
      }).returning();
      const [membership] = await db.insert(sessionCollaborators).values({
        sessionId: commentRoom.id, userId: collaboratorId, username: "comment-editor", role: "editor",
      }).returning();
      const ownerObserver = connect(true, commentRoom.id, jwt);
      const editorSocket = connect(true, commentRoom.id, collaboratorJwt);
      subtest.after(() => {
        ownerObserver.socket.terminate();
        editorSocket.socket.terminate();
      });
      await Promise.all([
        ownerObserver.wait(() => ownerObserver.frames.some((frame) => frame.type === "joined")),
        editorSocket.wait(() => editorSocket.frames.some((frame) => frame.type === "joined")),
      ]);

      const createdResponse = await fetch(`${base}/api/sessions/${commentRoom.id}/comments`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
        body: JSON.stringify({ text: "before revocation" }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(createdResponse.status, 201);
      const created = await createdResponse.json() as { id: number };
      await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
        frame.type === "comment" && (frame as any).comment?.id === created.id));
      const roomCommentEventsBeforePatch = ownerObserver.frames.filter((frame) => frame.type === "comment").length;

      const removedResponse = await fetch(
        `${base}/api/sessions/${commentRoom.id}/collaborators/${membership.id}`,
        { method: "DELETE", headers, signal: AbortSignal.timeout(10000) },
      );
      assert.equal(removedResponse.status, 200);
      const patchResponse = await fetch(`${base}/api/comments/${created.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
        body: JSON.stringify({ text: "after revocation" }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(patchResponse.status, 404);
      assert.deepEqual(await patchResponse.json(), { message: "Session not found" });
      const [stored] = await db.select().from(comments).where(eq(comments.id, created.id));
      assert.equal(stored.text, "before revocation");
      await delay(50);
      assert.equal(
        ownerObserver.frames.filter((frame) => frame.type === "comment").length,
        roomCommentEventsBeforePatch,
        "a revoked editor's PATCH must not broadcast a comment event",
      );
      await editorSocket.wait(() => editorSocket.closed() !== undefined);
      ownerObserver.socket.close();
      await ownerObserver.wait(() => ownerObserver.closed() !== undefined);
    });

    await t.test("session lock deterministically orders an edit behind collaborator revocation", { timeout: 30000 }, async (subtest) => {
      const [commentRoom] = await db.insert(countingSessions).values({
        userId: localId, name: "Disposable concurrent comment room",
      }).returning();
      const [membership] = await db.insert(sessionCollaborators).values({
        sessionId: commentRoom.id, userId: collaboratorId, username: "comment-editor", role: "editor",
      }).returning();
      const ownerObserver = connect(true, commentRoom.id, jwt);
      const editorSocket = connect(true, commentRoom.id, collaboratorJwt);
      subtest.after(() => {
        ownerObserver.socket.terminate();
        editorSocket.socket.terminate();
      });
      await Promise.all([
        ownerObserver.wait(() => ownerObserver.frames.some((frame) => frame.type === "joined")),
        editorSocket.wait(() => editorSocket.frames.some((frame) => frame.type === "joined")),
      ]);
      const createdResponse = await fetch(`${base}/api/sessions/${commentRoom.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
        body: JSON.stringify({ text: "before concurrent revocation" }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(createdResponse.status, 201);
      const created = await createdResponse.json() as { id: number };
      await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
        frame.type === "comment" && (frame as any).comment?.id === created.id));
      const roomCommentEventsBeforeRace = ownerObserver.frames.filter((frame) => frame.type === "comment").length;

      const blocker = await pool.connect();
      let blockerOpen = false;
      let removePromise: Promise<Response> | undefined;
      let patchPromise: Promise<Response> | undefined;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5000;
        let waiting = 0;
        while (waiting < expected && Date.now() < deadline) {
          const result = await pool.query(
            "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%counting_sessions%for update%'",
          );
          waiting = result.rows[0].count as number;
          if (waiting < expected) await delay(10);
        }
        assert.ok(waiting >= expected, `expected ${expected} request(s) to wait on the session lock; observed ${waiting}`);
      };
      try {
        await blocker.query("BEGIN");
        blockerOpen = true;
        await blocker.query("SELECT id FROM counting_sessions WHERE id = $1 FOR UPDATE", [commentRoom.id]);

        removePromise = fetch(
          `${base}/api/sessions/${commentRoom.id}/collaborators/${membership.id}`,
          { method: "DELETE", headers, signal: AbortSignal.timeout(20000) },
        );
        await waitForLockWaiters(1);
        patchPromise = fetch(`${base}/api/comments/${created.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
          body: JSON.stringify({ text: "losing concurrent edit" }),
          signal: AbortSignal.timeout(20000),
        });
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        blockerOpen = false;
      } finally {
        if (blockerOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        await Promise.allSettled([removePromise, patchPromise].filter(Boolean) as Promise<Response>[]);
      }

      const [removedResponse, patchResponse] = await Promise.all([removePromise!, patchPromise!]);
      assert.equal(removedResponse.status, 200);
      assert.equal(patchResponse.status, 404);
      assert.deepEqual(await patchResponse.json(), { message: "Session not found" });
      const [stored] = await db.select().from(comments).where(eq(comments.id, created.id));
      assert.equal(stored.text, "before concurrent revocation");
      await delay(50);
      assert.equal(
        ownerObserver.frames.filter((frame) => frame.type === "comment").length,
        roomCommentEventsBeforeRace,
        "the edit that loses the session lock must not broadcast",
      );
      await editorSocket.wait(() => editorSocket.closed() !== undefined);
      ownerObserver.socket.close();
      await ownerObserver.wait(() => ownerObserver.closed() !== undefined);
    });

    await t.test("an edit that locks first persists and broadcasts before collaborator revocation", { timeout: 30000 }, async (subtest) => {
      const [commentRoom] = await db.insert(countingSessions).values({
        userId: localId, name: "Disposable concurrent comment winner room",
      }).returning();
      const [membership] = await db.insert(sessionCollaborators).values({
        sessionId: commentRoom.id, userId: collaboratorId, username: "comment-editor", role: "editor",
      }).returning();
      const ownerObserver = connect(true, commentRoom.id, jwt);
      const editorSocket = connect(true, commentRoom.id, collaboratorJwt);
      subtest.after(() => {
        ownerObserver.socket.terminate();
        editorSocket.socket.terminate();
      });
      await Promise.all([
        ownerObserver.wait(() => ownerObserver.frames.some((frame) => frame.type === "joined")),
        editorSocket.wait(() => editorSocket.frames.some((frame) => frame.type === "joined")),
      ]);
      const createdResponse = await fetch(`${base}/api/sessions/${commentRoom.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
        body: JSON.stringify({ text: "before edit-first race" }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(createdResponse.status, 201);
      const created = await createdResponse.json() as { id: number };
      await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
        frame.type === "comment" && (frame as any).comment?.id === created.id));
      const roomCommentEventsBeforeRace = ownerObserver.frames.filter((frame) => frame.type === "comment").length;

      const blocker = await pool.connect();
      let blockerOpen = false;
      let patchPromise: Promise<Response> | undefined;
      let removePromise: Promise<Response> | undefined;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5000;
        let waiting = 0;
        while (waiting < expected && Date.now() < deadline) {
          const result = await pool.query(
            "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%counting_sessions%for update%'",
          );
          waiting = result.rows[0].count as number;
          if (waiting < expected) await delay(10);
        }
        assert.ok(waiting >= expected, `expected ${expected} request(s) to wait on the session lock; observed ${waiting}`);
      };
      try {
        await blocker.query("BEGIN");
        blockerOpen = true;
        await blocker.query("SELECT id FROM counting_sessions WHERE id = $1 FOR UPDATE", [commentRoom.id]);

        patchPromise = fetch(`${base}/api/comments/${created.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: cookieHeader(collaboratorJwt) },
          body: JSON.stringify({ text: "winning concurrent edit" }),
          signal: AbortSignal.timeout(20000),
        });
        await waitForLockWaiters(1);
        removePromise = fetch(
          `${base}/api/sessions/${commentRoom.id}/collaborators/${membership.id}`,
          { method: "DELETE", headers, signal: AbortSignal.timeout(20000) },
        );
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        blockerOpen = false;
      } finally {
        if (blockerOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        await Promise.allSettled([patchPromise, removePromise].filter(Boolean) as Promise<Response>[]);
      }

      const [patchResponse, removedResponse] = await Promise.all([patchPromise!, removePromise!]);
      assert.equal(patchResponse.status, 200);
      assert.equal(removedResponse.status, 200);
      const updated = await patchResponse.json() as { id: number; text: string };
      assert.equal(updated.text, "winning concurrent edit");
      const [stored] = await db.select().from(comments).where(eq(comments.id, created.id));
      assert.equal(stored.text, "winning concurrent edit");
      await ownerObserver.wait(() => ownerObserver.frames.some((frame) =>
        frame.type === "comment" && (frame as any).comment?.id === created.id &&
        (frame as any).action === "updated"));
      assert.equal(
        ownerObserver.frames.filter((frame) => frame.type === "comment").length,
        roomCommentEventsBeforeRace + 1,
        "the edit that holds the session lock first emits one update before revocation",
      );
      await editorSocket.wait(() => editorSocket.closed() !== undefined);
      ownerObserver.socket.close();
      await ownerObserver.wait(() => ownerObserver.closed() !== undefined);
    });

    await t.test("R1/R3 approved mapped cookie identity joins the exact room, presence and pong", async () => {
      const live = connect(true, owned.id);
      await live.wait(() => live.frames.some((f) => f.type === "joined") &&
        live.frames.some((f) => f.type === "presence") && live.frames.some((f) => f.type === "pong"));
      assert.deepEqual(live.frames.filter((f) => f.type === "joined"), [{ type: "joined", sessionId: owned.id }]);
      const presence = live.frames.find((f) => f.type === "presence");
      assert.ok(presence?.users?.some((u) => u.userId === localId));
      assert.equal(live.closed(), undefined);
      assert.ok(revalidate, "Production periodic revalidation must be installed");

      // Trigger the actual scheduled callback, not a replacement adapter or a
      // ten-minute sleep. The persisted approval change is test-owned only.
      await db.update(users).set({ approved: false, rejected: true }).where(eq(users.id, localId));
      revalidate();
      await live.wait(() => live.closed() !== undefined);
      assert.equal(live.closed()?.code, 1008);
      assert.equal(live.closed()?.reason, "Authorization changed");
      assert.ok(live.frames.some((f) => f.type === "authorization_changed" && f.outcome === "rejected"));
    });

    await t.test("mounted approval and rejection endpoints close real sockets and remove room access", async (endpoints) => {
      for (const transition of [
        {
          name: "approval removal",
          path: `/api/admin/users/${localId}/approval`,
          method: "PATCH",
          body: { approved: false },
          reason: "Account approval removed",
          outcome: "approval_removed",
        },
        {
          name: "account rejection",
          path: `/api/admin/users/${localId}`,
          method: "DELETE",
          body: {},
          reason: "Account access rejected",
          outcome: "account_rejected",
        },
      ] as const) {
        await endpoints.test(transition.name, async (subtest) => {
          await db.update(users).set({ approved: true, rejected: false })
            .where(eq(users.id, localId));
          const peer = connect(true, owned.id, collaboratorJwt);
          const affected = connect(true, owned.id, jwt);
          const close = async (connection: ReturnType<typeof connect>) => {
            if (connection.closed()) return;
            connection.socket.terminate();
            await connection.wait(() => connection.closed() !== undefined);
          };
          subtest.after(async () => {
            await Promise.all([close(peer), close(affected)]);
          });
          await Promise.all([
            peer.wait(() => peer.frames.some((frame) => frame.type === "joined")),
            affected.wait(() => affected.frames.some((frame) => frame.type === "joined")),
          ]);
          await peer.wait(() => peer.frames.some((frame) =>
            frame.type === "presence" &&
            frame.users?.some((user) => user.userId === localId) &&
            frame.users?.some((user) => user.userId === collaboratorId)));

          const response = await fetch(`${base}${transition.path}`, {
            method: transition.method,
            headers: {
              "Content-Type": "application/json",
              Cookie: cookieHeader(adminJwt),
            },
            body: JSON.stringify(transition.body),
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(response.status, 200, `${transition.name} must be accepted by the mounted HTTP route`);
          await affected.wait(() => affected.closed() !== undefined);
          assert.deepEqual(affected.closed(), { code: 1008, reason: transition.reason });
          assert.ok(affected.frames.some((frame) =>
            frame.type === "authorization_changed" && frame.outcome === transition.outcome));
          await peer.wait(() => [...peer.frames].reverse().some((frame) =>
            frame.type === "presence" &&
            !frame.users?.some((user) => user.userId === localId)));

          const commentsBefore = affected.frames.filter((frame) => frame.type === "comment").length;
          const createdResponse = await fetch(`${base}/api/sessions/${owned.id}/comments`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookieHeader(collaboratorJwt),
            },
            body: JSON.stringify({ text: `post-revocation ${transition.outcome}` }),
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(createdResponse.status, 201);
          const created = await createdResponse.json() as { id: number };
          await peer.wait(() => peer.frames.some((frame) =>
            frame.type === "comment" && (frame as any).comment?.id === created.id));
          await delay(30);
          assert.equal(affected.closed()?.code, 1008, "The affected socket must complete a policy close handshake");
          assert.equal(affected.frames.filter((frame) => frame.type === "comment").length, commentsBefore,
            "No later room message may reach the revoked socket");
          assert.equal(peer.closed(), undefined, "An unrelated collaborator remains connected");
        });
      }
    });

    // A separate room owner observes presence through the wire, so stale
    // target membership cannot be hidden by same-user presence deduplication.
    const observerId = `realtime-observer-${randomUUID()}`;
    const observerClerkId = `user_${randomUUID().replaceAll("-", "")}`;
    await db.insert(users).values({
      id: observerId, clerkUserId: observerClerkId, approved: true, rejected: false, role: "User",
    });
    const [observedRoom] = await db.insert(countingSessions).values({
      userId: observerId, name: "Disposable lookup-outage room",
    }).returning();
    await db.insert(sessionCollaborators).values({
      sessionId: observedRoom.id, userId: localId, role: "editor",
    });
    const observerJwt = makeToken(600, observerClerkId);

    const connectObservedPair = async () => {
      await db.update(users).set({ approved: true, rejected: false }).where(eq(users.id, localId));
      const observer = connect(true, observedRoom.id, observerJwt);
      const priorCallback = revalidate;
      await observer.wait(() => observer.frames.some((frame) =>
        frame.type === "presence" && frame.users?.some((user) => user.userId === observerId)));
      const deadline = performance.now() + 5000;
      while ((!revalidate || revalidate === priorCallback) && performance.now() < deadline) await delay(10);
      assert.ok(revalidate && revalidate !== priorCallback, "The observer connection must install its own periodic callback");
      const observerCallback = revalidate;

      const affected = connect(true, observedRoom.id, jwt);
      await Promise.all([
        observer.wait(() => observer.frames.some((frame) =>
          frame.type === "presence" &&
          frame.users?.some((user) => user.userId === observerId) &&
          frame.users?.some((user) => user.userId === localId))),
        affected.wait(() => affected.frames.some((frame) => frame.type === "joined")),
      ]);
      const targetDeadline = performance.now() + 5000;
      while ((!revalidate || revalidate === observerCallback) && performance.now() < targetDeadline) await delay(10);
      assert.ok(revalidate && revalidate !== observerCallback, "The target connection must install its production periodic callback");
      return { observer, affected, periodic: revalidate };
    };

    await t.test("periodic revalidation closes expired and changed identities and denied accounts", async (revalidation) => {
      await revalidation.test("an admitted token that expires is closed and removed from presence", async (subtest) => {
        const { observer, affected, periodic } = await connectObservedPair();
        const cleanup = async () => {
          for (const connection of [observer, affected]) {
            if (!connection.closed()) {
              connection.socket.terminate();
              await connection.wait(() => connection.closed() !== undefined);
            }
          }
        };
        subtest.after(cleanup);
        const request = affected.serverRequest();
        const previousCookie = request.headers.cookie;
        request.headers.cookie = cookieHeader(makeToken(-60));
        try {
          periodic();
          await affected.wait(() => affected.closed() !== undefined);
        } finally {
          request.headers.cookie = previousCookie;
        }
        assert.deepEqual(affected.closed(), { code: 1008, reason: "Authorization changed" });
        assert.ok(affected.frames.some((frame) =>
          frame.type === "authorization_changed" && frame.outcome === "identity_changed"));
        await observer.wait(() => [...observer.frames].reverse().some((frame) =>
          frame.type === "presence" &&
          !frame.users?.some((user) => user.userId === localId)));
      });

      await revalidation.test("a changed signed-in identity is closed and removed from presence", async (subtest) => {
        const { observer, affected, periodic } = await connectObservedPair();
        const cleanup = async () => {
          for (const connection of [observer, affected]) {
            if (!connection.closed()) {
              connection.socket.terminate();
              await connection.wait(() => connection.closed() !== undefined);
            }
          }
        };
        subtest.after(cleanup);
        const request = affected.serverRequest();
        const previousCookie = request.headers.cookie;
        request.headers.cookie = cookieHeader(collaboratorJwt);
        try {
          periodic();
          await affected.wait(() => affected.closed() !== undefined);
        } finally {
          request.headers.cookie = previousCookie;
        }
        assert.deepEqual(affected.closed(), { code: 1008, reason: "Authorization changed" });
        assert.ok(affected.frames.some((frame) =>
          frame.type === "authorization_changed" && frame.outcome === "approved"));
        await observer.wait(() => [...observer.frames].reverse().some((frame) =>
          frame.type === "presence" &&
          !frame.users?.some((user) => user.userId === localId)));
      });

      await revalidation.test("a newly rejected identity is closed and removed from presence", async (subtest) => {
        const { observer, affected, periodic } = await connectObservedPair();
        const cleanup = async () => {
          for (const connection of [observer, affected]) {
            if (!connection.closed()) {
              connection.socket.terminate();
              await connection.wait(() => connection.closed() !== undefined);
            }
          }
        };
        subtest.after(cleanup);
        await db.update(users).set({ approved: false, rejected: true }).where(eq(users.id, localId));
        periodic();
        await affected.wait(() => affected.closed() !== undefined);
        assert.deepEqual(affected.closed(), { code: 1008, reason: "Authorization changed" });
        assert.ok(affected.frames.some((frame) =>
          frame.type === "authorization_changed" && frame.outcome === "rejected"));
        await observer.wait(() => [...observer.frames].reverse().some((frame) =>
          frame.type === "presence" &&
          !frame.users?.some((user) => user.userId === localId)));
        assert.equal(observer.closed(), undefined);
      });
    });

    await t.test("periodic persisted-approval read failures fail closed and delayed results after disconnect stay harmless", async (failures) => {
      await failures.test("an unavailable approval lookup closes the socket and clears presence", async (subtest) => {
        const { observer, affected, periodic } = await connectObservedPair();
        const cleanup = async () => {
          for (const connection of [observer, affected]) {
            if (!connection.closed()) {
              connection.socket.terminate();
              await connection.wait(() => connection.closed() !== undefined);
            }
          }
        };
        subtest.after(cleanup);
        const originalGetUser = authStorage.getUser.bind(authStorage);
        const fault = subtest.mock.method(authStorage, "getUser", async (userId: string) => {
          if (userId === localId) throw new Error("Disposable persisted approval read unavailable");
          return originalGetUser(userId);
        });
        try {
          periodic();
          await affected.wait(() => affected.closed() !== undefined);
        } finally {
          fault.mock.restore();
        }
        assert.deepEqual(affected.closed(), { code: 1008, reason: "Session expired" });
        await observer.wait(() => [...observer.frames].reverse().some((frame) =>
          frame.type === "presence" &&
          !frame.users?.some((user) => user.userId === localId)));
        assert.equal(observer.closed(), undefined);
      });

      await failures.test("a delayed successful lookup after disconnect cannot restore room access", async (subtest) => {
        const { observer, affected, periodic } = await connectObservedPair();
        const cleanup = async () => {
          for (const connection of [observer, affected]) {
            if (!connection.closed()) {
              connection.socket.terminate();
              await connection.wait(() => connection.closed() !== undefined);
            }
          }
        };
        subtest.after(cleanup);
        let release!: () => void;
        let announceStart!: () => void;
        let announceComplete!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const started = new Promise<void>((resolve) => { announceStart = resolve; });
        const completed = new Promise<void>((resolve) => { announceComplete = resolve; });
        const originalGetUser = authStorage.getUser.bind(authStorage);
        let completedReads = 0;
        const fault = subtest.mock.method(authStorage, "getUser", async (userId: string) => {
          if (userId !== localId) return originalGetUser(userId);
          announceStart();
          await gate;
          const result = await originalGetUser(userId);
          completedReads += 1;
          if (completedReads >= 2) announceComplete();
          return result;
        });
        try {
          periodic();
          await withTimeout(started, 5000, "Starting the periodic approval lookup");
          affected.socket.terminate();
          await affected.wait(() => affected.closed() !== undefined);
          await observer.wait(() => [...observer.frames].reverse().some((frame) =>
            frame.type === "presence" &&
            !frame.users?.some((user) => user.userId === localId)));
          release();
          await withTimeout(completed, 5000, "Settling delayed approval reads");
          await delay(30);
        } finally {
          release();
          fault.mock.restore();
        }
        assert.equal(affected.closed()?.code, 1006, "The client disconnected before the delayed authorization result");
        assert.equal(affected.frames.filter((frame) => frame.type === "joined").length, 1,
          "A late approved result must not recreate room membership");
        assert.equal(observer.closed(), undefined);
        const commentResponse = await fetch(`${base}/api/sessions/${observedRoom.id}/comments`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookieHeader(observerJwt),
          },
          body: JSON.stringify({ text: "after delayed authorization result" }),
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(commentResponse.status, 201);
        const comment = await commentResponse.json() as { id: number };
        await observer.wait(() => observer.frames.some((frame) =>
          frame.type === "comment" && (frame as any).comment?.id === comment.id));
        assert.equal(affected.frames.some((frame) =>
          frame.type === "comment" && (frame as any).comment?.id === comment.id), false);
      });
    });

    await t.test("R2 rejected and pending accounts never join", async () => {
      for (const rejected of [true, false]) {
        await db.update(users).set({ approved: false, rejected }).where(eq(users.id, localId));
        const denied = connect(true, owned.id);
        await denied.wait(() => denied.closed() !== undefined);
        assert.equal(denied.closed()?.code, 1008);
        assert.ok(denied.frames.some((f) => f.type === "authorization_changed"));
        assert.equal(denied.frames.some((f) => f.type === "joined"), false);
      }
    });

    await t.test("R2 signed-out and unauthorized-room sockets never join", async () => {
      await db.update(users).set({ approved: true, rejected: false }).where(eq(users.id, localId));
      for (const [signedIn, room] of [[false, owned.id], [true, other.id]] as const) {
        const denied = connect(signedIn, room);
        await denied.wait(() => denied.closed() !== undefined);
        assert.equal(denied.closed()?.code, 1008);
        assert.equal(denied.frames.some((f) => f.type === "joined"), false);
        if (signedIn) assert.ok(denied.frames.some((f) => f.outcome === "denied_join"));
      }
    });

    await t.test("R2 expired and forged session cookies never join", async () => {
      const [header, payload, signature] = jwt.split(".");
      const altered = JSON.parse(Buffer.from(payload, "base64url").toString());
      // Keep the approved subject: without signature verification this forged
      // token would grant the owned room, rather than fail on an unknown user.
      altered.exp += 60;
      const forged = `${header}.${Buffer.from(JSON.stringify(altered)).toString("base64url")}.${signature}`;
      for (const cookie of [makeToken(-60), forged, "not-a-jwt"]) {
        const denied = connect(true, owned.id, cookie);
        await denied.wait(() => denied.closed() !== undefined);
        assert.equal(denied.closed()?.code, 1008);
        assert.equal(denied.frames.some((f) => f.type === "joined"), false);
      }
    });

    // This case closes the shared server, so execute it after outage and first-login cases.
    const runHeartbeat = () => t.test("native heartbeat and HTTP shutdown preserve bounded collaboration lifecycle", async () => {
      const dead = connect(true, owned.id, jwt, { autoPong: false });
      await dead.wait(() => dead.frames.some((f) => f.type === "joined") &&
        dead.frames.some((f) => f.type === "presence"));
      const live = connect(true, owned.id, collaboratorJwt);
      await live.wait(() => live.frames.some((f) => f.type === "joined") &&
        live.frames.some((f) => f.type === "presence" &&
          f.users?.some((user) => user.userId === localId) &&
          f.users?.some((user) => user.userId === collaboratorId)));

      assert.ok(heartbeat, "The production 20-second heartbeat callback must be scheduled");
      assert.ok(heartbeatTimer, "The production heartbeat interval handle must be captured");
      const waitForNativePing = async (connection: typeof live, count: number) => {
        const deadline = Date.now() + 5000;
        while (connection.nativePingCount() < count && Date.now() < deadline) await delay(10);
        assert.ok(connection.nativePingCount() >= count, `Expected native ping count ${count}`);
      };
      const livePongAfterFirstTick = new Promise<void>((resolve) => {
        live.serverSocket().once("pong", () => resolve());
      });
      const deadPing = waitForNativePing(dead, 1);
      const livePing = waitForNativePing(live, 1);
      heartbeat();
      await Promise.all([deadPing, livePing, livePongAfterFirstTick]);
      assert.equal(dead.closed(), undefined, "An unanswered ping must get one heartbeat interval before termination");

      const livePongAfterSecondTick = new Promise<void>((resolve) => {
        live.serverSocket().once("pong", () => resolve());
      });
      const secondLivePing = waitForNativePing(live, 2);
      heartbeat();
      await Promise.all([dead.wait(() => dead.closed() !== undefined), secondLivePing, livePongAfterSecondTick]);
      const presenceAfterDeadPeer = [...live.frames].reverse().find((frame) => frame.type === "presence");
      assert.ok(presenceAfterDeadPeer?.users?.some((user) => user.userId === collaboratorId));
      assert.equal(presenceAfterDeadPeer?.users?.some((user) => user.userId === localId), false,
        "Heartbeat cleanup must remove the dead user's presence while the collaborator remains online");
      assert.equal(live.closed(), undefined, "The native-pong peer must remain open after the next heartbeat tick");
      const priorApplicationPongs = live.frames.filter((frame) => frame.type === "pong").length;
      live.socket.send(JSON.stringify({ type: "ping" }));
      await live.wait(() => live.frames.filter((frame) => frame.type === "pong").length > priorApplicationPongs);

      const throwing = connect(true, owned.id, jwt);
      await throwing.wait(() => throwing.frames.some((f) => f.type === "joined") &&
        throwing.frames.some((f) => f.type === "presence" &&
          f.users?.some((user) => user.userId === localId)));
      const throwingServerSocket = throwing.serverSocket();
      const originalPing = throwingServerSocket.ping;
      throwingServerSocket.ping = (() => {
        throw new Error("test-owned socket ping failure");
      }) as typeof throwingServerSocket.ping;

      const livePongAfterThrowingTick = new Promise<void>((resolve) => {
        live.serverSocket().once("pong", () => resolve());
      });
      const thirdLivePing = waitForNativePing(live, 3);
      heartbeat();
      await Promise.all([throwing.wait(() => throwing.closed() !== undefined), thirdLivePing, livePongAfterThrowingTick]);
      throwingServerSocket.ping = originalPing;
      const presenceAfterPingThrows = [...live.frames].reverse().find((frame) => frame.type === "presence");
      assert.ok(presenceAfterPingThrows?.users?.some((user) => user.userId === collaboratorId));
      assert.equal(presenceAfterPingThrows?.users?.some((user) => user.userId === localId), false,
        "A socket whose native ping throws must be cleaned from presence");

      const stale = connect(true, owned.id, jwt);
      await stale.wait(() => stale.frames.some((frame) => frame.type === "joined") &&
        stale.frames.some((frame) => frame.type === "presence"));
      const secondStale = connect(true, owned.id, jwt);
      await secondStale.wait(() => secondStale.frames.some((frame) => frame.type === "joined") &&
        secondStale.frames.some((frame) => frame.type === "presence"));
      const prunePeer = connect(true, owned.id, collaboratorJwt);
      await prunePeer.wait(() => prunePeer.frames.some((frame) => frame.type === "joined") &&
        prunePeer.frames.some((frame) => frame.type === "presence"));
      const survivingLocalPeer = connect(true, owned.id, jwt);
      await survivingLocalPeer.wait(() => survivingLocalPeer.frames.some((frame) =>
        frame.type === "presence" && frame.users?.some((user) => user.userId === collaboratorId)));
      const [unrelatedRoom] = await db.insert(countingSessions).values({
        userId: localId, name: "Disposable unrelated pruner room",
      }).returning();
      const unrelatedPeer = connect(true, unrelatedRoom.id, jwt);
      await unrelatedPeer.wait(() => unrelatedPeer.frames.some((frame) => frame.type === "joined") &&
        unrelatedPeer.frames.some((frame) => frame.type === "presence"));

      assert.ok(ghostPruner, "The fallback ghost-pruner callback must be scheduled");
      assert.ok(ghostPrunerTimer, "The production ghost-pruner interval handle must be captured");
      const peerPresenceBeforePrune = prunePeer.frames.filter((frame) => frame.type === "presence").length;
      const unrelatedPresenceBeforePrune = unrelatedPeer.frames.filter((frame) => frame.type === "presence").length;
      for (const staleConnection of [stale, secondStale]) {
        Object.defineProperty(staleConnection.serverSocket(), "readyState", {
          configurable: true,
          value: WebSocket.CLOSED,
        });
      }
      ghostPruner();
      for (const staleConnection of [stale, secondStale]) {
        Object.defineProperty(staleConnection.serverSocket(), "readyState", {
          configurable: true,
          value: WebSocket.OPEN,
        });
      }
      await prunePeer.wait(() =>
        prunePeer.frames.filter((frame) => frame.type === "presence").length > peerPresenceBeforePrune);
      const refreshedPresence = [...prunePeer.frames].reverse().find((frame) => frame.type === "presence");
      assert.equal(
        prunePeer.frames.filter((frame) => frame.type === "presence").length,
        peerPresenceBeforePrune + 1,
        "Pruning multiple stale sockets must broadcast one fresh roster to their room",
      );
      assert.deepEqual(
        refreshedPresence?.users?.map((user) => user.userId).sort(),
        [collaboratorId, localId].sort(),
        "The refreshed roster must retain live peers and remove the stale socket");
      assert.equal(
        unrelatedPeer.frames.filter((frame) => frame.type === "presence").length,
        unrelatedPresenceBeforePrune,
        "Pruning must not broadcast to unrelated rooms",
      );

      stale.socket.close();
      secondStale.socket.close();
      const shutdownSockets = [live, prunePeer, survivingLocalPeer, unrelatedPeer];
      let gracefulCloseRequested = false;
      let forcedTerminationRequested = false;
      const unresponsiveServerSocket = unrelatedPeer.serverSocket();
      const originalTerminate = unresponsiveServerSocket.terminate.bind(unresponsiveServerSocket);
      unresponsiveServerSocket.close = (() => {
        gracefulCloseRequested = true;
      }) as typeof unresponsiveServerSocket.close;
      unresponsiveServerSocket.terminate = (() => {
        forcedTerminationRequested = true;
        originalTerminate();
      }) as typeof unresponsiveServerSocket.terminate;
      const shutdownStartedAt = Date.now();
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      await Promise.all(shutdownSockets.map((connection) =>
        connection.wait(() => connection.closed() !== undefined)));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.ok(webSocketServerClosed, "HTTP shutdown must close the mounted WebSocket server");
      assert.ok(clearedIntervals.has(heartbeatTimer),
        "HTTP shutdown must cancel the collaboration heartbeat interval");
      assert.ok(clearedIntervals.has(ghostPrunerTimer),
        "HTTP shutdown must cancel the collaboration ghost-pruner interval");
      assert.ok(gracefulCloseRequested, "HTTP shutdown must first request a graceful socket close");
      assert.ok(forcedTerminationRequested,
        "An active socket that ignores the close request must be terminated within the shutdown bound");
      assert.ok(Date.now() - shutdownStartedAt < 10_000,
        "Unresponsive collaboration sockets must not hold HTTP shutdown indefinitely");

      let rejectedUpgrade = "";
      const upgradeSocket = {
        destroyed: false,
        end: (response: string) => { rejectedUpgrade = response; },
        destroy: () => { rejectedUpgrade = "destroyed"; },
      };
      server!.emit("upgrade", { url: "/ws" }, upgradeSocket, Buffer.alloc(0));
      assert.match(rejectedUpgrade, /^HTTP\/1\.1 503 Service Unavailable\r\n/,
        "The mounted upgrade handler must refuse new connections after HTTP shutdown");
    });
    for (const phase of ["initial", "periodic"] as const) {
      await t.test(`identity bridge ${phase} lookup failure fails closed without residual presence`, async (outage) => {
        let unhandledRejections = 0;
        const onUnhandled = () => { unhandledRejections++; };
        process.on("unhandledRejection", onUnhandled);
        outage.after(() => { process.off("unhandledRejection", onUnhandled); });
        revalidate = undefined;
        const observer = connect(true, observedRoom.id, observerJwt);
        const close = async (connection: ReturnType<typeof connect>) => {
          connection.socket.terminate();
          await connection.wait(() => connection.closed() !== undefined);
        };
        outage.after(() => close(observer));
        await observer.wait(() => observer.frames.some((f) =>
          f.type === "presence" && f.users?.length === 1 && f.users[0].userId === observerId));

        let live: ReturnType<typeof connect> | undefined;
        let periodicCallback: (() => void) | undefined;
        if (phase === "periodic") {
          // Wait for the observer's timer before capturing the target's timer.
          await observer.wait(() => revalidate !== undefined);
          const observerCallback = revalidate;
          live = connect(true, observedRoom.id);
          outage.after(() => close(live!));
          await live.wait(() => live!.frames.some((f) => f.type === "joined") &&
            revalidate !== observerCallback);
          await observer.wait(() => observer.frames.some((f) =>
            f.type === "presence" && f.users?.some((u) => u.userId === localId)));
          periodicCallback = revalidate;
        }

        const lookup = authStorage.getUserByClerkUserId.bind(authStorage);
        let failedLookups = 0;
        const fault = outage.mock.method(authStorage, "getUserByClerkUserId", async (id: string) => {
          if (id === clerkId) {
            failedLookups++;
            throw new Error("Disposable fixture account lookup unavailable");
          }
          return lookup(id);
        });
        try {
          const unavailable = await fetch(`${base}/api/auth/user`, {
            headers, signal: AbortSignal.timeout(10000),
          });
          assert.equal(unavailable.status, 503);
          assert.deepEqual(await unavailable.json(), { message: "identity_bridge_unavailable" });
          assert.equal(failedLookups, 1, "HTTP must reach the failing canonical lookup");

          const beforeSocketLookup = failedLookups;
          const presenceStart = observer.frames.length;
          if (phase === "initial") {
            live = connect(true, observedRoom.id);
            outage.after(() => close(live!));
          } else {
            assert.ok(periodicCallback, "Must invoke the target's production periodic callback");
            periodicCallback();
          }
          await live!.wait(() => live!.closed() !== undefined);
          assert.ok(failedLookups > beforeSocketLookup, "Socket SDK adapter must reach the failing lookup");
          assert.equal(live!.closed()?.code, 1008);
          assert.equal(live!.closed()?.reason,
            phase === "initial" ? "Authentication required" : "Session expired");
          if (phase === "initial") {
            assert.equal(live!.frames.some((f) => f.type === "joined"), false);
          } else {
            await observer.wait(() => observer.frames.slice(presenceStart).some((f) =>
              f.type === "presence" && f.users?.length === 1 && f.users[0].userId === observerId));
          }
        } finally {
          fault.mock.restore();
        }

        // A fresh join obtains current registry-derived presence, not merely an
        // old broadcast. This also proves normal admission recovers afterward.
        const probe = connect(true, observedRoom.id, observerJwt);
        outage.after(() => close(probe));
        await probe.wait(() => probe.frames.some((f) => f.type === "joined") &&
          probe.frames.some((f) => f.type === "presence"));
        for (const presence of probe.frames.filter((f) => f.type === "presence")) {
          assert.ok(presence.users?.length);
          assert.ok(presence.users.every((u) => u.userId === observerId),
            "Failed target must not remain in room presence");
        }
        await delay(25); // Allow rejected-promise reporting to cross an event-loop turn.
        assert.equal(unhandledRejections, 0);
      });
    }
    // Each adapter must encounter an UNBOUND identity first. Merely doing
    // HTTP then socket once only tests the socket's persisted-binding path.
    for (const binding of ["externalId", "native"] as const) {
      for (const firstAdapter of ["HTTP", "socket"] as const) {
        await t.test(`F1/F2 ${binding} first login through ${firstAdapter} agrees across adapters without duplicate accounts`, async () => {
          const subject = `user_${randomUUID().replaceAll("-", "")}`;
          const canonicalId = binding === "externalId" ? `legacy-${randomUUID()}` : subject;
          const profile = { externalId: binding === "externalId" ? canonicalId : null, requests: 0 };
          profiles.set(subject, profile);
          if (binding === "externalId") {
            // An existing migrated account, not yet linked to Clerk.
            await db.insert(users).values({
              id: canonicalId, approved: false, rejected: false, role: "User",
            });
          }
          const [{ total: before }] = await db.select({ total: count() }).from(users);
          const initial = await db.select().from(users).where(or(
            eq(users.id, canonicalId), eq(users.id, subject), eq(users.clerkUserId, subject),
          ));
          assert.equal(initial.length, binding === "externalId" ? 1 : 0);
          if (binding === "externalId") assert.equal(initial[0].clerkUserId, null);
          const [room] = await db.insert(countingSessions).values({
            userId: canonicalId, name: "Disposable first-login owned room",
          }).returning();
          const token = makeToken(600, subject);
          const readIdentity = async () => {
            const response = await fetch(`${base}/identity`, {
              headers: { Cookie: cookieHeader(token) }, signal: AbortSignal.timeout(10000),
            });
            assert.equal(response.status, 200);
            const identity = await response.json() as { id: string };
            assert.deepEqual(identity, { id: canonicalId });
            return identity.id;
          };
          const assertPending = async () => {
            const denied = connect(true, room.id, token);
            await denied.wait(() => denied.closed() !== undefined);
            assert.equal(denied.closed()?.code, 1008);
            assert.ok(denied.frames.some((f) => f.type === "authorization_changed" && f.outcome === "pending"));
            assert.equal(denied.frames.some((f) => f.type === "joined"), false);
            assert.equal(denied.frames.some((f) => f.type === "presence"), false);
          };
          const assertSingleAccount = async (approved: boolean) => {
            const matches = await db.select().from(users).where(or(
              eq(users.id, canonicalId), eq(users.id, subject), eq(users.clerkUserId, subject),
            ));
            assert.equal(matches.length, 1, "A first login must not create an alias account");
            const account = matches[0];
            assert.equal(account.id, canonicalId);
            assert.equal(account.clerkUserId, subject);
            assert.equal(account.approved, approved);
            assert.equal(account.rejected, false);
            assert.equal(account.role, "User");
            if (binding === "native") assert.equal(account.firstName, "Disposable");
            const [{ total }] = await db.select({ total: count() }).from(users);
            assert.equal(total, before + (binding === "native" ? 1 : 0));
          };

          if (firstAdapter === "HTTP") await readIdentity();
          else await assertPending();
          assert.ok(profile.requests > 0, "First login must load the provider profile through the SDK");
          await assertSingleAccount(false);
          // Exercise both transports again while pending, including the
          // persisted-binding path. Authentication alone is not room approval.
          const httpId = await readIdentity();
          await assertPending();
          await assertSingleAccount(false);

          const approved = await db.update(users).set({ approved: true })
            .where(eq(users.id, canonicalId)).returning({ id: users.id });
          assert.deepEqual(approved, [{ id: canonicalId }]);
          const live = connect(true, room.id, token);
          await live.wait(() => live.frames.some((f) => f.type === "joined") &&
            live.frames.some((f) => f.type === "presence") && live.frames.some((f) => f.type === "pong"));
          assert.deepEqual(live.frames.filter((f) => f.type === "joined"), [{ type: "joined", sessionId: room.id }]);
          const presence = live.frames.find((f) => f.type === "presence");
          assert.deepEqual(presence?.users?.map((u) => u.userId), [httpId]);
          assert.equal(live.closed(), undefined);
          assert.equal(await readIdentity(), httpId);

          const wrongRoom = connect(true, other.id, token);
          await wrongRoom.wait(() => wrongRoom.closed() !== undefined);
          assert.equal(wrongRoom.closed()?.code, 1008);
          assert.ok(wrongRoom.frames.some((f) => f.outcome === "denied_join"));
          assert.equal(wrongRoom.frames.some((f) => f.type === "joined"), false);
          await assertSingleAccount(true);
          live.socket.terminate();
        });
      }
    }
    await runHeartbeat();
    } catch (error) {
      // The gate intentionally retains only a bounded output tail. Keep the
      // setup assertion separately so a long suite cannot hide its cause.
      // Never serialize requests, cookies, SDK auth objects or environment.
      const detail = error as { name?: string; message?: string; code?: string };
      mkdirSync("test-results/realtime-auth", { recursive: true });
      writeFileSync("test-results/realtime-auth/adapter-failure.json", JSON.stringify({
        name: detail.name,
        message: detail.message?.slice(0, 500),
        code: detail.code,
      }));
      throw error;
    }
  });
}

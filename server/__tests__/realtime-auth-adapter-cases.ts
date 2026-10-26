import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import http from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import express from "express";
import { clerkMiddleware } from "@clerk/express";
import { buildPublishableKey } from "@clerk/shared/keys";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import { db } from "../db";
import { users } from "../../shared/models/auth";
import { countingSessions } from "../../shared/schema";
import { registerRoutes } from "../routes";
import { isAuthenticated } from "../replit_integrations/auth/replitAuth";
import { resolveClerkEnvironmentPublishableKey } from "../../shared/clerk-config";

type Frame = { type: string; sessionId?: number; users?: Array<{ userId: string }>; outcome?: string };

/** Registered by routes.test.ts so this runs in the canonical unit-tests step. */
export function registerRealtimeAuthAdapterTests(
  isolate: () => Promise<() => Promise<void>>,
): void {
  test("real WebSocket adapter authentication and room admission integration", { timeout: 90000 }, async (t) => {
    // Only the issuer's key endpoint is a fixture: authentication, signature
    // verification, HTTP decoration, identity resolution and room admission
    // all execute production code. The browser guard separately uses Clerk's
    // real disposable sign-in. No private request branding or adapter mock.
    const dispose = await isolate();
    const envNames = ["NODE_ENV", "CLERK_PUBLISHABLE_KEY", "VITE_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "CLERK_JWT_KEY"] as const;
    const previousEnv = envNames.map((name) => [name, process.env[name]] as const);
    let server: http.Server | undefined;
    const sockets: WebSocket[] = [];
    t.after(async () => {
      for (const socket of sockets) socket.terminate();
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      for (const [name, value] of previousEnv) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await dispose();
    });

    try {
    const localId = `realtime-adapter-${randomUUID()}`;
    const clerkId = `user_${randomUUID().replaceAll("-", "")}`;
    const issuer = "realtime-fixture.clerk.accounts.dev";
    const publishableKey = buildPublishableKey(issuer);
    process.env.NODE_ENV = "test";
    process.env.CLERK_PUBLISHABLE_KEY = publishableKey;
    process.env.VITE_CLERK_PUBLISHABLE_KEY = publishableKey;
    process.env.CLERK_SECRET_KEY = "sk_test_realtime_fixture_not_a_provider_credential";
    delete process.env.CLERK_JWT_KEY;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const kid = `fixture-${randomUUID()}`;
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname === "api.clerk.com" && url.pathname === "/v1/jwks") {
        return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }] });
      }
      if (url.hostname === "127.0.0.1") return realFetch(input, init);
      throw new Error("Unexpected external request in realtime adapter fixture");
    });
    const makeToken = (lifetime: number) => {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const body = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode({
        sub: clerkId, sid: `sess_${randomUUID().replaceAll("-", "")}`,
        iss: `https://${issuer}`, iat: now - 120, nbf: now - 120, exp: now + lifetime,
      })}`;
      return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
    };
    const jwt = makeToken(600);
    // Development cookie authentication also requires the normal browser
    // state cookies. Their presence does not bypass JWT signature validation.
    const clientUat = Math.floor(Date.now() / 1000) - 180;
    const cookieHeader = (sessionToken: string) =>
      `__session=${sessionToken}; __client_uat=${clientUat}; __clerk_db_jwt=fixture-browser`;
    await db.insert(users).values({
      id: localId, clerkUserId: clerkId, approved: true, rejected: false, role: "User",
    });
    const [owned] = await db.insert(countingSessions).values({
      userId: localId, name: "Disposable realtime adapter room",
    }).returning();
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
    await registerRoutes(server, app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // Use the normal session cookie, including on the actual HTTP upgrade.
    const headers = { Cookie: cookieHeader(jwt) };
    const response = await fetch(`${base}/identity`, { headers, signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: localId });

    let revalidate: (() => void) | undefined;
    const originalInterval = globalThis.setInterval;
    t.mock.method(globalThis, "setInterval", ((callback: () => void, ms?: number, ...args: any[]) => {
      if (ms === 10 * 60 * 1000) revalidate = callback;
      return originalInterval(callback, ms, ...args);
    }) as typeof setInterval);

    const connect = (signedIn: boolean, sessionId: number, cookie = jwt) => {
      const socket = new WebSocket(base.replace("http:", "ws:") + "/ws", {
        headers: signedIn ? { Cookie: cookieHeader(cookie) } : {},
      });
      sockets.push(socket);
      const frames: Frame[] = [];
      let closed: { code: number; reason: string } | undefined;
      let socketError = false;
      socket.on("message", (data) => frames.push(JSON.parse(data.toString())));
      socket.on("close", (code, reason) => { closed = { code, reason: reason.toString() }; });
      socket.on("error", () => { socketError = true; });
      socket.on("open", () => {
        socket.send(JSON.stringify({ type: "join", sessionId }));
        socket.send(JSON.stringify({ type: "ping" }));
      });
      const wait = async (predicate: () => boolean) => {
        const deadline = Date.now() + 12000;
        while (!predicate() && Date.now() < deadline && !socketError) await delay(10);
        // Do not include headers, JWTs or arbitrary provider errors in failures.
        assert.ok(predicate(), `Expected realtime event missing; types=${frames.map((f) => f.type).join(",")}; close=${closed?.code ?? "none"}`);
      };
      return { socket, frames, wait, closed: () => closed };
    };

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

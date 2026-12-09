import type { Express, Request, RequestHandler, Response } from "express";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getAuth } from "@clerk/express";
import rateLimit from "express-rate-limit";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { IMAGE_UPLOAD_MAX_BYTES } from "./lib/imageUpload";

export const GUEST_COOKIE = "reel_guest";
export const GUEST_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
export const GUEST_SESSION_UPLOAD_BYTES = 512 * 1024 * 1024;
export const GUEST_OWNER_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;
export type Guest = { id: string; sessionId: number; inviteId: number; displayName: string; expiresAt: Date; role: string };
type Executor = Pick<typeof db, "execute">;
const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const unavailable = (res: Response) => res.status(503).json({
  code: "guest_service_unavailable",
  message: "Guest access could not be checked. Check your connection and retry.",
});
const tokenSchema = z.string().regex(/^(?:[A-Za-z0-9_-]{32}|[a-f0-9]{48})$/);
export const guestNameSchema = z.string().trim().min(1).max(80)
  .refine(name => !/[\u0000-\u001f\u007f<>]/u.test(name), "Use a plain display name.");

export function guestCookie(req: Pick<Request, "headers">): string | undefined {
  const value = req.headers.cookie?.split(";").map(p => p.trim()).find(p => p.startsWith(`${GUEST_COOKIE}=`))?.slice(GUEST_COOKIE.length + 1);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}

const PRODUCTION_HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{0,58}[a-z0-9])$/;

function runtimeProductionHosts(): string[] {
  const raw = process.env.REPLIT_DOMAINS;
  if (!raw) return [];
  return raw
    .split(",")
    .map(entry => entry.trim().toLowerCase())
    .filter(hostname => PRODUCTION_HOSTNAME_RE.test(hostname));
}

export function guestRequestOrigin(req: Request): string {
  const host = req.get("host");
  // Replit terminates TLS before this HTTP server in both published production
  // deployments (REPLIT_DOMAINS) and development previews (REPLIT_DEV_DOMAIN).
  // Pin the external origin only to exact, validated hostnames supplied by the
  // runtime, never request-supplied Forwarded/X-Forwarded-* headers, while
  // keeping Express proxy trust disabled. A pinned host must not also accept
  // an HTTP Origin.
  const isProduction = process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1";
  if (isProduction) {
    const normalizedHost = host?.toLowerCase();
    if (normalizedHost && runtimeProductionHosts().includes(normalizedHost)) {
      return `https://${normalizedHost}`;
    }
  } else {
    const previewHost = process.env.REPLIT_DEV_DOMAIN;
    if (previewHost && /^[a-zA-Z0-9.-]+\.replit\.dev$/.test(previewHost) && host === previewHost) {
      return `https://${previewHost}`;
    }
  }
  return `${req.protocol}://${host}`;
}

export function sameGuestOrigin(req: Request): boolean {
  // Browser writes require Origin, including multipart; never accept cross-site
  // simple form posts on the strength of a SameSite cookie alone.
  const origin = req.get("origin");
  return !!origin && origin === guestRequestOrigin(req) &&
    !["cross-site", "same-site"].includes(req.get("sec-fetch-site") ?? "");
}

export async function findLiveGuest(
  identity: { secret: string } | { id: string }, executor: Executor = db, lock = false,
): Promise<Guest | undefined> {
  const result = await executor.execute(sql`
    SELECT g.id, g.session_id AS "sessionId", g.invite_id AS "inviteId",
      g.display_name AS "displayName", g.expires_at AS "expiresAt", c.role
    FROM session_guests g
    JOIN session_invite_links i ON i.id = g.invite_id AND i.session_id = g.session_id
    JOIN counting_sessions s ON s.id = g.session_id
    JOIN session_collaborators c ON c.session_id = g.session_id AND c.user_id = g.id
    WHERE ${"secret" in identity ? sql`g.credential_hash = ${hash(identity.secret)}` : sql`g.id = ${identity.id}`}
      AND g.credential_hash IS NOT NULL AND g.expires_at > now()
      AND i.is_active AND (i.expires_at IS NULL OR i.expires_at > now())
      AND s.deleted_at IS NULL AND NOT s.is_locked AND c.role IN ('editor', 'viewer')
    LIMIT 1 ${lock ? sql`FOR SHARE OF g, i, c` : sql``}`);
  const row = result.rows[0] as (Omit<Guest, "expiresAt"> & { expiresAt: Date | string }) | undefined;
  if (!row) return undefined;
  // Raw pg execution bypasses Drizzle's timestamp mapper. Keep UTC semantics
  // identical to the schema mapper rather than trusting a TypeScript cast.
  const expiresAt = row.expiresAt instanceof Date ? row.expiresAt
    : new Date(`${row.expiresAt.replace(" ", "T")}${/(Z|[+-]\d{2}:\d{2})$/i.test(row.expiresAt) ? "" : "Z"}`);
  return Number.isFinite(expiresAt.getTime()) ? { ...row, expiresAt } : undefined;
}

export async function createCollisionSafeInvite<T>(create: (token: string) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return await create(randomBytes(24).toString("base64url")); }
    catch (error) {
      const cause = (error as any)?.cause ?? error;
      if (cause?.code !== "23505" || !["session_invite_links_token_unique", "session_invite_links_token_key"].includes(cause.constraint)) throw error;
    }
  }
  throw new Error("Could not generate a unique invitation. Please retry.");
}

export function guestProjection(guest: Guest) {
  // Compatibility adapter for existing inventory attribution, not an approved
  // account or Clerk identity. Only the explicit guest boundary may attach it.
  return { claims: { sub: guest.id, first_name: guest.displayName, username: guest.displayName }, guest: true };
}
export function publicGuest(guest: Guest) {
  return { id: guest.id, sessionId: guest.sessionId, displayName: guest.displayName, expiresAt: guest.expiresAt, role: guest.role };
}

export class GuestAccessError extends Error {
  constructor(public code = "guest_access_ended", public status = 403) {
    super(code === "guest_upload_budget_exhausted"
      ? "This session's guest photo budget is full. Ask the owner to review stored photos before uploading more."
      : code === "guest_exit_required" ? "This browser is already enrolled. Leave guest mode before using a different invitation."
        : "Guest access ended or the session is locked. Ask the owner for a current invitation.");
  }
}

// Deliberately excludes account/team administration, session metadata mutations,
// AI, exports, arbitrary object storage and photo duplication/restoration.
export async function guestOperationSession(req: Request): Promise<number | undefined> {
  const path = req.originalUrl.split("?")[0];
  const method = req.method;
  if (method === "POST" && path === "/api/uploads/direct") {
    const value = Number(req.query.sessionId);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  let match = /^\/api\/sessions\/([1-9]\d*)(?:\/(entries|photos|pins|incomplete-pins|flagged-pins|dismissed-duplicates|detail-photo-review))?$/.exec(path);
  if (match && (method === "GET" || (["entries", "photos", "dismissed-duplicates"].includes(match[2]) && method === "POST") ||
      (match[2] === "dismissed-duplicates" && method === "DELETE"))) return Number(match[1]);
  match = /^\/api\/sessions\/([1-9]\d*)\/entries\/search$/.exec(path);
  if (match && method === "GET") return Number(match[1]);
  match = /^\/api\/sessions\/([1-9]\d*)\/photos\/restore$/.exec(path);
  if (match && method === "POST") return Number(match[1]);
  match = /^\/api\/(entries|photos|pins)\/([1-9]\d*)(?:\/(pins|pin|flag|sample-pixel|detect-received))?$/.exec(path);
  if (match && (
    (method === "GET" && ["pins", "pin"].includes(match[3])) ||
    (["PATCH", "DELETE"].includes(method) && (!match[3] || match[3] === "flag")) ||
    (method === "POST" && match[1] === "photos" && ["pins", "sample-pixel", "detect-received"].includes(match[3]))
  )) {
    const id = Number(match[2]);
    const query = match[1] === "entries" ? sql`SELECT session_id FROM entries WHERE id = ${id}`
      : match[1] === "photos" ? sql`SELECT session_id FROM photos WHERE id = ${id}`
        : sql`SELECT p.session_id FROM pins n JOIN photos p ON p.id = n.photo_id WHERE n.id = ${id}`;
    const result = await db.execute(query);
    return result.rows[0]?.session_id as number | undefined;
  }
  match = /^(?:\/objects)?\/uploads\/([A-Za-z0-9._-]{1,255})$/.exec(path);
  if (match && method === "GET") {
    const result = await db.execute(sql`SELECT session_id FROM photos WHERE object_storage_key IN (${
      `/uploads/${match[1]}`}, ${`/objects/uploads/${match[1]}`}) LIMIT 1`);
    return result.rows[0]?.session_id as number | undefined;
  }
}

export const guestMutationLimiter = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: "draft-8", legacyHeaders: false });
export const guestBoundary: RequestHandler = async (req: any, res, next) => {
  const secret = guestCookie(req);
  // An authenticated account always retains its own admission rules. No
  // automatic fallback for rejected, pending or unprovisioned accounts.
  if (getAuth(req).userId) {
    if (req.get("x-guest-identity")) return res.status(409).json({ code: "guest_identity_changed", message: "You are now signed into an account. Reload before continuing; pending guest work has not been reassigned." });
    return next();
  }
  if (!secret) return next();
  try {
    const guest = await findLiveGuest({ secret });
    if (!guest) throw new GuestAccessError();
    const sessionId = await guestOperationSession(req);
    if (sessionId !== guest.sessionId) throw new GuestAccessError("guest_scope_denied");
    // Queue/API requests carry the server-confirmed identity they were created
    // under. A different tab changing the cookie cannot silently rebind them.
    if (!/^\/(?:objects\/)?uploads\//.test(req.originalUrl) && req.get("x-guest-identity") !== guest.id) {
      throw new GuestAccessError("guest_identity_changed", 409);
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      if (!sameGuestOrigin(req)) throw new GuestAccessError("guest_origin_denied");
      if (guest.role !== "editor") throw new GuestAccessError("guest_read_only");
    }
    req.guest = guest;
    req.user = guestProjection(guest);
    res.set("Cache-Control", "private, no-store");
    if (!["GET", "HEAD"].includes(req.method)) return guestMutationLimiter(req, res, next);
    next();
  } catch (error) {
    if (error instanceof GuestAccessError) return res.status(error.status).json({ code: error.code, message: error.message });
    unavailable(res);
  }
};

export function registerGuestRoutes(app: Express) {
  const limiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });
  app.use("/api/guest", (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (req.path.startsWith("/invites/") || req.path === "/browser") return limiter(req, res, next);
    next();
  });
  app.get("/api/guest/invites/:token", async (req, res) => {
    try {
      if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).json({ message: "Invalid invitation. Ask the owner for a new link." });
      const result = await db.execute(sql`SELECT s.name FROM session_invite_links i
        JOIN counting_sessions s ON s.id = i.session_id
        WHERE i.token = ${req.params.token} AND i.is_active
          AND (i.expires_at IS NULL OR i.expires_at > now()) AND s.deleted_at IS NULL AND NOT s.is_locked`);
      if (!result.rows[0]) return res.status(410).json({ message: "Invitation expired, revoked, or session unavailable. Ask the owner for a new link or to unlock the session." });
      res.json({ sessionName: result.rows[0].name });
    } catch { unavailable(res); }
  });
  app.get("/api/guest/identity", async (req, res) => {
    try {
      if (getAuth(req).userId) return res.status(409).json({ message: "Sign out of your account before entering guest mode." });
      const secret = guestCookie(req);
      const guest = secret && await findLiveGuest({ secret });
      if (!guest) return res.status(secret ? 403 : 401).json({ code: "guest_access_ended", message: "Guest access ended. Ask the owner for a new invitation or to unlock the session." });
      res.json(publicGuest(guest));
    } catch { unavailable(res); }
  });
  app.post("/api/guest/invites/:token", async (req, res) => {
    try {
      if (!sameGuestOrigin(req)) return res.status(403).json({ message: "Open this invitation in the app and try again." });
      if (getAuth(req).userId) return res.status(409).json({ message: "You are signed in. Use your account or explicitly sign out before joining as a guest." });
      const name = guestNameSchema.safeParse(req.body?.displayName);
      if (!name.success || !tokenSchema.safeParse(req.params.token).success) return res.status(400).json({ message: "Enter a display name between 1 and 80 characters." });
      // The enrollment key is a retry nonce, not a credential. The server
      // credential is created by a separate POST before name submission.
      const secret = guestCookie(req);
      if (!secret) return res.status(409).json({ code: "guest_cookie_required", message: "Enable cookies and try again." });
      const guest = await db.transaction(async tx => {
        // Serialize same-browser enrollment even when two invitations race.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${hash(secret)}))`);
        const prior = await tx.execute(sql`SELECT id, session_id, invite_id FROM session_guests WHERE credential_hash = ${hash(secret)}`);
        if (prior.rows[0]) {
          const current = await findLiveGuest({ secret }, tx);
          const link = await tx.execute(sql`SELECT id FROM session_invite_links WHERE token = ${req.params.token}`);
          if (!current || current.inviteId !== link.rows[0]?.id) throw new GuestAccessError("guest_exit_required", 409);
          return current;
        }
        const result = await tx.execute(sql`SELECT i.id, i.session_id, i.expires_at FROM session_invite_links i
          JOIN counting_sessions s ON s.id = i.session_id
          WHERE i.token = ${req.params.token} AND i.is_active
            AND (i.expires_at IS NULL OR i.expires_at > now()) AND s.deleted_at IS NULL AND NOT s.is_locked
          FOR UPDATE OF s, i`);
        const link = result.rows[0];
        if (!link) throw new GuestAccessError();
        const id = `guest_${randomUUID()}`;
        const expiresAt = new Date(Math.min(Date.now() + GUEST_LIFETIME_MS, link.expires_at ? new Date(link.expires_at as string).getTime() : Infinity));
        await tx.execute(sql`INSERT INTO session_guests (id, session_id, invite_id, display_name, credential_hash, expires_at)
          VALUES (${id}, ${link.session_id}, ${link.id}, ${name.data}, ${hash(secret)}, ${expiresAt})`);
        await tx.execute(sql`INSERT INTO session_collaborators (session_id, user_id, username, role)
          VALUES (${link.session_id}, ${id}, ${name.data}, 'editor')`);
        await tx.execute(sql`UPDATE session_invite_links SET used_count = used_count + 1 WHERE id = ${link.id}`);
        return (await findLiveGuest({ id }, tx))!;
      });
      res.json(publicGuest(guest));
    } catch (error) {
      if (error instanceof GuestAccessError) return res.status(error.status).json({ code: error.code, message: error.message });
      unavailable(res);
    }
  });
  app.post("/api/guest/browser", (req, res) => {
    if (!sameGuestOrigin(req)) return res.status(403).json({ message: "Open the invitation in the app." });
    if (getAuth(req).userId) return res.status(409).json({ message: "Sign out before entering guest mode." });
    if (!guestCookie(req)) res.cookie(GUEST_COOKIE, randomBytes(32).toString("base64url"), {
      httpOnly: true, secure: guestRequestOrigin(req).startsWith("https://"), sameSite: "strict", path: "/", maxAge: GUEST_LIFETIME_MS,
    });
    res.json({ ok: true });
  });
  app.post("/api/guest/exit", async (req, res) => {
    try {
      if (!sameGuestOrigin(req)) return res.status(403).json({ message: "Open the app and try again." });
      const secret = guestCookie(req);
      if (secret) await db.execute(sql`UPDATE session_guests SET credential_hash = NULL WHERE credential_hash = ${hash(secret)}`);
    res.clearCookie(GUEST_COOKIE, { httpOnly: true, secure: guestRequestOrigin(req).startsWith("https://"), sameSite: "strict", path: "/" });
      res.json({ ok: true });
    } catch { unavailable(res); }
  });
}

export async function reserveGuestUpload(guest: Guest): Promise<string> {
  return db.transaction(async tx => {
    const session = await tx.execute(sql`SELECT user_id FROM counting_sessions WHERE id = ${guest.sessionId} FOR UPDATE`);
    const owner = session.rows[0]?.user_id;
    const live = await findLiveGuest({ id: guest.id }, tx);
    if (!owner || !live || live.role !== "editor") throw new GuestAccessError();
    // Owner-wide reservation lock coordinates multiple sessions and instances.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${owner}), 1731)`);
    const result = await tx.execute(sql`SELECT
      (SELECT COALESCE(sum(COALESCE(p.file_size, ${IMAGE_UPLOAD_MAX_BYTES})),0) FROM photos p WHERE p.session_id = ${guest.sessionId}) +
      (SELECT COALESCE(sum(reserved_bytes),0) FROM upload_intents WHERE session_id = ${guest.sessionId}) AS session_bytes,
      (SELECT COALESCE(sum(COALESCE(p.file_size, ${IMAGE_UPLOAD_MAX_BYTES})),0) FROM photos p JOIN counting_sessions s ON s.id=p.session_id WHERE s.user_id=${owner}) +
      (SELECT COALESCE(sum(u.reserved_bytes),0) FROM upload_intents u JOIN counting_sessions s ON s.id=u.session_id WHERE s.user_id=${owner}) AS owner_bytes`);
    const usage = result.rows[0];
    if (Number(usage.session_bytes) + IMAGE_UPLOAD_MAX_BYTES > GUEST_SESSION_UPLOAD_BYTES ||
        Number(usage.owner_bytes) + IMAGE_UPLOAD_MAX_BYTES > GUEST_OWNER_UPLOAD_BYTES) {
      throw new GuestAccessError("guest_upload_budget_exhausted", 413);
    }
    const key = `/uploads/${randomUUID()}.jpg`;
    await tx.execute(sql`INSERT INTO upload_intents (object_path, user_id, guest_id, session_id, reserved_bytes, expires_at)
      VALUES (${key}, ${guest.id}, ${guest.id}, ${guest.sessionId}, ${IMAGE_UPLOAD_MAX_BYTES},
        ${new Date(Math.min(guest.expiresAt.getTime(), Date.now() + 15 * 60_000))})`);
    return key;
  });
}

/** Retain attribution, but erase expired authentication material in bounded batches. */
export async function expireGuestCredentials(): Promise<void> {
  await db.execute(sql`UPDATE session_guests SET credential_hash = NULL WHERE id IN (
    SELECT id FROM session_guests WHERE expires_at <= now() AND credential_hash IS NOT NULL
    ORDER BY expires_at LIMIT 100
  )`);
}

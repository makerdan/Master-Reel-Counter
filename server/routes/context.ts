import { createHash } from "node:crypto";
import type { RequestHandler, Response as ExpressResponse } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { findLiveGuest } from "../guest-sessions";
import {
  isAuthenticated as isAccountAuthenticated,
} from "../replit_integrations/auth";
import {
  isApproved as isAccountApproved,
  requireUserCapability,
} from "../replit_integrations/auth/routes";
import type { UserCapability } from "../replit_integrations/auth/capabilities";
import { deriveKEK, unwrapKey } from "../encryption";
import type { AuthenticatedRequest } from "./request-types";
import { broadcastToSession } from "./realtime";

export const isAuthenticated: RequestHandler = (req: any, res, next) =>
  req.guest ? next() : isAccountAuthenticated(req, res, next);

export const isApproved: RequestHandler = (req: any, res, next) =>
  req.guest ? next() : isAccountApproved(req, res, next);

export function isOwner(role: string): boolean {
  return role === "owner";
}

export function checkLocked(session: any, role: string): string | null {
  if (session.isLocked && !isOwner(role)) return "This session is locked";
  return null;
}

export function resolveUserId(req: AuthenticatedRequest | any): string {
  return (req as AuthenticatedRequest).user.claims.sub;
}

async function requireCapability(
  req: AuthenticatedRequest | any,
  res: ExpressResponse,
  capability: UserCapability,
): Promise<boolean> {
  return requireUserCapability(req, res, capability);
}

export const accountCapabilityMiddleware: RequestHandler = async (req: any, res, next) => {
  if (req.guest) return next(); // guestBoundary already denied non-editor operations.
  const path = req.originalUrl.split("?")[0];
  let capability: UserCapability | undefined;
  if (
    req.method === "POST" &&
    (path === "/api/sessions" || /^\/api\/sessions\/[^/]+\/duplicate\/?$/i.test(path))
  ) capability = "session_create";
  else if (
    req.method === "POST" &&
    /^\/api\/photos\/[^/]+\/duplicate\/?$/i.test(path)
  ) capability = "photo_management";
  else if (
    (req.method === "DELETE" && /^\/api\/sessions\/[^/]+(?:\/(?:permanent))?$/.test(path)) ||
    (req.method === "POST" && (
      path === "/api/sessions/bulk/delete" ||
      /^\/api\/sessions\/[^/]+\/restore$/.test(path) ||
      /^\/api\/sessions\/[^/]+\/reset-to-photos\/?$/i.test(path)
    ))
  ) capability = "session_delete";
  else if (path.includes("/export")) capability = "exports";
  else if (path === "/api/stats") capability = "statistics";
  else if (
    path === "/api/settings" ||
    path.startsWith("/api/settings/")
  ) capability = "account_settings";
  else if (
    path.includes("analyze-labels") ||
    /^\/api\/photos\/[^/]+\/auto-pin\/?$/i.test(path) ||
    /^\/api\/sessions\/[^/]+\/auto-pin\/consolidate\/?$/i.test(path)
  ) capability = "ai_scanning";
  else if (
    path === "/api/uploads/direct" ||
    path.includes("/photos") ||
    path.includes("/pins") ||
    path.includes("/dismissed-duplicates")
  ) {
    if (req.method !== "GET" && req.method !== "HEAD") capability = "photo_management";
  } else if (
    path.includes("/collaborators") ||
    path.includes("/invite-links") ||
    path === "/api/invite-links" ||
    path.endsWith("/transfer-ownership")
  ) {
    capability = "collaborator_management";
  } else if (path.includes("/scan")) {
    capability = "ai_scanning";
  }
  if (!capability) return next();
  if (await requireCapability(req, res, capability)) return next();
};

export function getTesterOwner(_req: AuthenticatedRequest | any): undefined {
  return undefined;
}

export async function logActivity(
  sessionId: number,
  userId: string,
  username: string | undefined,
  action: string,
  entityType?: string,
  entityId?: number,
  details?: string,
): Promise<void> {
  try {
    await storage.createActivityLog({
      sessionId,
      userId,
      username: username || null,
      action,
      entityType: entityType || null,
      entityId: entityId || null,
      details: details || null,
    });
    broadcastToSession(sessionId, { type: "activity", action, entityType, entityId, userId, username });
  } catch (err) {
    console.error("logActivity failed:", err);
  }
}

export async function verifySessionAccess(
  sessionId: number,
  userId: string,
  _legacyOwnerUserId?: undefined,
  allowTrashed = false,
): Promise<{ session: any; role: "owner" | "editor" | "viewer" } | null> {
  if (userId.startsWith("guest_")) {
    const guest = await findLiveGuest({ id: userId });
    if (!guest || guest.sessionId !== sessionId || allowTrashed) return null;
  }
  const session = await storage.getSession(sessionId);
  if (!session) return null;
  if (!allowTrashed && session.deletedAt) return null;
  if (session.userId === userId) return { session, role: "owner" };
  const collab = await storage.getCollaborator(sessionId, userId);
  if (collab) return { session, role: collab.role as "editor" | "viewer" };
  return null;
}

export async function getCurrentPdfJobAccess<T>(
  job: { userId: string; sessionId: number },
  routeSessionId: number,
  userId: string,
  accessChecker: (sessionId: number, userId: string) => Promise<T | null>,
): Promise<T | null> {
  if (job.userId !== userId || job.sessionId !== routeSessionId) return null;
  return accessChecker(routeSessionId, userId);
}

export function canEdit(role: string): boolean {
  return role === "owner" || role === "editor";
}

export async function getEncryptionKey(userId: string): Promise<Buffer | null> {
  const settings = await storage.getUserSettings(userId);
  if (!settings?.encodingEnabled || !settings.encryptionKey || !settings.encryptionSalt) return null;
  const kek = deriveKEK(settings.encryptionSalt);
  return unwrapKey(settings.encryptionKey, kek);
}

export const encodingToggleInProgress = new Set<string>();

export function deriveAdvisoryLockKeys(userId: string): [number, number] {
  const hash = createHash("sha256").update(userId).digest();
  return [hash.readInt32BE(0), hash.readInt32BE(4)];
}

type EncodingTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Acquire a shared advisory lock before changing a user's encoding-dependent
 * data. The exclusive encoding-toggle transaction conflicts with this lock.
 */
export async function acquireSharedEncodingLock(
  tx: EncodingTx,
  lk1: number,
  lk2: number,
): Promise<void> {
  const lockResult = await tx.execute(
    sql`SELECT pg_try_advisory_xact_lock_shared(${lk1}, ${lk2}) AS acquired`,
  );
  if (!(lockResult.rows[0] as { acquired: boolean }).acquired) {
    throw new Error("ENCODING_TOGGLE_IN_PROGRESS");
  }
}

import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { storage } from "../storage";
import { taskTracker } from "../lib/taskTracker";
import {
  createCollisionSafeInvite,
  guestRequestOrigin,
} from "../guest-sessions";
import {
  createInviteEmailHandler,
  inviteEmailRateLimiter,
  sendInviteEmail,
} from "../lib/inviteEmail";
import {
  canEdit,
  checkLocked,
  getTesterOwner,
  isAuthenticated,
  isOwner,
  logActivity,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import {
  broadcastToSession,
  evictAllSessionSockets,
  evictSessionUserSockets,
  getOnlineUsers,
} from "./realtime";
import { invalidatePdfJobs } from "./pdf-jobs";
import type { AuthenticatedRequest } from "./request-types";

export function createInviteJoinHandler(): RequestHandler {
  return async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const username = req.user.claims.username || req.user.claims.first_name || userId;
      const result = await storage.joinSessionByInvite(req.params.token, userId, username);
      if (result.kind === "invalid") return res.status(404).json({ message: "Invalid or expired invite link" });
      if (result.kind === "expired") return res.status(410).json({ message: "This invite link has expired" });
      if (result.kind === "missing_session") return res.status(404).json({ message: "Session no longer exists" });
      if (!("session" in result)) throw new Error("Unexpected invite result");
      res.json({
        session: result.session,
        message: result.kind === "owner" ? "You own this session"
          : result.kind === "member" ? "You are already a collaborator" : "Successfully joined session",
        alreadyMember: result.kind !== "joined",
      });
    } catch (error) {
      console.error("Error joining session:", error);
      res.status(500).json({ message: "Failed to join session" });
    }
  };
}

export function registerCollaborationRoutes(app: Express): void {
  // Collaborators
  app.get("/api/sessions/:id/collaborators", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const collaborators = await storage.getSessionCollaborators(access.session.id);
      res.json({ collaborators, owner: { userId: access.session.userId } });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch collaborators" });
    }
  });

  const addCollaboratorBody = z.object({
    username: z.string().min(1, "Username is required"),
    role: z.enum(["editor", "viewer"]).default("editor"),
  });

  app.post("/api/sessions/:id/collaborators", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can add collaborators" });
      const collabParse = addCollaboratorBody.safeParse(req.body ?? {});
      if (!collabParse.success) return res.status(400).json({ message: "Invalid request body", errors: collabParse.error.flatten().fieldErrors });
      const { username, role } = collabParse.data;
      if (username === (req as AuthenticatedRequest).user.claims.username) return res.status(400).json({ message: "You cannot add yourself as a collaborator" });
      const existing = await storage.getSessionCollaborators(access.session.id);
      if (existing.find(c => c.username === username)) {
        return res.status(400).json({ message: "This user is already a collaborator" });
      }
      const collaborator = await storage.addCollaborator({
        sessionId: access.session.id,
        userId: username,
        username,
        role,
      });
      logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "collaborator_added", "collaborator", collaborator.id, `${username} as ${role}`);
      res.json(collaborator);
    } catch (error) {
      console.error("Error adding collaborator:", error);
      res.status(500).json({ message: "Failed to add collaborator" });
    }
  });

  app.delete("/api/sessions/:id/collaborators/:collabId", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can remove collaborators" });
      const collabId = parseInt(req.params.collabId);
      const removed = await storage.removeCollaborator(collabId, access.session.id);
      if (!removed) return res.status(404).json({ message: "Collaborator not found" });
      invalidatePdfJobs(access.session.id, removed.userId);
      evictSessionUserSockets(access.session.id, removed.userId, "Session access revoked");
      logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "collaborator_removed", "collaborator", collabId);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to remove collaborator" });
    }
  });

  const updateCollaboratorRoleBody = z.object({
    role: z.enum(["editor", "viewer"], { error: "Role must be editor or viewer" }),
  });

  app.patch("/api/sessions/:id/collaborators/:collabId", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can change roles" });
      const roleParse = updateCollaboratorRoleBody.safeParse(req.body ?? {});
      if (!roleParse.success) return res.status(400).json({ message: "Invalid request body", errors: roleParse.error.flatten().fieldErrors });
      const { role } = roleParse.data;
      const updated = await storage.updateCollaboratorRole(parseInt(req.params.collabId), access.session.id, role);
      if (!updated) return res.status(404).json({ message: "Collaborator not found" });
      evictSessionUserSockets(
        access.session.id,
        updated.userId,
        "Session role changed",
        "role_changed",
      );
      await logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "changed_role", "collaborator", updated.id, `Changed to ${role}`);
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update collaborator role" });
    }
  });

  app.post("/api/sessions/:id/transfer-ownership", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can transfer ownership" });
      const { collaboratorId } = (req.body ?? {}) as any;
      if (!collaboratorId) return res.status(400).json({ message: "collaboratorId is required" });
      const collaborators = await storage.getSessionCollaborators(access.session.id);
      const targetCollab = collaborators.find(c => c.id === collaboratorId);
      if (!targetCollab) return res.status(404).json({ message: "Collaborator not found" });
      await storage.transferSessionOwnership(access.session.id, targetCollab.userId, targetCollab.username || "");
      evictAllSessionSockets(access.session.id, "Session ownership transferred");
      await logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "transferred_ownership", "session", access.session.id, `Transferred to ${targetCollab.username || targetCollab.userId}`);
      broadcastToSession(access.session.id, { type: "ownership_transfer" });
      res.json({ success: true });
    } catch (error: any) {
      console.error("Error transferring ownership:", error?.message || error);
      res.status(500).json({ message: "Failed to transfer ownership" });
    }
  });

  app.post("/api/sessions/:id/leave", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const collab = await storage.getCollaborator(sessionId, userId);
      if (!collab) return res.status(404).json({ message: "Not a collaborator of this session" });
      await storage.removeCollaboratorBySessionAndUser(sessionId, userId);
      invalidatePdfJobs(sessionId, userId);
      evictSessionUserSockets(sessionId, collab.userId, "Session access revoked");
      logActivity(sessionId, userId, (req as AuthenticatedRequest).user?.claims?.username, "collaborator_left", "session", sessionId);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to leave session" });
    }
  });

  // Invite links
  app.get("/api/sessions/:id/invite-links", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can manage invite links" });
      const links = await storage.getSessionInviteLinks(access.session.id);
      res.json(links);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch invite links" });
    }
  });

  const createInviteLinkBody = z.object({
    label: z.string().max(100).optional(),
    expiresAt: z.string().datetime({ offset: true }).optional(),
  });

  app.post("/api/sessions/:id/invite-links", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can create invite links" });
      const inviteParse = createInviteLinkBody.safeParse(req.body ?? {});
      if (!inviteParse.success) return res.status(400).json({ message: "Invalid request body", errors: inviteParse.error.flatten().fieldErrors });
      const link = await createCollisionSafeInvite(token => storage.createInviteLink({
        sessionId: access.session.id,
        token,
        createdBy: (req as AuthenticatedRequest).user.claims.sub,
        isActive: true,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      }));
      logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "invite_created", "invite_link", link.id);
      res.json(link);
    } catch (error) {
      console.error("Error creating invite link:", error);
      res.status(500).json({ message: "Failed to create invite link" });
    }
  });

  app.post(
    "/api/sessions/:id/invite-links/email",
    isAuthenticated,
    inviteEmailRateLimiter,
    createInviteEmailHandler({
      verifySessionAccess,
      createInviteLink: (data) => storage.createInviteLink(data),
      createCollisionSafeInvite,
      revokeInviteLink: (id) => storage.revokeInviteLink(id),
      logInviteActivity: (sessionId, userId, username, linkId) =>
        logActivity(sessionId, userId, username, "invite_created", "invite_link", linkId, "Email invitation sent"),
      sendEmail: sendInviteEmail,
      getCanonicalOrigin: (req) => guestRequestOrigin(req),
    }),
  );

  app.delete("/api/invite-links/:id", isAuthenticated, async (req: any, res) => {
    try {
      const link = await storage.getInviteLinkById(parseInt(req.params.id));
      if (!link) return res.status(404).json({ message: "Invite link not found" });
      const access = await verifySessionAccess(link.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access || !isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can revoke invite links" });
      await storage.revokeInviteLink(link.id);
      logActivity(link.sessionId, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "invite_deactivated", "invite_link", link.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to revoke invite link" });
    }
  });

  // Join via invite token
  app.post("/api/join/:token", isAuthenticated, createInviteJoinHandler());

  app.get("/api/sessions/:id/active-tasks", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      res.json(taskTracker.getSessionTasks(sessionId));
    } catch {
      res.status(500).json({ message: "Failed to get active tasks" });
    }
  });
}

export function registerCollaborationActivityRoutes(app: Express): void {
  // Activity logs
  app.get("/api/sessions/:id/activity", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const limit = parseInt(req.query.limit) || 50;
      const offset = parseInt(req.query.offset) || 0;
      const filterUserId = typeof req.query.userId === "string" ? req.query.userId : undefined;
      const { logs, total } = await storage.getSessionActivityLogs(sessionId, limit, offset, filterUserId);
      res.json({ logs, total, limit, offset });
    } catch (error) {
      res.status(500).json({ message: "Failed to get activity logs" });
    }
  });

  app.get("/api/sessions/:id/activity-users", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const users = await storage.getSessionActivityUsers(sessionId);
      res.json(users);
    } catch (error) {
      res.status(500).json({ message: "Failed to get activity users" });
    }
  });

  // Comments
  app.get("/api/sessions/:id/comments", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const allComments = await storage.getSessionComments(sessionId);
      res.json(allComments);
    } catch (error) {
      res.status(500).json({ message: "Failed to get comments" });
    }
  });

  const createCommentBody = z.object({
    text: z.string().trim().min(1, "Comment text required"),
    entryId: z.number().int().positive().optional().nullable(),
    photoId: z.number().int().positive().optional().nullable(),
    parentCommentId: z.number().int().positive().optional().nullable(),
  });

  app.post("/api/sessions/:id/comments", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "View-only access" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const commentParse = createCommentBody.safeParse(req.body ?? {});
      if (!commentParse.success) return res.status(400).json({ message: "Invalid request body", errors: commentParse.error.flatten().fieldErrors });
      const { text, entryId, photoId, parentCommentId } = commentParse.data;
      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.email || userId;
      const result = await storage.createCommentWithCurrentAccess({
        sessionId, userId, username,
        text: text.trim(),
        entryId: entryId || null,
        photoId: photoId || null,
        parentCommentId: parentCommentId || null,
      }, (comment) => broadcastToSession(sessionId, { type: "comment", action: "created", comment }));
      if (result.kind === "session_not_found") return res.status(404).json({ message: "Session not found" });
      if (result.kind === "locked") return res.status(403).json({ message: "This session is locked" });
      if (result.kind === "forbidden") return res.status(403).json({ message: "View-only access" });
      const comment = result.comment;
      await logActivity(sessionId, userId, username, "comment_added", "comment", comment.id, text.trim().substring(0, 100));
      res.status(201).json(comment);
    } catch (error) {
      res.status(500).json({ message: "Failed to create comment" });
    }
  });

  app.patch("/api/comments/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const commentId = parseInt(req.params.id);
      const text = (req.body ?? {}).text;
      if (typeof text !== "string" || !text.trim()) return res.status(400).json({ message: "Comment text required" });
      const result = await storage.updateCommentWithCurrentAccess(
        commentId,
        userId,
        text.trim(),
        (comment) => broadcastToSession(comment.sessionId, { type: "comment", action: "updated", comment }),
      );
      if (result.kind === "comment_not_found") return res.status(404).json({ message: "Comment not found" });
      if (result.kind === "session_not_found") return res.status(404).json({ message: "Session not found" });
      if (result.kind === "locked") return res.status(403).json({ message: "This session is locked" });
      if (result.kind === "forbidden") {
        return res.status(403).json({
          message: result.reason === "view_only" ? "View-only access" : "Not authorized",
        });
      }
      res.json(result.comment);
    } catch (error) {
      res.status(500).json({ message: "Failed to update comment" });
    }
  });

  app.delete("/api/comments/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const commentId = parseInt(req.params.id);
      const result = await storage.deleteCommentWithCurrentAccess(
        commentId,
        userId,
        (sessionId, deletedCommentId) => broadcastToSession(sessionId, {
          type: "comment",
          action: "deleted",
          commentId: deletedCommentId,
        }),
      );
      if (result.kind === "comment_not_found") return res.status(404).json({ message: "Comment not found" });
      if (result.kind === "session_not_found") return res.status(404).json({ message: "Session not found" });
      if (result.kind === "locked") return res.status(403).json({ message: "This session is locked" });
      if (result.kind === "forbidden") return res.status(403).json({ message: "Not authorized" });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete comment" });
    }
  });

  app.get("/api/sessions/:id/online", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const users = getOnlineUsers(sessionId);
      res.json(users);
    } catch {
      res.json([]);
    }
  });
}

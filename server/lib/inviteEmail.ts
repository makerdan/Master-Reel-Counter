import { ReplitConnectors } from "@replit/connectors-sdk";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request, RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { InsertInviteLink, InviteLink } from "@shared/schema";

const inviteEmailSchema = z.object({
  email: z.string().trim().max(254).email().refine(
    (value) => !/[\u0000-\u001f\u007f]/u.test(value),
    "Enter a valid email address.",
  ),
}).strict();

const DELIVERY_UNAVAILABLE =
  "Gmail delivery is unavailable right now. Check the connected Gmail account and try again.";

export class InviteEmailDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InviteEmailDeliveryError";
  }
}

export type InviteEmail = {
  to: string;
  sessionName: string;
  inviteUrl: string;
};

function sanitizeHeaderText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 200);
}

function encodeHeaderText(value: string): string {
  const chunks: string[] = [];
  let chunk = "";
  for (const character of value) {
    if (Buffer.byteLength(chunk + character, "utf8") > 42) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return chunks
    .map((part) => `=?UTF-8?B?${Buffer.from(part, "utf8").toString("base64")}?=`)
    .join("\r\n ");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]!);
}

function wrapBase64(value: string): string {
  return value.match(/.{1,76}/gu)?.join("\r\n") ?? "";
}

export function buildInviteEmailMime(email: InviteEmail): string {
  const recipient = inviteEmailSchema.shape.email.safeParse(email.to);
  if (!recipient.success) {
    throw new InviteEmailDeliveryError("Enter a valid email address.");
  }
  const sessionName = sanitizeHeaderText(email.sessionName) || "your session";
  const subject = encodeHeaderText(`You’re invited to collaborate - ${sessionName}`);
  const textBody =
    `You’ve been invited to collaborate on the counting session “${sessionName}”.\n\n` +
    `Join the session using this link: ${email.inviteUrl}\n\n` +
    "This invitation link expires in 7 days.";
  const htmlBody =
    `<p>You’ve been invited to collaborate on the counting session ` +
    `<strong>${escapeHtml(sessionName)}</strong>.</p>` +
    `<p><a href="${escapeHtml(email.inviteUrl)}">Join the session</a></p>` +
    "<p>This invitation link expires in 7 days.</p>";
  const boundary = `invite-${randomUUID()}`;

  return [
    `To: ${recipient.data}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(textBody, "utf8").toString("base64")),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(htmlBody, "utf8").toString("base64")),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export async function sendInviteEmail(email: InviteEmail): Promise<void> {
  try {
    const connectors = new ReplitConnectors();
    const response = await connectors.proxy(
      "google-mail",
      "/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { raw: Buffer.from(buildInviteEmailMime(email), "utf8").toString("base64url") },
        signal: AbortSignal.timeout(15_000),
      },
    );

    if (response.ok) return;
    if (response.status === 429) {
      throw new InviteEmailDeliveryError(
        "Gmail is temporarily limiting email sends. Please try again in a few minutes.",
      );
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new InviteEmailDeliveryError(
        "Gmail is not connected or cannot send mail. Reconnect the Gmail integration and try again.",
      );
    }
    if (response.status >= 500) {
      throw new InviteEmailDeliveryError(
        "Gmail is temporarily unavailable. Please try again later.",
      );
    }
    throw new InviteEmailDeliveryError(
      "Gmail rejected the invitation email. Check the address and try again.",
    );
  } catch (error) {
    if (error instanceof InviteEmailDeliveryError) throw error;
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new InviteEmailDeliveryError(
        "Gmail did not confirm delivery. The invite link will be revoked; check with the recipient before retrying.",
      );
    }
    throw new InviteEmailDeliveryError(DELIVERY_UNAVAILABLE);
  }
}

type SessionAccess = {
  session: { id: number; name: string };
  role: string;
} | null;

type InviteEmailHandlerDependencies = {
  verifySessionAccess: (sessionId: number, userId: string) => Promise<SessionAccess>;
  createInviteLink: (data: InsertInviteLink) => Promise<InviteLink>;
  createCollisionSafeInvite: <T>(create: (token: string) => Promise<T>) => Promise<T>;
  revokeInviteLink: (id: number) => Promise<void>;
  logInviteActivity: (sessionId: number, userId: string, username: string | undefined, linkId: number) => Promise<void>;
  sendEmail: (email: InviteEmail) => Promise<void>;
  getCanonicalOrigin: (req: Request) => string;
};

export function createInviteEmailHandler(
  dependencies: InviteEmailHandlerDependencies,
): RequestHandler {
  return async (req, res) => {
    const sessionId = Number(req.params.id);
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
      return res.status(400).json({ message: "Invalid session." });
    }

    const user = (req as Request & {
      user?: { claims?: { sub?: string; username?: string } };
    }).user;
    const userId = user?.claims?.sub;
    if (!userId) return res.status(401).json({ message: "Sign in to send an invitation." });

    let access: SessionAccess;
    try {
      access = await dependencies.verifySessionAccess(sessionId, userId);
    } catch {
      return res.status(500).json({ message: "Could not verify session access." });
    }
    if (!access) return res.status(404).json({ message: "Session not found." });
    if (access.role !== "owner") {
      return res.status(403).json({ message: "Only the session owner can send email invitations." });
    }

    const parsed = inviteEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }

    let inviteLink: InviteLink;
    try {
      inviteLink = await dependencies.createCollisionSafeInvite((token) => dependencies.createInviteLink({
        sessionId: access.session.id,
        token,
        createdBy: userId,
        isActive: true,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      }));
    } catch {
      return res.status(500).json({ message: "Could not create the invitation. Please try again." });
    }

    try {
      const origin = new URL(dependencies.getCanonicalOrigin(req));
      if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password) {
        throw new Error("Invalid application origin");
      }
      const inviteUrl = new URL(`/j/${encodeURIComponent(inviteLink.token)}`, origin).toString();
      await dependencies.sendEmail({
        to: parsed.data.email,
        sessionName: access.session.name,
        inviteUrl,
      });
    } catch (error) {
      let linkRevoked = false;
      try {
        await dependencies.revokeInviteLink(inviteLink.id);
        linkRevoked = true;
      } catch {
        console.error("Could not revoke invite link after email delivery failed", inviteLink.id);
      }
      if (!linkRevoked) {
        return res.status(502).json({
          message: "Email delivery failed and the invite link could not be revoked. Revoke it from the Invite Links tab.",
        });
      }
      const message = error instanceof InviteEmailDeliveryError
        ? error.message
        : "Could not send the invitation email. The invite link was revoked; please try again.";
      return res.status(502).json({ message });
    }

    try {
      await dependencies.logInviteActivity(
        access.session.id,
        userId,
        user.claims?.username,
        inviteLink.id,
      );
    } catch (error) {
      console.error("Could not log sent invite activity", inviteLink.id);
    }

    return res.status(201).json(inviteLink);
  };
}

export function createInviteEmailRateLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req: any) => req.user?.claims?.sub ?? ipKeyGenerator(req.ip ?? ""),
    message: { message: "Too many invitation emails. Please wait before sending another." },
  });
}

export const inviteEmailRateLimiter = createInviteEmailRateLimiter();

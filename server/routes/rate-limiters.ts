import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { createResourceProtection } from "../lib/boundedResourceWork";
import { resolveUserId } from "./context";
import type { AuthenticatedRequest } from "./request-types";

// Per-IP limit for expensive PDF export work. Direct photo uploads are
// intentionally not limited here; their memory is bounded by image admission.
export const resourceRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests, please try again later." },
  skip: (req) =>
    process.env.NODE_ENV !== "production"
    && req.get("x-replit-e2e") === "1",
});

export const excelProtection = createResourceProtection(resolveUserId, 5, 2);
export const backfillProtection = createResourceProtection(resolveUserId, 2, 2);
export const samplePixelProtection = createResourceProtection(resolveUserId, 10, 2);
export const detectReceivedProtection = createResourceProtection(resolveUserId, 5, 1);

export const cropAiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => (req as AuthenticatedRequest).user?.claims?.sub ?? ipKeyGenerator(req),
  message: { message: "Too many scan requests. Please wait a moment before trying again." },
});

export const helpChatRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => (req as AuthenticatedRequest).user?.claims?.sub ?? ipKeyGenerator(req),
  message: { message: "Too many chat requests. Please wait a few minutes before sending more messages." },
});

export const pageviewRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
  message: { ok: false, message: "Too many pageview requests, please try again later." },
});

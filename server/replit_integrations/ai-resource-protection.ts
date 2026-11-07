import type { Express, Request } from "express";
import rateLimit from "express-rate-limit";
import { createResourceProtection } from "../lib/boundedResourceWork";

export const AI_RESOURCE_LIMITS = {
  audioPerMinute: 5,
  imagesPerMinute: 3,
  requestsPerDay: 100,
  concurrent: 2,
} as const;

const accountKey = (req: Request): string =>
  (req as Request & { user: { claims: { sub: string } } }).user.claims.sub;

function createProtection() {
  const endpointLimiter = (limit: number) => rateLimit({
    windowMs: 60_000,
    limit,
    keyGenerator: accountKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many AI requests. Please wait before trying again." },
  });
  return {
    audio: endpointLimiter(AI_RESOURCE_LIMITS.audioPerMinute),
    image: endpointLimiter(AI_RESOURCE_LIMITS.imagesPerMinute),
    // Attempts (including failures) count, and no identity/role/header bypass exists.
    work: createResourceProtection(
      accountKey, AI_RESOURCE_LIMITS.requestsPerDay, AI_RESOURCE_LIMITS.concurrent,
      24 * 60 * 60 * 1000,
    ),
  };
}

// Both route registrations share one allowance and active-work pool per app.
// Like the existing rate limiters this is process-local, resets on restart,
// and is not a durable or cross-replica billing quota.
const protections = new WeakMap<Express, ReturnType<typeof createProtection>>();
export function getAiResourceProtection(app: Express) {
  let protection = protections.get(app);
  if (!protection) {
    protection = createProtection();
    protections.set(app, protection);
  }
  return protection;
}

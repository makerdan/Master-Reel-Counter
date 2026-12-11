import type { Express } from "express";
import { ownerOnly } from "../replit_integrations/auth/routes";
import {
  guestBoundary,
  registerGuestRoutes,
} from "../guest-sessions";
import { accountCapabilityMiddleware, isApproved, isAuthenticated } from "./context";

/**
 * Register the shared API boundary in the same order used by every route.
 * The callback stays between cache controls and guest registration so realtime
 * authorization-change wiring retains its existing initialization point.
 */
export function registerGlobalApiMiddleware(
  app: Express,
  registerAuthorizationChangeHandler: () => void,
): void {
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    next();
  });

  registerAuthorizationChangeHandler();
  registerGuestRoutes(app);
  app.use(["/api", "/uploads", "/objects"], guestBoundary);

  app.use("/api", (req, res, next) => {
    const skipPaths = [
      "/api/auth/user",
      "/api/track/pageview",
      "/api/healthz",
    ];
    const matchesSkip = skipPaths.some((path) =>
      req.originalUrl === path
      || req.originalUrl.startsWith(`${path}/`)
      || req.originalUrl.startsWith(`${path}?`));
    if (matchesSkip) return next();
    isAuthenticated(req, res, (authError?: unknown) => {
      if (authError) return next(authError);
      isApproved(req, res, next);
    });
  });

  // Account capabilities remain a second server-authoritative boundary.
  app.use("/api", accountCapabilityMiddleware);

  // All admin operations share one deny-by-default owner boundary.
  app.use("/api/admin", ownerOnly);
}

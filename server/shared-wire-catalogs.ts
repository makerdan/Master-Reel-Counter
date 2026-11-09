import type { Express, RequestHandler } from "express";
import { insertSharedWireCatalogBodySchema } from "@shared/schema";
import { normalizeWireCode, wireCatalogIdentity } from "@shared/wire-catalog-identity";
import { CATALOG } from "../client/src/lib/wireReference";
import type { IStorage } from "./storage";
import { authStorage } from "./replit_integrations/auth/storage";
import { isApproved } from "./replit_integrations/auth/routes";

const builtInIdentities = new Set(CATALOG.map(wireCatalogIdentity));

export function registerSharedWireCatalogRoutes(
  app: Express,
  storage: Pick<IStorage, "getSharedWireCatalogs" | "createSharedWireCatalog">,
  authenticated: RequestHandler,
) {
  app.get("/api/shared-wire-catalogs", authenticated, isApproved, async (_req, res) => {
    try {
      // Creator identity is audit data, not part of the shared lookup response.
      const rows = await storage.getSharedWireCatalogs();
      res.json(rows.map(({ createdBy: _createdBy, ...row }) => row));
    } catch {
      res.status(500).json({ message: "Shared Wire Catalogs could not be loaded. Please retry." });
    }
  });

  app.post("/api/shared-wire-catalogs", authenticated, isApproved, async (req: any, res) => {
    try {
      // Re-read the persisted role. Client fields and stale identity claims confer no authority.
      const actor = await authStorage.getUser(req.user.claims.sub);
      if (actor?.role !== "Admin" || !actor.approved || actor.rejected) {
        return res.status(403).json({ message: "Only Admins can add Shared Wire Catalogs." });
      }
      const parsed = insertSharedWireCatalogBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Check catalog number, vendor, and positive whole-foot reel length. Fields must fit their stated limits.",
          details: parsed.error.flatten(),
        });
      }
      const data = {
        ...parsed.data,
        vendor: normalizeWireCode(parsed.data.vendor),
        catalog: normalizeWireCode(parsed.data.catalog),
      };
      if (!data.vendor || !data.catalog || data.vendor.length > 32 || data.catalog.length > 128) {
        return res.status(400).json({ message: "Vendor and catalog number must contain letters or numbers and fit within 32 and 128 characters respectively." });
      }
      if (builtInIdentities.has(wireCatalogIdentity(data))) {
        return res.status(409).json({ message: "This vendor/catalog number already exists in the built-in Wire Catalogs. Use that entry or add a different catalog number." });
      }
      const row = await storage.createSharedWireCatalog({ ...data, createdBy: actor.id });
      const { createdBy: _createdBy, ...publicRow } = row;
      res.status(201).json(publicRow);
    } catch (error: any) {
      if (error?.code === "23505" || error?.cause?.code === "23505") {
        return res.status(409).json({ message: "This vendor/catalog number is already shared. Refresh Shared Wire Catalogs to use it, or enter a different catalog number." });
      }
      res.status(500).json({ message: "Shared catalog was not saved. Your inputs are unchanged; please retry." });
    }
  });
}

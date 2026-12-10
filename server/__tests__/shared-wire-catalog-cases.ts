import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import express from "express";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db, pool } from "../db";
import { DatabaseStorage, storage } from "../storage";
import { registerRoutes } from "../routes";
import { users, ALL_USER_CAPABILITIES } from "../../shared/models/auth";
import { sharedWireCatalogs } from "../../shared/schema";
import { CATALOG, lookupCatalog, countCatalogMatchesForReview, userWireCatalogToParsedEntry, effectiveCatalog } from "../../client/src/lib/wireReference";
import { matchLabelText } from "../../client/src/lib/labelMatcher";

export function registerSharedWireCatalogTests(isolate: () => Promise<() => Promise<void>>) {
  test("Shared Wire Catalogs — actual HTTP authorization, PostgreSQL migration, normalized concurrency and account isolation", { timeout: 60000 }, async (t) => {
    const dispose = await isolate();
    const app = express();
    app.use(express.json());
    const server = http.createServer(app);
    t.after(async () => {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await dispose();
    });

    // Reapply the reviewed additive migration against a pre-shared schema with
    // a real personal row. No development or production schema is altered.
    await pool.query("DROP TABLE shared_wire_catalogs");
    const personal = await storage.createUserWireCatalog({
      userId: "catalog-ordinary", vendor: "NEW", catalog: "SHARED900", reelLength: 333,
    });
    const priorPersonal = await storage.getUserWireCatalogs("catalog-ordinary");
    await pool.query(readFileSync("migrations/0032_add_shared_wire_catalogs.sql", "utf8"));
    assert.deepEqual(await storage.getUserWireCatalogs("catalog-ordinary"), priorPersonal);
    assert.deepEqual(await storage.getSharedWireCatalogs(), []);

    for (const [id, role, approved, rejected] of [
      ["catalog-admin", "Admin", true, false],
      ["catalog-ordinary", "User", true, false],
      ["catalog-other", "User", true, false],
      ["catalog-pending", "Admin", false, false],
      ["catalog-rejected", "Admin", true, true],
    ] as const) {
      await db.insert(users).values({ id, clerkUserId: id, role, approved, rejected, capabilities: ALL_USER_CAPABILITIES });
    }
    // Only the already-verified Clerk adapter result is a fixture; the production
    // local identity lookup, approval, persisted role, routes and SQL execute.
    app.use((req: any, _res, next) => {
      const id = req.headers["x-test-identity"] as string | undefined;
      req.auth = Object.assign(() => ({
        userId: id ?? null,
        sessionClaims: id ? { sub: id, role: "Admin" } : null,
        tokenType: "session_token",
      }), { [Symbol.for("@clerk/express.auth")]: true });
      next();
    });
    await registerRoutes(server, app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const call = (actor: string | null, method = "GET", body?: unknown, path = "/api/shared-wire-catalogs") =>
      fetch(base + path, {
        method,
        headers: { ...(actor ? { "x-test-identity": actor } : {}), "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const valid = { vendor: "new", catalog: "shared-900", reelLength: 900, wireType: "THHN", conductors: "3" };
    for (const actor of [null, "catalog-pending", "catalog-rejected"]) {
      const expected = actor === null ? 401 : 403;
      assert.equal((await call(actor)).status, expected);
      assert.equal((await call(actor, "POST", valid)).status, expected);
    }
    assert.equal((await call("catalog-ordinary", "POST", valid)).status, 403, "spoofed Admin claims do not grant the persisted role");
    for (const bad of [
      { ...valid, reelLength: 0 }, { ...valid, reelLength: -1 }, { ...valid, reelLength: 1.2 },
      { ...valid, reelLength: "900" }, { ...valid, reelLength: null }, { ...valid, reelLength: 2147483648 },
      { ...valid, catalog: "---" }, { ...valid, vendor: " " }, { ...valid, vendor: "X".repeat(33) },
      { ...valid, catalog: "A".repeat(129) }, { ...valid, description: "X".repeat(1001) },
      { ...valid, vendor: "ß".repeat(32) }, { ...valid, catalog: "ß".repeat(128) },
      { ...valid, createdBy: "catalog-other" }, { ...valid, userId: "catalog-admin" },
    ]) {
      assert.equal((await call("catalog-admin", "POST", bad)).status, 400);
    }
    assert.deepEqual(await storage.getSharedWireCatalogs(), [], "invalid requests never persist");
    const builtin = CATALOG[0];
    const collision = await call("catalog-admin", "POST", {
      vendor: builtin.vendor.toLowerCase(), catalog: builtin.catalog.toLowerCase(), reelLength: 10,
    });
    assert.equal(collision.status, 409);
    assert.match((await collision.json()).message, /built-in/);

    const concurrent = await Promise.all([
      call("catalog-admin", "POST", valid),
      call("catalog-admin", "POST", { ...valid, vendor: " N-E-W ", catalog: "SHARED 900" }),
    ]);
    assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409]);
    const conflict = concurrent.find(r => r.status === 409)!;
    assert.match((await conflict.json()).message, /already shared/);
    const fresh = await new DatabaseStorage().getSharedWireCatalogs();
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].catalog, "SHARED900");
    assert.equal(fresh[0].createdBy, "catalog-admin");
    for (const actor of ["catalog-admin", "catalog-ordinary", "catalog-other"]) {
      const read = await call(actor);
      assert.equal(read.status, 200);
      const rows = await read.json();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, fresh[0].id);
      assert.equal(rows[0].reelLength, 900);
      assert.equal("createdBy" in rows[0], false);
    }
    assert.equal((await call("catalog-admin", "POST", valid)).status, 409, "retry after persisted success cannot duplicate");
    assert.deepEqual(await storage.getUserWireCatalogs("catalog-ordinary"), [personal]);
    const otherPersonal = await call("catalog-other", "GET", undefined, "/api/wire-catalogs");
    assert.deepEqual(await otherPersonal.json(), [], "shared visibility must not leak the creator's or another user's personal entries");
    assert.equal(lookupCatalog("SHARED900", [
      ...priorPersonal.map(userWireCatalogToParsedEntry), ...fresh.map(userWireCatalogToParsedEntry),
    ])[0].footage, 333);
    assert.equal(lookupCatalog("SHARED900", fresh.map(userWireCatalogToParsedEntry))[0].footage, 900);

    await assert.rejects(db.insert(sharedWireCatalogs).values({ vendor: "bad-code", catalog: "DIRECT", reelLength: 1, createdBy: "catalog-admin" }));
    await assert.rejects(db.insert(sharedWireCatalogs).values({ vendor: "NEW", catalog: "DIRECT", reelLength: 0, createdBy: "catalog-admin" }));
    await db.update(users).set({ role: "User" }).where(eq(users.id, "catalog-admin"));
    assert.equal((await call("catalog-admin", "POST", { ...valid, catalog: "DEMOTED" })).status, 403);
    assert.equal((await storage.getSharedWireCatalogs()).length, 1);
  });

  test("effective lookup and AI label matching preserve personal/shared/built-in priority and explicit metadata", () => {
    const shared = userWireCatalogToParsedEntry({
      vendor: "new", catalog: "SHARED-900", reelLength: 900, wireType: "THHN", color: "GN", conductors: "3",
    });
    const personal = { ...shared, footage: 333, description: "personal override" };
    assert.equal(lookupCatalog("SHARED900", [personal, shared])[0], personal);
    assert.equal(lookupCatalog("SHARED900", [personal, shared]).length, 1);
    assert.equal(matchLabelText("SHARED-900", [personal, shared]).match, personal);
    assert.equal(matchLabelText("SHARED-900", [shared]).match, shared);
    assert.equal(matchLabelText("SHARED-900", [shared]).match?.conductors, "3");
    assert.equal(matchLabelText("SHARED-900", [shared]).match?.footage, 900);
    const builtin = CATALOG[0];
    const override = { ...userWireCatalogToParsedEntry({ ...builtin, reelLength: 777 }), description: "personal built-in override" };
    assert.equal(lookupCatalog(builtin.catalog, [override])[0].footage, 777);
    assert.equal(matchLabelText(builtin.catalog, [override]).match?.footage, 777);
    assert.equal(effectiveCatalog([{ ...shared, vendor: "n-e-w", catalog: "shared 900" }, shared]).filter(e => e.footage === 900).length, 1);
    assert.ok(lookupCatalog(builtin.catalog).length, "empty/failed supplemental query leaves built-ins usable");
    assert.equal(lookupCatalog("SHARED900", [personal])[0].footage, 333, "failed shared query leaves personal lookup usable");

    assert.deepEqual(
      lookupCatalog("THHN20YL500").map(e => e.catalog),
      ["THHN20YL500", "THHN20YL5000"],
      "exact match must not suppress longer prefix matches",
    );
    assert.deepEqual(
      lookupCatalog("THHN20YL500", [], "footage-ascending").map(e => e.catalog),
      ["THHN20YL500", "THHN20YL5000"],
      "footage-ascending keeps exact match first followed by longer prefix matches",
    );

    const exactPlusManyPrefixes = [
      { catalog: "CAP500", vendor: "COP", description: "Exact long reel", footage: 5000 },
      ...Array.from({ length: 18 }, (_, i) => ({
        catalog: `CAP500${String(i).padStart(2, "0")}`,
        vendor: "COP",
        description: "Shorter longer-prefix reel",
        footage: 100 + i * 50,
      })),
    ];
    const cappedDefault = lookupCatalog("CAP500", exactPlusManyPrefixes);
    assert.equal(cappedDefault.length, 15);
    assert.equal(cappedDefault[0].catalog, "CAP500");
    const cappedSorted = lookupCatalog("CAP500", exactPlusManyPrefixes, "footage-ascending");
    assert.equal(cappedSorted.length, 15);
    assert.equal(cappedSorted[0].catalog, "CAP500", "exact match must not be evicted by shorter-footage prefix matches");
    assert.equal(cappedSorted[1].catalog, "CAP50000");

    assert.equal(countCatalogMatchesForReview("THHN20YL500"), 1, "exact catalog match with longer prefix stays unambiguous for review");
    assert.equal(countCatalogMatchesForReview("25001XHHWALOR"), 1, "exact alias match stays unambiguous for review");
    assert.equal(countCatalogMatchesForReview("THHN20YL"), 4, "ambiguous prefix without exact match still counts all matches");
    assert.equal(
      countCatalogMatchesForReview("DUP500", [
        { catalog: "DUP500", vendor: "COP", description: "Copper", footage: 500 },
        { catalog: "DUP500", vendor: "ALU", description: "Aluminum", footage: 500 },
        { catalog: "DUP5000", vendor: "COP", description: "Longer", footage: 5000 },
      ]),
      2,
      "multiple exact vendor matches still require review",
    );
  });
}

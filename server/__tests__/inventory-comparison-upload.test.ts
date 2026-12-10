import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import pg from "pg";
import { after, afterEach, describe, it } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../db";
import { storage } from "../storage";
import { countingSessions, storageCleanupRetries } from "../../shared/schema";
import { executeStorageCleanupRetries } from "../routes";
import {
  deleteSessionAndCleanInventory,
  registerSessionInventoryFileRoutes,
  removeQueuedInventoryFile,
  SESSION_INVENTORY_MAX_BYTES,
  type SessionInventoryFileInfo,
} from "../lib/sessionInventoryFiles";
import {
  setPoolSearchPath,
  withIsolatedTestSchema,
} from "./helpers/isolated-test-schema";

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function createFixture() {
  const app = express();
  const metadata = new Map<number, SessionInventoryFileInfo>();
  const objects = new Map<string, Buffer>();
  const retries = new Set<string>();
  let failWrite = false;
  let failReplace = false;
  let failDelete = false;
  let failDisplayName = false;
  let objectSequence = 0;

  const routeStore = {
    async get(sessionId: number) { return metadata.get(sessionId); },
    async replace(sessionId: number, file: Pick<SessionInventoryFileInfo, "objectPath" | "originalFilename" | "fileSize" | "updatedByUserId">) {
      if (failReplace) throw new Error("metadata unavailable");
      const old = metadata.get(sessionId);
      const now = new Date();
      const saved: SessionInventoryFileInfo = {
        sessionId, ...file, createdAt: old?.createdAt ?? now, updatedAt: now,
      };
      metadata.set(sessionId, saved);
      if (old) retries.add(old.objectPath);
      return { file: saved, previousObjectPath: old?.objectPath ?? null };
    },
    async clear(sessionId: number) {
      const old = metadata.get(sessionId);
      if (!old) return undefined;
      metadata.delete(sessionId);
      retries.add(old.objectPath);
      return old;
    },
    async deleteSession(sessionId: number) {
      const old = metadata.get(sessionId);
      if (old) retries.add(old.objectPath);
      metadata.delete(sessionId);
      return old?.objectPath ?? null;
    },
    async recordCleanup(objectPath: string) { retries.add(objectPath); },
    async completeCleanup(objectPath: string) { retries.delete(objectPath); },
  };
  const routeObjects = {
    async write(objectPath: string, bytes: Buffer) {
      if (failWrite) throw new Error("object storage unavailable");
      objects.set(objectPath, Buffer.from(bytes));
    },
    async read(objectPath: string) { return objects.get(objectPath) ?? null; },
    async delete(objectPath: string) {
      if (failDelete) throw new Error("object deletion unavailable");
      objects.delete(objectPath);
    },
  };

  app.use((req, _res, next) => {
    (req as any).user = { claims: { sub: req.header("x-user") || "owner" } };
    next();
  });
  registerSessionInventoryFileRoutes(app, {
    authenticate: (_req, _res, next) => next(),
    getUserId: req => req.header("x-user") || "owner",
    getUserDisplayName: async userId => {
      if (failDisplayName) throw new Error("profile lookup unavailable");
      return userId === "owner" ? "Session Owner" : userId === "editor" ? "Session Editor" : null;
    },
    authorize: async (sessionId, userId) => {
      if (![1, 2].includes(sessionId) || userId === "foreign") return null;
      if (userId === "viewer") return { role: "viewer", session: { isLocked: false } };
      if (userId === "locked-editor") return { role: "editor", session: { isLocked: true } };
      return { role: userId === "editor" ? "editor" : "owner", session: { isLocked: false } };
    },
    store: routeStore,
    objects: routeObjects,
    makeObjectPath: () => `/inventory-comparison/test-object-${++objectSequence}`,
    logError: () => {},
  });

  const server: Server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    metadata, objects, retries, routeStore, routeObjects, server,
    setFailWrite(value: boolean) { failWrite = value; },
    setFailReplace(value: boolean) { failReplace = value; },
    setFailDelete(value: boolean) { failDelete = value; },
    setFailDisplayName(value: boolean) { failDisplayName = value; },
  };
}

async function closeFixture(fixture: Fixture) {
  if (fixture.server.listening) {
    await new Promise<void>((resolve, reject) => fixture.server.close(error => error ? reject(error) : resolve()));
  }
}

function uploadForSession(
  baseUrl: string,
  sessionId: number,
  filename: string,
  bytes: Buffer,
  user = "owner",
) {
  return fetch(`${baseUrl}/api/sessions/${sessionId}/inventory-file`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Inventory-Filename": encodeURIComponent(filename),
      "X-User": user,
      "X-Inventory-Updated-By": "forged-client-user",
    },
    body: bytes,
  });
}

function upload(baseUrl: string, filename: string, bytes: Buffer, user = "owner") {
  return uploadForSession(baseUrl, 1, filename, bytes, user);
}

describe("session inventory file routes", () => {
  const fixtures: Fixture[] = [];
  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map(closeFixture));
  });

  it("authorizes every read and write, and never returns a public object path", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const deniedRead = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`, {
      headers: { "X-User": "foreign" },
    });
    assert.equal(deniedRead.status, 404);
    const deniedUpload = await upload(fixture.baseUrl, "stock.csv", Buffer.from("Catalog\nA\n"), "foreign");
    assert.equal(deniedUpload.status, 404);
    const deniedClear = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`, {
      method: "DELETE",
      headers: { "X-User": "foreign" },
    });
    assert.equal(deniedClear.status, 404);
    assert.equal(fixture.objects.size, 0);
    assert.equal(fixture.retries.size, 0);

    const lockedEditor = await upload(fixture.baseUrl, "stock.csv", Buffer.from("Catalog\nA\n"), "locked-editor");
    assert.equal(lockedEditor.status, 403);
    const viewerWrite = await upload(fixture.baseUrl, "stock.csv", Buffer.from("Catalog\nA\n"), "viewer");
    assert.equal(viewerWrite.status, 403);

    const saved = await upload(fixture.baseUrl, "stock.csv", Buffer.from("Catalog,Vendor\nA,V\n"));
    assert.equal(saved.status, 200);
    const viewerClear = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`, {
      method: "DELETE",
      headers: { "X-User": "viewer" },
    });
    assert.equal(viewerClear.status, 403);
    assert.equal(fixture.metadata.get(1)?.updatedByUserId, "owner", "the authenticated user is stored, not the client-supplied updater header");
    const metadataResponse = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`);
    const metadata = await metadataResponse.json() as Record<string, unknown>;
    assert.equal(metadata.originalFilename, "stock.csv");
    assert.equal(metadata.updatedByUserId, "owner");
    assert.equal(metadata.updatedBy, "Session Owner");
    assert.ok(typeof metadata.updatedAt === "string");
    assert.equal("objectPath" in metadata, false);
    assert.equal(JSON.stringify(metadata).includes("/inventory-comparison/"), false);
    const foreignMetadataResponse = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`, {
      headers: { "X-User": "foreign" },
    });
    assert.equal(foreignMetadataResponse.status, 404);
    assert.equal((await foreignMetadataResponse.text()).includes("Session Owner"), false);

    const editorRead = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file/download`, {
      headers: { "X-User": "editor" },
    });
    assert.equal(editorRead.status, 200);
    assert.equal(editorRead.headers.get("content-type"), "application/octet-stream");
    assert.match(editorRead.headers.get("content-disposition") ?? "", /attachment/);
    assert.equal(await editorRead.text(), "Catalog,Vendor\nA,V\n");
    assert.equal(editorRead.headers.get("cache-control"), "private, no-store, no-cache, must-revalidate");
    const viewerRead = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file/download`, {
      headers: { "X-User": "viewer" },
    });
    assert.equal(viewerRead.status, 200);
    assert.equal(await viewerRead.text(), "Catalog,Vendor\nA,V\n");
  });

  it("rejects unsupported and oversized requests before saving an object", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const unsupported = await upload(fixture.baseUrl, "stock.xls", Buffer.from("not supported"));
    assert.equal(unsupported.status, 415);
    const oversized = await upload(
      fixture.baseUrl,
      "stock.csv",
      Buffer.alloc(SESSION_INVENTORY_MAX_BYTES + 1),
    );
    assert.equal(oversized.status, 413);
    assert.equal(fixture.metadata.size, 0);
    assert.equal(fixture.objects.size, 0);
  });

  it("keeps authorized workbook metadata readable when the updater profile is unavailable", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    fixture.setFailDisplayName(true);

    const saved = await upload(fixture.baseUrl, "stock.csv", Buffer.from("Catalog\nA\n"));
    assert.equal(saved.status, 200);
    const uploadMetadata = await saved.json() as Record<string, unknown>;
    assert.equal(uploadMetadata.updatedByUserId, "owner");
    assert.equal(uploadMetadata.updatedBy, "owner", "the stable authenticated ID remains available as the fallback label");

    const response = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`);
    assert.equal(response.status, 200);
    const metadata = await response.json() as Record<string, unknown>;
    assert.equal(metadata.updatedBy, "owner");
  });

  it("keeps each session's workbook separate", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const firstBytes = Buffer.from("Catalog\nSESSION-ONE\n");
    const secondBytes = Buffer.from("Catalog\nSESSION-TWO\n");
    assert.equal((await uploadForSession(fixture.baseUrl, 1, "one.csv", firstBytes)).status, 200);
    assert.equal((await fetch(`${fixture.baseUrl}/api/sessions/2/inventory-file`)).status, 404);
    assert.equal((await uploadForSession(fixture.baseUrl, 2, "two.csv", secondBytes)).status, 200);

    const first = fixture.metadata.get(1)!;
    const second = fixture.metadata.get(2)!;
    assert.notEqual(first.objectPath, second.objectPath);
    assert.deepEqual(fixture.objects.get(first.objectPath), firstBytes);
    assert.deepEqual(fixture.objects.get(second.objectPath), secondBytes);
  });

  it("serializes concurrent replacements and never retries deletion of the current workbook", async () => {
    await withIsolatedTestSchema("inventory_upload", async () => {
      const session = await storage.createSession({
        userId: `inventory-test-${randomUUID()}`,
        name: "Inventory replacement race",
      });
      const objectPaths = [0, 1, 2].map(() => `/inventory-comparison/${randomUUID()}`);
      const deleted: string[] = [];
      const cleanup = {
        isObjectKeyReferenced: (key: string) => storage.isStorageKeyReferenced(key),
        deleteStorageFile: async (key: string) => { deleted.push(key); },
        deferRetry: (key: string) => storage.deferStorageCleanupRetry(key),
        completeRetry: (key: string) => storage.completeStorageCleanupRetry(key),
      };
      try {
        await storage.replaceSessionInventoryFile(session.id, {
          objectPath: objectPaths[0],
          originalFilename: "first.csv",
          fileSize: 1,
          updatedByUserId: "first-member",
        });
        await Promise.all(objectPaths.slice(1).map((objectPath, index) =>
          storage.replaceSessionInventoryFile(session.id, {
            objectPath,
            originalFilename: `replacement-${index}.csv`,
            fileSize: index + 2,
            updatedByUserId: `member-${index}`,
          }),
        ));

        const current = await storage.getSessionInventoryFile(session.id);
        assert.ok(current);
        assert.ok(objectPaths.includes(current.objectPath));
        assert.ok(current.updatedByUserId?.startsWith("member-"), "replacement metadata stores its authenticated updater");
        assert.equal(await storage.isStorageKeyReferenced(current.objectPath), true);
        const stalePaths = objectPaths.filter(key => key !== current.objectPath);
        for (const stalePath of stalePaths) {
          assert.equal(await storage.isStorageKeyReferenced(stalePath), false);
        }

        await storage.recordStorageCleanupRetry(current.objectPath);
        const activeRetry = await executeStorageCleanupRetries(
          [{ objectPath: current.objectPath }],
          cleanup,
        );
        assert.deepEqual(activeRetry, { removed: 0, deferred: 1 });
        assert.deepEqual(deleted, []);

        assert.equal(await storage.deleteSession(session.id), current.objectPath);
        assert.equal(await storage.isStorageKeyReferenced(current.objectPath), false);
        const finalRetry = await executeStorageCleanupRetries(
          objectPaths.map(objectPath => ({ objectPath })),
          cleanup,
        );
        assert.deepEqual(finalRetry, { removed: 3, deferred: 0 });
        assert.deepEqual(deleted.sort(), [...objectPaths].sort());
      } finally {
        await db.delete(storageCleanupRetries).where(inArray(storageCleanupRetries.objectPath, objectPaths));
        await db.delete(countingSessions).where(eq(countingSessions.id, session.id));
      }
    });
  });

  it("isolates storage checks from a lagged schema missing session_inventory_files and drops temporary schemas on completion or failure", async () => {
    const laggedSchema = `lagged_public_${process.pid}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const adminPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const originalSearchPath = (await pool.query("SHOW search_path")).rows[0].search_path as string;
    const poolOptions = (pool as unknown as { options: { options?: string } }).options;
    const originalPoolOptions = poolOptions.options;
    try {
      await adminPool.query(`CREATE SCHEMA "${laggedSchema}"`);
      poolOptions.options = [originalPoolOptions, `-c search_path=${laggedSchema}`].filter(Boolean).join(" ");
      await setPoolSearchPath(pool, laggedSchema);

      await assert.rejects(
        () => storage.getSessionInventoryFile(1),
        (error: unknown) => {
          const cause = (error as { cause?: { code?: string; message?: string } }).cause;
          return cause?.code === "42P01" && /session_inventory_files/.test(cause.message ?? "");
        },
        "the lagged schema itself lacks session_inventory_files before isolation",
      );

      let completedSchema = "";
      await withIsolatedTestSchema("inv_regression", async ({ schema }) => {
        completedSchema = schema;
        const activePath = (await pool.query("SHOW search_path")).rows[0].search_path as string;
        assert.equal(activePath, schema, "isolated search_path does not fall back to public or the lagged schema");
        assert.equal(await storage.isStorageKeyReferenced("/inventory-comparison/missing-table-check"), false);
        const session = await storage.createSession({
          userId: `isolated-regression-${randomUUID()}`,
          name: "Isolated schema regression",
        });
        const saved = await storage.replaceSessionInventoryFile(session.id, {
          objectPath: `/inventory-comparison/${randomUUID()}`,
          originalFilename: "isolated.csv",
          fileSize: 12,
          updatedByUserId: "regression-user",
        });
        assert.equal(await storage.isStorageKeyReferenced(saved.file.objectPath), true);
      });

      const afterSuccess = await adminPool.query(
        "SELECT nspname FROM pg_namespace WHERE nspname = $1",
        [completedSchema],
      );
      assert.equal(afterSuccess.rows.length, 0, "temporary schema is dropped on normal completion");
      assert.equal((await pool.query("SHOW search_path")).rows[0].search_path, laggedSchema);

      let failedSchema = "";
      await assert.rejects(
        () =>
          withIsolatedTestSchema("inv_regression_err", async ({ schema }) => {
            failedSchema = schema;
            throw new Error("simulated test failure");
          }),
        /simulated test failure/,
      );
      const afterFailure = await adminPool.query(
        "SELECT nspname FROM pg_namespace WHERE nspname = $1",
        [failedSchema],
      );
      assert.equal(afterFailure.rows.length, 0, "temporary schema is dropped even when the test throws");
      assert.equal((await pool.query("SHOW search_path")).rows[0].search_path, laggedSchema);
    } finally {
      poolOptions.options = originalPoolOptions;
      await setPoolSearchPath(pool, originalSearchPath).catch(() => {});
      await adminPool.query(`DROP SCHEMA IF EXISTS "${laggedSchema}" CASCADE`).catch(() => {});
      await adminPool.end();
    }
  });

  it("preserves the previous workbook on storage or metadata failure and replaces it safely", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const originalBytes = Buffer.from("Catalog,Stock\nA,100\n");
    assert.equal((await upload(fixture.baseUrl, "original.csv", originalBytes)).status, 200);
    const first = fixture.metadata.get(1)!;

    fixture.setFailWrite(true);
    fixture.setFailDelete(true);
    const storageFailure = await upload(fixture.baseUrl, "failed.csv", Buffer.from("Catalog\nB\n"));
    assert.equal(storageFailure.status, 500);
    assert.equal(fixture.metadata.get(1)?.objectPath, first.objectPath);
    assert.deepEqual(fixture.objects.get(first.objectPath), originalBytes);
    assert.ok([...fixture.retries].some(key => key !== first.objectPath), "the interrupted unique object is queued");
    fixture.setFailWrite(false);
    fixture.setFailDelete(false);

    fixture.setFailReplace(true);
    const metadataFailure = await upload(fixture.baseUrl, "failed-commit.csv", Buffer.from("Catalog\nC\n"));
    assert.equal(metadataFailure.status, 500);
    assert.equal(fixture.metadata.get(1)?.objectPath, first.objectPath);
    assert.deepEqual(fixture.objects.get(first.objectPath), originalBytes);
    assert.equal(fixture.objects.size, 1, "a failed metadata commit removes the unreferenced new object");
    fixture.setFailReplace(false);

    const replacementBytes = Buffer.from("Catalog,Stock\nB,250\n");
    const replaced = await upload(fixture.baseUrl, "replacement.csv", replacementBytes, "editor");
    assert.equal(replaced.status, 200);
    const current = fixture.metadata.get(1)!;
    assert.equal(current.originalFilename, "replacement.csv");
    assert.equal(current.updatedByUserId, "editor");
    assert.equal(fixture.objects.has(first.objectPath), false);
    assert.deepEqual(fixture.objects.get(current.objectPath), replacementBytes);
  });

  it("clears metadata and retries failed object cleanup without touching another file", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await upload(fixture.baseUrl, "saved.csv", Buffer.from("Catalog\nA\n"));
    const savedPath = fixture.metadata.get(1)!.objectPath;

    fixture.setFailDelete(true);
    const cleared = await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`, {
      method: "DELETE",
    });
    assert.equal(cleared.status, 200);
    assert.equal(fixture.metadata.has(1), false);
    assert.equal((await fetch(`${fixture.baseUrl}/api/sessions/1/inventory-file`)).status, 404, "clearing removes the workbook and updater metadata");
    assert.ok(fixture.objects.has(savedPath));
    assert.ok(fixture.retries.has(savedPath));
    fixture.setFailDelete(false);
    await removeQueuedInventoryFile(savedPath, {
      store: fixture.routeStore,
      objects: fixture.routeObjects,
    });
    assert.equal(fixture.objects.has(savedPath), false);
    assert.equal(fixture.retries.has(savedPath), false);
  });

  it("queues the session workbook with permanent deletion and keeps retry work on cleanup failure", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await upload(fixture.baseUrl, "saved.csv", Buffer.from("Catalog\nA\n"));
    const savedPath = fixture.metadata.get(1)!.objectPath;
    fixture.setFailDelete(true);
    await deleteSessionAndCleanInventory(1, {
      store: fixture.routeStore,
      objects: fixture.routeObjects,
    });
    assert.equal(fixture.metadata.has(1), false, "permanent deletion removes session metadata");
    assert.ok(fixture.retries.has(savedPath), "deletion queues the object before metadata cascades");
    assert.ok(fixture.objects.has(savedPath));

    await removeQueuedInventoryFile(savedPath, {
      store: fixture.routeStore,
      objects: fixture.routeObjects,
    });
    assert.ok(fixture.objects.has(savedPath));
    assert.ok(fixture.retries.has(savedPath));
    fixture.setFailDelete(false);
    await removeQueuedInventoryFile(savedPath, {
      store: fixture.routeStore,
      objects: fixture.routeObjects,
    });
    assert.equal(fixture.objects.has(savedPath), false);
    assert.equal(fixture.retries.has(savedPath), false);
  });
});

after(async () => {
  await pool.end().catch(() => {});
});

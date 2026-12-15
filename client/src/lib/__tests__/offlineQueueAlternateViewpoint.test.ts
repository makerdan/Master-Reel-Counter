import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getQueuedPhotos,
  initializeOfflineQueueIdentity,
  saveToQueue,
} from "../offlineQueue";

type RequestLike = {
  result?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
};

class FakeIndexedDb {
  private readonly stores = new Map<string, Map<string, Record<string, unknown>>>();
  readonly objectStoreNames = { contains: (name: string) => this.stores.has(name) };

  createObjectStore(name: string, options: { keyPath: string }) {
    this.stores.set(name, new Map());
    return { keyPath: options.keyPath };
  }

  close() {}

  transaction(names: string | string[]) {
    const storeNames = Array.isArray(names) ? names : [names];
    for (const name of storeNames) {
      if (!this.stores.has(name)) throw new Error(`Missing test object store: ${name}`);
    }
    const tx: {
      oncomplete?: () => void;
      onerror?: () => void;
      objectStore: (name: string) => {
        put: (value: Record<string, unknown>) => RequestLike;
        getAll: () => RequestLike;
      };
    } = {
      objectStore: (name: string) => {
        const store = this.stores.get(name)!;
        return {
          put: (value) => {
            const key = String(value.id ?? value.key ?? value.ownerId);
            store.set(key, value);
            const req: RequestLike = {};
            queueMicrotask(() => {
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
          getAll: () => {
            const req: RequestLike = { result: Array.from(store.values()) };
            queueMicrotask(() => {
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
        };
      },
    };
    return tx;
  }
}

function createFakeIndexedDbFactory() {
  const databases = new Map<string, FakeIndexedDb>();
  return {
    open(name: string) {
      const request: RequestLike & { onupgradeneeded?: () => void } = {};
      queueMicrotask(() => {
        let database = databases.get(name);
        if (!database) {
          database = new FakeIndexedDb();
          databases.set(name, database);
          request.result = database;
          request.onupgradeneeded?.();
        } else {
          request.result = database;
        }
        queueMicrotask(() => request.onsuccess?.());
      });
      return request;
    },
  };
}

describe("offline queue Alternate Viewpoint persistence", () => {
  it("persists and restores isAlternateViewpoint through IndexedDB photo queue", async () => {
    const priorIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB;
    const priorWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { indexedDB?: unknown }).indexedDB = createFakeIndexedDbFactory();
    (globalThis as { window?: unknown }).window = {
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      await initializeOfflineQueueIdentity("user-alt-test", []);
      const blob = new Blob(["fake-jpeg"], { type: "image/jpeg" });

      await saveToQueue({
        id: "q-primary",
        registrationKey: "q-primary",
        sessionId: 99,
        userId: "user-alt-test",
        blob,
        originalFilename: "angle-1.jpg",
        aisle: "A",
        section: "5",
        notes: "",
        isReceiving: false,
        isOnFloor: false,
        isAlternateViewpoint: false,
        createdAt: 1000,
      });

      await saveToQueue({
        id: "q-alternate",
        registrationKey: "q-alternate",
        sessionId: 99,
        userId: "user-alt-test",
        blob,
        originalFilename: "angle-2.jpg",
        aisle: "A",
        section: "5",
        notes: "",
        isReceiving: false,
        isOnFloor: false,
        isAlternateViewpoint: true,
        createdAt: 2000,
      });

      const restored = await getQueuedPhotos(99, "user-alt-test");
      assert.equal(restored.length, 2);
      const primary = restored.find((item) => item.id === "q-primary");
      const alternate = restored.find((item) => item.id === "q-alternate");
      assert.equal(primary?.isAlternateViewpoint, false);
      assert.equal(alternate?.isAlternateViewpoint, true);
    } finally {
      if (priorIndexedDb === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
      else (globalThis as { indexedDB?: unknown }).indexedDB = priorIndexedDb;
      if (priorWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = priorWindow;
    }
  });
});

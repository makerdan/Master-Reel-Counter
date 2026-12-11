import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reserveAutoSections } from "../offlineQueue";

type RequestLike = {
  result?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
};

type TransactionLike = {
  oncomplete?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  objectStore: (name: string) => {
    get: (key: string) => RequestLike;
    put: (value: Record<string, unknown>) => void;
  };
  abort: () => void;
};

class FakeIndexedDb {
  private readonly stores = new Map<string, Map<string, Record<string, unknown>>>();
  private transactionTail = Promise.resolve();
  readonly objectStoreNames = { contains: (name: string) => this.stores.has(name) };

  createObjectStore(name: string, options: { keyPath: string }) {
    const store = new Map<string, Record<string, unknown>>();
    this.stores.set(name, store);
    return { keyPath: options.keyPath };
  }

  close() {}

  transaction(name: string): TransactionLike {
    const store = this.stores.get(name);
    if (!store) throw new Error(`Missing test object store: ${name}`);
    const operations: Array<() => void> = [];
    let scheduled = false;
    let aborted = false;
    const transaction: TransactionLike = {
      objectStore: () => ({
        get: (key) => {
          const request: RequestLike = {};
          operations.push(() => {
            request.result = store.get(key);
            request.onsuccess?.();
          });
          schedule();
          return request;
        },
        put: (value) => {
          operations.push(() => store.set(String(value.key), value));
          schedule();
        },
      }),
      abort: () => { aborted = true; },
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        const pending = this.transactionTail.then(() => {
          if (aborted) {
            transaction.onabort?.();
            return;
          }
          for (let index = 0; index < operations.length; index++) {
            operations[index]();
            if (aborted) break;
          }
          if (aborted) transaction.onabort?.();
          else transaction.oncomplete?.();
        });
        this.transactionTail = pending.catch(() => {});
      });
    };
    return transaction;
  }
}

function createFakeIndexedDbFactory() {
  const databases = new Map<string, FakeIndexedDb>();
  return {
    open(name: string) {
      const request: RequestLike & {
        onupgradeneeded?: () => void;
      } = {};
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

describe("offline automatic section reservations", () => {
  it("serializes overlapping offline batches and keeps aisle counters separate", async () => {
    const priorIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB;
    (globalThis as { indexedDB?: unknown }).indexedDB = createFakeIndexedDbFactory();
    try {
      const [receivingA, receivingB, damagesA, damagesB] = await Promise.all([
        reserveAutoSections(42, "owner-a", "Receiving", 1, 2),
        reserveAutoSections(42, "owner-a", "Receiving", 1, 2),
        reserveAutoSections(42, "owner-a", "Damages", 1, 2),
        reserveAutoSections(42, "owner-a", "Damages", 1, 2),
      ]);

      assert.deepEqual(receivingA, ["001", "002"]);
      assert.deepEqual(receivingB, ["003", "004"]);
      assert.deepEqual(damagesA, ["001", "002"]);
      assert.deepEqual(damagesB, ["003", "004"]);
      assert.deepEqual(
        await reserveAutoSections(42, "owner-a", "Receiving", 1, 1),
        ["005"],
        "a completed reservation remains persisted for later offline batches",
      );
    } finally {
      if (priorIndexedDb === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
      else (globalThis as { indexedDB?: unknown }).indexedDB = priorIndexedDb;
    }
  });
});

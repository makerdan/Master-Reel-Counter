import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, type BrowserContext, type Page, type Request, type TestInfo } from "@playwright/test";

type QueueState = {
  id: string;
  registrationKey: string;
  originalFilename?: string;
  uploadFilename?: string;
  inFlight?: boolean;
  claimedAt?: number;
  uploadedObjectPath?: string;
  retryNotBefore?: number;
  uploadWaitCount?: number;
};
type QueueEvent = { at: number; operation: "put" | "delete"; item: QueueState };
type Capture = QueueState & { digest: string };
type Upload = {
  at: number;
  page: number;
  filename: string;
  digest: string;
  status?: number;
  respondedAt?: number;
  objectPath?: string;
  failure?: string;
};
type Registration = {
  at: number;
  registrationKey: string;
  objectStorageKey: string;
  originalFilename: string;
  status?: number;
  photoId?: number;
  respondedAt?: number;
};

/** Observe real browser requests, never replay uploads through route.fetch().
 * Only file digests and queue/upload metadata are retained, not images or auth.
 */
export async function traceMobileUploads(context: BrowserContext, sessionId: number, actor: string) {
  await context.addInitScript(() => {
    const events: unknown[] = [];
    Object.assign(window, { __mobileUploadQueueTrace: events });
    const put = IDBObjectStore.prototype.put;
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name === "photo-queue") {
        const { id, registrationKey, originalFilename, uploadFilename, inFlight, claimedAt,
          uploadedObjectPath, retryNotBefore, uploadWaitCount } = value;
        const item = { id, registrationKey, originalFilename, uploadFilename, inFlight, claimedAt,
          uploadedObjectPath, retryNotBefore, uploadWaitCount };
        // A request success alone does not prove the transaction committed.
        this.transaction.addEventListener("complete", () =>
          events.push({ at: Date.now(), operation: "put", item }), { once: true });
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
    IDBObjectStore.prototype.delete = function(key) {
      if (this.name === "photo-queue") {
        this.transaction.addEventListener("complete", () =>
          events.push({ at: Date.now(), operation: "delete", item: { id: key } }), { once: true });
      }
      return remove.call(this, key);
    };
  });

  const uploads: Upload[] = [];
  const registrations: Registration[] = [];
  const errors: string[] = [];
  const uploadByRequest = new Map<Request, Upload>();
  const registrationByRequest = new Map<Request, Registration>();
  const pages = new Map<Page, number>();
  const pending: Promise<void>[] = [];
  const onRequest = (request: Request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    try {
      if (path === "/api/uploads/direct") {
        const page = request.frame().page();
        if (!pages.has(page)) pages.set(page, pages.size + 1);
        const body = request.postDataBuffer();
        const boundary = request.headers()["content-type"]?.match(/boundary=(?:"([^"]+)"|([^;]+))/);
        if (!body || !boundary) throw new Error("Upload has no multipart body/boundary");
        const headerEnd = body.indexOf("\r\n\r\n");
        const fileEnd = body.indexOf(`\r\n--${boundary[1] ?? boundary[2]}`, headerEnd + 4);
        if (headerEnd < 0 || fileEnd < 0) throw new Error("Upload has incomplete file framing");
        const filename = body.subarray(0, headerEnd).toString().match(/filename="([^"]+)"/)?.[1];
        if (!filename) throw new Error("Upload has no file name");
        const attempt: Upload = {
          at: Date.now(), page: pages.get(page)!, filename,
          digest: createHash("sha256").update(body.subarray(headerEnd + 4, fileEnd)).digest("hex"),
        };
        uploads.push(attempt);
        uploadByRequest.set(request, attempt);
      } else if (path === `/api/sessions/${sessionId}/photos`) {
        const payload = request.postDataJSON();
        const registration: Registration = {
          at: Date.now(), registrationKey: payload.registrationKey,
          objectStorageKey: payload.objectStorageKey, originalFilename: payload.originalFilename,
        };
        registrations.push(registration);
        registrationByRequest.set(request, registration);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  };
  const onResponse = (response: import("@playwright/test").Response) => {
    const upload = uploadByRequest.get(response.request());
    const registration = registrationByRequest.get(response.request());
    const entry = upload ?? registration;
    if (!entry) return;
    entry.status = response.status();
    entry.respondedAt = Date.now();
    // The client reads busy headers then aborts its unused response body during
    // cleanup. Chromium can report requestfailed *after* that valid 503/429.
    // Do not await response.finished() for an unused busy body: that transport
    // can remain open until context teardown even after a successful retry.
    pending.push((async () => {
      if (response.status() !== 200 && response.status() !== 201) return;
      const body = await response.json();
      if (upload) upload.objectPath = body.objectPath;
      if (registration) registration.photoId = body.id;
    })().catch(error => { errors.push(String(error)); }));
  };
  const onFailed = (request: Request) => {
    const upload = uploadByRequest.get(request);
    if (upload) upload.failure = request.failure()?.errorText ?? "request failed";
  };
  context.on("request", onRequest);
  context.on("response", onResponse);
  context.on("requestfailed", onFailed);

  const snapshots: Array<{ captures: Capture[]; events: QueueEvent[] }> = [];
  const snapshot = async (page: Page) => {
    const result = await page.evaluate(async () => {
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const { getQueuedPhotos } = await import(/* @vite-ignore */ moduleUrl);
      const queued = await getQueuedPhotos();
      const captures = await Promise.all(queued.map(async (item: QueueState & { blob: Blob }) => ({
        id: item.id, registrationKey: item.registrationKey,
        originalFilename: item.originalFilename, uploadFilename: item.uploadFilename,
        inFlight: item.inFlight, claimedAt: item.claimedAt,
        uploadedObjectPath: item.uploadedObjectPath,
        retryNotBefore: item.retryNotBefore, uploadWaitCount: item.uploadWaitCount,
        digest: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await item.blob.arrayBuffer())))
          .map(byte => byte.toString(16).padStart(2, "0")).join(""),
      })));
      return {
        captures,
        events: (window as typeof window & { __mobileUploadQueueTrace: QueueEvent[] }).__mobileUploadQueueTrace,
      };
    });
    // Each snapshot owns its event copy; deduplicate repeated page snapshots below.
    snapshots.push(result);
    return result.captures;
  };

  const assertComplete = async (captures: Capture[], queuePages: Page[]) => {
    await Promise.all(pending);
    for (const page of queuePages) {
      await expect.poll(async () => (await snapshot(page)).length, {
        message: `${actor}: queue must clear after the registration response`,
        timeout: 20_000,
      }).toBe(0);
    }
    expect(errors, actor).toEqual([]);
    expect(captures.length, actor).toBeGreaterThan(0);
    expect(new Set(captures.map(capture => capture.digest)).size, "fixtures must have distinct bytes")
      .toBe(captures.length);
    const events = snapshots.flatMap(item => item.events);
    expect(uploads.length, actor).toBeGreaterThanOrEqual(captures.length);
    expect(uploads.every(upload => captures.some(capture => capture.digest === upload.digest)),
      `${actor}: every attempt belongs to a captured file`).toBe(true);
    expect(registrations).toHaveLength(captures.length);
    for (const capture of captures) {
      const attempts = uploads.filter(upload => upload.digest === capture.digest);
      expect(attempts.length, `${actor}/${capture.id}: attempted`).toBeGreaterThan(0);
      expect(attempts.filter(upload => upload.status === 200), `${actor}/${capture.id}: one byte write`)
        .toHaveLength(1);
      for (const [index, attempt] of attempts.entries()) {
        if (attempt.failure) {
          expect([503, 429], `${actor}/${capture.id}: body cancellation needs an observed busy response`)
            .toContain(attempt.status);
        }
        expect(attempt.filename).toBe(capture.uploadFilename);
        expect([200, 503, 429], `${actor}/${capture.id}: outcome`).toContain(attempt.status);
        const claim = events.filter(event => event.operation === "put"
          && event.item.id === capture.id && event.at <= attempt.at)
          .sort((a, b) => a.at - b.at).at(-1)?.item;
        expect(claim, `${actor}/${capture.id}: durable claim before upload`).toMatchObject({
          inFlight: true, registrationKey: capture.registrationKey,
        });
        expect(claim?.claimedAt, `${actor}/${capture.id}: current claim, not the abandoned seed`)
          .toBeGreaterThan(attempt.at - 120_000);
        if (index > 0) {
          const previous = attempts[index - 1];
          expect([503, 429], `${actor}/${capture.id}: retry needs a preceding busy response`)
            .toContain(previous.status);
          expect(previous.respondedAt!).toBeLessThanOrEqual(attempt.at);
          expect(events.some(event => event.item.id === capture.id && event.item.retryNotBefore
            && !event.item.inFlight && event.at >= previous.respondedAt!
            && event.at <= attempt.at && event.item.retryNotBefore <= attempt.at),
          `${actor}/${capture.id}: retry follows the persisted wait and release`).toBe(true);
        }
      }
      expect(attempts.at(-1)?.status, `${actor}/${capture.id}: final attempt succeeds`).toBe(200);
      const accepted = attempts.find(upload => upload.status === 200)!;
      const registered = registrations.filter(item => item.registrationKey === capture.registrationKey);
      expect(registered, `${actor}/${capture.id}: exactly one registration`).toHaveLength(1);
      expect(registered[0].objectStorageKey).toBe(accepted.objectPath);
      expect(registered[0].originalFilename).toBe(capture.originalFilename);
      expect([200, 201]).toContain(registered[0].status);
      expect(registered[0].photoId).toEqual(expect.any(Number));
      expect(events.some(event => event.item.id === capture.id
        && event.item.registrationKey === capture.registrationKey
        && event.item.uploadedObjectPath === accepted.objectPath && event.at <= registered[0].at),
      `${actor}/${capture.id}: object path persisted before registration`).toBe(true);
      expect(events.some(event => event.operation === "delete" && event.item.id === capture.id
        && event.at >= registered[0].respondedAt!),
      `${actor}/${capture.id}: removed after registration`).toBe(true);
    }
    expect(new Set(registrations.map(item => item.photoId)).size).toBe(captures.length);
    expect(new Set(uploads.filter(item => item.status === 200).map(item => item.objectPath)).size)
      .toBe(captures.length);
  };

  return {
    uploads, registrations, snapshot, assertComplete,
    async attach(testInfo: TestInfo) {
      await Promise.all(pending);
      // Diagnostic reporters may not serialize in-memory attachments. Keep a
      // real ignored output file as well, so the chronology remains inspectable.
      const name = `mobile-upload-attempts-${actor}`;
      await mkdir(testInfo.outputDir, { recursive: true });
      const path = testInfo.outputPath(`${name}.json`);
      await writeFile(path, JSON.stringify({ actor, sessionId, uploads, registrations, snapshots, errors }, null, 2));
      await testInfo.attach(name, { contentType: "application/json", path });
      console.log(`[mobile-upload-trace] ${JSON.stringify({
        actor, uploads, registrations, captures: snapshots.flatMap(snapshot => snapshot.captures),
        errors,
      })}`);
    },
    dispose() {
      context.off("request", onRequest);
      context.off("response", onResponse);
      context.off("requestfailed", onFailed);
    },
  };
}

import assert from "node:assert/strict";
import type { RequestListener, Server } from "node:http";
import { test } from "node:test";
import { PdfExportJobStore, PDF_EXPORT_LIMITS, PdfExportBusyError } from "../lib/pdfExportCapacity";
import { storage } from "../storage";
import { getPdfExportFailure } from "../../shared/pdf-export-errors";
import { authStorage } from "../replit_integrations/auth/storage";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { Readable } from "node:stream";
import { loadPdfPhoto } from "../lib/pdfPhoto";
import { pdfCloudPhotos } from "../lib/pdfCloudPhoto";
import { pdfJobRepository } from "../lib/pdfJobRepository";
import { PdfOutputError } from "../lib/pdfOutput";

type Job = { userId: string; createdAt: number; completedAt?: number; buffer?: Buffer };

test("PDF capacity remote metadata consumes no local buffers, while claimed workers retain every local bound", () => {
  const store = new PdfExportJobStore<Job>();
  const jobs = ["a", "a", "a", "b", "b", "c"].map((userId, i) => {
    const job: Job = { userId, createdAt: Date.now() };
    store.restore(`remote-${i}`, job);
    return job;
  });
  assert.ok(store.begin(jobs[0]), "remote metadata must not create ghost active slots");
  assert.ok(store.begin(jobs[1]));
  assert.equal(store.begin(jobs[2]), false, "account active limit still applies at claim");
  assert.ok(store.begin(jobs[3]));
  assert.ok(store.begin(jobs[4]));
  assert.equal(store.begin(jobs[5]), false, "global active limit still applies at claim");
  store.settle(jobs[0]);
  assert.ok(store.begin(jobs[2]), "settlement releases exactly one claim");
  assert.equal(store.begin(jobs[0]), false, "a settled claim cannot regenerate");
  assert.equal(store.begin(jobs[2]), false, "a running claim cannot start twice");
  store.clear();
  for (const job of jobs) store.settle(job);

  for (const [accountBytes, secondOwner] of [[2, "other"], [1, "owner"]] as const) {
    const bounded = new PdfExportJobStore<Job>({
      ...PDF_EXPORT_LIMITS, bufferBytes: 1, retainedBytes: 2, accountRetainedBytes: accountBytes,
    });
    const first: Job = { userId: "owner", createdAt: Date.now() };
    const second: Job = { userId: secondOwner, createdAt: Date.now() };
    const third: Job = { userId: "third", createdAt: Date.now() };
    bounded.restore("first", first); bounded.restore("second", second); bounded.restore("third", third);
    assert.ok(bounded.begin(first));
    assert.equal(bounded.begin(second), accountBytes === 2, "account buffer allowance is enforced");
    if (accountBytes === 2) assert.equal(bounded.begin(third), false, "global buffer allowance is enforced");
    bounded.clear();
    for (const job of [first, second, third]) bounded.settle(job);
  }
});

test("PDF capacity metadata cache replaces stale remote entries without evicting a local generator", () => {
  const store = new PdfExportJobStore<Job>({ ...PDF_EXPORT_LIMITS, jobs: 3, accountJobs: 2 });
  const a: Job = { userId: "owner", createdAt: Date.now() };
  const b: Job = { userId: "owner", createdAt: Date.now() };
  const c: Job = { userId: "other", createdAt: Date.now() };
  assert.ok(store.restore("a", a)); assert.ok(store.restore("b", b)); assert.ok(store.restore("c", c));
  assert.ok(store.begin(a));
  assert.ok(store.restore("replacement", { userId: "owner", createdAt: Date.now() }));
  assert.equal(store.has("b"), false, "replace same-account remote metadata at its cache ceiling");
  assert.equal(store.get("a"), a, "keep the local generator and its reservation");
  assert.equal(store.size, 3);
  assert.ok(store.restore("global-replacement", { userId: "third", createdAt: Date.now() }));
  assert.equal(store.get("a"), a);
  assert.equal(store.size, 3, "remote cache history must not grow past its global ceiling");
  store.clear(); store.settle(a);
});

test("PDF capacity real 20 GB maximum is inclusive without reserving that size in memory", () => {
  const store = new PdfExportJobStore<Job>();
  try {
    const full = { userId: "boundary-fixture", createdAt: Date.now() };
    assert.ok(store.admit("full", full));
    assert.ok(store.begin(full));
    assert.equal(PDF_EXPORT_LIMITS.outputBytes, 20_000_000_000);
    assert.equal(PDF_EXPORT_LIMITS.bufferBytes, 67_108_864);
    assert.doesNotThrow(() => store.assertOutput(full, PDF_EXPORT_LIMITS.outputBytes));
    assert.throws(() => store.assertOutput(full, PDF_EXPORT_LIMITS.outputBytes + 1), PdfOutputError);
    store.settle(full);
    // Keep failed metadata: recovery must come from settlement, not deletion.
    for (const id of ["replacement-full", "replacement-standard"]) {
      assert.ok(store.admit(id, { userId: full.userId, createdAt: Date.now() }));
    }
    assert.equal(store.admit("third", { userId: full.userId, createdAt: Date.now() }), false);
  } finally {
    store.clear();
  }
});

test("PDF quality control preserves Full resolution and bounds Standard using the same synthetic photo", async () => {
  const source = await sharp({
    create: { width: 2400, height: 1800, channels: 3, background: "#ea580c" },
  }).jpeg().toBuffer();
  const open = () => Readable.from([source]);
  const noFallback = () => { throw new Error("fixture cloud read must succeed"); };
  const full = await loadPdfPhoto({ id: 1 }, "full", open, noFallback);
  const standard = await loadPdfPhoto({ id: 1 }, "standard", open, noFallback);
  assert.deepEqual([full.imgW, full.imgH], [2400, 1800]);
  assert.deepEqual([standard.imgW, standard.imgH], [1600, 1200]);
  assert.ok(standard.buffer.length < full.buffer.length);
});

test("PDF capacity lifecycle bounds real account/global reservations, bytes, metadata and duplicate starts", () => {
  let now = 0;
  const limits = { ...PDF_EXPORT_LIMITS, outputBytes: 10, bufferBytes: 10, retainedBytes: 40, accountRetainedBytes: 20, pendingTtlMs: 100, completedTtlMs: 10 };
  const store = new PdfExportJobStore<Job>(limits, () => now);
  const make = (userId = "a"): Job => ({ userId, createdAt: now });
  const a = make(), b = make(), c = make("b"), d = make("b");
  assert.ok(store.admit("a", a)); assert.ok(store.admit("b", b));
  assert.equal(store.admit("excess-account", make()), false);
  assert.ok(store.admit("c", c)); assert.ok(store.admit("d", d));
  assert.equal(store.admit("excess-global", make("c")), false);
  assert.ok(store.begin(a));
  assert.equal(store.begin(a), false, "one admitted job can start once");
  store.assertOutput(a, 10);
  assert.throws(() => store.assertOutput(a, 11), PdfExportBusyError);
  store.retain(a, Buffer.alloc(10)); a.completedAt = now; store.settle(a);
  assert.equal(store.begin(a), false, "completed jobs cannot regenerate");
  assert.equal(store.admit("bytes-full", make()), false, "completion frees active slot, not retained bytes");
  assert.ok(store.holdDownload(a));
  store.delete("a");
  assert.equal(store.admit("download-held", make()), false, "in-flight download still owns bytes");
  store.settle(a);
  const replacement = make();
  assert.ok(store.admit("replacement", replacement));
  store.settle(a); store.delete("a");
  assert.equal(store.admit("not-double-freed", make()), false);

  assert.ok(store.begin(replacement));
  store.delete("replacement");
  assert.equal(store.admit("invalidated-running", make()), false, "invalidation cannot release running work early");
  assert.throws(() => store.retain(replacement, Buffer.alloc(1)), PdfExportBusyError);
  store.settle(replacement);
  const failed = make();
  assert.ok(store.admit("failure", failed)); assert.ok(store.begin(failed));
  failed.completedAt = now; store.settle(failed);
  const afterFailure = make();
  assert.ok(store.admit("after-failure", afterFailure), "failure releases reservation and slot");
  assert.ok(store.begin(afterFailure));
  now = limits.pendingTtlMs;
  store.expire();
  assert.equal(store.size, 0);
  assert.equal(store.admit("expired-still-running", make()), true,
    "one of the two account slots remains held by the expired generator");
  assert.equal(store.admit("expired-account-full", make()), false);
  store.settle(afterFailure);
  assert.ok(store.admit("expired-released", make()));
  store.clear();

  const metadata = new PdfExportJobStore<Job>({ ...limits, jobs: 3, accountJobs: 2 }, () => now);
  for (const id of ["1", "2"]) {
    const job = make(); assert.ok(metadata.admit(id, job)); metadata.begin(job);
    job.completedAt = now; metadata.settle(job);
  }
  assert.equal(metadata.admit("account-metadata-full", make()), false);
  const other = make("b"); assert.ok(metadata.admit("3", other));
  metadata.begin(other); other.completedAt = now; metadata.settle(other);
  assert.equal(metadata.admit("global-metadata-full", make("c")), false);
  now += limits.completedTtlMs;
  metadata.expire();
  assert.ok(metadata.admit("metadata-expired", make()));
  metadata.clear();
});

test("PDF capacity queued requests keep the original fifteen-minute wait, not the six-hour generation lifetime", () => {
  let now = 0;
  const store = new PdfExportJobStore<Job>(PDF_EXPORT_LIMITS, () => now);
  const queued = { userId: "queue-owner", createdAt: now };
  const running = { userId: "running-owner", createdAt: now };
  assert.ok(store.admit("queued", queued));
  assert.ok(store.admit("running", running));
  now = 60_000;
  assert.ok(store.begin(running));
  now = 15 * 60_000;
  store.expire();
  assert.equal(store.has("queued"), false, "an abandoned POST must not hold admission for six hours");
  assert.equal(store.has("running"), true);
  now = 6 * 60 * 60_000;
  store.expire();
  assert.equal(store.has("running"), true, "generation lifetime starts when work begins, not at admission");
  now += 60_000;
  store.expire();
  assert.equal(store.has("running"), false);
  store.settle(running);
  store.clear();
});

test("PDF capacity independently enforces active and retained-byte budgets and success release", () => {
  const limits = { ...PDF_EXPORT_LIMITS, outputBytes: 10, bufferBytes: 10, retainedBytes: 100, accountRetainedBytes: 100 };
  const store = new PdfExportJobStore<Job>(limits);
  const jobs = Array.from({ length: 4 }, (_, n) => ({ userId: String(n), createdAt: Date.now() }));
  for (const [n, job] of jobs.entries()) assert.ok(store.admit(String(n), job));
  assert.equal(store.admit("global-active-full", { userId: "other", createdAt: Date.now() }), false);
  assert.ok(store.begin(jobs[0]));
  store.retain(jobs[0], Buffer.alloc(3));
  store.settle(jobs[0]);
  assert.ok(store.admit("global-active-released", { userId: "other", createdAt: Date.now() }));
  store.clear();
  const bytes = new PdfExportJobStore<Job>({ ...limits, active: 20, accountActive: 20, retainedBytes: 20, accountRetainedBytes: 20 });
  for (const id of ["1", "2"]) {
    const job = { userId: id, createdAt: Date.now() };
    assert.ok(bytes.admit(id, job)); bytes.begin(job);
    bytes.retain(job, Buffer.alloc(10)); bytes.settle(job);
  }
  assert.equal(bytes.admit("no-output-room", { userId: "3", createdAt: Date.now() }), false);
  bytes.delete("1");
  assert.ok(bytes.admit("output-room-returned", { userId: "3", createdAt: Date.now() }));
  bytes.clear();
});

type Context = { baseUrl: string; userId: string; photoId: number; server: Server; cleanup(): Promise<void> };
export function registerPdfCapacityTests(buildContext: () => Promise<Context>) {
  for (const layout of ["standard", "exploded"] as const) {
    test(`PDF capacity distinguishes admission 503 from terminal size failure with Standard control (${layout})`,
      { timeout: 45_000 }, async t => {
        const context = await buildContext();
        const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
        const base = `${context.baseUrl}/api/sessions/${sessionId}/export/pdf`;
        const live = new Set<string>();
        const call = (path: string, method = "GET") => fetch(`${base}${path}`, {
          method, headers: { "x-replit-e2e": "1" }, signal: AbortSignal.timeout(10_000),
        });
        const cancel = async (id: string) => {
          assert.equal((await call(`/${id}`, "DELETE")).status, 204);
          live.delete(id);
        };
        t.after(async () => {
          try {
            for (const id of live) await call(`/${id}`, "DELETE");
          } finally {
            await context.cleanup();
          }
        });
        const prefix = layout === "exploded" ? "/exploded" : "";
        const start = async (quality: "full" | "standard") => {
          const response = await call(`${prefix}/start?quality=${quality}`, "POST");
          assert.equal(response.status, 200);
          const { jobId } = await response.json();
          assert.equal(typeof jobId, "string");
          live.add(jobId);
          return jobId as string;
        };
        const terminal = async (id: string) => {
          const deadline = Date.now() + 15_000;
          do {
            const response = await call(`/progress/${id}`);
            assert.equal(response.status, 200, "terminal failure is a successful progress response, not admission 503");
            const progress = await response.json();
            if (progress.complete) return progress;
            await new Promise(resolve => setTimeout(resolve, 10));
          } while (Date.now() < deadline);
          assert.fail("fixture PDF did not reach a terminal state");
        };
        const source = await sharp({
          create: { width: 2400, height: 1800, channels: 3, background: "#ea580c" },
        }).jpeg().toBuffer();
        t.mock.method(pdfCloudPhotos, "open", async () => Readable.from([source]));
        let quality: "full" | "standard" = "full";
        let acceptedBytes = 0;
        let rejectedBytes = 0;
        let padded = false;
        const originalReserve = pdfJobRepository.reserve.bind(pdfJobRepository);
        const syntheticLimit = 2 * 1024 * 1024;
        t.mock.method(pdfJobRepository, "reserve", async (id: string, bytes: number) => {
          if (quality === "full" && bytes > syntheticLimit) {
            rejectedBytes = bytes;
            throw new PdfOutputError("PDF_EXPORT_TOO_LARGE");
          }
          await originalReserve(id, bytes);
          if (quality === "full") acceptedBytes = Math.max(acceptedBytes, bytes);
        });
        const originalEnd = PDFDocument.prototype.end;
        t.mock.method(PDFDocument.prototype, "end", function (this: InstanceType<typeof PDFDocument>) {
          if (quality === "standard") return originalEnd.call(this);
          // Exercise the real streamed route using an explicitly fault-injected
          // smaller size boundary. The actual 20 GB inclusive counter is tested
          // without allocating/uploading 20 GB in large-pdf-cases.ts.
          assert.equal(padded, false);
          padded = true;
          this.emit("data", Buffer.alloc(syntheticLimit + 1));
          return this;
        });

        const full = await start("full");
        const heldStandard = await start("standard");
        const refused = await call(`${prefix}/start?quality=full`, "POST");
        assert.equal(refused.status, 503);
        assert.equal(refused.headers.get("retry-after"), "5");
        const busy = { failure: getPdfExportFailure("PDF_EXPORT_BUSY") };
        assert.deepEqual(await refused.json(), busy);
        assert.equal(padded, false, "admission refusal must not generate output");
        await cancel(heldStandard);

        const triggered = await call(`${prefix}?jobId=${full}&quality=full`);
        assert.equal(triggered.status, 200);
        assert.deepEqual(await triggered.json(), { started: true });
        const tooLarge = { failure: getPdfExportFailure("PDF_EXPORT_TOO_LARGE") };
        assert.deepEqual((await terminal(full)).failure, tooLarge.failure);
        assert.equal(padded, true);
        assert.ok(rejectedBytes > syntheticLimit);
        const failedDownload = await call(`/download/${full}`);
        assert.equal(failedDownload.status, 500);
        assert.equal(failedDownload.headers.get("retry-after"), null);
        assert.deepEqual(await failedDownload.json(), tooLarge);
        const replacements = [await start("full"), await start("standard")];
        for (const id of replacements) await cancel(id);

        quality = "standard";
        const standard = await start("standard");
        assert.equal((await call(`${prefix}?jobId=${standard}&quality=standard`)).status, 200);
        assert.equal((await terminal(standard)).failure, null);
        const download = await call(`/download/${standard}`);
        assert.equal(download.status, 200);
        assert.equal(download.headers.get("content-type"), "application/pdf");
        const pdf = Buffer.from(await download.arrayBuffer());
        assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
        assert.ok(pdf.length > 500 && pdf.length < PDF_EXPORT_LIMITS.outputBytes);
        live.delete(standard);
        for (const id of [await start("full"), await start("standard")]) await cancel(id);
        await cancel(full);
        t.diagnostic(JSON.stringify({
          layout, admissionStatus: 503, fullAcceptedBytes: acceptedBytes, fullRejectedBytes: rejectedBytes,
          terminalFailure: tooLarge.failure.code, failedDownloadStatus: 500, standardPdfBytes: pdf.length,
          recoveryPairAfterFailure: true, recoveryPairAfterDownload: true, syntheticPadding: true,
        }));
      });
  }

  test("PDF capacity production routes reject before allocation and release held success/failure and invalidation", { timeout: 45000 }, async (t) => {
    const context = await buildContext();
    t.after(() => context.cleanup());
    const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
    const base = `${context.baseUrl}/api/sessions/${sessionId}`;
    const headers = { "x-replit-e2e": "1" };
    const call = (path: string, method = "GET") => fetch(`${base}${path}`, { method, headers });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    t.after(() => release());
    let allocations = 0;
    let shouldFail = true;
    t.mock.method(storage, "getSessionEntries", async () => {
      allocations++; await held;
      if (shouldFail) throw new Error("private failure path must not leak");
      return [];
    });
    const first = await (await call("/export/pdf/start", "POST")).json();
    const second = await (await call("/export/pdf/exploded/start", "POST")).json();
    assert.ok(first.jobId); assert.ok(second.jobId);
    const blocked = await call("/export/pdf/start", "POST");
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.get("retry-after"), "5");
    assert.deepEqual(await blocked.json(), { failure: getPdfExportFailure("PDF_EXPORT_BUSY") });
    const directBlocked = await call("/export/pdf");
    assert.equal(directBlocked.status, 503);
    assert.equal(allocations, 0);
    // Two other accounts can take the remaining server slots, not more.
    const originalGetUser = authStorage.getUser.bind(authStorage);
    const originalGetClerkUser = authStorage.getUserByClerkUserId.bind(authStorage);
    const owner = await originalGetUser(context.userId);
    assert.ok(owner);
    const otherId = `${context.userId}-other`;
    const thirdId = `${context.userId}-third`;
    t.mock.method(authStorage, "getUser", async (id: string) =>
      id === otherId || id === thirdId ? { ...owner, id } : originalGetUser(id));
    t.mock.method(authStorage, "getUserByClerkUserId", async (id: string) =>
      id === otherId || id === thirdId ? { ...owner, id } : originalGetClerkUser(id));
    const otherSession = await storage.createSession({ userId: otherId, name: "PDF global capacity other" });
    const thirdSession = await storage.createSession({ userId: thirdId, name: "PDF global capacity third" });
    const asOther = (sid: number, id: string, path: string, method = "POST") =>
      fetch(`${context.baseUrl}/api/sessions/${sid}${path}`, { method, headers: { ...headers, "x-test-identity": id } });
    assert.equal((await asOther(otherSession.id, otherId, "/export/pdf/start")).status, 200);
    assert.equal((await asOther(otherSession.id, otherId, "/export/pdf/exploded/start")).status, 200);
    const globalBlocked = await asOther(thirdSession.id, thirdId, "/export/pdf/start");
    assert.equal(globalBlocked.status, 503);
    assert.deepEqual(await globalBlocked.json(), { failure: getPdfExportFailure("PDF_EXPORT_BUSY") });
    assert.equal(allocations, 0);
    assert.equal((await asOther(otherSession.id, otherId, "", "DELETE")).status, 200);
    const globalRecovered = await asOther(thirdSession.id, thirdId, "/export/pdf/start");
    assert.equal(globalRecovered.status, 200);
    assert.equal((await asOther(thirdSession.id, thirdId, "", "DELETE")).status, 200);
    assert.equal((await call(`/export/pdf?jobId=${first.jobId}`)).status, 200);
    assert.equal((await call(`/export/pdf?jobId=${first.jobId}`)).status, 200);
    assert.equal(allocations, 1, "duplicate trigger cannot allocate twice");
    release();
    for (let attempt = 0; attempt < 100; attempt++) {
      const progress = await (await call(`/export/pdf/progress/${first.jobId}`)).json();
      if (progress.complete) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const progress = await (await call(`/export/pdf/progress/${first.jobId}`)).json();
    assert.equal(progress.complete, true); assert.equal(progress.failure.code, "PDF_EXPORT_FAILED");
    const next = await call("/export/pdf/start", "POST");
    assert.equal(next.status, 200, "failure freed the active reservation");
    // Actual authorized invalidation route removes pending jobs as well.
    assert.equal((await call("", "DELETE")).status, 200);
    const control = await storage.createSession({ userId: context.userId, name: "PDF capacity recovery" });
    const recovered = await fetch(`${context.baseUrl}/api/sessions/${control.id}/export/pdf/start`, { method: "POST", headers });
    assert.equal(recovered.status, 200, "authorized invalidation freed pending reservations");
    const success = await recovered.json();
    shouldFail = false;
    assert.equal((await fetch(`${context.baseUrl}/api/sessions/${control.id}/export/pdf?jobId=${success.jobId}`, { headers })).status, 200);
    let successProgress;
    for (let attempt = 0; attempt < 200; attempt++) {
      successProgress = await (await fetch(`${context.baseUrl}/api/sessions/${control.id}/export/pdf/progress/${success.jobId}`, { headers })).json();
      if (successProgress.complete) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(successProgress.complete, true);
    assert.equal(successProgress.failure, null);
    const downloaded = await fetch(`${context.baseUrl}/api/sessions/${control.id}/export/pdf/download/${success.jobId}`, { headers });
    assert.equal(downloaded.status, 200);
    assert.ok((await downloaded.arrayBuffer()).byteLength > 500);
    const afterDownload = await fetch(`${context.baseUrl}/api/sessions/${control.id}/export/pdf/start`, { method: "POST", headers });
    assert.equal(afterDownload.status, 200);
    await fetch(`${context.baseUrl}/api/sessions/${control.id}`, { method: "DELETE", headers });
  });

  for (const kind of ["trash", "permanent"] as const) {
    test(`PDF session ${kind} deletion waits for durable invalidation before releasing queued capacity`, { timeout: 30_000 }, async t => {
      const context = await buildContext();
      const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
      const headers = { "x-replit-e2e": "1" };
      const request = (id: number, path: string, method: string) =>
        fetch(`${context.baseUrl}/api/sessions/${id}${path}`, {
          method, headers, signal: AbortSignal.timeout(10_000),
        });
      const originalInvalidate = pdfJobRepository.invalidate.bind(pdfJobRepository);
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const reached = new Promise<void>(resolve => { entered = resolve; });
      const invalidations: Promise<void>[] = [];
      let deletion: Promise<Response> | undefined;
      let replacementSession: number | undefined;
      const path = kind === "trash" ? "" : "/permanent";
      let responseFinished = false;
      const observeResponse: RequestListener = (req, res) => {
        if (req.method === "DELETE" && req.url === `/api/sessions/${sessionId}${path}`) {
          res.once("finish", () => { responseFinished = true; });
        }
      };
      // Attach before Express can temporarily strip middleware mount prefixes.
      context.server.prependListener("request", observeResponse);
      t.after(async () => {
        release();
        await deletion?.catch(() => undefined);
        await Promise.all(invalidations.map(work => work.catch(() => undefined)));
        context.server.off("request", observeResponse);
        t.mock.restoreAll();
        if (replacementSession !== undefined) {
          await request(replacementSession, "", "DELETE");
          await originalInvalidate(replacementSession);
        }
        await originalInvalidate(sessionId);
        await context.cleanup();
      });
      // These tests cover cancellation, not blob deletion; the fixture has no
      // real private object to remove through the permanent-deletion route.
      if (kind === "permanent") t.mock.method(storage, "getSessionPhotos", async () => []);
      for (const suffix of ["/export/pdf/start", "/export/pdf/exploded/start"]) {
        const started = await request(sessionId, suffix, "POST");
        assert.equal(started.status, 200, await started.text());
      }
      t.mock.method(pdfJobRepository, "invalidate", (id: number | undefined, userId?: string) => {
        entered();
        const work = held.then(() => originalInvalidate(id, userId));
        invalidations.push(work);
        return work;
      });
      deletion = request(sessionId, path, "DELETE");
      await reached;
      // Observe the actual server finish event, not client network timing.
      // A full event-loop turn exposes the old fire-and-forget response.
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(responseFinished, false, "deletion must not report success while durable cancellation is held");
      release();
      const deleted = await deletion;
      assert.equal(deleted.status, 200, await deleted.text());
      assert.equal(responseFinished, true);
      const replacement = await storage.createSession({ userId: context.userId, name: "PDF cancellation barrier recovery" });
      replacementSession = replacement.id;
      for (const suffix of ["/export/pdf/start", "/export/pdf/exploded/start"]) {
        const started = await request(replacement.id, suffix, "POST");
        assert.equal(started.status, 200, "both queued account slots are reusable immediately after deletion");
      }
    });

    test(`PDF session ${kind} deletion does not report success when durable invalidation fails`, { timeout: 30_000 }, async t => {
      const context = await buildContext();
      const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
      const originalInvalidate = pdfJobRepository.invalidate.bind(pdfJobRepository);
      t.after(async () => {
        t.mock.restoreAll();
        await originalInvalidate(sessionId);
        await context.cleanup();
      });
      if (kind === "permanent") t.mock.method(storage, "getSessionPhotos", async () => []);
      t.mock.method(pdfJobRepository, "invalidate", async () => {
        throw new Error("private PDF cancellation persistence fixture");
      });
      const deleted = await fetch(`${context.baseUrl}/api/sessions/${sessionId}${kind === "permanent" ? "/permanent" : ""}`, {
        method: "DELETE", headers: { "x-replit-e2e": "1" }, signal: AbortSignal.timeout(10_000),
      });
      assert.equal(deleted.status, 500);
      assert.doesNotMatch(await deleted.text(), /private PDF cancellation/);
    });
  }
}

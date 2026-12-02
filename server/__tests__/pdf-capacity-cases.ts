import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfExportJobStore, PDF_EXPORT_LIMITS, PdfExportBusyError } from "../lib/pdfExportCapacity";
import { storage } from "../storage";
import { getPdfExportFailure } from "../../shared/pdf-export-errors";
import { authStorage } from "../replit_integrations/auth/storage";

type Job = { userId: string; createdAt: number; completedAt?: number; buffer?: Buffer };

test("PDF capacity lifecycle bounds real account/global reservations, bytes, metadata and duplicate starts", () => {
  let now = 0;
  const limits = { ...PDF_EXPORT_LIMITS, outputBytes: 10, retainedBytes: 40, accountRetainedBytes: 20 };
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

test("PDF capacity independently enforces active and retained-byte budgets and success release", () => {
  const limits = { ...PDF_EXPORT_LIMITS, outputBytes: 10, retainedBytes: 100, accountRetainedBytes: 100 };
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

type Context = { baseUrl: string; userId: string; photoId: number; cleanup(): Promise<void> };
export function registerPdfCapacityTests(buildContext: () => Promise<Context>) {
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
}

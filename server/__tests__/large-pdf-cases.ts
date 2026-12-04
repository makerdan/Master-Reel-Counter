import assert from "node:assert/strict";
import test from "node:test";
import { Readable, Writable } from "node:stream";
import { once } from "node:events";
import { openSync, closeSync, writeSync, statSync } from "node:fs";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createServer } from "node:http";
import { Storage } from "@google-cloud/storage";
import sharp from "sharp";
import { setTimeout as delay } from "node:timers/promises";
import { createCancellableObjectStorageClient } from "../replit_integrations/object_storage/objectStorageClient.mjs";
import { LargePdfDocument, encodePdfXref } from "../lib/largePdfDocument";
import { checkPdfOutputBytes, PDF_MAX_OUTPUT_BYTES, PDF_WRITE_WINDOW_BYTES, PdfOutputError, pdfOutputStorage, startPdfOutput } from "../lib/pdfOutput";
import { PdfJobRepository } from "../lib/pdfJobRepository";
import { pool } from "../db";
import { currentPdfWorker } from "../lib/pdfWorkerIdentity";

test("large PDF maximum is inclusive, independent of ordinary 200 MB output and eight-byte offsets", () => {
  assert.equal(PDF_MAX_OUTPUT_BYTES, 20_000_000_000);
  for (const count of [0, 1, 200_000_000, PDF_MAX_OUTPUT_BYTES]) assert.doesNotThrow(() => checkPdfOutputBytes(count));
  for (const count of [-1, 1.5, NaN, Infinity, PDF_MAX_OUTPUT_BYTES + 1]) {
    assert.throws(() => checkPdfOutputBytes(count),
      error => error instanceof PdfOutputError && error.code === "PDF_EXPORT_TOO_LARGE");
  }
  const offsets = [4_294_967_296, 10_000_000_001, 19_999_999_999];
  const encoded = encodePdfXref(offsets, 20_000_000_000);
  offsets.forEach((offset, index) => assert.equal(encoded.readBigUInt64BE((index + 1) * 11 + 1), BigInt(offset)));
  assert.equal(encoded.readBigUInt64BE(4 * 11 + 1), BigInt(PDF_MAX_OUTPUT_BYTES));
});

test("large PDF writer produces readable normal and sparse beyond-ten-digit-offset PDFs", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "large-pdf-format-"));
  try {
    for (const sparse of [false, true]) {
      const target = path.join(directory, sparse ? "wide.pdf" : "small.pdf");
      const fd = openSync(target, "w");
      let cursor = 0;
      const doc = new LargePdfDocument();
      doc.on("data", (chunk: Buffer) => { writeSync(fd, chunk, 0, chunk.length, cursor); cursor += chunk.length; });
      doc.text("LARGE PDF FORMAT CONTROL");
      doc.text("Internal link", { goTo: "finish" });
      doc.addNamedDestination("finish");
      // Flush the initial header before placing the actual objects after a sparse gap.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (sparse) {
        // Put the hole INSIDE a valid unused PDF stream. A hole consisting only
        // of whitespace before the first object makes readers scan 10 GB while
        // looking for the first object/linearization dictionary.
        const internal = doc as any;
        const padding = internal.ref();
        padding.offset = internal._offset;
        const paddingBytes = 10_000_000_123;
        internal._write(`${padding.id} 0 obj`);
        internal._write(`<< /Length ${paddingBytes} >>`);
        internal._write("stream");
        cursor += paddingBytes;
        internal._offset += paddingBytes;
        internal._write("\nendstream");
        internal._write("endobj");
        internal._refEnd(padding);
      }
      const ended = once(doc, "end");
      doc.end();
      await ended;
      closeSync(fd);
      const result = execFileSync("pdfinfo", [target], { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 });
      assert.match(result, /Pages:\s+1/);
      assert.match(result, /PDF version:\s+1\.7/);
      if (sparse) {
        const metadata = statSync(target);
        assert.ok(metadata.size > 10_000_000_000);
        assert.ok(metadata.blocks * 512 < 1024 * 1024, "fixture is sparse, not a 10 GB allocation or transfer");
      }
    }
  } catch (error: any) {
    await mkdir(".local/pdf-test-evidence", { recursive: true });
    await writeFile(".local/pdf-test-evidence/format-error.txt", `${error.stack}\n${error.stderr ?? ""}`);
    throw error;
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("large PDF streaming backpressures a slow sink, preserves natural 200 MiB size and cancels work", async () => {
  const chunk = Buffer.alloc(1024 * 1024, 0x25);
  let generated = 0, consumed = 0, reserveCalls = 0;
  const source = Readable.from((async function* () {
    for (let n = 0; n < 200; n++) { generated++; yield chunk; }
  })(), { objectMode: false, highWaterMark: 64 * 1024 });
  const destination = new Writable({
    highWaterMark: 64 * 1024,
    write(data, _encoding, callback) {
      consumed += data.length;
      if (consumed === chunk.length) assert.ok(generated < 10, "producer must not generate the full file ahead of storage");
      setTimeout(callback, 1);
    },
  });
  const output = startPdfOutput(source, destination, new AbortController().signal, async () => { reserveCalls++; });
  await output.finished;
  assert.equal(output.bytes, 200 * 1024 * 1024);
  assert.equal(consumed, output.bytes);
  assert.equal(reserveCalls, 200);
  assert.equal(generated, 200, "no extra padding chunks");

  const controller = new AbortController();
  let writes = 0;
  const hanging = new Writable({
    write(_data, _encoding, callback) {
      writes++;
      controller.abort();
      setImmediate(callback);
    },
  });
  const producer = Readable.from((async function* () { while (true) yield chunk; })(), { objectMode: false });
  const aborted = startPdfOutput(producer, hanging, controller.signal, async () => {});
  await assert.rejects(aborted.finished);
  assert.ok(producer.destroyed);
  assert.ok(hanging.destroyed);
  assert.equal(writes, 1);
});

// Explicitly opt-in: routine/portable units do not require cloud credentials or
// create paid objects. This probe transfers only a small synthetic PDF, not 20 GB.
test("large PDF controlled private-storage download and range probe",
  { skip: process.env.PDF_STORAGE_PROBE !== "1", timeout: 45_000 }, async () => {
    const key = pdfOutputStorage.key();
    let uploadedBytes = 0;
    try {
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 30_000);
      try {
        const doc = new LargePdfDocument();
        const output = startPdfOutput(doc, pdfOutputStorage.open(key, "private-storage-control.pdf", controller.signal),
          controller.signal, async bytes => {
            assert.ok(bytes < 1024 * 1024, "controlled cloud probe must remain below 1 MiB");
          });
        doc.text("Synthetic private PDF storage and native download control");
        doc.end();
        await output.finished;
        uploadedBytes = output.bytes;
        await pdfOutputStorage.verify(key, uploadedBytes, controller.signal);
        const grant = await pdfOutputStorage.grant(key);
        const ranged = await fetch(grant, { headers: { Range: "bytes=0-63" }, signal: controller.signal });
        assert.equal(ranged.status, 206);
        assert.match(ranged.headers.get("content-disposition") ?? "", /attachment.*private-storage-control\.pdf/);
        assert.match(ranged.headers.get("content-range") ?? "", new RegExp(`bytes 0-63/${uploadedBytes}`));
        const head = Buffer.from(await ranged.arrayBuffer());
        assert.equal(head.length, 64);
        assert.equal(head.subarray(0, 5).toString(), "%PDF-");
      } finally { clearTimeout(deadline); }
    } finally {
      try { await pdfOutputStorage.remove(key); }
      catch (error) {
        await mkdir(".local/pdf-test-evidence", { recursive: true });
        // Object identity only; never persist a signed grant or credential.
        await writeFile(".local/pdf-test-evidence/cleanup-required.txt", key);
        throw error;
      }
    }
    assert.ok(uploadedBytes > 500);
  });

test("large PDF writer flushes pages and async image data instead of caching the report", async () => {
  const png = await sharp({ create: { width: 32, height: 32, channels: 4,
    background: { r: 230, g: 240, b: 250, alpha: 0.5 } } }).png().toBuffer();
  const doc = new LargePdfDocument();
  const internal = doc as any;
  const output = startPdfOutput(doc, new Writable({ write(_chunk, _encoding, callback) { callback(); } }),
    new AbortController().signal, async () => {});
  for (let i = 0; i < 30; i++) {
    if (i) doc.addPage();
    doc.image(png, 10, 10, { width: 20 });
    while (doc.pendingImageCount) await delay(5);
    assert.ok(internal._pageBuffer.length <= 1);
    assert.equal(Object.keys(internal._imageRegistry).length, 0, "Buffer images are not retained in the filename registry");
  }
  doc.end();
  await output.finished;
  assert.equal(doc.pendingImageCount, 0);
  assert.equal(internal._pageBuffer.length, 0);
});

test("large PDF SDK cancellation stops credential, token, setup and body HTTP work", { timeout: 30_000 }, async t => {
  for (const phase of ["credential", "token", "setup", "body"]) {
    const controller = new AbortController();
    let base = "";
    let targetRequests = 0;
    let targetClosed = false;
    let notifyStarted!: () => void;
    let notifyClosed!: () => void;
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    const closed = new Promise<void>(resolve => { notifyClosed = resolve; });
    const server = createServer((req, res) => {
      const route = req.url?.split("?")[0];
      const target = phase === "credential" ? route === "/credential" :
        phase === "token" ? route === "/token" :
          phase === "setup" ? route?.includes("/upload/storage/") : req.method === "PUT";
      if (target) {
        targetRequests++;
        res.once("close", () => { targetClosed = true; notifyClosed(); });
        if (phase === "body") req.once("data", () => notifyStarted());
        else notifyStarted();
        req.resume();
        return; // Deliberately hold actual transport work until cancellation.
      }
      req.resume();
      if (route === "/credential") {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ access_token: "synthetic-subject-token" }));
      }
      if (req.method === "POST" && route?.includes("/upload/storage/")) {
        res.writeHead(200, { location: `${base}/resumable-body` });
        return res.end();
      }
      res.writeHead(500).end();
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const sdk = phase === "credential" || phase === "token"
      ? await createCancellableObjectStorageClient(controller.signal, {
        timeout: 3000,
        adapter: async (options: any, send: (options: any) => Promise<any>) => {
          const url = new URL(options.url);
          assert.ok(url.hostname === "127.0.0.1" && url.port === "1106" &&
            ["/credential", "/token"].includes(url.pathname), "no cloud or production call is permitted");
          return send({ ...options, url: `${base}${url.pathname}` });
        },
      })
      : new Storage({ projectId: "synthetic-pdf-cancellation", apiEndpoint: base,
        useAuthWithCustomEndpoint: false, retryOptions: { autoRetry: false } });
    const mock = t.mock.method(pdfOutputStorage, "client", async () => sdk);
    let produced = 0;
    const source = Readable.from((async function* () {
      const chunk = Buffer.alloc(PDF_WRITE_WINDOW_BYTES);
      while (true) { produced++; yield chunk; }
    })());
    const output = startPdfOutput(source,
      pdfOutputStorage.open(`/fixture/private/pdf-exports/${randomUUID()}.pdf`, "cancel.pdf", controller.signal),
      controller.signal, async () => {});
    try {
      await Promise.race([started, delay(4000).then(() => { throw new Error(`SDK ${phase} request did not start`); })]);
      controller.abort();
      await assert.rejects(output.finished);
      const stoppedAt = produced;
      await Promise.race([closed, delay(2000).then(() => { throw new Error(`SDK ${phase} transport was not cancelled`); })]);
      await delay(30);
      assert.equal(targetClosed, true);
      assert.equal(targetRequests, 1, `${phase} must not restart after cancellation`);
      assert.equal(produced, stoppedAt);
      assert.ok(produced < 12, "SDK buffering stays bounded");
    } catch (error) {
      await mkdir(".local/pdf-test-evidence", { recursive: true });
      await writeFile(".local/pdf-test-evidence/sdk-cancellation-error.txt",
        `${phase}\n${error instanceof Error ? error.stack : String(error)}`);
      throw error;
    } finally {
      controller.abort();
      source.destroy();
      mock.mock.restore();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});

test("large PDF durable jobs fence starts, reserve incrementally and retain cleanup responsibility", { timeout: 30_000 }, async t => {
  const schema = `pdf_jobs_${randomUUID().replaceAll("-", "")}`;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const isolated = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
  t.after(async () => { await isolated.end(); await pool.query(`DROP SCHEMA "${schema}" CASCADE`); });
  await isolated.query(await readFile("migrations/0034_pdf_export_jobs.sql", "utf8"));
  const repo = new PdfJobRepository(isolated);
  const other = new PdfJobRepository(isolated);
  const ids = ["a", "b", "c"].map(() => randomUUID());
  const admitted = await Promise.all(ids.map(id => repo.create(id, "fixture-owner", 1, { quality: "full" })));
  assert.equal(admitted.filter(Boolean).length, 2);
  const id = ids[admitted.indexOf(true)];
  assert.ok((await repo.get(id))!.expires_at.getTime() - Date.now() <= 15 * 60_000,
    "untriggered jobs retain the prior fifteen-minute queue lifetime");
  const key = "/fixture/private/pdf-exports/test.pdf";
  const starts = await Promise.all([repo.begin(id, key), other.begin(id, key)]);
  assert.equal(starts.filter(Boolean).length, 1);
  assert.ok((await repo.get(id))!.expires_at.getTime() - Date.now() > 5.99 * 60 * 60_000,
    "six-hour generation deadline starts at the successful claim");
  assert.equal(Number((await repo.get(id))!.reserved_bytes), 0, "no 20 GB admission reservation");
  await repo.reserve(id, 1);
  assert.equal(Number((await repo.get(id))!.reserved_bytes), 1024 * 1024);
  await repo.reserve(id, 200_000_000);
  assert.ok(Number((await repo.get(id))!.reserved_bytes) - 200_000_000 < PDF_WRITE_WINDOW_BYTES);
  await repo.ready(id, 200_000_000, "report.pdf", 1, 1);
  const ready = (await repo.get(id))!;
  assert.equal(Number(ready.stored_bytes), 200_000_000);
  assert.equal(Number(ready.reserved_bytes), 0);
  await repo.cancel(id);
  assert.equal(await repo.get(id), undefined);
  await assert.rejects(repo.ready(id, 200_000_000, "stale.pdf", 1, 1), PdfOutputError);
  let failDeletion = true;
  t.mock.method(pdfOutputStorage, "remove", async () => { if (failDeletion) throw new Error("isolated outage"); });
  await repo.cleanup();
  let row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [id])).rows[0];
  assert.equal(row.cleanup_pending, true);
  assert.equal(Number(row.stored_bytes), 200_000_000);
  assert.ok(row.cleanup_next_attempt_at.getTime() > Date.now(), "deletion retries back off without forgetting the object");
  failDeletion = false;
  await isolated.query("UPDATE pdf_export_jobs SET cleanup_next_attempt_at=now() WHERE id=$1", [id]);
  await repo.cleanup();
  row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [id])).rows[0];
  assert.equal(row.cleanup_pending, false);
  assert.equal(Number(row.stored_bytes), 0);
  assert.equal(Number(row.reserved_bytes), 0);

  const remaining = ids.find((candidate, index) => admitted[index] && candidate !== id)!;
  assert.ok(await repo.begin(remaining, key));
  await repo.reserve(remaining, 1);
  await repo.cancel(remaining);
  await assert.rejects(repo.reserve(remaining, 2), PdfOutputError);
  await assert.rejects(repo.ready(remaining, 500, "late.pdf", 1, 1), PdfOutputError);
  row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [remaining])).rows[0];
  assert.equal(row.state, "cancelling", "cancellation does not pretend the worker already stopped");
  assert.equal(Number(row.reserved_bytes), 1024 * 1024);
  await repo.stopped(remaining, null, true);
  await repo.cleanup();
  row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [remaining])).rows[0];
  assert.equal(row.state, "cancelled");
  assert.equal(Number(row.reserved_bytes), 0);

  const worker = currentPdfWorker();
  assert.ok(worker, "Linux process identity is available for local restart recovery");
  const lost = randomUUID();
  await isolated.query(`INSERT INTO pdf_export_jobs
    (id,user_id,session_id,state,runner,object_path,reserved_bytes,payload,expires_at)
    VALUES ($1,'lost-worker-fixture',1,'running','old-attempt',$2,100,$3,now()+interval '1 hour')`,
  [lost, key, { worker: { ...worker, start: "not-the-current-process-start" } }]);
  await repo.cleanup();
  row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [lost])).rows[0];
  assert.equal(row.state, "failed");
  assert.equal(row.payload.failure.code, "PDF_EXPORT_INTERRUPTED");
  assert.equal(Number(row.reserved_bytes), 0, "verified dead local worker is recovered after confirmed object cleanup");

  const remote = randomUUID();
  await isolated.query(`INSERT INTO pdf_export_jobs
    (id,user_id,session_id,state,runner,reserved_bytes,payload,expires_at)
    VALUES ($1,'unknown-worker-fixture',1,'running','remote-attempt',100,$2,now()-interval '1 hour')`,
  [remote, { worker: { ...worker, namespace: "different-unverified-namespace" } }]);
  await repo.cleanup();
  row = (await isolated.query("SELECT * FROM pdf_export_jobs WHERE id=$1", [remote])).rows[0];
  assert.equal(row.state, "cancelling");
  assert.equal(Number(row.reserved_bytes), 100, "a stale heartbeat/deadline is not proof of remote worker termination");

  await isolated.query(`INSERT INTO pdf_export_jobs
    (id,user_id,session_id,state,object_path,stored_bytes,expires_at)
    VALUES ($1,'quota-owner',1,'ready',$2,1000,now()+interval '1 hour')`, [randomUUID(), key]);
  const contenders = [randomUUID(), randomUUID()];
  for (const contender of contenders) {
    assert.ok(await repo.create(contender, "quota-owner", 1, { quality: "full" }));
    assert.ok(await repo.begin(contender, `/fixture/private/pdf-exports/${contender}.pdf`));
  }
  const reservations = await Promise.allSettled(contenders.map(contender => repo.reserve(contender, PDF_MAX_OUTPUT_BYTES)));
  assert.equal(reservations.filter(result => result.status === "fulfilled").length, 1,
    "two writers cannot race past the 40 GB account ceiling with retained output already present");
  const usage = (await isolated.query(`SELECT sum(stored_bytes+reserved_bytes)::text AS bytes
    FROM pdf_export_jobs WHERE user_id='quota-owner'`)).rows[0];
  assert.equal(Number(usage.bytes), PDF_MAX_OUTPUT_BYTES + 1000);
  for (const contender of contenders) await repo.stopped(contender, null, true);
  await repo.cleanup();
  const remainingCharge = (await isolated.query(`SELECT sum(stored_bytes+reserved_bytes)::text AS bytes
    FROM pdf_export_jobs WHERE user_id='quota-owner'`)).rows[0];
  assert.equal(Number(remainingCharge.bytes), 1000, "only actual retained output remains after confirmed partial cleanup");
});

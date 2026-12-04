import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { ObjectStorageService, objectStorageClient, signObjectURL } from "../replit_integrations/object_storage/objectStorage";
import { PDF_EXPORT_FAILURE_CODES } from "../../shared/pdf-export-errors";
import { createCancellableObjectStorageClient } from "../replit_integrations/object_storage/objectStorageClient.mjs";

export const PDF_MAX_OUTPUT_BYTES = 20_000_000_000;
export const PDF_WRITE_WINDOW_BYTES = 1024 * 1024;

export class PdfOutputError extends Error {
  constructor(public readonly code: "PDF_EXPORT_TOO_LARGE" | "PDF_EXPORT_STORAGE" | "PDF_EXPORT_INTERRUPTED") {
    super(code);
  }
}

export function checkPdfOutputBytes(total: number): void {
  if (!Number.isSafeInteger(total) || total < 0 || total > PDF_MAX_OUTPUT_BYTES) {
    throw new PdfOutputError(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_TOO_LARGE);
  }
}

export function privatePdfPath(): string {
  const root = new ObjectStorageService().getPrivateObjectDir().replace(/\/+$/, "");
  return `${root}/pdf-exports/${randomUUID()}.pdf`;
}

function objectFile(key: string, client = objectStorageClient) {
  const match = /^\/?([^/]+)\/((?:.*\/)?pdf-exports\/[^/]+\.pdf)$/.exec(key);
  if (!match) throw new Error("Invalid private PDF object");
  return client.bucket(match[1]).file(match[2]);
}

// Injectable provider boundary, just like pdfCloudPhotos; no production fallback.
export const pdfOutputStorage = {
  key: privatePdfPath,
  client: (signal?: AbortSignal) => createCancellableObjectStorageClient(signal),
  open(key: string, filename: string, cancellation?: AbortSignal): Writable {
    const operation = new AbortController();
    const signal = cancellation ? AbortSignal.any([cancellation, operation.signal]) : operation.signal;
    let destination: Writable | undefined;
    const proxy = new Writable({
      highWaterMark: 64 * 1024,
      construct(callback) {
        void pdfOutputStorage.client(signal).then(client => {
          signal?.throwIfAborted();
          const file = objectFile(key, client);
          file.interceptors.push({ request: options => ({
            ...options, signal, timeout: 60_000,
            // The SDK replaces request.signal for body requests and may close
            // its outer Writable without cancelling that HTTP body. Apply the
            // operation signal at the final adapter boundary as well.
            adapter: (request: any, send: (request: any) => Promise<any>) =>
              send({ ...request, signal }),
          // The SDK invokes this decorator with {} before adding the URL;
          // its published return type incorrectly requires an existing URI.
          } as any) });
          destination = file.createWriteStream({
            resumable: true, chunkSize: PDF_WRITE_WINDOW_BYTES, validation: "crc32c",
            metadata: {
              contentType: "application/pdf", cacheControl: "private, no-store",
              contentDisposition: `attachment; filename="${filename.replace(/[^a-zA-Z0-9 ._'()-]/g, "_")}"`,
            },
          });
          destination.on("error", () => proxy.destroy(new PdfOutputError("PDF_EXPORT_STORAGE")));
          callback();
        }).catch(() => callback(new PdfOutputError("PDF_EXPORT_STORAGE")));
      },
      write(chunk, encoding, callback) { destination!.write(chunk, encoding, callback); },
      final(callback) { destination!.end(callback); },
      destroy(error, callback) {
        operation.abort();
        if (!destination || destination.closed) { callback(error); return; }
        destination.once("close", () => callback(error));
        destination.destroy(error ?? undefined);
      },
    });
    return proxy;
  },
  async verify(key: string, bytes: number, cancellation?: AbortSignal): Promise<void> {
    const signal = cancellation ? AbortSignal.any([cancellation, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    const file = objectFile(key);
    const url = await signObjectURL({ bucketName: file.bucket.name, objectName: file.name, method: "HEAD", ttlSec: 60, signal });
    const response = await fetch(url, { method: "HEAD", signal, redirect: "error" });
    if (!response.ok || Number(response.headers.get("content-length")) !== bytes ||
      response.headers.get("content-type")?.split(";")[0] !== "application/pdf") throw new PdfOutputError("PDF_EXPORT_STORAGE");
  },
  async remove(key: string): Promise<void> {
    const signal = AbortSignal.timeout(10_000);
    const file = objectFile(key);
    const url = await signObjectURL({ bucketName: file.bucket.name, objectName: file.name, method: "DELETE", ttlSec: 60, signal });
    const response = await fetch(url, { method: "DELETE", signal, redirect: "error" });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new PdfOutputError("PDF_EXPORT_STORAGE");
  },
  async grant(key: string): Promise<string> {
    const file = objectFile(key);
    return signObjectURL({ bucketName: file.bucket.name, objectName: file.name, method: "GET", ttlSec: 900,
      signal: AbortSignal.timeout(10_000) });
  },
};

/** Sequential, bounded transfer: accounting happens BEFORE each write. */
export function startPdfOutput(
  source: NodeJS.ReadableStream,
  destination: Writable,
  signal: AbortSignal,
  reserve: (bytes: number) => Promise<void>,
) {
  let bytes = 0;
  const sink = new Writable({
    highWaterMark: 64 * 1024,
    write(chunk: Buffer, _encoding, callback) {
      const next = bytes + chunk.length;
      void (async () => {
        signal.throwIfAborted();
        checkPdfOutputBytes(next);
        await reserve(next);
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          destination.write(chunk, error => error ? reject(error) : resolve());
        }).catch(() => { throw new PdfOutputError("PDF_EXPORT_STORAGE"); });
        bytes = next;
      })().then(() => callback(), error => callback(error));
    },
    final(callback) {
      destination.end((error?: Error | null) => callback(error ? new PdfOutputError("PDF_EXPORT_STORAGE") : undefined));
    },
    destroy(error, callback) {
      if (destination.closed) { callback(error); return; }
      destination.once("close", () => callback(error));
      destination.destroy(error ?? undefined);
    },
  });
  // Propagate destination errors even during setup/finalization.
  destination.on("error", () => sink.destroy(new PdfOutputError("PDF_EXPORT_STORAGE")));
  const finished = pipeline(source, sink, { signal });
  void finished.catch(() => {});
  return { finished, get bytes() { return bytes; }, sink };
}

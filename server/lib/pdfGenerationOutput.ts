import { setTimeout as delay } from "node:timers/promises";
import type { Readable } from "node:stream";
import { pdfJobRepository } from "./pdfJobRepository";
import { pdfOutputStorage, startPdfOutput, PDF_WRITE_WINDOW_BYTES, PdfOutputError } from "./pdfOutput";

export function pdfGenerationOutput(
  doc: Readable & { pendingImageCount?: number }, job: { id: string; objectPath: string; controller: AbortController; done: number; total: number },
  filename: string,
) {
  const { signal } = job.controller;
  let reserved = 0;
  let destination;
  try { destination = pdfOutputStorage.open(job.objectPath, filename, signal); }
  catch { throw new PdfOutputError("PDF_EXPORT_STORAGE"); }
  const output = startPdfOutput(doc, destination, signal, async bytes => {
    if (bytes <= reserved) return;
    await pdfJobRepository.reserve(job.id, bytes);
    reserved = Math.ceil(bytes / PDF_WRITE_WINDOW_BYTES) * PDF_WRITE_WINDOW_BYTES;
  });
  let failure: unknown;
  void output.finished.catch(error => { failure = error; });
  let lastProgress = 0;
  return {
    ...output,
    get bytes() { return output.bytes; },
    async checkpoint() {
      if (failure) throw failure;
      signal.throwIfAborted();
      // PDFKit's synchronous drawing APIs do not await Readable.push(false).
      // Drain before rendering another photo/page, not only at finalization.
      while (doc.readableLength > 64 * 1024 || output.sink.writableLength > 64 * 1024 || (doc.pendingImageCount ?? 0) > 0) {
        await delay(10, undefined, { signal });
        if (failure) throw failure;
      }
      if (Date.now() - lastProgress > 1000) {
        await pdfJobRepository.progress(job.id, job.done, job.total);
        lastProgress = Date.now();
      }
    },
    async complete() {
      await output.finished;
      signal.throwIfAborted();
      if (output.bytes < 500) throw new PdfOutputError("PDF_EXPORT_STORAGE");
      try { await pdfOutputStorage.verify(job.objectPath, output.bytes, signal); }
      catch { throw new PdfOutputError(signal.aborted ? "PDF_EXPORT_INTERRUPTED" : "PDF_EXPORT_STORAGE"); }
      signal.throwIfAborted();
      await pdfJobRepository.ready(job.id, output.bytes, filename, job.done, job.total);
    },
  };
}

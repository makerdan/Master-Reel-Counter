import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ServerResponse } from "node:http";

const PDF_DOWNLOAD_CHUNK_BYTES = 64 * 1024;

export async function streamPdfDownload(
  response: ServerResponse,
  buffer: Buffer,
  filename: string,
): Promise<void> {
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

  async function* chunks() {
    for (let offset = 0; offset < buffer.length; offset += PDF_DOWNLOAD_CHUNK_BYTES) {
      yield buffer.subarray(offset, Math.min(offset + PDF_DOWNLOAD_CHUNK_BYTES, buffer.length));
    }
  }

  await pipeline(Readable.from(chunks()), response);
}

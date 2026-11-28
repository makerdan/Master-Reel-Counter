import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { signObjectURL } from "../replit_integrations/object_storage/objectStorage";

// Report-only transport. The same deadline signal covers signing, pre-header
// wait and the entire body. Native fetch adds no application retry loop, and
// aborts the real request rather than just a GCS SDK wrapper stream.
export const pdfCloudPhotos = {
  async open(bucketName: string, objectName: string, signal: AbortSignal): Promise<Readable> {
    const url = await signObjectURL({
      bucketName, objectName, method: "GET", ttlSec: 60, signal,
    });
    const response = await fetch(url, { signal, redirect: "error" });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("Report photo object read failed");
    }
    return Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
  },
};

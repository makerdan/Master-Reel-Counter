import PDFDocument from "pdfkit";
import { createRequire } from "node:module";
import path from "node:path";
import { PdfExportBusyError } from "./pdfExportCapacity";

const require = createRequire(path.join(process.cwd(), "package.json"));
const supportedVersion = "0.17.2";

/** PDF 1.5 xref streams use eight-byte offsets, unlike classic ten-digit xrefs. */
export function encodePdfXref(offsets: number[], xrefOffset: number): Buffer {
  const all = [0, ...offsets, xrefOffset];
  const data = Buffer.alloc(all.length * 11);
  all.forEach((offset, index) => {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid PDF object offset");
    const at = index * 11;
    data[at] = index === 0 ? 0 : 1;
    data.writeBigUInt64BE(BigInt(offset), at + 1);
    data.writeUInt16BE(index === 0 ? 65535 : 0, at + 9);
  });
  return data;
}

/**
 * Narrow extension of the pinned PDFKit finalizer. Do not silently inherit an
 * incompatible upstream object lifecycle after dependency upgrades.
 */
export class LargePdfDocument extends PDFDocument {
  private pendingImages = 0;
  get pendingImageCount() { return this.pendingImages; }

  constructor(options: PDFKit.PDFDocumentOptions = {}) {
    if (require("pdfkit/package.json").version !== supportedVersion) {
      throw new Error("PDF writer version changed; large-file compatibility must be verified");
    }
    if (options.bufferPages) throw new Error("Large PDF writer requires streaming pages");
    super({ ...options, bufferPages: false, pdfVersion: "1.7" });
  }

  ref(data: any = {}) {
    const ref = super.ref(data) as any;
    if (data.Type === "XObject" && data.Subtype === "Image") {
      ref.largePdfPendingImage = true;
      this.pendingImages++;
    }
    return ref;
  }

  _refEnd(ref: any) {
    if (ref.largePdfPendingImage) {
      ref.largePdfPendingImage = false;
      this.pendingImages--;
    }
    return (PDFDocument.prototype as any)._refEnd.call(this, ref);
  }

  _write(data: any) {
    // Preserve a finite encoded-output buffer even during synchronous draws.
    if (this.readableLength + (Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data), "binary")) > 60 * 1024 * 1024) {
      throw new PdfExportBusyError();
    }
    return (PDFDocument.prototype as any)._write.call(this, data);
  }

  // PDFKit calls this only after all normal references have ended.
  _finalize() {
    const doc = this as any;
    if (doc._largeXrefFinalizing) return;
    doc._largeXrefFinalizing = true;
    if (doc._security) throw new Error("Large PDF writer does not support PDF encryption");
    const offset = doc._offset;
    const entries = encodePdfXref(doc._offsets, offset);
    const ref = doc.ref({
      Type: "XRef", Size: doc._offsets.length + 1,
      W: [1, 8, 2], Root: doc._root, Info: doc._info,
      ID: [doc._id, doc._id],
    });
    // Creation adds the xref object's own slot. Its offset is already in entries.
    ref.data.Size = doc._offsets.length + 1;
    ref.end(entries);
    doc._write("startxref");
    doc._write(String(offset));
    doc._write("%%EOF");
    doc.push(null);
  }
}

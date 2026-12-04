/**
 * Deferred tiny footer streams give streaming PDFs final page counts without
 * retaining pages or pixel buffers. PDFKit's page content remains streamed.
 */
export function reportPageLabels(doc: PDFKit.PDFDocument, progress: (pages: number) => void) {
  const footers: { ref: any; font: string; height: number }[] = [];
  const add = () => {
    const saved = { x: doc.x, y: doc.y };
    const savedFont = (doc as any)._font.name;
    doc.font("Helvetica");
    const font = (doc as any)._font;
    (doc.page as any).fonts[font.id] = font.ref();
    const ref = doc.ref({});
    (doc.page as any).dictionary.data.Contents = [doc.page.content, ref];
    footers.push({ ref, font: font.id, height: doc.page.height });
    doc.x = saved.x;
    doc.y = saved.y;
    doc.font(savedFont);
    progress(footers.length);
  };
  add();
  doc.on("pageAdded", add);
  return {
    get count() { return footers.length; },
    async finish(checkpoint: () => Promise<void>) {
      doc.removeListener("pageAdded", add);
      for (const [index, { ref, font, height }] of footers.entries()) {
        const text = Buffer.from(`PAGE ${index + 1} OF ${footers.length}`, "ascii").toString("hex");
        // Undo PDFKit's page flip before drawing upright text in PDF space.
        ref.end(`q\n1 0 0 -1 0 ${height} cm\n0.4 0.4 0.4 rg\nBT\n/${font} 6.4 Tf\n1 0 0 1 680 38 Tm\n<${text}> Tj\nET\nQ`);
        await checkpoint();
      }
    },
  };
}

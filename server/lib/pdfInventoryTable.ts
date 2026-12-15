import { PDF_REPORT_THEME as theme } from "./pdfReportTheme";

export type ReportCell = { text: string; corrupted?: boolean };
export type ReportColumn = { header: string; width: number; centered?: boolean };

export function wrappedLines(doc: PDFKit.PDFDocument, text: string, width: number): string[] {
  const lines: string[] = [];
  const safeWidth = Math.max(1, width);
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && doc.widthOfString(`${line} ${word}`) > safeWidth) {
        lines.push(line);
        line = "";
      }
      for (const character of (line ? ` ${word}` : word)) {
        if (line && doc.widthOfString(line + character) > safeWidth) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Streaming continuations split oversized cells, never discard a row or note. */
export async function drawPaginatedInventoryTable(options: {
  doc: PDFKit.PDFDocument;
  entries: any[];
  columns: ReportColumn[];
  cells: (entry: any) => ReportCell[];
  header: (y: number, x: number, width: number, columns: ReportColumn[]) => number;
  addDestination: (id: number, y: number) => void;
  checkpoint: () => Promise<void>;
  startY: number;
}) {
  const { doc, entries, columns, cells, header, addDestination, checkpoint } = options;
  const x0 = 36;
  const width = doc.page.width - 72;
  const bottom = doc.page.height - 50;
  const fontSize = 13;
  const lineHeight = 18;
  const minRowHeight = 26;
  let y = header(options.startY, x0, width, columns);
  const nextPage = () => {
    doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
    doc.font("Helvetica-Bold").fontSize(12).fillColor(theme.accent)
      .text("Found Reels (cont.)", 36, 36, { lineBreak: false });
    y = header(58, x0, width, columns);
  };
  for (const [index, entry] of entries.entries()) {
    await checkpoint();
    const values = cells(entry);
    const lines = values.map((cell, i) => {
      doc.font(cell.corrupted ? "Helvetica-Oblique" : "Helvetica-Bold").fontSize(fontSize);
      return wrappedLines(doc, cell.text, columns[i].width - 6);
    });
    const count = Math.max(1, ...lines.map(value => value.length));
    let offset = 0;
    while (offset < count) {
      await checkpoint();
      if (y + minRowHeight > bottom) nextPage();
      const capacity = Math.max(1, Math.floor((bottom - y - 6) / lineHeight));
      const take = Math.min(capacity, count - offset);
      const height = Math.max(minRowHeight, take * lineHeight + 6);
      if (offset === 0) addDestination(entry.id, y);
      if (index % 2) doc.rect(x0, y, width, height).fill("#fafaf8");
      let x = x0;
      for (const [i, col] of columns.entries()) {
        const cell = values[i];
        doc.font(cell.corrupted ? "Helvetica-Oblique" : "Helvetica-Bold").fontSize(fontSize)
          .fillColor(cell.corrupted ? "#999999" : i === 0 ? theme.accent : "#333333");
        for (let line = 0; line < take; line++) {
          const text = lines[i][offset + line];
          if (text) doc.text(text, x + 3, y + 3 + line * lineHeight, {
            width: col.width - 6, align: col.centered ? "center" : "left", lineBreak: false,
          });
        }
        x += col.width;
      }
      doc.rect(x0, y, width, height).lineWidth(0.5).strokeColor(theme.border).stroke();
      y += height;
      offset += take;
      if (offset < count) nextPage();
    }
  }
  return y;
}

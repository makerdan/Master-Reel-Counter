import type ExcelJS from "exceljs";
import type PDFDocument from "pdfkit";
import {
  compareInventoryRows,
  MAX_INVENTORY_FILE_BYTES,
  parseInventoryBytes,
  summarizeInventoryComparison,
  type ComparedRow,
  type InventoryComparisonSummary,
  type MatchStatus,
  type TallyRowLike,
} from "@shared/inventoryComparison";
import type { SessionInventoryFileInfo } from "./sessionInventoryFiles";

export interface ExportInventoryComparison {
  filename: string;
  uploadedRowCount: number;
  hasReelCountColumn: boolean;
  hasFootageColumn: boolean;
  summary: InventoryComparisonSummary;
  rows: ComparedRow<TallyRowLike>[];
}

export interface LoadSessionInventoryComparisonDeps {
  getFile: (sessionId: number) => Promise<SessionInventoryFileInfo | undefined>;
  readBytes: (objectPath: string) => Promise<Buffer | null>;
  signal?: AbortSignal;
  logError?: (message: string, error?: unknown) => void;
}

export async function loadSessionInventoryComparison(
  sessionId: number,
  tallyRows: TallyRowLike[],
  deps: LoadSessionInventoryComparisonDeps,
): Promise<ExportInventoryComparison | null> {
  deps.signal?.throwIfAborted();
  let file: SessionInventoryFileInfo | undefined;
  try {
    file = await deps.getFile(sessionId);
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    deps.logError?.("Could not load session inventory metadata for export", error);
    return null;
  }

  if (!file) return null;

  deps.signal?.throwIfAborted();
  let bytes: Buffer | null;
  try {
    bytes = await deps.readBytes(file.objectPath);
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    deps.logError?.("Could not read saved session inventory file for export", error);
    return null;
  }

  deps.signal?.throwIfAborted();
  if (!bytes || bytes.length === 0) {
    deps.logError?.("Saved session inventory file is missing or empty for export");
    return null;
  }
  if (bytes.length > MAX_INVENTORY_FILE_BYTES || bytes.length !== file.fileSize) {
    deps.logError?.("Saved session inventory file failed size integrity check for export");
    return null;
  }

  try {
    const parsed = await parseInventoryBytes(
      new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      file.originalFilename,
    );
    if (parsed.rows.length === 0) {
      deps.logError?.("Saved session inventory file contained no usable rows for export");
      return null;
    }

    const rows = compareInventoryRows(tallyRows, parsed, (inv) => ({
      catalog: inv.catalog,
      vendorCode: inv.vendorCode,
      totalReels: 0,
      totalFootage: 0,
    }));

    return {
      filename: file.originalFilename,
      uploadedRowCount: parsed.rows.length,
      hasReelCountColumn: parsed.hasReelCountColumn,
      hasFootageColumn: parsed.hasFootageColumn,
      summary: summarizeInventoryComparison(rows),
      rows,
    };
  } catch (error) {
    if (deps.signal?.aborted) throw error;
    deps.logError?.("Could not parse saved session inventory file for export", error);
    return null;
  }
}

export function formatComparisonStatus(status: MatchStatus): string {
  if (status === "match") return "Match";
  if (status === "discrepancy") return "Discrepancy";
  return "Unmatched";
}

// ─── PDF Inventory Comparison Section ────────────────────────────────────────

export interface RenderPdfInventoryComparisonOptions {
  doc: InstanceType<typeof PDFDocument>;
  comparison: ExportInventoryComparison;
  tableLeft: number;
  pageWidth: number;
  maxY: number;
  headerHeight: number;
  accentHex: string;
  headerBg: string;
  borderColor: string;
  unitLabel: string;
  formatFootage: (feet: number) => string;
  checkpoint: () => Promise<void>;
}

const PDF_STATUS_STYLES: Record<MatchStatus, { rowBg: string; text: string }> = {
  match: { rowBg: "#f0fdf4", text: "#15803d" },
  discrepancy: { rowBg: "#fffbeb", text: "#b45309" },
  unmatched: { rowBg: "#fef2f2", text: "#b91c1c" },
};

export async function renderPdfInventoryComparison(
  opts: RenderPdfInventoryComparisonOptions,
): Promise<number> {
  const {
    doc,
    comparison,
    tableLeft,
    pageWidth,
    maxY,
    headerHeight,
    accentHex,
    headerBg,
    borderColor,
    unitLabel,
    formatFootage,
    checkpoint,
  } = opts;

  doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
  let currentY = 36;

  doc.font("Helvetica-Bold").fontSize(18).fillColor(accentHex)
    .text("Inventory Comparison", tableLeft, currentY);
  currentY += 24;

  doc.font("Helvetica").fontSize(9).fillColor("#666666")
    .text(
      `Source File: ${comparison.filename}  |  ${comparison.uploadedRowCount} inventory rows`,
      tableLeft,
      currentY,
      { width: pageWidth, lineBreak: false, ellipsis: true },
    );
  currentY += 16;

  // Summary count badges
  const badges: { label: string; bg: string; border: string; text: string }[] = [
    { label: `${comparison.summary.matched} Matched`, bg: "#ecfdf5", border: "#86efac", text: "#15803d" },
    { label: `${comparison.summary.discrepancies} Discrepancies`, bg: "#fffbeb", border: "#fcd34d", text: "#b45309" },
    { label: `${comparison.summary.unmatched} Unmatched`, bg: "#fef2f2", border: "#fca5a5", text: "#b91c1c" },
  ];

  let badgeX = tableLeft;
  const badgeH = 18;
  doc.font("Helvetica-Bold").fontSize(8);
  for (const badge of badges) {
    const labelW = doc.widthOfString(badge.label);
    const badgeW = labelW + 16;
    doc.save()
      .roundedRect(badgeX, currentY, badgeW, badgeH, 3)
      .fillAndStroke(badge.bg, badge.border)
      .restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor(badge.text)
      .text(badge.label, badgeX + 8, currentY + 5, { lineBreak: false });
    badgeX += badgeW + 8;
  }
  doc.font("Helvetica");
  currentY += badgeH + 10;

  type ColDef = { header: string; width: number; align: "left" | "center" };
  const rawCols: ColDef[] = comparison.hasReelCountColumn
    ? [
        { header: "Catalog", width: 180, align: "left" },
        { header: "Vendor Code", width: 100, align: "center" },
        { header: "Session Reels", width: 75, align: "center" },
        { header: `Session Footage (${unitLabel})`, width: 95, align: "center" },
        { header: "Inv. Reels", width: 75, align: "center" },
        { header: `Inv. Footage (${unitLabel})`, width: 95, align: "center" },
        { header: "Status", width: 80, align: "center" },
      ]
    : [
        { header: "Catalog", width: 210, align: "left" },
        { header: "Vendor Code", width: 110, align: "center" },
        { header: "Session Reels", width: 85, align: "center" },
        { header: `Session Footage (${unitLabel})`, width: 105, align: "center" },
        { header: `Inv. Footage (${unitLabel})`, width: 105, align: "center" },
        { header: "Status", width: 85, align: "center" },
      ];

  const rawTotalW = rawCols.reduce((sum, col) => sum + col.width, 0);
  const scale = pageWidth / rawTotalW;
  let usedW = 0;
  const cols = rawCols.map((col, idx) => {
    const width = idx === rawCols.length - 1
      ? Math.max(40, pageWidth - usedW)
      : Math.floor(col.width * scale);
    usedW += width;
    return { ...col, width };
  });

  const drawHeader = (y: number): number => {
    doc.rect(tableLeft, y, pageWidth, headerHeight).fill(headerBg);
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#333333");
    let x = tableLeft;
    for (const col of cols) {
      doc.text(col.header, x + 3, y + 4, {
        width: col.width - 6,
        lineBreak: false,
        align: col.align,
        ellipsis: true,
      });
      const tw = Math.min(doc.widthOfString(col.header), col.width - 6);
      const ulX = col.align === "center"
        ? x + 3 + (col.width - 6 - tw) / 2
        : x + 3;
      doc.save()
        .moveTo(ulX, y + 13)
        .lineTo(ulX + tw, y + 13)
        .lineWidth(0.4)
        .strokeColor("#333333")
        .stroke()
        .restore();
      x += col.width;
    }
    doc.font("Helvetica");
    doc.rect(tableLeft, y, pageWidth, headerHeight).strokeColor(borderColor).lineWidth(0.5).stroke();
    return y + headerHeight;
  };

  currentY = drawHeader(currentY);

  const compRowH = 16;
  for (const row of comparison.rows) {
    await checkpoint();
    if (currentY + compRowH > maxY) {
      doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
      currentY = drawHeader(36);
    }

    const style = PDF_STATUS_STYLES[row.status];
    doc.rect(tableLeft, currentY, pageWidth, compRowH).fill(style.rowBg);

    const sessionReelsText = row.totalReels > 0 ? String(row.totalReels) : "—";
    const sessionFootageText = row.totalFootage > 0 ? `${formatFootage(row.totalFootage)} ${unitLabel}` : "—";
    const invFootageText = row.invFootage != null ? `${formatFootage(row.invFootage)} ${unitLabel}` : "—";
    const statusText = formatComparisonStatus(row.status);

    const vals = comparison.hasReelCountColumn
      ? [
          row.catalog,
          row.vendorCode || "—",
          sessionReelsText,
          sessionFootageText,
          row.invReelCount != null ? String(row.invReelCount) : "—",
          invFootageText,
          statusText,
        ]
      : [
          row.catalog,
          row.vendorCode || "—",
          sessionReelsText,
          sessionFootageText,
          invFootageText,
          statusText,
        ];

    const statusColIdx = vals.length - 1;
    const textY = currentY + Math.max(1, (compRowH - 6.5) / 2);
    let x = tableLeft;
    for (let j = 0; j < cols.length; j++) {
      if (j === statusColIdx) {
        doc.font("Helvetica-Bold").fontSize(6.5).fillColor(style.text);
      } else {
        doc.font("Helvetica").fontSize(6.5).fillColor("#333333");
      }
      doc.text(vals[j], x + 3, textY, {
        width: cols[j].width - 6,
        lineBreak: false,
        align: cols[j].align,
        ellipsis: true,
      });
      x += cols[j].width;
    }

    doc.font("Helvetica").fillColor("#333333");
    doc.rect(tableLeft, currentY, pageWidth, compRowH).strokeColor(borderColor).lineWidth(0.5).stroke();
    currentY += compRowH;
  }

  return currentY;
}

// ─── Excel Inventory Comparison Worksheet ────────────────────────────────────

export interface AddExcelInventoryComparisonOptions {
  workbook: ExcelJS.Workbook;
  comparison: ExportInventoryComparison;
  sessionName: string;
  accentHex: string;
  headerBg: string;
  thinBorder: Partial<ExcelJS.Borders>;
  unitLabel: string;
  toDisplayFootage: (feet: number) => number;
  sanitizeString: (value: unknown) => string;
}

const EXCEL_STATUS_STYLES: Record<MatchStatus, { rowBg: string; text: string }> = {
  match: { rowBg: "F0FDF4", text: "15803D" },
  discrepancy: { rowBg: "FFFBEB", text: "B45309" },
  unmatched: { rowBg: "FEF2F2", text: "B91C1C" },
};

export function addExcelInventoryComparisonWorksheet(
  opts: AddExcelInventoryComparisonOptions,
): ExcelJS.Worksheet {
  const {
    workbook,
    comparison,
    sessionName,
    accentHex,
    headerBg,
    thinBorder,
    unitLabel,
    toDisplayFootage,
    sanitizeString,
  } = opts;

  const ws = workbook.addWorksheet("Inventory Comparison", { views: [{ showGridLines: false }] });
  const hasReels = comparison.hasReelCountColumn;

  ws.columns = hasReels
    ? [
        { key: "catalog", width: 24 },
        { key: "vendor", width: 16 },
        { key: "sessionReels", width: 14 },
        { key: "sessionFootage", width: 18 },
        { key: "invReels", width: 14 },
        { key: "invFootage", width: 18 },
        { key: "status", width: 16 },
      ]
    : [
        { key: "catalog", width: 24 },
        { key: "vendor", width: 16 },
        { key: "sessionReels", width: 14 },
        { key: "sessionFootage", width: 18 },
        { key: "invFootage", width: 18 },
        { key: "status", width: 16 },
      ];

  const colCount = ws.columns.length;
  let rowIdx = 1;

  // Header banner
  const titleRow = ws.getRow(rowIdx++);
  titleRow.getCell(1).value = "Inventory Comparison";
  titleRow.getCell(1).font = { size: 16, bold: true, color: { argb: accentHex } };
  ws.mergeCells(titleRow.number, 1, titleRow.number, colCount);

  const sessionRow = ws.getRow(rowIdx++);
  sessionRow.getCell(1).value = sanitizeString(sessionName);
  sessionRow.getCell(1).font = { size: 12, color: { argb: "222222" } };
  ws.mergeCells(sessionRow.number, 1, sessionRow.number, colCount);

  const sourceRow = ws.getRow(rowIdx++);
  sourceRow.getCell(1).value = "Source File:";
  sourceRow.getCell(1).font = { size: 9, bold: true, color: { argb: "000000" } };
  sourceRow.getCell(2).value = sanitizeString(`${comparison.filename} (${comparison.uploadedRowCount} inventory rows)`);
  sourceRow.getCell(2).font = { size: 9, color: { argb: "444444" } };
  ws.mergeCells(sourceRow.number, 2, sourceRow.number, colCount);

  // Summary counts row
  const summaryRow = ws.getRow(rowIdx++);
  summaryRow.height = 19;
  const summaryCells: [number, string, string, string][] = [
    [1, `Matched: ${comparison.summary.matched}`, "15803D", "ECFDF5"],
    [2, `Discrepancies: ${comparison.summary.discrepancies}`, "B45309", "FFFBEB"],
    [3, `Unmatched: ${comparison.summary.unmatched}`, "B91C1C", "FEF2F2"],
  ];
  for (const [col, label, textArgb, bgArgb] of summaryCells) {
    const cell = summaryRow.getCell(col);
    cell.value = label;
    cell.font = { size: 9, bold: true, color: { argb: textArgb } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bgArgb } };
    cell.border = thinBorder;
    cell.alignment = { vertical: "middle", horizontal: "center" };
  }

  // Blank spacer row
  rowIdx++;

  // Table header row
  const headers = hasReels
    ? [
        "Catalog",
        "Vendor Code",
        "Session Reels",
        `Session Footage (${unitLabel})`,
        "Inv. Reels",
        `Inv. Footage (${unitLabel})`,
        "Status",
      ]
    : [
        "Catalog",
        "Vendor Code",
        "Session Reels",
        `Session Footage (${unitLabel})`,
        `Inv. Footage (${unitLabel})`,
        "Status",
      ];

  const headerRow = ws.getRow(rowIdx++);
  headerRow.height = 20;
  headers.forEach((header, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = header;
    cell.font = { size: 9, bold: true, underline: true, color: { argb: "333333" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: headerBg } };
    cell.border = thinBorder;
    cell.alignment = { vertical: "middle", horizontal: idx === 0 ? "left" : "center" };
  });

  const sessionFootageIdx = 3;
  const invFootageIdx = hasReels ? 5 : 4;
  const statusIdx = headers.length - 1;
  const footageNumFmt = `#,##0" ${unitLabel}"`;

  for (const item of comparison.rows) {
    const style = EXCEL_STATUS_STYLES[item.status];
    const r = ws.getRow(rowIdx++);
    r.height = 17;

    const values: (string | number)[] = hasReels
      ? [
          sanitizeString(item.catalog),
          item.vendorCode ? sanitizeString(item.vendorCode) : "—",
          item.totalReels > 0 ? item.totalReels : "—",
          item.totalFootage > 0 ? toDisplayFootage(item.totalFootage) : "—",
          item.invReelCount != null ? item.invReelCount : "—",
          item.invFootage != null ? toDisplayFootage(item.invFootage) : "—",
          formatComparisonStatus(item.status),
        ]
      : [
          sanitizeString(item.catalog),
          item.vendorCode ? sanitizeString(item.vendorCode) : "—",
          item.totalReels > 0 ? item.totalReels : "—",
          item.totalFootage > 0 ? toDisplayFootage(item.totalFootage) : "—",
          item.invFootage != null ? toDisplayFootage(item.invFootage) : "—",
          formatComparisonStatus(item.status),
        ];

    values.forEach((val, idx) => {
      const cell = r.getCell(idx + 1);
      cell.value = val;
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: style.rowBg } };
      cell.alignment = { vertical: "middle", horizontal: idx === 0 ? "left" : "center" };
      if (idx === statusIdx) {
        cell.font = { size: 8.5, bold: true, color: { argb: style.text } };
      } else {
        cell.font = { size: 8.5, color: { argb: "333333" } };
      }
      if ((idx === sessionFootageIdx || idx === invFootageIdx) && typeof val === "number") {
        cell.numFmt = footageNumFmt;
      }
    });
  }

  return ws;
}

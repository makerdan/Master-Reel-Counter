import type ExcelJS from "exceljs";
import type PDFDocument from "pdfkit";
import {
  compareInventoryRows,
  getInventoryVarianceDelta,
  getInventoryVarianceDirection,
  MAX_INVENTORY_FILE_BYTES,
  parseInventoryBytes,
  summarizeInventoryComparison,
  summarizeInventoryVariances,
  type ComparedRow,
  type InventoryComparisonSummary,
  type InventoryRow,
  type InventoryVarianceSummary,
  type MatchStatus,
  type TallyRowLike,
  type VarianceDirection,
} from "@shared/inventoryComparison";
import { toDisplayUnit, type UnitType } from "../unit-conversion";
import type { SessionInventoryFileInfo } from "./sessionInventoryFiles";

export interface ExportInventoryComparison<T extends TallyRowLike = TallyRowLike> {
  filename: string;
  uploadedRowCount: number;
  hasReelCountColumn: boolean;
  hasFootageColumn: boolean;
  summary: InventoryComparisonSummary;
  varianceSummary: InventoryVarianceSummary;
  rows: ComparedRow<T>[];
}

export interface LoadSessionInventoryComparisonDeps {
  getFile: (sessionId: number) => Promise<SessionInventoryFileInfo | undefined>;
  readBytes: (objectPath: string) => Promise<Buffer | null>;
  signal?: AbortSignal;
  logError?: (message: string, error?: unknown) => void;
}

export interface LoadSessionInventoryComparisonOptions<T extends TallyRowLike = TallyRowLike> {
  makeUnmatchedRow?: (inv: InventoryRow) => T;
  filterZeroRows?: boolean;
  sortAlphabetically?: boolean;
}

export function isNonZeroComparisonRow(
  row: Pick<ComparedRow, "totalReels" | "totalFootage" | "invReelCount" | "invFootage">,
): boolean {
  return (
    row.totalReels !== 0 ||
    row.totalFootage !== 0 ||
    (row.invReelCount != null && row.invReelCount !== 0) ||
    (row.invFootage != null && row.invFootage !== 0)
  );
}

export function compareCatalogVendorAlphabetically(a: TallyRowLike, b: TallyRowLike): number {
  const catalogCmp = a.catalog.localeCompare(b.catalog);
  if (catalogCmp !== 0) return catalogCmp;
  return a.vendorCode.localeCompare(b.vendorCode);
}

export async function loadSessionInventoryComparison<T extends TallyRowLike = TallyRowLike>(
  sessionId: number,
  tallyRows: T[],
  deps: LoadSessionInventoryComparisonDeps,
  options?: LoadSessionInventoryComparisonOptions<T>,
): Promise<ExportInventoryComparison<T> | null> {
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

    const makeUnmatchedRow =
      options?.makeUnmatchedRow ??
      ((inv: InventoryRow) =>
        ({
          catalog: inv.catalog,
          vendorCode: inv.vendorCode,
          totalReels: 0,
          totalFootage: 0,
        }) as T);

    let rows = compareInventoryRows(tallyRows, parsed, makeUnmatchedRow);
    if (options?.filterZeroRows) {
      rows = rows.filter(isNonZeroComparisonRow);
    }
    if (options?.sortAlphabetically) {
      rows = [...rows].sort(compareCatalogVendorAlphabetically);
    }

    return {
      filename: file.originalFilename,
      uploadedRowCount: parsed.rows.length,
      hasReelCountColumn: parsed.hasReelCountColumn,
      hasFootageColumn: parsed.hasFootageColumn,
      summary: summarizeInventoryComparison(rows),
      varianceSummary: summarizeInventoryVariances(rows),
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

// ─── Unified PDF Final Results / Session Count Tally Section ─────────────────

export interface PdfTallyLocation {
  text: string;
  color?: string;
  aisle: string;
  section: string;
  destination: string;
}

export interface PdfSessionTallyRow extends TallyRowLike {
  locations: PdfTallyLocation[];
}

export interface PdfUnifiedTallyRow extends PdfSessionTallyRow {
  status?: MatchStatus;
  invReelCount?: number | null;
  invFootage?: number | null;
}

export interface RenderPdfSessionCountTallyOptions {
  doc: InstanceType<typeof PDFDocument>;
  sessionName: string;
  sessionLocation: string | null | undefined;
  activeEntryCount: number;
  totalReels: number;
  totalFootage: number;
  catalogVendorRows: number;
  flaggedNote?: {
    reelCount: number;
    footage: number;
    destination: string;
  } | null;
  rows: PdfUnifiedTallyRow[];
  comparison: ExportInventoryComparison<PdfSessionTallyRow> | null;
  tableLeft: number;
  pageWidth: number;
  maxY: number;
  headerHeight: number;
  rowHeight: number;
  accentHex: string;
  headerBg: string;
  borderColor: string;
  unit: UnitType;
  unitLabel: string;
  formatFootage: (feet: number) => string;
  checkpoint: () => Promise<void>;
}

const pdfLocationCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function sortPdfTallyLocations(locations: readonly PdfTallyLocation[]): PdfTallyLocation[] {
  return [...locations].sort((a, b) => {
    const aisleCmp = pdfLocationCollator.compare(a.aisle.trim(), b.aisle.trim());
    if (aisleCmp !== 0) return aisleCmp;
    const secCmp = pdfLocationCollator.compare(a.section.trim(), b.section.trim());
    if (secCmp !== 0) return secCmp;
    return pdfLocationCollator.compare(a.text, b.text);
  });
}

function toSignedDisplayUnit(feetDelta: number, unit: UnitType): number {
  if (feetDelta === 0) return 0;
  const converted = toDisplayUnit(Math.abs(feetDelta), unit);
  return feetDelta < 0 ? -converted : converted;
}

function formatSignedNumber(value: number, suffix: string): string {
  const abs = Math.abs(value).toLocaleString();
  if (value > 0) return `+${abs} ${suffix}`;
  if (value < 0) return `-${abs} ${suffix}`;
  return `0 ${suffix}`;
}

function formatSignedReelDelta(reelDelta: number): string {
  const abs = Math.abs(reelDelta);
  const label = abs === 1 ? "reel" : "reels";
  return formatSignedNumber(reelDelta, label);
}

interface VarianceVisualStyle {
  rowBg: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  badgeLabel: string;
  deltaText: string | null;
}

function getVarianceVisualStyle(
  row: PdfUnifiedTallyRow,
  hasReelCountColumn: boolean,
  unit: UnitType,
  unitLabel: string,
): VarianceVisualStyle {
  const status: MatchStatus = row.status ?? "unmatched";
  const direction: VarianceDirection = getInventoryVarianceDirection({
    status,
    totalFootage: row.totalFootage,
    totalReels: row.totalReels,
    invFootage: row.invFootage,
    invReelCount: row.invReelCount,
  });

  if (status === "match") {
    return {
      rowBg: "#f4f4f5",
      badgeBg: "#e5e7eb",
      badgeBorder: "#d1d5db",
      badgeText: "#4b5563",
      badgeLabel: "Match",
      deltaText: null,
    };
  }

  if (status === "unmatched") {
    return {
      rowBg: "#fef2f2",
      badgeBg: "#ede9fe",
      badgeBorder: "#c4b5fd",
      badgeText: "#5b21b6",
      badgeLabel: "Unmatched",
      deltaText: null,
    };
  }

  const delta = getInventoryVarianceDelta({
    status,
    totalFootage: row.totalFootage,
    totalReels: row.totalReels,
    invFootage: row.invFootage,
    invReelCount: row.invReelCount,
  });
  const displayFootageDelta =
    delta.footageDelta != null ? toSignedDisplayUnit(delta.footageDelta, unit) : null;
  const showReelDelta = hasReelCountColumn && delta.reelDelta != null && delta.reelDelta !== 0;
  const primaryDeltaText =
    displayFootageDelta != null && (displayFootageDelta !== 0 || !showReelDelta)
      ? formatSignedNumber(displayFootageDelta, unitLabel)
      : showReelDelta && delta.reelDelta != null
        ? formatSignedReelDelta(delta.reelDelta)
        : null;
  const secondaryReelDeltaText =
    displayFootageDelta != null && displayFootageDelta !== 0 && showReelDelta && delta.reelDelta != null
      ? formatSignedReelDelta(delta.reelDelta)
      : null;
  const deltaText = primaryDeltaText
    ? secondaryReelDeltaText
      ? `${primaryDeltaText} (${secondaryReelDeltaText})`
      : primaryDeltaText
    : null;

  if (direction === "over") {
    return {
      rowBg: "#f0fdf4",
      badgeBg: "#dcfce7",
      badgeBorder: "#86efac",
      badgeText: "#15803d",
      badgeLabel: "Over",
      deltaText,
    };
  }

  if (direction === "under") {
    return {
      rowBg: "#fef2f2",
      badgeBg: "#fee2e2",
      badgeBorder: "#fca5a5",
      badgeText: "#b91c1c",
      badgeLabel: "Under",
      deltaText,
    };
  }

  return {
    rowBg: "#f4f4f5",
    badgeBg: "#e5e7eb",
    badgeBorder: "#d1d5db",
    badgeText: "#4b5563",
    badgeLabel: "Differs",
    deltaText,
  };
}

function drawPillRow(
  doc: InstanceType<typeof PDFDocument>,
  startX: number,
  y: number,
  pills: readonly { label: string; bg: string; border: string; text: string }[],
  height = 17,
): number {
  let x = startX;
  doc.font("Helvetica-Bold").fontSize(7.5);
  for (const pill of pills) {
    const labelW = doc.widthOfString(pill.label);
    const pillW = labelW + 14;
    doc.save()
      .roundedRect(x, y, pillW, height, 3)
      .fillAndStroke(pill.bg, pill.border)
      .restore();
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(pill.text)
      .text(pill.label, x + 7, y + 4.5, { lineBreak: false });
    x += pillW + 7;
  }
  doc.font("Helvetica");
  return y + height;
}

type TallyColKey =
  | "catalog"
  | "vendor"
  | "reels"
  | "footage"
  | "invReels"
  | "invFootage"
  | "variance"
  | "location";

interface TallyColDef {
  key: TallyColKey;
  header: string;
  width: number;
  align: "left" | "center";
}

const PDF_TALLY_LOCATION_FONT_SIZE = 6.5;
const PDF_TALLY_LOCATION_SEPARATOR = ", ";
const PDF_TALLY_LOCATION_GAP = 2;

interface LaidOutPdfTallyLocation {
  item: PdfTallyLocation;
  line: number;
  xOffset: number;
  labelWidth: number;
  separatorText: string | null;
  separatorXOffset: number;
}

function layoutPdfTallyLocations(
  doc: InstanceType<typeof PDFDocument>,
  locations: readonly PdfTallyLocation[],
  maxWidth: number,
): { items: LaidOutPdfTallyLocation[]; lineCount: number } {
  if (locations.length === 0) {
    return { items: [], lineCount: 1 };
  }
  doc.font("Helvetica").fontSize(PDF_TALLY_LOCATION_FONT_SIZE);
  const sepW = doc.widthOfString(PDF_TALLY_LOCATION_SEPARATOR);
  const items: LaidOutPdfTallyLocation[] = [];
  let line = 0;
  let lineX = 0;

  for (let i = 0; i < locations.length; i++) {
    const item = locations[i];
    const hasNext = i < locations.length - 1;
    const labelWidth = doc.widthOfString(item.text);
    const fitWidth = hasNext ? labelWidth + sepW : labelWidth;

    if (lineX > 0 && lineX + fitWidth > maxWidth) {
      line++;
      lineX = 0;
    }

    items.push({
      item,
      line,
      xOffset: lineX,
      labelWidth,
      separatorText: hasNext ? PDF_TALLY_LOCATION_SEPARATOR : null,
      separatorXOffset: lineX + labelWidth,
    });

    lineX += hasNext ? labelWidth + sepW + PDF_TALLY_LOCATION_GAP : labelWidth;
  }

  return { items, lineCount: line + 1 };
}

export async function renderPdfSessionCountTally(
  opts: RenderPdfSessionCountTallyOptions,
): Promise<number> {
  const {
    doc,
    sessionName,
    sessionLocation,
    activeEntryCount,
    totalReels,
    totalFootage,
    catalogVendorRows,
    flaggedNote,
    rows,
    comparison,
    tableLeft,
    pageWidth,
    maxY,
    headerHeight,
    rowHeight,
    accentHex,
    headerBg,
    borderColor,
    unit,
    unitLabel,
    formatFootage,
    checkpoint,
  } = opts;

  doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
  let currentY = 36;

  // Section heading
  doc.font("Helvetica-Bold").fontSize(18).fillColor(accentHex)
    .text("Final Results", tableLeft, currentY);
  currentY += 22;

  // Subtitle
  doc.font("Helvetica").fontSize(9).fillColor("#666666").text(
    `${sessionName}  |  ${sessionLocation || "N/A"}  |  ${activeEntryCount} entries  |  ${formatFootage(totalFootage)} ${unitLabel} total`,
    tableLeft,
    currentY,
    { width: pageWidth, lineBreak: false, ellipsis: true },
  );
  currentY += 13;

  // Clickable orange flagged-reels exclusion note
  if (flaggedNote) {
    const flaggedSummaryNote = `Note: ${flaggedNote.reelCount} flagged reel(s) with ${formatFootage(flaggedNote.footage)} ${unitLabel} excluded from this summary — see Flagged Reels section.`;
    doc.font("Helvetica").fontSize(8).fillColor("#cc4400").text(flaggedSummaryNote, tableLeft, currentY);
    doc.goTo(tableLeft, currentY, doc.widthOfString(flaggedSummaryNote), 14, flaggedNote.destination);
    currentY += 14;
  }
  currentY += 4;

  // Top 3 summary cards
  const cardGap = 8;
  const cardW = (pageWidth - cardGap * 2) / 3;
  const cardH = 32;
  const summaryCards = [
    { label: "Total reels", value: totalReels.toLocaleString() },
    { label: `Total footage (${unitLabel})`, value: formatFootage(totalFootage) },
    { label: "Catalog/vendor rows", value: catalogVendorRows.toLocaleString() },
  ];
  for (let i = 0; i < summaryCards.length; i++) {
    const cardX = tableLeft + i * (cardW + cardGap);
    const card = summaryCards[i];
    doc.save()
      .roundedRect(cardX, currentY, cardW, cardH, 3)
      .fillAndStroke("#f4f4f5", "#d4d4d8")
      .restore();
    doc.font("Helvetica").fontSize(7.5).fillColor("#666666")
      .text(card.label, cardX + 8, currentY + 5, { width: cardW - 16, lineBreak: false, ellipsis: true });
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111827")
      .text(card.value, cardX + 8, currentY + 15, { width: cardW - 16, lineBreak: false, ellipsis: true });
  }
  doc.font("Helvetica");
  currentY += cardH + 8;

  // Conditional variance stat pills + inventory comparison metadata & summary pills
  if (comparison) {
    currentY = drawPillRow(doc, tableLeft, currentY, [
      {
        label: `Positive Variances: ${comparison.varianceSummary.positiveVariances.toLocaleString()}`,
        bg: "#dcfce7",
        border: "#86efac",
        text: "#15803d",
      },
      {
        label: `Negative Variances: ${comparison.varianceSummary.negativeVariances.toLocaleString()}`,
        bg: "#fee2e2",
        border: "#fca5a5",
        text: "#b91c1c",
      },
      {
        label: `Matched: ${comparison.varianceSummary.matched.toLocaleString()}`,
        bg: "#f3f4f6",
        border: "#d1d5db",
        text: "#4b5563",
      },
    ]);
    currentY += 6;

    doc.font("Helvetica").fontSize(8).fillColor("#555555").text(
      `Inventory Comparison: ${comparison.filename}  ·  ${comparison.uploadedRowCount} rows`,
      tableLeft,
      currentY,
      { width: pageWidth, lineBreak: false, ellipsis: true },
    );
    currentY += 12;

    currentY = drawPillRow(doc, tableLeft, currentY, [
      {
        label: `${comparison.summary.matched} matched`,
        bg: "#ecfdf5",
        border: "#86efac",
        text: "#15803d",
      },
      {
        label: `${comparison.summary.discrepancies} discrepancies`,
        bg: "#fffbeb",
        border: "#fcd34d",
        text: "#b45309",
      },
      {
        label: `${comparison.summary.unmatched} unmatched`,
        bg: "#ede9fe",
        border: "#c4b5fd",
        text: "#5b21b6",
      },
    ]);
    currentY += 8;
  }

  // Unified table column definitions
  const rawCols: TallyColDef[] = comparison
    ? comparison.hasReelCountColumn
      ? [
          { key: "catalog", header: "Catalog", width: 112, align: "left" },
          { key: "vendor", header: "Vendor", width: 58, align: "left" },
          { key: "reels", header: "# of Reels", width: 46, align: "center" },
          { key: "footage", header: `Total Footage Found (${unitLabel})`, width: 102, align: "center" },
          { key: "invReels", header: "Inv. Reels", width: 48, align: "center" },
          { key: "invFootage", header: `Inv. Footage (${unitLabel})`, width: 78, align: "center" },
          { key: "variance", header: "Variance", width: 112, align: "center" },
          { key: "location", header: "Location", width: 164, align: "left" },
        ]
      : [
          { key: "catalog", header: "Catalog", width: 122, align: "left" },
          { key: "vendor", header: "Vendor", width: 64, align: "left" },
          { key: "reels", header: "# of Reels", width: 50, align: "center" },
          { key: "footage", header: `Total Footage Found (${unitLabel})`, width: 104, align: "center" },
          { key: "invFootage", header: `Inv. Footage (${unitLabel})`, width: 84, align: "center" },
          { key: "variance", header: "Variance", width: 116, align: "center" },
          { key: "location", header: "Location", width: 180, align: "left" },
        ]
    : [
        { key: "catalog", header: "Catalog", width: 160, align: "left" },
        { key: "vendor", header: "Vendor", width: 95, align: "left" },
        { key: "reels", header: "# of Reels", width: 65, align: "center" },
        { key: "footage", header: `Total Footage Found (${unitLabel})`, width: 125, align: "center" },
        { key: "location", header: "Location", width: 275, align: "left" },
      ];

  const rawTotalW = rawCols.reduce((sum, col) => sum + col.width, 0);
  const scale = pageWidth / rawTotalW;
  let usedW = 0;
  const cols = rawCols.map((col, idx) => {
    const width =
      idx === rawCols.length - 1
        ? Math.max(40, pageWidth - usedW)
        : Math.floor(col.width * scale);
    usedW += width;
    return { ...col, width };
  });

  const locationCol = cols.find((col) => col.key === "location")!;
  const varianceCol = cols.find((col) => col.key === "variance");

  const drawHeader = (y: number): number => {
    doc.rect(tableLeft, y, pageWidth, headerHeight).fill(headerBg);
    doc.font("Helvetica-Bold").fontSize(7).fillColor("#333333");
    let x = tableLeft;
    for (const col of cols) {
      doc.text(col.header, x + 3, y + 5, {
        width: col.width - 6,
        lineBreak: false,
        align: col.align,
        ellipsis: true,
      });
      const tw = Math.min(doc.widthOfString(col.header), col.width - 6);
      const ulX =
        col.align === "center"
          ? x + 3 + (col.width - 6 - tw) / 2
          : x + 3;
      doc.save()
        .moveTo(ulX, y + 13.5)
        .lineTo(ulX + tw, y + 13.5)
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

  const locLineH = 7.5;
  const badgeH = 11;

  for (let i = 0; i < rows.length; i++) {
    await checkpoint();
    const row = rows[i];
    const sortedLocations = sortPdfTallyLocations(row.locations);
    const locationLayout = layoutPdfTallyLocations(doc, sortedLocations, locationCol.width - 6);
    const locLines = locationLayout.lineCount;

    const varianceStyle = comparison
      ? getVarianceVisualStyle(row, comparison.hasReelCountColumn, unit, unitLabel)
      : null;

    let varianceStacked = false;
    let varianceMinH = rowHeight;
    if (varianceStyle && varianceCol) {
      doc.font("Helvetica-Bold").fontSize(6);
      const badgeW = doc.widthOfString(varianceStyle.badgeLabel) + 8;
      if (varianceStyle.deltaText) {
        const deltaW = doc.widthOfString(varianceStyle.deltaText);
        if (badgeW + 4 + deltaW > varianceCol.width - 6) {
          varianceStacked = true;
          varianceMinH = Math.max(rowHeight, badgeH + 11);
        }
      }
    }

    const actualRowH = Math.max(rowHeight, locLines * locLineH + 7, varianceMinH);

    if (currentY + actualRowH > maxY) {
      doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
      currentY = drawHeader(36);
    }

    // Row background tint
    if (varianceStyle) {
      doc.rect(tableLeft, currentY, pageWidth, actualRowH).fill(varianceStyle.rowBg);
    } else if (i % 2 === 1) {
      doc.rect(tableLeft, currentY, pageWidth, actualRowH).fill("#fafaf8");
    }

    const singleLineY = currentY + Math.max(1, (actualRowH - 6.5) / 2);
    let x = tableLeft;

    for (const col of cols) {
      const cellInnerW = col.width - 6;
      if (col.key === "catalog") {
        if (row.catalog === "(uncataloged)") {
          doc.font("Helvetica-Oblique").fontSize(6.5).fillColor("#6b7280");
        } else {
          doc.font("Helvetica").fontSize(6.5).fillColor("#333333");
        }
        doc.text(row.catalog, x + 3, singleLineY, {
          width: cellInnerW,
          lineBreak: false,
          align: col.align,
          ellipsis: true,
        });
      } else if (col.key === "vendor") {
        doc.font("Helvetica").fontSize(6.5).fillColor("#555555");
        doc.text(row.vendorCode || "—", x + 3, singleLineY, {
          width: cellInnerW,
          lineBreak: false,
          align: col.align,
          ellipsis: true,
        });
      } else if (col.key === "reels") {
        doc.font("Helvetica").fontSize(6.5).fillColor("#333333");
        doc.text(row.totalReels > 0 ? String(row.totalReels) : "—", x + 3, singleLineY, {
          width: cellInnerW,
          lineBreak: false,
          align: col.align,
          ellipsis: true,
        });
      } else if (col.key === "footage") {
        doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#333333");
        doc.text(
          row.totalFootage > 0 ? `${formatFootage(row.totalFootage)} ${unitLabel}` : "—",
          x + 3,
          singleLineY,
          {
            width: cellInnerW,
            lineBreak: false,
            align: col.align,
            ellipsis: true,
          },
        );
      } else if (col.key === "invReels") {
        doc.font("Helvetica").fontSize(6.5).fillColor("#555555");
        doc.text(row.invReelCount != null ? String(row.invReelCount) : "—", x + 3, singleLineY, {
          width: cellInnerW,
          lineBreak: false,
          align: col.align,
          ellipsis: true,
        });
      } else if (col.key === "invFootage") {
        doc.font("Helvetica").fontSize(6.5).fillColor("#555555");
        doc.text(
          row.invFootage != null ? `${formatFootage(row.invFootage)} ${unitLabel}` : "—",
          x + 3,
          singleLineY,
          {
            width: cellInnerW,
            lineBreak: false,
            align: col.align,
            ellipsis: true,
          },
        );
      } else if (col.key === "variance" && varianceStyle) {
        doc.font("Helvetica-Bold").fontSize(6);
        const badgeLabelW = doc.widthOfString(varianceStyle.badgeLabel);
        const badgeW = Math.min(cellInnerW, badgeLabelW + 8);
        if (varianceStyle.deltaText && !varianceStacked) {
          const deltaW = doc.widthOfString(varianceStyle.deltaText);
          const combinedW = badgeW + 4 + deltaW;
          const startX = x + 3 + Math.max(0, (cellInnerW - combinedW) / 2);
          const badgeY = currentY + Math.max(1.5, (actualRowH - badgeH) / 2);
          doc.save()
            .roundedRect(startX, badgeY, badgeW, badgeH, 2.5)
            .fillAndStroke(varianceStyle.badgeBg, varianceStyle.badgeBorder)
            .restore();
          doc.font("Helvetica-Bold").fontSize(6).fillColor(varianceStyle.badgeText)
            .text(varianceStyle.badgeLabel, startX + 4, badgeY + 2.5, { lineBreak: false });
          doc.font("Helvetica-Bold").fontSize(6).fillColor(varianceStyle.badgeText)
            .text(varianceStyle.deltaText, startX + badgeW + 4, badgeY + 2.5, {
              width: Math.max(10, x + col.width - 3 - (startX + badgeW + 4)),
              lineBreak: false,
              ellipsis: true,
            });
        } else if (varianceStyle.deltaText && varianceStacked) {
          const badgeX = x + 3 + Math.max(0, (cellInnerW - badgeW) / 2);
          const badgeY = currentY + 2;
          doc.save()
            .roundedRect(badgeX, badgeY, badgeW, badgeH, 2.5)
            .fillAndStroke(varianceStyle.badgeBg, varianceStyle.badgeBorder)
            .restore();
          doc.font("Helvetica-Bold").fontSize(6).fillColor(varianceStyle.badgeText)
            .text(varianceStyle.badgeLabel, badgeX + 4, badgeY + 2.5, { lineBreak: false });
          doc.font("Helvetica-Bold").fontSize(5.8).fillColor(varianceStyle.badgeText)
            .text(varianceStyle.deltaText, x + 3, badgeY + badgeH + 2, {
              width: cellInnerW,
              align: "center",
              lineBreak: false,
              ellipsis: true,
            });
        } else {
          const badgeX = x + 3 + Math.max(0, (cellInnerW - badgeW) / 2);
          const badgeY = currentY + Math.max(1.5, (actualRowH - badgeH) / 2);
          doc.save()
            .roundedRect(badgeX, badgeY, badgeW, badgeH, 2.5)
            .fillAndStroke(varianceStyle.badgeBg, varianceStyle.badgeBorder)
            .restore();
          doc.font("Helvetica-Bold").fontSize(6).fillColor(varianceStyle.badgeText)
            .text(varianceStyle.badgeLabel, badgeX + 4, badgeY + 2.5, { lineBreak: false });
        }
      } else if (col.key === "location") {
        if (locationLayout.items.length === 0) {
          doc.font("Helvetica").fontSize(PDF_TALLY_LOCATION_FONT_SIZE).fillColor("#6b7280");
          doc.text("—", x + 3, singleLineY, {
            width: cellInnerW,
            lineBreak: false,
            align: "left",
          });
        } else {
          const locCellX = x + 3;
          const locCellY = currentY + 4;
          doc.font("Helvetica").fontSize(PDF_TALLY_LOCATION_FONT_SIZE);
          for (const laidOut of locationLayout.items) {
            const drawX = locCellX + laidOut.xOffset;
            const drawY = locCellY + laidOut.line * locLineH;
            const linkColor = laidOut.item.color || "#333333";

            doc.fillColor(linkColor);
            doc.text(laidOut.item.text, drawX, drawY, { lineBreak: false, continued: false });
            doc.goTo(drawX, drawY, laidOut.labelWidth, locLineH, laidOut.item.destination);
            doc.save()
              .moveTo(drawX, drawY + locLineH - 1)
              .lineTo(drawX + laidOut.labelWidth, drawY + locLineH - 1)
              .lineWidth(0.35)
              .strokeColor(linkColor)
              .stroke()
              .restore();

            if (laidOut.separatorText) {
              doc.fillColor("#555555");
              doc.text(laidOut.separatorText, locCellX + laidOut.separatorXOffset, drawY, {
                lineBreak: false,
                continued: false,
              });
            }
          }
        }
      }

      x += col.width;
    }

    doc.font("Helvetica").fillColor("#333333");
    doc.rect(tableLeft, currentY, pageWidth, actualRowH).strokeColor(borderColor).lineWidth(0.5).stroke();
    currentY += actualRowH;
  }

  // GRAND TOTAL row
  if (currentY + rowHeight + 6 > maxY) {
    doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
    currentY = drawHeader(36);
  }
  currentY += 6;
  doc.rect(tableLeft, currentY, pageWidth, rowHeight).fill(headerBg);
  doc.font("Helvetica-Bold").fontSize(7).fillColor("#333333");
  let tx = tableLeft;
  for (const col of cols) {
    let val = "";
    if (col.key === "catalog") val = "GRAND TOTAL";
    else if (col.key === "reels") val = `${totalReels} reels`;
    else if (col.key === "footage") val = `${formatFootage(totalFootage)} total ${unitLabel}`;
    else if (col.key === "location") val = `${catalogVendorRows} total catalogs`;
    if (val) {
      doc.text(val, tx + 3, currentY + 4, {
        width: col.width - 6,
        lineBreak: false,
        align: col.align,
        ellipsis: true,
      });
    }
    tx += col.width;
  }
  doc.font("Helvetica");
  doc.rect(tableLeft, currentY, pageWidth, rowHeight).strokeColor("#000000").lineWidth(1.5).stroke();
  currentY += rowHeight;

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

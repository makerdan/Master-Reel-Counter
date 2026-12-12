// Shared dependency-free spreadsheet parsing and inventory comparison for both
// browser (Final Results tab) and Node server (PDF / Excel exports).
// Supports .xlsx, .ods, .csv, .tsv, and .txt with strict file, decompressed XML,
// row, and repeated-cell bounds.
import { FEET_PER_METER } from "./unit-conversion";

export const MAX_INVENTORY_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_ZIP_ENTRIES = 2_000;
export const MAX_XML_ENTRY_BYTES = 20 * 1024 * 1024; // 20 MB per XML file
export const MAX_TOTAL_DECOMPRESSED_BYTES = 30 * 1024 * 1024; // 30 MB total
export const MAX_SPREADSHEET_ROWS = 50_000;
export const MAX_SPREADSHEET_COLS = 256;

export const SUPPORTED_INVENTORY_EXTENSIONS = [".xlsx", ".ods", ".csv", ".tsv", ".txt"] as const;

export const INVENTORY_FILE_ACCEPT =
  ".xlsx,.ods,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet,text/csv,text/tab-separated-values,text/plain";

export interface TallyRowLike {
  catalog: string;
  vendorCode: string;
  totalReels: number;
  totalFootage: number;
}

export interface InventoryRow {
  catalog: string;
  vendorCode: string;
  reelCount: number | null;
  footage: number | null;
}

export interface ParsedInventorySheet {
  rows: InventoryRow[];
  hasReelCountColumn: boolean;
  hasFootageColumn: boolean;
}

export type MatchStatus = "match" | "discrepancy" | "unmatched";

export type VarianceDirection = "neutral" | "over" | "under" | "unmatched";

export type ComparedRow<T extends TallyRowLike = TallyRowLike> = T & {
  status: MatchStatus;
  invReelCount?: number | null;
  invFootage?: number | null;
};

export interface InventoryComparisonSummary {
  matched: number;
  discrepancies: number;
  unmatched: number;
}

export interface InventoryVarianceSummary {
  positiveVariances: number;
  negativeVariances: number;
  matched: number;
}

export interface InventoryVarianceDelta {
  footageDelta: number | null;
  reelDelta: number | null;
}

export type InventoryFilter = "all" | "issues" | "over" | "under" | "unmatched" | "matched";

export type InventorySort = "catalog" | "issues" | "location";

export interface TallyLocationLike {
  aisle: string;
  section: string;
}

export type FilterableComparedRow<T extends TallyRowLike = TallyRowLike> = ComparedRow<T> & {
  locations?: readonly TallyLocationLike[];
};

export interface InventoryFilterCounts {
  all: number;
  issues: number;
  over: number;
  under: number;
  unmatched: number;
  matched: number;
}

export function getInventoryVarianceDirection(
  row: Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">,
): VarianceDirection {
  if (row.status === "match") return "neutral";
  if (row.status === "unmatched") return "unmatched";

  if (row.invFootage != null && !numbersEqual(row.totalFootage, row.invFootage)) {
    return row.totalFootage > row.invFootage ? "over" : "under";
  }

  if (row.invReelCount != null && !numbersEqual(row.totalReels, row.invReelCount)) {
    return row.totalReels > row.invReelCount ? "over" : "under";
  }

  if (row.invFootage == null && !numbersEqual(row.totalFootage, 0)) {
    return row.totalFootage > 0 ? "over" : "under";
  }

  if (row.invReelCount == null && !numbersEqual(row.totalReels, 0)) {
    return row.totalReels > 0 ? "over" : "under";
  }

  return "neutral";
}

function normalizeDelta(value: number): number {
  return Math.abs(value) <= FLOAT_EPSILON ? 0 : value;
}

export function getInventoryVarianceDelta(
  row: Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">,
): InventoryVarianceDelta {
  let footageDelta: number | null = null;
  if (row.invFootage != null) {
    footageDelta = normalizeDelta(row.totalFootage - row.invFootage);
  } else if (
    (row.status === "discrepancy" || row.status === "unmatched") &&
    !numbersEqual(row.totalFootage, 0)
  ) {
    footageDelta = normalizeDelta(row.totalFootage);
  }

  let reelDelta: number | null = null;
  if (row.invReelCount != null) {
    reelDelta = normalizeDelta(row.totalReels - row.invReelCount);
  } else if (
    row.invReelCount === null &&
    row.status === "discrepancy" &&
    !numbersEqual(row.totalReels, 0)
  ) {
    reelDelta = normalizeDelta(row.totalReels);
  }

  return { footageDelta, reelDelta };
}

export function summarizeInventoryComparison(
  rows: readonly Pick<ComparedRow, "status">[],
): InventoryComparisonSummary {
  let matched = 0;
  let discrepancies = 0;
  let unmatched = 0;
  for (const row of rows) {
    if (row.status === "match") matched++;
    else if (row.status === "discrepancy") discrepancies++;
    else unmatched++;
  }
  return { matched, discrepancies, unmatched };
}

export function summarizeInventoryVariances(
  rows: readonly Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">[],
): InventoryVarianceSummary {
  let positiveVariances = 0;
  let negativeVariances = 0;
  let matched = 0;
  for (const row of rows) {
    if (row.status === "match") {
      matched++;
    } else if (row.status === "discrepancy") {
      const direction = getInventoryVarianceDirection(row);
      if (direction === "over") positiveVariances++;
      else if (direction === "under") negativeVariances++;
    }
  }
  return { positiveVariances, negativeVariances, matched };
}

export function getInventoryFilterCounts(
  rows: readonly Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">[],
): InventoryFilterCounts {
  const counts: InventoryFilterCounts = {
    all: rows.length,
    issues: 0,
    over: 0,
    under: 0,
    unmatched: 0,
    matched: 0,
  };
  for (const row of rows) {
    if (row.status === "match") {
      counts.matched++;
      continue;
    }
    counts.issues++;
    if (row.status === "unmatched") {
      counts.unmatched++;
    } else {
      const direction = getInventoryVarianceDirection(row);
      if (direction === "over") counts.over++;
      else if (direction === "under") counts.under++;
    }
  }
  return counts;
}

export function matchesInventoryFilter(
  row: Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">,
  filter: InventoryFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "matched") return row.status === "match";
  if (filter === "issues") return row.status !== "match";
  if (filter === "unmatched") return row.status === "unmatched";
  if (row.status !== "discrepancy") return false;
  const direction = getInventoryVarianceDirection(row);
  return filter === "over" ? direction === "over" : direction === "under";
}

export function matchesInventorySearch(
  row: Pick<FilterableComparedRow, "catalog" | "vendorCode" | "locations">,
  rawQuery: string,
): boolean {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return true;
  const terms = trimmed.match(/(?:aisle|section|sec)\s+\S+|\S+/g) ?? [];
  if (terms.length === 0) return true;

  const parts: string[] = [
    row.catalog,
    row.vendorCode,
    row.vendorCode ? `${row.catalog}-${row.vendorCode}` : "",
  ];
  if (row.locations) {
    for (const loc of row.locations) {
      const aisle = loc.aisle.trim();
      const section = loc.section.trim();
      if (aisle) parts.push(aisle, `aisle ${aisle}`);
      if (section) parts.push(section, `sec ${section}`, `section ${section}`);
      if (aisle && section) parts.push(`${aisle}/${section}`, `${aisle} / ${section}`);
    }
  }
  const haystack = parts.join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function compareCatalogVendor(a: TallyRowLike, b: TallyRowLike): number {
  const catalogCmp = a.catalog.localeCompare(b.catalog);
  if (catalogCmp !== 0) return catalogCmp;
  return a.vendorCode.localeCompare(b.vendorCode);
}

function normalizeLocationSortToken(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return String(num).padStart(10, "0");
    }
  }
  return trimmed.toLowerCase();
}

function compareLocationPair(a: TallyLocationLike, b: TallyLocationLike): number {
  const aisleCmp = normalizeLocationSortToken(a.aisle).localeCompare(normalizeLocationSortToken(b.aisle));
  if (aisleCmp !== 0) return aisleCmp;
  return normalizeLocationSortToken(a.section).localeCompare(normalizeLocationSortToken(b.section));
}

function getPrimaryLocation(row: Pick<FilterableComparedRow, "locations">): TallyLocationLike | null {
  if (!row.locations || row.locations.length === 0) return null;
  let best = row.locations[0];
  for (let i = 1; i < row.locations.length; i++) {
    if (compareLocationPair(row.locations[i], best) < 0) {
      best = row.locations[i];
    }
  }
  return best;
}

function getIssuePriorityRank(
  row: Pick<ComparedRow, "status" | "totalFootage" | "totalReels" | "invFootage" | "invReelCount">,
): number {
  if (row.status === "match") return 3;
  if (row.status === "unmatched") return 2;
  const direction = getInventoryVarianceDirection(row);
  if (direction === "under") return 0;
  return 1;
}

export function sortInventoryComparisonRows<T extends FilterableComparedRow>(
  rows: readonly T[],
  sort: InventorySort,
): T[] {
  const sorted = [...rows];
  if (sort === "catalog") {
    sorted.sort(compareCatalogVendor);
    return sorted;
  }

  if (sort === "issues") {
    sorted.sort((a, b) => {
      const rankDiff = getIssuePriorityRank(a) - getIssuePriorityRank(b);
      if (rankDiff !== 0) return rankDiff;
      const deltaA = getInventoryVarianceDelta(a);
      const deltaB = getInventoryVarianceDelta(b);
      const magA = Math.abs(deltaA.footageDelta ?? 0);
      const magB = Math.abs(deltaB.footageDelta ?? 0);
      if (!numbersEqual(magA, magB)) return magB - magA;
      const reelMagA = Math.abs(deltaA.reelDelta ?? 0);
      const reelMagB = Math.abs(deltaB.reelDelta ?? 0);
      if (!numbersEqual(reelMagA, reelMagB)) return reelMagB - reelMagA;
      return compareCatalogVendor(a, b);
    });
    return sorted;
  }

  sorted.sort((a, b) => {
    const locA = getPrimaryLocation(a);
    const locB = getPrimaryLocation(b);
    if (locA && locB) {
      const locCmp = compareLocationPair(locA, locB);
      if (locCmp !== 0) return locCmp;
    } else if (locA) {
      return -1;
    } else if (locB) {
      return 1;
    }
    return compareCatalogVendor(a, b);
  });
  return sorted;
}

export function filterAndSortInventoryRows<T extends FilterableComparedRow>(
  rows: readonly T[],
  options: {
    filter?: InventoryFilter;
    search?: string;
    sort?: InventorySort;
    hideUnmatched?: boolean;
  } = {},
): T[] {
  const { filter = "all", search = "", sort = "catalog", hideUnmatched = false } = options;
  const filtered = rows.filter(
    (row) =>
      (!hideUnmatched || row.status !== "unmatched") &&
      matchesInventoryFilter(row, filter) &&
      matchesInventorySearch(row, search),
  );
  return sortInventoryComparisonRows(filtered, sort);
}

// ─── Column detection & numeric parsing ──────────────────────────────────────

function normalizeHeader(raw: unknown): string {
  return String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function isDescriptionHeader(normalized: string): boolean {
  return (
    normalized === "description" ||
    normalized === "desc" ||
    /\bdescription\b/.test(normalized) ||
    /\bdesc\b/.test(normalized)
  );
}

function matchesHeaderKeyword(header: string, keyword: string): boolean {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`).test(header);
}

function isFootageQuantityHeader(normalized: string): boolean {
  return /\b(?:stock|footage|feet|foot|length|meters?|metres?|ft)\b/.test(normalized);
}

function detectColumn(
  headers: string[],
  keywords: string[],
  options: {
    excludeIndices?: Set<number>;
    ignoreDescription?: boolean;
    excludeHeader?: (normalized: string) => boolean;
  } = {},
): number {
  const { excludeIndices, ignoreDescription = true, excludeHeader } = options;
  const normalized = headers.map(normalizeHeader);

  const isEligible = (idx: number): boolean => {
    if (excludeIndices?.has(idx)) return false;
    const h = normalized[idx];
    if (!h) return false;
    if (ignoreDescription && isDescriptionHeader(h)) return false;
    if (excludeHeader?.(h)) return false;
    return true;
  };

  // Pass 1: exact header match in keyword priority order
  for (const kw of keywords) {
    const idx = normalized.findIndex((h, i) => isEligible(i) && h === kw);
    if (idx !== -1) return idx;
  }

  // Pass 2: match whole terms so short keywords cannot claim unrelated headers.
  for (const kw of keywords) {
    const idx = normalized.findIndex((h, i) => isEligible(i) && matchesHeaderKeyword(h, kw));
    if (idx !== -1) return idx;
  }

  return -1;
}

interface ParsedNumericCell {
  value: number;
  unit: "feet" | "meters" | null;
}

function parseFormattedNumber(raw: string): number | null {
  // Spaces, NBSP, and narrow NBSP are used as thousands grouping separators.
  const cleaned = raw.replace(/[\s\u00A0\u202F]/g, "");
  if (!cleaned) return null;

  const commaCount = (cleaned.match(/,/g) ?? []).length;
  const dotCount = (cleaned.match(/\./g) ?? []).length;
  let normalized = cleaned;

  if (commaCount > 0 && dotCount > 0) {
    // In mixed-separator values, the rightmost separator is decimal and the
    // other separator must form valid three-digit groups.
    const decimalSeparator = cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".") ? "," : ".";
    const groupingSeparator = decimalSeparator === "," ? "." : ",";
    const decimalIndex = cleaned.lastIndexOf(decimalSeparator);
    const integerPart = cleaned.slice(0, decimalIndex);
    const fractionPart = cleaned.slice(decimalIndex + 1);
    const escapedGroupingSeparator = groupingSeparator === "." ? "\\." : ",";
    const isUngroupedInteger = /^[+-]?\d+$/.test(integerPart);
    const isGroupedInteger = new RegExp(
      `^[+-]?\\d{1,3}(?:${escapedGroupingSeparator}\\d{3})+$`,
    ).test(integerPart);
    if (!/^\d+$/.test(fractionPart) || (!isUngroupedInteger && !isGroupedInteger)) return null;
    normalized = `${integerPart.replace(new RegExp(escapedGroupingSeparator, "g"), "")}.${fractionPart}`;
  } else if (commaCount > 0) {
    if (commaCount === 1 && /^[+-]?\d{1,3},\d{3}$/.test(cleaned)) {
      // A three-digit group retains the established US-style interpretation
      // (for example, 1,500 means 1500 rather than 1.5).
      normalized = cleaned.replace(",", "");
    } else if (commaCount === 1 && /^[+-]?\d+,\d+$/.test(cleaned)) {
      normalized = cleaned.replace(",", ".");
    } else if (/^[+-]?\d{1,3}(?:,\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/,/g, "");
    } else {
      // Do not guess when repeated separators do not form valid groups.
      return null;
    }
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseNumericCellValue(raw: unknown): ParsedNumericCell | null {
  if (raw == null) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? { value: raw, unit: null } : null;
  }
  const str = String(raw).replace(/^\uFEFF/, "").trim();
  if (!str) return null;
  const lower = str.toLowerCase();
  if (lower === "-" || lower === "—" || lower === "n/a" || lower === "na") {
    return null;
  }
  const unitMatch = str.match(
    /\s*(linear\s*(?:ft\.?|feet|foot)|lf|ft\.?|feet|foot|meters?|m|['′’])$/i,
  );
  const suffix = unitMatch?.[1]?.toLowerCase();
  const unit =
    suffix && /^(?:meters?|m)$/.test(suffix)
      ? "meters"
      : suffix
        ? "feet"
        : null;
  const withoutUnit = unitMatch ? str.slice(0, unitMatch.index).trim() : str;
  const isAccountingNegative = /^\(.*\)$/.test(withoutUnit);
  const numberText = isAccountingNegative
    ? withoutUnit.slice(1, -1).trim()
    : withoutUnit;
  const parsed = parseFormattedNumber(numberText);
  if (parsed == null) return null;
  return { value: isAccountingNegative ? -Math.abs(parsed) : parsed, unit };
}

function toBaseFeet(value: number): number {
  return Math.round(value * FEET_PER_METER);
}

const INVENTORY_HEADER_KEYWORDS = {
  catalog: ["catalog", "catalog #", "catalog no", "catalog number", "wire type", "category", "part number", "part #", "sku", "item", "wire"],
  vendor: ["vendor code", "vendor_code", "vendorcode", "vendor", "manufacturer", "mfr"],
  reelCount: ["reel count", "reel_count", "reelcount", "reels", "reel qty", "quantity", "qty", "count", "reel"],
  footage: ["total footage", "footage", "stock", "feet", "foot", "length (ft)", "length", "meters", "metres", "ft"],
} as const;

function detectInventoryColumns(headers: string[]) {
  const claimed = new Set<number>();
  const catalogIdx = detectColumn(headers, [...INVENTORY_HEADER_KEYWORDS.catalog], {
    excludeIndices: claimed,
  });
  if (catalogIdx >= 0) claimed.add(catalogIdx);

  const vendorIdx = detectColumn(headers, [...INVENTORY_HEADER_KEYWORDS.vendor], {
    excludeIndices: claimed,
  });
  if (vendorIdx >= 0) claimed.add(vendorIdx);

  const reelIdx = detectColumn(headers, [...INVENTORY_HEADER_KEYWORDS.reelCount], {
    excludeIndices: claimed,
    excludeHeader: isFootageQuantityHeader,
  });
  if (reelIdx >= 0) claimed.add(reelIdx);

  const footageIdx = detectColumn(headers, [...INVENTORY_HEADER_KEYWORDS.footage], {
    excludeIndices: claimed,
  });

  return { catalogIdx, vendorIdx, reelIdx, footageIdx };
}

const HEADER_SCAN_NON_EMPTY_ROWS = 30;

function findInventoryHeaderRow(rows: unknown[][]): number {
  const nonEmptyRows: number[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!Array.isArray(row) || !row.some((cell) => cell != null && String(cell).replace(/^\uFEFF/, "").trim() !== "")) {
      continue;
    }
    nonEmptyRows.push(index);
    if (nonEmptyRows.length >= HEADER_SCAN_NON_EMPTY_ROWS) break;
  }
  if (nonEmptyRows.length === 0) return -1;

  const firstNonEmptyRowIdx = nonEmptyRows[0];
  let bestRowIdx = firstNonEmptyRowIdx;
  let bestScore = -1;

  for (const rowIdx of nonEmptyRows) {
    const headers = rows[rowIdx].map((cell) => String(cell ?? "").replace(/^\uFEFF/, ""));
    const detected = detectInventoryColumns(headers);
    const score = [detected.catalogIdx, detected.vendorIdx, detected.reelIdx, detected.footageIdx]
      .filter((index) => index >= 0).length;
    if (score > bestScore) {
      bestScore = score;
      bestRowIdx = rowIdx;
    }
  }

  // A row with no recognizable inventory headers is not a better candidate.
  return bestScore > 0 ? bestRowIdx : firstNonEmptyRowIdx;
}

export function parseNumericCell(raw: unknown): number | null {
  const parsed = parseNumericCellValue(raw);
  if (!parsed) return null;
  return parsed.unit === "meters" ? toBaseFeet(parsed.value) : parsed.value;
}

export function parseInventorySheet(rows: unknown[][]): ParsedInventorySheet {
  const headerRowIdx = findInventoryHeaderRow(rows);
  if (headerRowIdx === -1) {
    return { rows: [], hasReelCountColumn: false, hasFootageColumn: false };
  }

  const headerRow = rows[headerRowIdx].map((c) => String(c ?? "").replace(/^\uFEFF/, ""));
  const { catalogIdx: catIdx, vendorIdx, reelIdx, footageIdx } = detectInventoryColumns(headerRow);

  const hasReelCountColumn = reelIdx >= 0;
  const hasFootageColumn = footageIdx >= 0;
  const footageHeader = footageIdx >= 0 ? normalizeHeader(headerRow[footageIdx]) : "";
  const footageHeaderIsMeters = /\b(?:meters?|metres?|m)\b/.test(footageHeader);

  const results: InventoryRow[] = [];
  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row) || row.every((c) => c == null || String(c).trim() === "")) continue;
    const catalog = catIdx >= 0 ? String(row[catIdx] ?? "").trim() : "";
    const vendorCode = vendorIdx >= 0 ? String(row[vendorIdx] ?? "").trim() : "";
    if (!catalog && !vendorCode) continue;

    const reelCount = hasReelCountColumn ? parseNumericCell(row[reelIdx]) : null;
    const parsedFootage = hasFootageColumn ? parseNumericCellValue(row[footageIdx]) : null;
    const footage =
      parsedFootage == null
        ? null
        : parsedFootage.unit === "meters" || (parsedFootage.unit == null && footageHeaderIsMeters)
          ? toBaseFeet(parsedFootage.value)
          : parsedFootage.value;

    results.push({ catalog, vendorCode, reelCount, footage });
  }

  return { rows: results, hasReelCountColumn, hasFootageColumn };
}

// ─── Comparison logic ────────────────────────────────────────────────────────

const FLOAT_EPSILON = 1e-6;

function numbersEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= FLOAT_EPSILON;
}

function makeExactComparisonKey(catalog: string, vendorCode: string): string {
  return `${catalog.trim()}|||${vendorCode.trim()}`;
}

function normalizeFallbackComparisonToken(value: string): string {
  return value.trim().toUpperCase().replace(/0/g, "O");
}

function makeFallbackComparisonKey(catalog: string, vendorCode: string): string {
  return `${normalizeFallbackComparisonToken(catalog)}|||${normalizeFallbackComparisonToken(vendorCode)}`;
}

function buildMatchedComparisonRow<T extends TallyRowLike>(
  row: T,
  inv: InventoryRow,
  inventory: ParsedInventorySheet,
): ComparedRow<T> {
  // Compare reel count only when the uploaded sheet has a reel-count column
  let reelMatch = true;
  if (inventory.hasReelCountColumn) {
    reelMatch = (inv.reelCount ?? 0) === row.totalReels;
  }

  // Compare footage when the uploaded sheet has a footage/stock column (or when no reel column exists)
  let footageMatch = true;
  if (inventory.hasFootageColumn || !inventory.hasReelCountColumn) {
    const invFootageVal = inv.footage ?? 0;
    footageMatch = numbersEqual(invFootageVal, row.totalFootage);
  }

  const status: MatchStatus = reelMatch && footageMatch ? "match" : "discrepancy";
  return {
    ...row,
    status,
    ...(inventory.hasReelCountColumn ? { invReelCount: inv.reelCount } : {}),
    invFootage: inv.footage,
  };
}

export function compareInventoryRows<T extends TallyRowLike>(
  tallyRows: T[],
  inventory: ParsedInventorySheet | null,
  makeUnmatchedRow: (inv: InventoryRow) => T,
): ComparedRow<T>[] {
  if (!inventory) {
    return tallyRows.map((r) => ({ ...r, status: "unmatched" as MatchStatus }));
  }

  const invMap = new Map<string, InventoryRow>();
  for (const inv of inventory.rows) {
    const key = makeExactComparisonKey(inv.catalog, inv.vendorCode);
    const existing = invMap.get(key);
    if (!existing) {
      invMap.set(key, { ...inv });
      continue;
    }

    invMap.set(key, {
      ...existing,
      reelCount:
        existing.reelCount == null
          ? inv.reelCount
          : inv.reelCount == null
            ? existing.reelCount
            : existing.reelCount + inv.reelCount,
      footage:
        existing.footage == null
          ? inv.footage
          : inv.footage == null
            ? existing.footage
            : existing.footage + inv.footage,
    });
  }

  const consumedInvKeys = new Set<string>();
  const unmatchedSessionIndices: number[] = [];
  const result: ComparedRow<T>[] = tallyRows.map((row, index) => {
    const exactKey = makeExactComparisonKey(row.catalog, row.vendorCode);
    const inv = invMap.get(exactKey);
    if (!inv) {
      unmatchedSessionIndices.push(index);
      return { ...row, status: "unmatched" };
    }

    consumedInvKeys.add(exactKey);
    return buildMatchedComparisonRow(row, inv, inventory);
  });

  if (unmatchedSessionIndices.length > 0) {
    const fallbackSessionGroups = new Map<string, number[]>();
    for (const index of unmatchedSessionIndices) {
      const row = tallyRows[index];
      const fallbackKey = makeFallbackComparisonKey(row.catalog, row.vendorCode);
      const group = fallbackSessionGroups.get(fallbackKey);
      if (group) {
        group.push(index);
      } else {
        fallbackSessionGroups.set(fallbackKey, [index]);
      }
    }

    const fallbackInvGroups = new Map<string, Array<{ exactKey: string; inv: InventoryRow }>>();
    for (const [exactKey, inv] of invMap.entries()) {
      if (consumedInvKeys.has(exactKey)) continue;
      const fallbackKey = makeFallbackComparisonKey(inv.catalog, inv.vendorCode);
      const group = fallbackInvGroups.get(fallbackKey);
      if (group) {
        group.push({ exactKey, inv });
      } else {
        fallbackInvGroups.set(fallbackKey, [{ exactKey, inv }]);
      }
    }

    for (const [fallbackKey, sessionIndices] of fallbackSessionGroups.entries()) {
      if (sessionIndices.length !== 1) continue;
      const invCandidates = fallbackInvGroups.get(fallbackKey);
      if (!invCandidates || invCandidates.length !== 1) continue;

      const sessionIndex = sessionIndices[0];
      const { exactKey, inv } = invCandidates[0];
      result[sessionIndex] = buildMatchedComparisonRow(tallyRows[sessionIndex], inv, inventory);
      consumedInvKeys.add(exactKey);
    }
  }

  for (const [exactKey, inv] of invMap.entries()) {
    if (!consumedInvKeys.has(exactKey)) {
      result.push({
        ...makeUnmatchedRow(inv),
        status: "unmatched",
        ...(inventory.hasReelCountColumn ? { invReelCount: inv.reelCount } : {}),
        invFootage: inv.footage,
      });
    }
  }

  return result;
}

// ─── RFC 4180 delimited text parser (CSV / TSV / TXT) ────────────────────────

function detectDelimiter(text: string): string {
  // Inspect the first non-empty logical line outside double quotes
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  let seenNonWhitespace = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      seenNonWhitespace = true;
    } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (seenNonWhitespace) break;
    } else {
      if (!inQuotes) {
        if (ch === "\t") tabs++;
        else if (ch === ",") commas++;
      }
      if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") {
        seenNonWhitespace = true;
      }
    }
  }

  return tabs > 0 && tabs >= commas ? "\t" : ",";
}

export function parseDelimitedText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  if (!text.trim()) return [];

  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  const pushRow = () => {
    if (row.some((c) => c.trim() !== "")) {
      if (rows.length >= MAX_SPREADSHEET_ROWS) {
        throw new Error(`Spreadsheet exceeds maximum supported limit of ${MAX_SPREADSHEET_ROWS.toLocaleString()} rows.`);
      }
      rows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === delimiter) {
      if (row.length < MAX_SPREADSHEET_COLS) {
        row.push(field);
      }
      field = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      if (row.length < MAX_SPREADSHEET_COLS) {
        row.push(field);
      }
      field = "";
      fieldStarted = false;
      pushRow();
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  if (fieldStarted || field.length > 0 || row.length > 0) {
    if (row.length < MAX_SPREADSHEET_COLS) {
      row.push(field);
    }
    pushRow();
  }

  return rows;
}

// ─── Bounded ZIP reader (pure TS + DecompressionStream) ──────────────────────

interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "");
}

function parseZipDirectory(bytes: Uint8Array): Map<string, ZipEntryMeta> {
  if (bytes.length < 22) {
    throw new Error("Invalid or truncated spreadsheet archive.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minOffset = Math.max(0, bytes.length - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid spreadsheet archive (missing ZIP directory).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64 spreadsheets are not supported.");
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error("Spreadsheet archive contains too many entries.");
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error("Corrupted spreadsheet archive directory.");
  }

  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntryMeta>();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("Corrupted spreadsheet archive entry.");
    }
    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) {
      throw new Error("Corrupted spreadsheet archive entry header.");
    }
    const name = normalizeZipPath(decoder.decode(bytes.subarray(nameStart, nameEnd)));
    entries.set(name, {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos = nameEnd + extraLen + commentLen;
  }

  return entries;
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This environment does not support reading compressed spreadsheet files.");
  }

  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  // Feed compressed bytes and swallow write-side errors when reader aborts early
  const writePromise = (async () => {
    try {
      await writer.write(compressed as BufferSource);
      await writer.close();
    } catch {
      // Stream may be cancelled or errored on corrupt/oversized input; reader will surface the error
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Spreadsheet content exceeds the maximum safe size limit.");
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("maximum safe size")) {
      throw err;
    }
    throw new Error("Spreadsheet archive is corrupted or unreadable.");
  } finally {
    await writePromise;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

class BoundedZipArchive {
  private entries: Map<string, ZipEntryMeta>;
  private totalDecompressed = 0;

  constructor(private bytes: Uint8Array) {
    this.entries = parseZipDirectory(bytes);
  }

  has(path: string): boolean {
    return this.entries.has(normalizeZipPath(path));
  }

  findEntry(predicate: (name: string) => boolean): string | null {
    for (const name of this.entries.keys()) {
      if (predicate(name)) return name;
    }
    return null;
  }

  async readText(path: string): Promise<string> {
    const normalized = normalizeZipPath(path);
    const meta = this.entries.get(normalized);
    if (!meta) {
      throw new Error(`Missing required spreadsheet entry: ${normalized}`);
    }

    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const lh = meta.localHeaderOffset;
    if (lh + 30 > this.bytes.length || view.getUint32(lh, true) !== 0x04034b50) {
      throw new Error("Corrupted spreadsheet archive local header.");
    }
    const localNameLen = view.getUint16(lh + 26, true);
    const localExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > this.bytes.length) {
      throw new Error("Corrupted spreadsheet archive entry payload.");
    }

    const remainingBudget = Math.min(
      MAX_XML_ENTRY_BYTES,
      MAX_TOTAL_DECOMPRESSED_BYTES - this.totalDecompressed,
    );
    if (remainingBudget <= 0) {
      throw new Error("Spreadsheet content exceeds the maximum safe size limit.");
    }

    const rawSlice = this.bytes.subarray(dataStart, dataEnd);
    let inflated: Uint8Array;
    if (meta.compressionMethod === 0) {
      if (rawSlice.byteLength > remainingBudget) {
        throw new Error("Spreadsheet content exceeds the maximum safe size limit.");
      }
      inflated = rawSlice;
    } else if (meta.compressionMethod === 8) {
      if (meta.uncompressedSize > remainingBudget && meta.uncompressedSize !== 0) {
        throw new Error("Spreadsheet content exceeds the maximum safe size limit.");
      }
      inflated = await inflateRawBounded(rawSlice, remainingBudget);
    } else {
      throw new Error("Unsupported compression method in spreadsheet archive.");
    }

    this.totalDecompressed += inflated.byteLength;
    return new TextDecoder("utf-8").decode(inflated);
  }
}

// ─── Minimal safe XML tokenizer (no XXE / no entity-expansion bombs) ─────────

function decodeXmlEntities(str: string): string {
  if (!str.includes("&")) return str;
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const code =
          entity.startsWith("#x") || entity.startsWith("#X")
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
    }
  });
}

function localTagName(rawName: string): string {
  const colon = rawName.indexOf(":");
  return colon >= 0 ? rawName.slice(colon + 1) : rawName;
}

interface XmlHandlers {
  onOpenTag?: (name: string, localName: string, attrs: Record<string, string>, selfClosing: boolean) => void;
  onCloseTag?: (name: string, localName: string) => void;
  onText?: (text: string) => void;
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const len = attrSource.length;
  let i = 0;

  while (i < len) {
    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && attrSource[i] !== "=" && attrSource.charCodeAt(i) > 32 && attrSource[i] !== "/") {
      i++;
    }
    const name = attrSource.slice(nameStart, i);
    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len || attrSource[i] !== "=") continue;
    i++; // skip '='
    while (i < len && attrSource.charCodeAt(i) <= 32) i++;
    if (i >= len) break;

    const quote = attrSource[i];
    if (quote !== '"' && quote !== "'") {
      const valStart = i;
      while (i < len && attrSource.charCodeAt(i) > 32) i++;
      attrs[name] = decodeXmlEntities(attrSource.slice(valStart, i));
      continue;
    }
    i++; // skip opening quote
    const valStart = i;
    const valEnd = attrSource.indexOf(quote, valStart);
    if (valEnd === -1) break;
    attrs[name] = decodeXmlEntities(attrSource.slice(valStart, valEnd));
    i = valEnd + 1;
  }

  return attrs;
}

function scanXml(xml: string, handlers: XmlHandlers): void {
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      if (i < len && handlers.onText) {
        handlers.onText(decodeXmlEntities(xml.slice(i)));
      }
      break;
    }

    if (lt > i && handlers.onText) {
      handlers.onText(decodeXmlEntities(xml.slice(i, lt)));
    }

    // Comment
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) throw new Error("Malformed XML comment in spreadsheet.");
      i = end + 3;
      continue;
    }

    // CDATA
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) throw new Error("Malformed CDATA section in spreadsheet.");
      if (handlers.onText) {
        handlers.onText(xml.slice(lt + 9, end));
      }
      i = end + 3;
      continue;
    }

    // Processing instruction or DOCTYPE/declaration
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") {
      const end = xml.indexOf(">", lt + 2);
      if (end === -1) throw new Error("Malformed XML declaration in spreadsheet.");
      i = end + 1;
      continue;
    }

    // Find closing '>' outside quoted attribute values
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < len) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      gt++;
    }
    if (gt >= len) {
      throw new Error("Malformed XML tag in spreadsheet.");
    }

    const inner = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!inner) continue;

    if (inner[0] === "/") {
      const name = inner.slice(1).trim();
      handlers.onCloseTag?.(name, localTagName(name));
      continue;
    }

    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1).trimEnd() : inner;

    let nameEnd = 0;
    while (nameEnd < body.length && body.charCodeAt(nameEnd) > 32) nameEnd++;
    const name = body.slice(0, nameEnd);
    const attrPart = nameEnd < body.length ? body.slice(nameEnd) : "";
    const attrs = attrPart ? parseXmlAttributes(attrPart) : {};
    const local = localTagName(name);

    handlers.onOpenTag?.(name, local, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(name, local);
    }
  }
}

// ─── XLSX parser (OOXML first worksheet) ─────────────────────────────────────

function columnLettersToIndex(cellRef: string): number {
  let col = 0;
  let seenLetter = false;
  for (let i = 0; i < cellRef.length; i++) {
    const code = cellRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
      seenLetter = true;
    } else if (code >= 97 && code <= 122) {
      col = col * 26 + (code - 96);
      seenLetter = true;
    } else {
      break;
    }
  }
  return seenLetter ? col - 1 : -1;
}

function resolveRelativeZipPath(baseDir: string, target: string): string {
  const normalizedTarget = normalizeZipPath(target);
  if (target.startsWith("/")) return normalizedTarget;
  const parts = `${baseDir}${normalizedTarget}`.split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  return resolved.join("/");
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  let inSi = false;
  let inT = false;
  let inPhonetic = false;
  let current = "";

  scanXml(xml, {
    onOpenTag(_name, local) {
      if (local === "si") {
        inSi = true;
        current = "";
      } else if (inSi && local === "rPh") {
        inPhonetic = true;
      } else if (inSi && !inPhonetic && local === "t") {
        inT = true;
      }
    },
    onText(text) {
      if (inSi && inT && !inPhonetic) {
        current += text;
      }
    },
    onCloseTag(_name, local) {
      if (local === "t") {
        inT = false;
      } else if (local === "rPh") {
        inPhonetic = false;
      } else if (local === "si") {
        strings.push(current);
        inSi = false;
        inT = false;
        inPhonetic = false;
      }
    },
  });

  return strings;
}

function findFirstWorksheetPath(workbookXml: string, relsXml: string | null): string | null {
  let firstRelId: string | null = null;
  scanXml(workbookXml, {
    onOpenTag(_name, local, attrs) {
      if (firstRelId !== null) return;
      if (local === "sheet") {
        for (const [k, v] of Object.entries(attrs)) {
          if (localTagName(k) === "id" && v) {
            firstRelId = v;
            break;
          }
        }
      }
    },
  });

  if (!firstRelId || !relsXml) return null;

  let target: string | null = null;
  scanXml(relsXml, {
    onOpenTag(_name, local, attrs) {
      if (target !== null) return;
      if (local === "Relationship" && attrs["Id"] === firstRelId && attrs["Target"]) {
        target = resolveRelativeZipPath("xl/", attrs["Target"]);
      }
    },
  });

  return target;
}

function parseXlsxSheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  let inRow = false;
  let currentRow: string[] = [];
  let nextColIdx = 0;

  let inCell = false;
  let cellColIdx = -1;
  let cellType = "";
  let inV = false;
  let inIs = false;
  let inT = false;
  let cellBuf = "";

  scanXml(xml, {
    onOpenTag(_name, local, attrs) {
      if (local === "row") {
        inRow = true;
        currentRow = [];
        nextColIdx = 0;
      } else if (inRow && local === "c") {
        inCell = true;
        const ref = attrs["r"];
        const parsedCol = ref ? columnLettersToIndex(ref) : -1;
        cellColIdx = parsedCol >= 0 ? parsedCol : nextColIdx;
        nextColIdx = cellColIdx + 1;
        cellType = attrs["t"] ?? "";
        cellBuf = "";
        inV = false;
        inIs = false;
        inT = false;
      } else if (inCell && local === "v") {
        inV = true;
      } else if (inCell && local === "is") {
        inIs = true;
      } else if (inCell && inIs && local === "t") {
        inT = true;
      }
    },
    onText(text) {
      if (!inCell) return;
      if (inV || (inIs && inT)) {
        cellBuf += text;
      }
    },
    onCloseTag(_name, local) {
      if (local === "v") {
        inV = false;
      } else if (local === "t") {
        inT = false;
      } else if (local === "is") {
        inIs = false;
      } else if (local === "c" && inCell) {
        let value = "";
        if (cellType === "s") {
          const idx = Number(cellBuf.trim());
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : "";
        } else if (cellType === "b") {
          value = cellBuf.trim() === "1" ? "TRUE" : "FALSE";
        } else {
          value = cellBuf;
        }

        if (value !== "" && cellColIdx >= 0 && cellColIdx < MAX_SPREADSHEET_COLS) {
          while (currentRow.length < cellColIdx) {
            currentRow.push("");
          }
          currentRow[cellColIdx] = value;
        }

        inCell = false;
        inV = false;
        inIs = false;
        inT = false;
      } else if (local === "row" && inRow) {
        if (currentRow.some((c) => c.trim() !== "")) {
          if (rows.length >= MAX_SPREADSHEET_ROWS) {
            throw new Error(`Spreadsheet exceeds maximum supported limit of ${MAX_SPREADSHEET_ROWS.toLocaleString()} rows.`);
          }
          rows.push(currentRow);
        }
        inRow = false;
      }
    },
  });

  return rows;
}

export async function parseXlsxBytes(bytes: Uint8Array): Promise<string[][]> {
  const zip = new BoundedZipArchive(bytes);

  let sheetPath: string | null = null;
  if (zip.has("xl/workbook.xml")) {
    const workbookXml = await zip.readText("xl/workbook.xml");
    const relsXml = zip.has("xl/_rels/workbook.xml.rels")
      ? await zip.readText("xl/_rels/workbook.xml.rels")
      : null;
    sheetPath = findFirstWorksheetPath(workbookXml, relsXml);
  }

  if (!sheetPath || !zip.has(sheetPath)) {
    sheetPath =
      (zip.has("xl/worksheets/sheet1.xml") ? "xl/worksheets/sheet1.xml" : null) ??
      zip.findEntry((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
  }

  if (!sheetPath) {
    throw new Error("Could not find a worksheet in this .xlsx file.");
  }

  let sharedStrings: string[] = [];
  if (zip.has("xl/sharedStrings.xml")) {
    const sharedXml = await zip.readText("xl/sharedStrings.xml");
    sharedStrings = parseSharedStringsXml(sharedXml);
  }

  const sheetXml = await zip.readText(sheetPath);
  return parseXlsxSheetXml(sheetXml, sharedStrings);
}

// ─── ODS parser (OpenDocument first table) ───────────────────────────────────

function parseRepeatCount(raw: string | undefined): number {
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return 1;
  return n;
}

function parseOdsContentXml(xml: string): string[][] {
  const rows: string[][] = [];
  let inSpreadsheet = false;
  let tableDepth = 0;
  let parsedFirstTable = false;

  let inRow = false;
  let rowRepeat = 1;
  let currentRow: string[] = [];
  let pendingEmptyCols = 0;

  let inCell = false;
  let cellRepeat = 1;
  let cellOfficeValue: string | null = null;
  let cellValueType = "";
  let cellParagraphs: string[] = [];
  let inParagraph = false;
  let currentParagraph = "";

  scanXml(xml, {
    onOpenTag(_name, local, attrs) {
      if (parsedFirstTable) return;

      if (local === "spreadsheet") {
        inSpreadsheet = true;
        return;
      }

      if (!inSpreadsheet) return;

      if (local === "table") {
        tableDepth++;
        return;
      }

      if (tableDepth !== 1) return;

      if (local === "table-row") {
        inRow = true;
        rowRepeat = parseRepeatCount(attrs["table:number-rows-repeated"]);
        currentRow = [];
        pendingEmptyCols = 0;
      } else if (inRow && (local === "table-cell" || local === "covered-table-cell")) {
        inCell = true;
        cellRepeat = parseRepeatCount(attrs["table:number-columns-repeated"]);
        cellValueType = attrs["office:value-type"] ?? "";
        cellOfficeValue =
          (cellValueType === "float" || cellValueType === "currency" || cellValueType === "percentage") &&
          attrs["office:value"] !== undefined
            ? attrs["office:value"]
            : null;
        cellParagraphs = [];
        inParagraph = false;
        currentParagraph = "";
      } else if (inCell && local === "p") {
        inParagraph = true;
        currentParagraph = "";
      } else if (inCell && inParagraph && local === "s") {
        const count = Math.min(parseRepeatCount(attrs["text:c"]), 100);
        currentParagraph += " ".repeat(count);
      } else if (inCell && inParagraph && local === "tab") {
        currentParagraph += "\t";
      } else if (inCell && inParagraph && local === "line-break") {
        currentParagraph += "\n";
      }
    },
    onText(text) {
      if (!parsedFirstTable && inCell && inParagraph) {
        currentParagraph += text;
      }
    },
    onCloseTag(_name, local) {
      if (parsedFirstTable) return;

      if (local === "p" && inParagraph) {
        cellParagraphs.push(currentParagraph);
        inParagraph = false;
      } else if ((local === "table-cell" || local === "covered-table-cell") && inCell) {
        const textValue = cellParagraphs.join("\n");
        const value = cellOfficeValue !== null ? cellOfficeValue : textValue;

        if (value === "") {
          // Lazily skip empty repeated cells (LibreOffice often emits 1024+ trailing empty cells)
          pendingEmptyCols = Math.min(pendingEmptyCols + cellRepeat, MAX_SPREADSHEET_COLS + 1);
        } else {
          // Materialize any skipped empty cells before this non-empty cell
          const targetCol = currentRow.length + pendingEmptyCols;
          pendingEmptyCols = 0;
          if (targetCol < MAX_SPREADSHEET_COLS) {
            while (currentRow.length < targetCol) {
              currentRow.push("");
            }
            const remainingCols = MAX_SPREADSHEET_COLS - currentRow.length;
            const reps = Math.min(cellRepeat, remainingCols);
            for (let r = 0; r < reps; r++) {
              currentRow.push(value);
            }
          }
        }

        inCell = false;
        inParagraph = false;
      } else if (local === "table-row" && inRow) {
        // Ignore completely empty rows (including repeated empty trailing rows)
        if (currentRow.some((c) => c.trim() !== "")) {
          if (rows.length + rowRepeat > MAX_SPREADSHEET_ROWS) {
            throw new Error(`Spreadsheet exceeds maximum supported limit of ${MAX_SPREADSHEET_ROWS.toLocaleString()} rows.`);
          }
          for (let r = 0; r < rowRepeat; r++) {
            rows.push(r === 0 ? currentRow : [...currentRow]);
          }
        }
        inRow = false;
      } else if (local === "table" && tableDepth > 0) {
        tableDepth--;
        if (tableDepth === 0) {
          parsedFirstTable = true;
        }
      } else if (local === "spreadsheet") {
        inSpreadsheet = false;
      }
    },
  });

  return rows;
}

export async function parseOdsBytes(bytes: Uint8Array): Promise<string[][]> {
  const zip = new BoundedZipArchive(bytes);
  if (!zip.has("content.xml")) {
    throw new Error("Could not find spreadsheet content in this .ods file.");
  }
  const contentXml = await zip.readText("content.xml");
  return parseOdsContentXml(contentXml);
}

// ─── Unified byte-array & File entry points ──────────────────────────────────

function getLowerExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
}

function hasZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

export async function parseInventoryBytes(
  bytes: Uint8Array,
  filename: string,
): Promise<ParsedInventorySheet> {
  if (bytes.byteLength === 0) {
    throw new Error("The selected file is empty.");
  }
  if (bytes.byteLength > MAX_INVENTORY_FILE_BYTES) {
    throw new Error(`File is too large (${Math.round(bytes.byteLength / (1024 * 1024))} MB). Maximum supported size is 15 MB.`);
  }

  const ext = getLowerExtension(filename);

  if (ext === ".xls") {
    throw new Error("Legacy .xls files are not supported. Please save the spreadsheet as .xlsx, .ods, or .csv.");
  }

  if (ext === ".xlsx") {
    if (!hasZipSignature(bytes)) {
      throw new Error("This file is not a valid .xlsx spreadsheet.");
    }
    const rawRows = await parseXlsxBytes(bytes);
    return parseInventorySheet(rawRows);
  }

  if (ext === ".ods") {
    if (!hasZipSignature(bytes)) {
      throw new Error("This file is not a valid .ods spreadsheet.");
    }
    const rawRows = await parseOdsBytes(bytes);
    return parseInventorySheet(rawRows);
  }

  if (ext === ".csv" || ext === ".tsv" || ext === ".txt" || ext === "") {
    const text = new TextDecoder("utf-8").decode(bytes);
    const rawRows = parseDelimitedText(text);
    return parseInventorySheet(rawRows);
  }

  throw new Error(`Unsupported file format "${ext}". Accepted formats: .xlsx, .ods, .csv, .tsv, .txt.`);
}

export async function parseInventoryFile(file: File): Promise<ParsedInventorySheet> {
  if (file.size === 0) {
    throw new Error("The selected file is empty.");
  }
  if (file.size > MAX_INVENTORY_FILE_BYTES) {
    throw new Error(`File is too large (${Math.round(file.size / (1024 * 1024))} MB). Maximum supported size is 15 MB.`);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  return parseInventoryBytes(bytes, file.name);
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import {
  MAX_INVENTORY_FILE_BYTES,
  compareInventoryRows,
  filterAndSortInventoryRows,
  getInventoryFilterCounts,
  getInventoryVarianceDelta,
  getInventoryVarianceDirection,
  matchesInventoryFilter,
  matchesInventorySearch,
  parseDelimitedText,
  parseInventoryBytes,
  parseInventoryFile,
  parseInventorySheet,
  parseNumericCell,
  parseOdsBytes,
  parseXlsxBytes,
  sortInventoryComparisonRows,
  summarizeInventoryComparison,
  summarizeInventoryVariances,
  type FilterableComparedRow,
  type TallyRowLike,
} from "../inventoryComparison";
import { FEET_PER_METER } from "../../../../shared/unit-conversion";

// ─── Minimal ZIP builder for deterministic .xlsx / .ods test fixtures ────────

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; data: Uint8Array | string; compress?: boolean }[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const useDeflate = entry.compress !== false;
    const payload = useDeflate ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawBytes);

    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(8, method, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, payload.length, true);
    lhv.setUint32(22, rawBytes.length, true);
    lhv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, method, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, payload.length, true);
    cdv.setUint32(24, rawBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(lh, payload);
    cdParts.push(cd);
    offset += lh.length + payload.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const p of cdParts) cdSize += p.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = cdOffset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

const makeUnmatched = (inv: { catalog: string; vendorCode: string }): TallyRowLike => ({
  catalog: inv.catalog,
  vendorCode: inv.vendorCode,
  totalReels: 0,
  totalFootage: 0,
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("inventoryComparison column detection & comparison", () => {
  it("prioritizes Catalog over Description, recognizes Stock as footage, and compares on footage only when reel count is absent", () => {
    const sheet = parseInventorySheet([
      ["Description", "Catalog", "Vendor", "Stock"],
      ["12 AWG THHN Black, Stranded", "THHN-12-BLK", "SW", "1,500"],
      ["10 AWG THHN Red, Solid", "THHN-10-RED", "ENC", "2,000"],
      ["6 AWG XHHW Copper", "XHHW-6", "SW", "750"],
    ]);

    assert.equal(sheet.hasReelCountColumn, false);
    assert.equal(sheet.hasFootageColumn, true);
    assert.equal(sheet.rows.length, 3);
    assert.deepEqual(sheet.rows[0], {
      catalog: "THHN-12-BLK",
      vendorCode: "SW",
      reelCount: null,
      footage: 1500,
    });

    const tally: TallyRowLike[] = [
      { catalog: "THHN-12-BLK", vendorCode: "SW", totalReels: 3, totalFootage: 1500 },
      { catalog: "THHN-10-RED", vendorCode: "ENC", totalReels: 2, totalFootage: 1800 },
      { catalog: "ONLY-IN-SESSION", vendorCode: "SW", totalReels: 1, totalFootage: 500 },
    ];

    const compared = compareInventoryRows(tally, sheet, makeUnmatched);
    assert.equal(compared.length, 4);

    // Matching Stock footage with no reel-count column must be "match", not "discrepancy"
    assert.equal(compared[0].status, "match");
    assert.equal(compared[0].invReelCount, undefined);
    assert.equal(compared[0].invFootage, 1500);

    // Differing Stock footage must be "discrepancy"
    assert.equal(compared[1].status, "discrepancy");
    assert.equal(compared[1].invReelCount, undefined);
    assert.equal(compared[1].invFootage, 2000);

    // Missing from spreadsheet -> unmatched
    assert.equal(compared[2].status, "unmatched");
    assert.equal(compared[2].invReelCount, undefined);
    assert.equal(compared[2].invFootage, undefined);

    // Present only in spreadsheet -> appended as unmatched without bogus 0 reel count
    assert.equal(compared[3].catalog, "XHHW-6");
    assert.equal(compared[3].status, "unmatched");
    assert.equal(compared[3].invReelCount, undefined);
    assert.equal(compared[3].invFootage, 750);
  });

  it("continues to compare both Reel Count and Footage for traditional spreadsheets", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor Code", "Reel Count", "Footage"],
      ["THHN-12", "SW", "2", "1000"],
      ["THHN-10", "SW", "4", "2000"],
      ["THHN-8", "SW", "1", "500"],
    ]);

    assert.equal(sheet.hasReelCountColumn, true);
    assert.equal(sheet.hasFootageColumn, true);

    const tally: TallyRowLike[] = [
      { catalog: "THHN-12", vendorCode: "SW", totalReels: 2, totalFootage: 1000 },
      { catalog: "THHN-10", vendorCode: "SW", totalReels: 3, totalFootage: 2000 }, // reel count differs
      { catalog: "THHN-8", vendorCode: "SW", totalReels: 1, totalFootage: 450 },   // footage differs
    ];

    const compared = compareInventoryRows(tally, sheet, makeUnmatched);
    assert.equal(compared[0].status, "match");
    assert.equal(compared[0].invReelCount, 2);
    assert.equal(compared[0].invFootage, 1000);

    assert.equal(compared[1].status, "discrepancy");
    assert.equal(compared[1].invReelCount, 4);

    assert.equal(compared[2].status, "discrepancy");
    assert.equal(compared[2].invFootage, 500);
  });

  it("aggregates duplicate inventory rows for matched and unmatched catalog/vendor keys", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor Code", "Reel Count", "Footage"],
      ["THHN-12", "SW", "1", "500"],
      ["THHN-12", "SW", "2", "1000"],
      ["XHHW-6", "ENC", "3", "750"],
      ["XHHW-6", "ENC", "4", "1250"],
    ]);
    const tally: TallyRowLike[] = [
      { catalog: "THHN-12", vendorCode: "SW", totalReels: 3, totalFootage: 1500 },
    ];

    const compared = compareInventoryRows(tally, sheet, makeUnmatched);

    assert.equal(compared.length, 2);
    assert.equal(compared[0].status, "match");
    assert.equal(compared[0].invReelCount, 3);
    assert.equal(compared[0].invFootage, 1500);
    assert.equal(compared[1].catalog, "XHHW-6");
    assert.equal(compared[1].status, "unmatched");
    assert.equal(compared[1].invReelCount, 7);
    assert.equal(compared[1].invFootage, 2000);
  });

  it("sums numeric duplicate values and preserves null when all values are null", () => {
    const sheet = {
      rows: [
        { catalog: "THHN-12", vendorCode: "SW", reelCount: null, footage: null },
        { catalog: "THHN-12", vendorCode: "SW", reelCount: 2, footage: null },
      ],
      hasReelCountColumn: true,
      hasFootageColumn: true,
    };

    const compared = compareInventoryRows(
      [{ catalog: "THHN-12", vendorCode: "SW", totalReels: 2, totalFootage: 0 }],
      sheet,
      makeUnmatched,
    );

    assert.equal(compared[0].status, "match");
    assert.equal(compared[0].invReelCount, 2);
    assert.equal(compared[0].invFootage, null);
  });

  it("reports negative inventory footage against zero session footage as a discrepancy", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor", "Footage"],
      ["THHN-12", "SW", "-500"],
    ]);
    const tally: TallyRowLike[] = [
      { catalog: "THHN-12", vendorCode: "SW", totalReels: 0, totalFootage: 0 },
    ];

    const compared = compareInventoryRows(tally, sheet, makeUnmatched);

    assert.equal(compared[0].status, "discrepancy");
    assert.equal(compared[0].invFootage, -500);
  });

  it("finds inventory headers below title and metadata rows", () => {
    const sheet = parseInventorySheet([
      ["Wire inventory report"],
      ["Warehouse", "North", "Exported", "Today"],
      ["Catalog", "Vendor", "Reel Count", "Stock"],
      ["THHN-12", "SW", "3", "1,500"],
    ]);

    assert.equal(sheet.hasReelCountColumn, true);
    assert.equal(sheet.hasFootageColumn, true);
    assert.deepEqual(sheet.rows, [
      { catalog: "THHN-12", vendorCode: "SW", reelCount: 3, footage: 1500 },
    ]);
  });

  it("does not treat Stock Qty, Reel Length, or Quantity (ft) as reel counts", () => {
    for (const [footageHeader, value] of [
      ["Stock Qty", "1,500"],
      ["Reel Length", "2,000 ft"],
      ["Quantity (ft)", "750"],
    ]) {
      const sheet = parseInventorySheet([
        ["Catalog", "Vendor", footageHeader],
        ["THHN-12", "SW", value],
      ]);

      assert.equal(sheet.hasReelCountColumn, false, footageHeader);
      assert.equal(sheet.hasFootageColumn, true, footageHeader);
      assert.equal(sheet.rows[0].reelCount, null, footageHeader);
      assert.equal(sheet.rows[0].footage, parseNumericCell(value), footageHeader);
    }
  });

  it("does not treat Account, Discount, or Country as reel-count columns", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor", "Account", "Discount", "Country", "Stock"],
      ["THHN-12", "SW", "12", "5", "1", "1,500"],
    ]);

    assert.equal(sheet.hasReelCountColumn, false);
    assert.equal(sheet.hasFootageColumn, true);
    assert.deepEqual(sheet.rows, [
      { catalog: "THHN-12", vendorCode: "SW", reelCount: null, footage: 1500 },
    ]);
  });

  it("parses formatted numeric cells safely", () => {
    assert.equal(parseNumericCell("1,500"), 1500);
    assert.equal(parseNumericCell("2,345.5 ft"), 2345.5);
    assert.equal(parseNumericCell("1,25"), 1.25);
    assert.equal(parseNumericCell("1.234,5"), 1234.5);
    assert.equal(parseNumericCell("2.5"), 2.5);
    assert.equal(parseNumericCell("1,234,567"), 1234567);
    // A single comma with a three-digit suffix keeps the established US
    // thousands interpretation; malformed repeated/mixed grouping is rejected.
    assert.equal(parseNumericCell("1,234"), 1234);
    assert.equal(parseNumericCell("1,23,456"), null);
    assert.equal(parseNumericCell("1.23,4"), null);
    assert.equal(parseNumericCell("(500)"), -500);
    assert.equal(parseNumericCell("1 500"), 1500);
    assert.equal(parseNumericCell("1\u00A0500"), 1500);
    assert.equal(parseNumericCell("1,500 LF"), 1500);
    assert.equal(parseNumericCell("1,500 linear ft"), 1500);
    assert.equal(parseNumericCell("1.234,5 LF"), 1234.5);
    assert.equal(parseNumericCell("1,500′"), 1500);
    assert.equal(parseNumericCell("1,500’"), 1500);
    assert.equal(parseNumericCell("500 m"), Math.round(500 * FEET_PER_METER));
    assert.equal(parseNumericCell("1.234,5 m"), Math.round(1234.5 * FEET_PER_METER));
    assert.equal(parseNumericCell("500 meter"), Math.round(500 * FEET_PER_METER));
    assert.equal(parseNumericCell("500 meters"), Math.round(500 * FEET_PER_METER));
    assert.equal(parseNumericCell("0"), 0);
    assert.equal(parseNumericCell(""), null);
    assert.equal(parseNumericCell("—"), null);
    assert.equal(parseNumericCell("N/A"), null);
  });

  it("matches a locale-formatted inventory value equal to the session tally", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor", "Stock"],
      ["THHN-12", "SW", "1.234,5"],
    ]);
    const compared = compareInventoryRows(
      [{ catalog: "THHN-12", vendorCode: "SW", totalReels: 0, totalFootage: 1234.5 }],
      sheet,
      makeUnmatched,
    );

    assert.equal(compared[0].invFootage, 1234.5);
    assert.equal(compared[0].status, "match");
  });

  it("normalizes meter-column and meter-cell footage to base feet before comparison", () => {
    const meterFootage = Math.round(500 * FEET_PER_METER);
    const tally: TallyRowLike[] = [
      { catalog: "METER-COLUMN", vendorCode: "SW", totalReels: 0, totalFootage: meterFootage },
      { catalog: "METER-CELL", vendorCode: "SW", totalReels: 0, totalFootage: meterFootage },
      { catalog: "FEET-COLUMN", vendorCode: "SW", totalReels: 0, totalFootage: 1500 },
    ];

    const meterHeaderSheet = parseInventorySheet([
      ["Catalog", "Vendor", "Meters"],
      ["METER-COLUMN", "SW", 500],
      ["FEET-COLUMN", "SW", "1,500 LF"],
    ]);
    const meterCellSheet = parseInventorySheet([
      ["Catalog", "Vendor", "Footage"],
      ["METER-CELL", "SW", "500 m"],
    ]);

    const meterHeaderResults = compareInventoryRows(tally, meterHeaderSheet, makeUnmatched);
    assert.equal(meterHeaderResults[0].status, "match");
    assert.equal(meterHeaderResults[0].invFootage, meterFootage);
    assert.equal(meterHeaderResults[2].status, "match");
    assert.equal(meterHeaderResults[2].invFootage, 1500);

    const meterCellResults = compareInventoryRows(tally, meterCellSheet, makeUnmatched);
    assert.equal(meterCellResults[1].status, "match");
    assert.equal(meterCellResults[1].invFootage, meterFootage);
  });

  it("matches unambiguous 0/O and case-insensitive catalog and vendor pairs without emitting duplicate unmatched rows", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor", "Stock"],
      ["THHN3500R2500", "COP", "2,500"],
      ["SE00W124BK1000", "cop", "900"],
      ["thhn-12-blk", "sw", "1,500"],
    ]);
    const tally: TallyRowLike[] = [
      { catalog: "THHN350OR2500", vendorCode: "COP", totalReels: 1, totalFootage: 2500 },
      { catalog: "SEOOW124BK1000", vendorCode: "COP", totalReels: 1, totalFootage: 1000 },
      { catalog: "THHN-12-BLK", vendorCode: "SW", totalReels: 3, totalFootage: 1500 },
    ];

    const compared = compareInventoryRows(tally, sheet, makeUnmatched);

    assert.equal(compared.length, 3);
    assert.equal(compared[0].catalog, "THHN350OR2500");
    assert.equal(compared[0].vendorCode, "COP");
    assert.equal(compared[0].status, "match");
    assert.equal(compared[0].invFootage, 2500);

    assert.equal(compared[1].catalog, "SEOOW124BK1000");
    assert.equal(compared[1].vendorCode, "COP");
    assert.equal(compared[1].status, "discrepancy");
    assert.equal(compared[1].invFootage, 900);

    assert.equal(compared[2].catalog, "THHN-12-BLK");
    assert.equal(compared[2].vendorCode, "SW");
    assert.equal(compared[2].status, "match");
    assert.equal(compared[2].invFootage, 1500);
    assert.deepEqual(summarizeInventoryComparison(compared), {
      matched: 2,
      discrepancies: 1,
      unmatched: 0,
    });
  });

  it("prioritizes exact catalog and vendor matches over 0/O and case-insensitive fallbacks", () => {
    const sheet = parseInventorySheet([
      ["Catalog", "Vendor", "Stock"],
      ["THHN350OR2500", "COP", "1,000"],
      ["THHN3500R2500", "COP", "2,500"],
    ]);

    const singleExact = compareInventoryRows(
      [{ catalog: "THHN350OR2500", vendorCode: "COP", totalReels: 1, totalFootage: 1000 }],
      sheet,
      makeUnmatched,
    );
    assert.equal(singleExact.length, 2);
    assert.equal(singleExact[0].catalog, "THHN350OR2500");
    assert.equal(singleExact[0].status, "match");
    assert.equal(singleExact[0].invFootage, 1000);
    assert.equal(singleExact[1].catalog, "THHN3500R2500");
    assert.equal(singleExact[1].status, "unmatched");
    assert.equal(singleExact[1].invFootage, 2500);

    const bothExact = compareInventoryRows(
      [
        { catalog: "THHN350OR2500", vendorCode: "COP", totalReels: 1, totalFootage: 1000 },
        { catalog: "THHN3500R2500", vendorCode: "COP", totalReels: 1, totalFootage: 2500 },
      ],
      sheet,
      makeUnmatched,
    );
    assert.equal(bothExact.length, 2);
    assert.equal(bothExact[0].status, "match");
    assert.equal(bothExact[0].invFootage, 1000);
    assert.equal(bothExact[1].status, "match");
    assert.equal(bothExact[1].invFootage, 2500);
  });

  it("refuses ambiguous 0/O fallback matches when multiple session or inventory rows share a normalized key", () => {
    const multipleSessionRows = compareInventoryRows(
      [
        { catalog: "THHN350OR2500", vendorCode: "COP", totalReels: 1, totalFootage: 1000 },
        { catalog: "THHN3500R2500", vendorCode: "COP", totalReels: 1, totalFootage: 2500 },
      ],
      parseInventorySheet([
        ["Catalog", "Vendor", "Stock"],
        ["thhn3500r2500", "cop", "2,500"],
      ]),
      makeUnmatched,
    );
    assert.equal(multipleSessionRows.length, 3);
    assert.deepEqual(
      multipleSessionRows.map((row) => row.status),
      ["unmatched", "unmatched", "unmatched"],
    );

    const multipleInventoryRows = compareInventoryRows(
      [{ catalog: "thhn350or2500", vendorCode: "cop", totalReels: 1, totalFootage: 2500 }],
      parseInventorySheet([
        ["Catalog", "Vendor", "Stock"],
        ["THHN350OR2500", "COP", "1,000"],
        ["THHN3500R2500", "COP", "2,500"],
      ]),
      makeUnmatched,
    );
    assert.equal(multipleInventoryRows.length, 3);
    assert.deepEqual(
      multipleInventoryRows.map((row) => row.status),
      ["unmatched", "unmatched", "unmatched"],
    );
  });
});

describe("inventoryComparison CSV and TSV parsing", () => {
  it("parses quoted CSV fields containing commas, escaped quotes, and formatted numbers without shifting columns", () => {
    const csv = [
      '\uFEFFCatalog,Vendor,Description,Stock',
      'THHN-12,SW,"12 AWG, Stranded, ""Premium"" Copper","1,500"',
      'THHN-10,ENC,"10 AWG, Solid, Red","2,250 ft"',
    ].join("\r\n");

    const rows = parseDelimitedText(csv);
    const parsed = parseInventorySheet(rows);

    assert.equal(parsed.hasReelCountColumn, false);
    assert.equal(parsed.hasFootageColumn, true);
    assert.deepEqual(parsed.rows, [
      { catalog: "THHN-12", vendorCode: "SW", reelCount: null, footage: 1500 },
      { catalog: "THHN-10", vendorCode: "ENC", reelCount: null, footage: 2250 },
    ]);
  });

  it("parses TSV files even when descriptions contain commas", () => {
    const tsv = [
      "Catalog\tVendor\tDescription\tStock",
      "XHHW-6\tSW\t6 AWG, Copper, Black\t1,200",
    ].join("\n");

    const parsed = parseInventorySheet(parseDelimitedText(tsv));
    assert.deepEqual(parsed.rows, [
      { catalog: "XHHW-6", vendorCode: "SW", reelCount: null, footage: 1200 },
    ]);
  });
});

describe("inventoryComparison XLSX parsing", () => {
  it("parses the first worksheet of a real ExcelJS-generated .xlsx workbook", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet1 = wb.addWorksheet("Stock");
    sheet1.addRow(["Catalog", "Vendor", "Description", "Stock"]);
    sheet1.addRow(["THHN-12-BLK", "SW", "12 AWG, Black, Stranded", 1500]);
    sheet1.addRow(["THHN-10-RED", "ENC", "10 AWG, Red", "2,400"]);

    const sheet2 = wb.addWorksheet("IgnoredSheet");
    sheet2.addRow(["Catalog", "Vendor", "Stock"]);
    sheet2.addRow(["SHOULD-NOT-APPEAR", "ZZ", 9999]);

    const buffer = await wb.xlsx.writeBuffer();
    const file = new File([buffer], "warehouse-stock.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const parsed = await parseInventoryFile(file);
    assert.equal(parsed.hasReelCountColumn, false);
    assert.equal(parsed.hasFootageColumn, true);
    assert.deepEqual(parsed.rows, [
      { catalog: "THHN-12-BLK", vendorCode: "SW", reelCount: null, footage: 1500 },
      { catalog: "THHN-10-RED", vendorCode: "ENC", reelCount: null, footage: 2400 },
    ]);
  });

  it("handles shared strings, inline strings, sparse cells, and formula cached values in .xlsx", async () => {
    const xlsxBytes = buildZip([
      {
        name: "xl/workbook.xml",
        data: `<?xml version="1.0" encoding="UTF-8"?>
          <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <sheets><sheet name="Inventory" sheetId="1" r:id="rId1"/></sheets>
          </workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<?xml version="1.0" encoding="UTF-8"?>
          <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
          </Relationships>`,
      },
      {
        name: "xl/sharedStrings.xml",
        data: `<?xml version="1.0" encoding="UTF-8"?>
          <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <si><t>Catalog</t></si>
            <si><t>Vendor</t></si>
            <si><t>Description</t></si>
            <si><t>Stock</t></si>
            <si><r><t>CU-</t></r><r><t>500</t></r></si>
          </sst>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0" encoding="UTF-8"?>
          <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <sheetData>
              <row r="1">
                <c r="A1" t="s"><v>0</v></c>
                <c r="B1" t="s"><v>1</v></c>
                <c r="C1" t="s"><v>2</v></c>
                <c r="D1" t="s"><v>3</v></c>
              </row>
              <row r="2">
                <c r="A2" t="s"><v>4</v></c>
                <c r="B2" t="inlineStr"><is><t>SOUTH</t></is></c>
                <c r="D2"><f>SUM(E2:F2)</f><v>3250</v></c>
              </row>
            </sheetData>
          </worksheet>`,
      },
    ]);

    const rawRows = await parseXlsxBytes(xlsxBytes);
    const parsed = parseInventorySheet(rawRows);
    assert.deepEqual(parsed.rows, [
      { catalog: "CU-500", vendorCode: "SOUTH", reelCount: null, footage: 3250 },
    ]);
  });
});

describe("inventoryComparison ODS parsing", () => {
  it("parses .ods files with repeated empty cells/rows, numeric office:value attributes, and ignores second sheet", async () => {
    const contentXml = `<?xml version="1.0" encoding="UTF-8"?>
      <office:document-content
        xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
        xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
        xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
        <office:body>
          <office:spreadsheet>
            <table:table table:name="Stock">
              <table:table-header-rows>
                <table:table-row>
                  <table:table-cell office:value-type="string"><text:p>Catalog</text:p></table:table-cell>
                  <table:table-cell office:value-type="string"><text:p>Vendor</text:p></table:table-cell>
                  <table:table-cell office:value-type="string"><text:p>Description</text:p></table:table-cell>
                  <table:table-cell office:value-type="string"><text:p>Stock</text:p></table:table-cell>
                  <table:table-cell table:number-columns-repeated="16380"/>
                </table:table-row>
              </table:table-header-rows>
              <table:table-row>
                <table:table-cell office:value-type="string"><text:p>THHN-12</text:p></table:table-cell>
                <table:table-cell office:value-type="string"><text:p>SW</text:p></table:table-cell>
                <table:table-cell office:value-type="string"><text:p>12 AWG &amp; Stranded</text:p></table:table-cell>
                <table:table-cell office:value-type="float" office:value="1500"><text:p>1,500</text:p></table:table-cell>
                <table:table-cell table:number-columns-repeated="16380"/>
              </table:table-row>
              <table:table-row>
                <table:table-cell office:value-type="string"><text:p>AL-4</text:p></table:table-cell>
                <table:table-cell table:number-columns-repeated="2"/>
                <table:table-cell office:value-type="float" office:value="850"><text:p>850</text:p></table:table-cell>
              </table:table-row>
              <table:table-row table:number-rows-repeated="1048570">
                <table:table-cell table:number-columns-repeated="16384"/>
              </table:table-row>
            </table:table>
            <table:table table:name="SecondSheet">
              <table:table-row>
                <table:table-cell office:value-type="string"><text:p>Catalog</text:p></table:table-cell>
                <table:table-cell office:value-type="string"><text:p>Stock</text:p></table:table-cell>
              </table:table-row>
              <table:table-row>
                <table:table-cell office:value-type="string"><text:p>IGNORED</text:p></table:table-cell>
                <table:table-cell office:value-type="float" office:value="999"><text:p>999</text:p></table:table-cell>
              </table:table-row>
            </table:table>
          </office:spreadsheet>
        </office:body>
      </office:document-content>`;

    const odsBytes = buildZip([
      { name: "mimetype", data: "application/vnd.oasis.opendocument.spreadsheet", compress: false },
      { name: "content.xml", data: contentXml },
    ]);

    const file = new File([odsBytes], "inventory.ods", {
      type: "application/vnd.oasis.opendocument.spreadsheet",
    });

    const parsed = await parseInventoryFile(file);
    assert.equal(parsed.hasReelCountColumn, false);
    assert.equal(parsed.hasFootageColumn, true);
    assert.deepEqual(parsed.rows, [
      { catalog: "THHN-12", vendorCode: "SW", reelCount: null, footage: 1500 },
      { catalog: "AL-4", vendorCode: "", reelCount: null, footage: 850 },
    ]);
  });
});

describe("inventoryComparison invalid, empty, and oversized file handling", () => {
  it("rejects empty files with a clear error", async () => {
    const emptyFile = new File([], "empty.csv");
    await assert.rejects(() => parseInventoryFile(emptyFile), /empty/i);
  });

  it("rejects oversized files before reading them", async () => {
    const fakeOversized = {
      name: "huge.xlsx",
      size: MAX_INVENTORY_FILE_BYTES + 1,
      arrayBuffer: async () => new ArrayBuffer(0),
      text: async () => "",
    } as unknown as File;
    await assert.rejects(() => parseInventoryFile(fakeOversized), /too large/i);
  });

  it("rejects legacy .xls and unsupported file extensions cleanly", async () => {
    const xlsFile = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "old.xls");
    await assert.rejects(() => parseInventoryFile(xlsFile), /Legacy \.xls/i);

    const pdfFile = new File(["%PDF-1.7"], "sheet.pdf");
    await assert.rejects(() => parseInventoryFile(pdfFile), /Unsupported file format/i);
  });

  it("rejects malformed or non-ZIP .xlsx and .ods files cleanly", async () => {
    const badXlsx = new File(["not a zip file"], "broken.xlsx");
    await assert.rejects(() => parseInventoryFile(badXlsx), /not a valid \.xlsx/i);

    const badOds = new File(["not a zip file"], "broken.ods");
    await assert.rejects(() => parseInventoryFile(badOds), /not a valid \.ods/i);
  });

  it("rejects bloated XML payloads (zip bomb) cleanly even when ZIP header spoofs uncompressedSize", async () => {
    // 25 MB of spaces compresses to ~25 KB with deflate, exceeding MAX_XML_ENTRY_BYTES (20 MB)
    const hugeXml = new Uint8Array(25 * 1024 * 1024);
    hugeXml.fill(0x20);
    const zipBomb = buildZip([{ name: "content.xml", data: hugeXml, compress: true }]);

    // Zero out the central-directory uncompressedSize field to force streaming inflation enforcement
    const view = new DataView(zipBomb.buffer, zipBomb.byteOffset, zipBomb.byteLength);
    let cdOffset = -1;
    for (let i = zipBomb.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        cdOffset = view.getUint32(i + 16, true);
        break;
      }
    }
    assert.ok(cdOffset >= 0);
    view.setUint32(cdOffset + 24, 0, true);

    await assert.rejects(() => parseOdsBytes(zipBomb), /maximum safe size/i);
  });

  it("returns zero rows for header-only CSV", async () => {
    const headerOnly = new File(["Catalog,Vendor,Stock\n"], "headers-only.csv");
    const parsed = await parseInventoryFile(headerOnly);
    assert.equal(parsed.rows.length, 0);
  });

  it("parses CSV bytes and enforces bounds via parseInventoryBytes", async () => {
    const csvBytes = new TextEncoder().encode("Catalog,Vendor,Reel Count,Footage\nTHHN-12,SW,2,1000\n");
    const parsed = await parseInventoryBytes(csvBytes, "stock.csv");
    assert.equal(parsed.hasReelCountColumn, true);
    assert.equal(parsed.hasFootageColumn, true);
    assert.deepEqual(parsed.rows, [
      { catalog: "THHN-12", vendorCode: "SW", reelCount: 2, footage: 1000 },
    ]);

    const summary = summarizeInventoryComparison(
      compareInventoryRows(
        [{ catalog: "THHN-12", vendorCode: "SW", totalReels: 2, totalFootage: 1000 }],
        parsed,
        makeUnmatched,
      ),
    );
    assert.deepEqual(summary, { matched: 1, discrepancies: 0, unmatched: 0 });

    await assert.rejects(() => parseInventoryBytes(new Uint8Array(0), "empty.csv"), /empty/i);
    await assert.rejects(() => parseInventoryBytes(new TextEncoder().encode("not zip"), "bad.xlsx"), /not a valid \.xlsx/i);
    await assert.rejects(() => parseInventoryBytes(new TextEncoder().encode("old"), "old.xls"), /Legacy \.xls/i);
  });
});

describe("inventoryComparison variance direction", () => {
  it("classifies matched rows as neutral and unmatched rows as unmatched", () => {
    assert.equal(
      getInventoryVarianceDirection({
        status: "match",
        totalReels: 2,
        totalFootage: 500,
        invReelCount: 2,
        invFootage: 500,
      }),
      "neutral",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "unmatched",
        totalReels: 1,
        totalFootage: 250,
        invReelCount: undefined,
        invFootage: undefined,
      }),
      "unmatched",
    );
  });

  it("classifies footage discrepancies as over when session > inventory and under when session < inventory", () => {
    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 1,
        totalFootage: 600,
        invReelCount: 3,
        invFootage: 500,
      }),
      "over",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 4,
        totalFootage: 400,
        invReelCount: 2,
        invFootage: 500,
      }),
      "under",
    );
  });

  it("falls back to reel count when footage is equal or absent", () => {
    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 4,
        totalFootage: 500,
        invReelCount: 2,
        invFootage: 500,
      }),
      "over",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 1,
        totalFootage: 500,
        invReelCount: 3,
        invFootage: 500,
      }),
      "under",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 5,
        totalFootage: 1000,
        invReelCount: 3,
        invFootage: null,
      }),
      "over",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 2,
        totalFootage: 1000,
        invReelCount: 4,
        invFootage: null,
      }),
      "under",
    );
  });

  it("handles blank inventory footage cells against non-zero session footage when no reel count differs", () => {
    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 2,
        totalFootage: 350,
        invReelCount: undefined,
        invFootage: null,
      }),
      "over",
    );

    assert.equal(
      getInventoryVarianceDirection({
        status: "discrepancy",
        totalReels: 0,
        totalFootage: 0,
        invReelCount: undefined,
        invFootage: -500,
      }),
      "over",
    );
  });

  it("summarizes positive variances, negative variances, and matched rows while excluding unmatched rows", () => {
    assert.deepEqual(summarizeInventoryVariances([]), {
      positiveVariances: 0,
      negativeVariances: 0,
      matched: 0,
    });

    const summary = summarizeInventoryVariances([
      // Positive variance by footage
      { status: "discrepancy", totalReels: 2, totalFootage: 600, invReelCount: 2, invFootage: 500 },
      // Positive variance by reel count when footage matches
      { status: "discrepancy", totalReels: 4, totalFootage: 500, invReelCount: 2, invFootage: 500 },
      // Negative variance by footage
      { status: "discrepancy", totalReels: 3, totalFootage: 400, invReelCount: 2, invFootage: 500 },
      // Negative variance by reel count when footage is absent
      { status: "discrepancy", totalReels: 1, totalFootage: 1000, invReelCount: 3, invFootage: null },
      // Matched rows
      { status: "match", totalReels: 2, totalFootage: 500, invReelCount: 2, invFootage: 500 },
      { status: "match", totalReels: 1, totalFootage: 250, invReelCount: undefined, invFootage: 250 },
      // Unmatched rows (session-only and inventory-only) must not be counted
      { status: "unmatched", totalReels: 1, totalFootage: 250, invReelCount: undefined, invFootage: undefined },
      { status: "unmatched", totalReels: 0, totalFootage: 0, invReelCount: 2, invFootage: 300 },
    ]);

    assert.deepEqual(summary, {
      positiveVariances: 2,
      negativeVariances: 2,
      matched: 2,
    });
  });
});

describe("inventoryComparison variance deltas, filtering, search, and sorting", () => {
  it("computes signed footage and reel deltas across matches, discrepancies, and unmatched rows", () => {
    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "match",
        totalReels: 2,
        totalFootage: 500,
        invReelCount: 2,
        invFootage: 500,
      }),
      { footageDelta: 0, reelDelta: 0 },
    );

    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "discrepancy",
        totalReels: 3,
        totalFootage: 750,
        invReelCount: 2,
        invFootage: 500,
      }),
      { footageDelta: 250, reelDelta: 1 },
    );

    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "discrepancy",
        totalReels: 1,
        totalFootage: 200,
        invReelCount: undefined,
        invFootage: 700,
      }),
      { footageDelta: -500, reelDelta: null },
    );

    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "unmatched",
        totalReels: 2,
        totalFootage: 450,
        invReelCount: undefined,
        invFootage: undefined,
      }),
      { footageDelta: 450, reelDelta: null },
    );

    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "unmatched",
        totalReels: 0,
        totalFootage: 0,
        invReelCount: 2,
        invFootage: 600,
      }),
      { footageDelta: -600, reelDelta: -2 },
    );

    assert.deepEqual(
      getInventoryVarianceDelta({
        status: "discrepancy",
        totalReels: 3,
        totalFootage: 400,
        invReelCount: null,
        invFootage: null,
      }),
      { footageDelta: 400, reelDelta: 3 },
    );
  });

  const sampleRows: FilterableComparedRow[] = [
    {
      catalog: "MATCH-Z",
      vendorCode: "SW",
      totalReels: 2,
      totalFootage: 500,
      invReelCount: 2,
      invFootage: 500,
      status: "match",
      locations: [{ aisle: "10", section: "2" }],
    },
    {
      catalog: "OVER-B",
      vendorCode: "ENC",
      totalReels: 3,
      totalFootage: 750,
      invReelCount: 2,
      invFootage: 500,
      status: "discrepancy",
      locations: [{ aisle: "2", section: "4" }],
    },
    {
      catalog: "UNDER-A",
      vendorCode: "COP",
      totalReels: 1,
      totalFootage: 200,
      invReelCount: 3,
      invFootage: 700,
      status: "discrepancy",
      locations: [{ aisle: "2", section: "1" }],
    },
    {
      catalog: "UNDER-SMALL",
      vendorCode: "COP",
      totalReels: 1,
      totalFootage: 450,
      invReelCount: 1,
      invFootage: 500,
      status: "discrepancy",
      locations: [{ aisle: "1", section: "3" }],
    },
    {
      catalog: "UNMATCHED-SESSION",
      vendorCode: "VEND",
      totalReels: 1,
      totalFootage: 300,
      invReelCount: undefined,
      invFootage: undefined,
      status: "unmatched",
      locations: [{ aisle: "B", section: "2" }],
    },
    {
      catalog: "UNMATCHED-SHEET",
      vendorCode: "VEND",
      totalReels: 0,
      totalFootage: 0,
      invReelCount: 2,
      invFootage: 800,
      status: "unmatched",
      locations: [],
    },
  ];

  it("computes accurate filter counts and filters rows by every category", () => {
    assert.deepEqual(getInventoryFilterCounts(sampleRows), {
      all: 6,
      issues: 5,
      over: 1,
      under: 2,
      unmatched: 2,
      matched: 1,
    });

    assert.equal(sampleRows.filter((row) => matchesInventoryFilter(row, "all")).length, 6);
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventoryFilter(row, "issues")).map((r) => r.catalog),
      ["OVER-B", "UNDER-A", "UNDER-SMALL", "UNMATCHED-SESSION", "UNMATCHED-SHEET"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventoryFilter(row, "over")).map((r) => r.catalog),
      ["OVER-B"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventoryFilter(row, "under")).map((r) => r.catalog),
      ["UNDER-A", "UNDER-SMALL"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventoryFilter(row, "unmatched")).map((r) => r.catalog),
      ["UNMATCHED-SESSION", "UNMATCHED-SHEET"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventoryFilter(row, "matched")).map((r) => r.catalog),
      ["MATCH-Z"],
    );
  });

  it("searches rows by catalog, vendor code, combined token, and aisle/section", () => {
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventorySearch(row, "over-b")).map((r) => r.catalog),
      ["OVER-B"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventorySearch(row, "COP")).map((r) => r.catalog),
      ["UNDER-A", "UNDER-SMALL"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventorySearch(row, "aisle 2 sec 4")).map((r) => r.catalog),
      ["OVER-B"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventorySearch(row, "B/2")).map((r) => r.catalog),
      ["UNMATCHED-SESSION"],
    );
    assert.deepEqual(
      sampleRows.filter((row) => matchesInventorySearch(row, "MATCH-Z-SW")).map((r) => r.catalog),
      ["MATCH-Z"],
    );
  });

  it("sorts rows by catalog, issues first, and numeric-aware aisle/section without mutating input", () => {
    const originalOrder = sampleRows.map((r) => r.catalog);

    assert.deepEqual(
      sortInventoryComparisonRows(sampleRows, "catalog").map((r) => r.catalog),
      ["MATCH-Z", "OVER-B", "UNDER-A", "UNDER-SMALL", "UNMATCHED-SESSION", "UNMATCHED-SHEET"],
    );

    // Issues first: shortages by magnitude desc, overages by magnitude desc, unmatched by magnitude desc, then matched
    assert.deepEqual(
      sortInventoryComparisonRows(sampleRows, "issues").map((r) => r.catalog),
      ["UNDER-A", "UNDER-SMALL", "OVER-B", "UNMATCHED-SHEET", "UNMATCHED-SESSION", "MATCH-Z"],
    );

    // Aisle / Section: numeric aisles 1, 2/1, 2/4, 10/2 before alpha B/2, and rows without locations last
    assert.deepEqual(
      sortInventoryComparisonRows(sampleRows, "location").map((r) => r.catalog),
      ["UNDER-SMALL", "UNDER-A", "OVER-B", "MATCH-Z", "UNMATCHED-SESSION", "UNMATCHED-SHEET"],
    );

    assert.deepEqual(sampleRows.map((r) => r.catalog), originalOrder);
  });

  it("combines filter, search, and sort in filterAndSortInventoryRows", () => {
    const result = filterAndSortInventoryRows(sampleRows, {
      filter: "issues",
      search: "aisle 2",
      sort: "issues",
    });
    assert.deepEqual(
      result.map((r) => r.catalog),
      ["UNDER-A", "OVER-B"],
    );
  });

  it("excludes unmatched rows when hideUnmatched is enabled across all filters and search", () => {
    // Default (omitted / false) preserves both session-only and sheet-only unmatched rows
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "all" }).map((r) => r.catalog),
      ["MATCH-Z", "OVER-B", "UNDER-A", "UNDER-SMALL", "UNMATCHED-SESSION", "UNMATCHED-SHEET"],
    );

    // hideUnmatched with All removes both session-only and sheet-only unmatched rows
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "all", hideUnmatched: true }).map((r) => r.catalog),
      ["MATCH-Z", "OVER-B", "UNDER-A", "UNDER-SMALL"],
    );

    // hideUnmatched with Issues keeps only over/under discrepancies
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "issues", hideUnmatched: true }).map((r) => r.catalog),
      ["OVER-B", "UNDER-A", "UNDER-SMALL"],
    );

    // hideUnmatched with Over, Under, and Matched preserves matching non-unmatched rows
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "over", hideUnmatched: true }).map((r) => r.catalog),
      ["OVER-B"],
    );
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "under", hideUnmatched: true }).map((r) => r.catalog),
      ["UNDER-A", "UNDER-SMALL"],
    );
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "matched", hideUnmatched: true }).map((r) => r.catalog),
      ["MATCH-Z"],
    );

    // hideUnmatched combined with Unmatched yields empty list
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "unmatched", hideUnmatched: true }),
      [],
    );

    // hideUnmatched combined with search hides unmatched matches while keeping matched/discrepancy hits
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "all", search: "VEND", hideUnmatched: true }),
      [],
    );
    assert.deepEqual(
      filterAndSortInventoryRows(sampleRows, { filter: "all", search: "aisle 2", sort: "issues", hideUnmatched: true }).map(
        (r) => r.catalog,
      ),
      ["UNDER-A", "OVER-B"],
    );
  });
});

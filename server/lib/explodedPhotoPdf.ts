export type ExplodedPdfPhoto = {
  id: number;
  originalFilename?: string | null;
  aisle?: string | null;
  section?: string | null;
  notes?: string | null;
  linkReason?: string | null;
  linkedPinLabel?: string | null;
  buffer?: Buffer;
  width?: number;
  height?: number;
  rotation?: number | null;
  pins?: ExplodedPdfPin[];
};

export type ExplodedPdfPin = {
  label?: string | null;
  xPercent: number;
  yPercent: number;
};

export type ExplodedPdfDetail = {
  photo: ExplodedPdfPhoto;
  pinReference: string | null;
  pin: ExplodedPdfPin | null;
};

export type ExplodedPdfPageInput = {
  sessionName: string;
  sessionLocation?: string | null;
  companyName?: string | null;
  footerText?: string | null;
  dateLabel: string;
  pageNumber: number;
  totalPages: number;
  parent: ExplodedPdfPhoto | null;
  parentPins: ExplodedPdfPin[];
  details: ExplodedPdfDetail[];
  detailOffset: number;
  totalDetails: number;
};

const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;
const MARGIN = 32;
const TEAL = "#26796e";
const TEAL_DARK = "#1d5f57";
const AMBER = "#a86a23";
const INK = "#233432";
const MUTED = "#64726c";
const BORDER = "#d7ded8";
const PAPER = "#fbfaf6";
const CARD = "#fffefa";
const LEFT_X = MARGIN;
const LEFT_WIDTH = 320;
const RIGHT_X = 380;
const RIGHT_WIDTH = PAGE_WIDTH - MARGIN - RIGHT_X;
const IMAGE_TOP = 156;
const IMAGE_HEIGHT = 348;
const IMAGE_BOTTOM = IMAGE_TOP + IMAGE_HEIGHT;
const DETAIL_TOP = 142;
const DETAIL_CARD_HEIGHT = 124;
const DETAIL_GAP = 13;
const DETAIL_IMAGE_WIDTH = 132;
const DETAIL_IMAGE_HEIGHT = 100;

function clipped(value: string, max = 92): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3).trimEnd()}...` : clean;
}

function photoName(photo: ExplodedPdfPhoto): string {
  return photo.originalFilename?.trim() || `Photo ${photo.id}`;
}

function pinLabel(value: string): string {
  if (/^\d+$/.test(value)) return `P${value.padStart(3, "0")}`;
  const match = value.match(/^(\d+)(d\d*)?$/);
  return match ? `P${match[1].padStart(3, "0")}${match[2] || ""}` : `P${value}`;
}

function fittedImage(
  doc: PDFKit.PDFDocument,
  photo: ExplodedPdfPhoto,
  x: number,
  y: number,
  maxWidth: number,
  maxHeight: number,
): { x: number; y: number; width: number; height: number } | null {
  if (!photo.buffer || !photo.width || !photo.height) return null;
  const scale = Math.min(maxWidth / photo.width, maxHeight / photo.height);
  const width = photo.width * scale;
  const height = photo.height * scale;
  const imageX = x + (maxWidth - width) / 2;
  const imageY = y + (maxHeight - height) / 2;
  doc.image(photo.buffer, imageX, imageY, { width, height });
  return { x: imageX, y: imageY, width, height };
}

function connector(
  doc: PDFKit.PDFDocument,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): void {
  const controlOneX = startX + Math.max(18, (endX - startX) * 0.42);
  const controlTwoX = endX - Math.max(14, (endX - startX) * 0.3);
  doc.save().lineWidth(1).strokeColor("#ea580c").undash();
  doc.moveTo(startX, startY)
    .bezierCurveTo(controlOneX, startY, controlTwoX, endY, endX, endY).stroke();
  doc.restore();
}

function pinMarker(doc: PDFKit.PDFDocument, x: number, y: number, label: string): void {
  const text = pinLabel(label);
  doc.save();
  doc.font("Helvetica-Bold").fontSize(7);
  const radius = Math.max(9, doc.widthOfString(text) / 2 + 3);
  doc.circle(x, y, radius).fill(TEAL);
  doc.fillColor("#ffffff")
    .text(text, x - radius, y - 3.3, { width: radius * 2, align: "center", lineBreak: false });
  doc.restore();
}

type ImageBox = { x: number; y: number; width: number; height: number };

function pinPosition(photo: ExplodedPdfPhoto, pin: ExplodedPdfPin, box: ImageBox) {
  // PhotoMode saves coordinates in the unrotated image space. The loader has
  // already rotated the pixels; transform only the coordinates, not the image.
  let x = pin.xPercent / 100;
  let y = pin.yPercent / 100;
  switch (((photo.rotation ?? 0) % 360 + 360) % 360) {
    case 90: [x, y] = [1 - y, x]; break;
    case 180: [x, y] = [1 - x, 1 - y]; break;
    case 270: [x, y] = [y, 1 - x]; break;
  }
  return { x: box.x + x * box.width, y: box.y + y * box.height };
}

function drawPins(doc: PDFKit.PDFDocument, photo: ExplodedPdfPhoto, pins: ExplodedPdfPin[], box: ImageBox) {
  for (const pin of pins) {
    if (pin.label == null || !pin.label.trim()) continue;
    const position = pinPosition(photo, pin, box);
    pinMarker(doc, position.x, position.y, pin.label);
  }
}

function drawPageHeader(doc: PDFKit.PDFDocument, input: ExplodedPdfPageInput): void {
  doc.rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT).fill(PAPER);
  doc.rect(0, 0, PAGE_WIDTH * 0.72, 5).fill(TEAL);
  doc.rect(PAGE_WIDTH * 0.72, 0, PAGE_WIDTH * 0.28, 5).fill("#d3a052");
  doc.font("Helvetica-Bold").fontSize(7).fillColor(TEAL_DARK)
    .text("FIELD RECORD / PHOTO EVIDENCE", MARGIN, 21, { lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(18).fillColor(INK)
    .text(clipped(input.sessionName || "Photo evidence report", 65), MARGIN, 35, {
      width: 500,
      lineBreak: false,
    });
  if (input.companyName?.trim()) {
    doc.font("Helvetica").fontSize(8).fillColor(MUTED)
      .text(clipped(input.companyName, 55), 540, 38, {
        width: PAGE_WIDTH - MARGIN - 540,
        align: "right",
        lineBreak: false,
      });
  }
  doc.font("Helvetica").fontSize(8).fillColor(MUTED)
    .text(`LOCATION  ${clipped(input.sessionLocation?.trim() || "Not recorded", 60)}`, MARGIN, 63, {
      width: 325,
      lineBreak: false,
    });
  doc.text(`INSPECTION  ${input.dateLabel}`, 382, 63, { width: 170, lineBreak: false });
  doc.text(`PHOTO GROUP  ${input.pageNumber} / ${input.totalPages}`, 558, 63, {
    width: PAGE_WIDTH - MARGIN - 558,
    align: "right",
    lineBreak: false,
  });
  doc.moveTo(MARGIN, 82).lineTo(PAGE_WIDTH - MARGIN, 82).lineWidth(0.7).strokeColor(BORDER).stroke();
}

function drawParent(
  doc: PDFKit.PDFDocument,
  parent: ExplodedPdfPhoto | null,
  details: ExplodedPdfDetail[],
  parentPins: ExplodedPdfPin[],
): void {
  doc.font("Helvetica-Bold").fontSize(8).fillColor(INK)
    .text("PARENT PHOTOGRAPH", LEFT_X, 119, { lineBreak: false });
  if (!parent) {
    doc.rect(LEFT_X, IMAGE_TOP, LEFT_WIDTH, IMAGE_HEIGHT).fill("#f1f4ef").strokeColor(BORDER).stroke();
    doc.font("Helvetica-Bold").fontSize(12).fillColor(INK)
      .text("No photos in this session", LEFT_X + 16, IMAGE_TOP + 140, { width: LEFT_WIDTH - 32, align: "center" });
    doc.font("Helvetica").fontSize(8).fillColor(MUTED)
      .text("Add photos to create a linked evidence report.", LEFT_X + 20, IMAGE_TOP + 164, {
        width: LEFT_WIDTH - 40,
        align: "center",
      });
    return;
  }

  doc.rect(LEFT_X, IMAGE_TOP, LEFT_WIDTH, IMAGE_HEIGHT).fill("#e5e6dc").strokeColor(BORDER).stroke();
  const imageBox = fittedImage(doc, parent, LEFT_X + 1, IMAGE_TOP + 1, LEFT_WIDTH - 2, IMAGE_HEIGHT - 2);
  if (imageBox) {
    doc.save().rect(LEFT_X, IMAGE_TOP, LEFT_WIDTH, IMAGE_HEIGHT).clip();
    doc.rect(LEFT_X, IMAGE_BOTTOM - 20, LEFT_WIDTH, 20).fillOpacity(0.58).fill("#172522").fillOpacity(1);
    doc.font("Helvetica").fontSize(6.5).fillColor("#ffffff")
      .text(clipped(photoName(parent), 52), LEFT_X + 8, IMAGE_BOTTOM - 12, {
        width: LEFT_WIDTH - 16,
        lineBreak: false,
      });
    doc.restore();
  }
  if (!imageBox) return;

  for (const detail of details) {
    const pin = detail.pin;
    const rowIndex = details.indexOf(detail);
    const rowY = DETAIL_TOP + rowIndex * (DETAIL_CARD_HEIGHT + DETAIL_GAP);
    const rowCenterY = rowY + DETAIL_CARD_HEIGHT / 2;
    const start = pin ? pinPosition(parent, pin, imageBox)
      : { x: imageBox.x + imageBox.width, y: IMAGE_TOP + IMAGE_HEIGHT / 2 };
    connector(doc, start.x, start.y, RIGHT_X, rowCenterY);
  }

  drawPins(doc, parent, parentPins, imageBox);
}

function drawDetailCard(
  doc: PDFKit.PDFDocument,
  detail: ExplodedPdfDetail,
  rowIndex: number,
  detailNumber: number,
): void {
  const x = RIGHT_X;
  const y = DETAIL_TOP + rowIndex * (DETAIL_CARD_HEIGHT + DETAIL_GAP);
  doc.rect(x, y, RIGHT_WIDTH, DETAIL_CARD_HEIGHT).fill(CARD).strokeColor(BORDER).lineWidth(0.7).stroke();

  const imageX = x + 9;
  const imageY = y + 12;
  doc.rect(imageX, imageY, DETAIL_IMAGE_WIDTH, DETAIL_IMAGE_HEIGHT).fill("#e6e6da").strokeColor(BORDER).stroke();
  const photo = detail.photo;
  const imageBox = fittedImage(doc, photo, imageX + 1, imageY + 1, DETAIL_IMAGE_WIDTH - 2, DETAIL_IMAGE_HEIGHT - 2);
  doc.rect(imageX + 4, imageY + DETAIL_IMAGE_HEIGHT - 14, DETAIL_IMAGE_WIDTH - 8, 10).fillOpacity(0.68).fill("#172522").fillOpacity(1);
  doc.font("Helvetica-Bold").fontSize(5).fillColor("#ffffff")
    .text(`DETAIL ${String(detailNumber).padStart(2, "0")}`, imageX + 8, imageY + DETAIL_IMAGE_HEIGHT - 11, {
      width: DETAIL_IMAGE_WIDTH - 16,
      lineBreak: false,
    });
  if (imageBox) drawPins(doc, photo, photo.pins || [], imageBox);

  const textX = imageX + DETAIL_IMAGE_WIDTH + 12;
  const textWidth = RIGHT_X + RIGHT_WIDTH - 10 - textX;
  const matchedPin = detail.pin;
  const reference = matchedPin
    ? `PARENT PIN ${pinLabel(detail.pinReference!)}`
    : detail.pinReference
      ? `${pinLabel(detail.pinReference)} NOT FOUND`
      : "PIN REF UNAVAILABLE";
  const referenceColor = matchedPin ? TEAL_DARK : AMBER;
  doc.font("Helvetica").fontSize(5.8).fillColor(referenceColor)
    .text(reference, textX, y + 13, { width: textWidth, lineBreak: false });
  const title = clipped(photo.linkReason?.trim() || "Close-up detail", 55);
  doc.font("Helvetica-Bold").fontSize(8.6).fillColor(INK)
    .text(title, textX, y + 29, { width: textWidth, height: 24, ellipsis: true });
  const note = photo.notes?.trim();
  const caption = note
    ? clipped(note, 120)
    : matchedPin
      ? `Detail photo linked to ${pinLabel(detail.pinReference!)} on the parent image.`
      : detail.pinReference
        ? "Pin label was saved, but no matching pin is present on the parent image."
        : "This detail remains grouped with its parent photo; no pin reference was saved.";
  doc.font("Helvetica").fontSize(6.5).fillColor(MUTED)
    .text(caption, textX, y + 58, { width: textWidth, height: 48, ellipsis: true });
}

function* explodedPageSteps(doc: PDFKit.PDFDocument, input: ExplodedPdfPageInput): Generator<void> {
  doc.addPage({ size: "LETTER", layout: "landscape", margin: 0 });
  drawPageHeader(doc, input);
  yield;
  drawParent(doc, input.parent, input.details, input.parentPins);

  if (!input.parent) {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(INK)
      .text("DETAIL PHOTOGRAPHS", RIGHT_X, 119, { lineBreak: false });
  } else if (input.totalDetails === 0) {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(INK)
      .text("DETAIL PHOTOGRAPHS", RIGHT_X, 119, { lineBreak: false });
    doc.rect(RIGHT_X, DETAIL_TOP, RIGHT_WIDTH, DETAIL_CARD_HEIGHT).fill(CARD).strokeColor(BORDER).stroke();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(INK)
      .text("No linked detail photos", RIGHT_X + 16, DETAIL_TOP + 37, {
        width: RIGHT_WIDTH - 32,
        align: "center",
      });
    doc.font("Helvetica").fontSize(7).fillColor(MUTED)
      .text("This parent photo is included without child photos.", RIGHT_X + 16, DETAIL_TOP + 59, {
        width: RIGHT_WIDTH - 32,
        align: "center",
      });
  } else {
    const start = input.detailOffset + 1;
    const end = input.detailOffset + input.details.length;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(INK)
      .text(`DETAIL PHOTOGRAPHS  ${start}-${end} OF ${input.totalDetails}`, RIGHT_X, 119, { lineBreak: false });
    for (const [index, detail] of input.details.entries()) {
      yield;
      drawDetailCard(doc, detail, index, input.detailOffset + index + 1);
    }
  }

  const footer = input.footerText?.trim() || `Field inspection record | ${input.sessionName}`;
  doc.moveTo(MARGIN, 555).lineTo(PAGE_WIDTH - MARGIN, 555).lineWidth(0.7).strokeColor(BORDER).stroke();
  doc.font("Helvetica").fontSize(6.4).fillColor(MUTED)
    .text(clipped(footer, 125), MARGIN, 566, { width: PAGE_WIDTH - MARGIN * 2 - 70, lineBreak: false });
  doc.font("Helvetica").fontSize(6.4).fillColor(MUTED)
    .text(`PAGE ${input.pageNumber} OF ${input.totalPages}`, PAGE_WIDTH - MARGIN - 70, 566, {
      width: 70,
      align: "right",
      lineBreak: false,
    });
}

export function drawExplodedPhotoPage(doc: PDFKit.PDFDocument, input: ExplodedPdfPageInput): void {
  for (const _step of explodedPageSteps(doc, input)) { /* synchronous compatibility API */ }
}

export async function drawExplodedPhotoPageStreamed(
  doc: PDFKit.PDFDocument, input: ExplodedPdfPageInput, checkpoint: () => Promise<void>,
): Promise<void> {
  for (const _step of explodedPageSteps(doc, input)) await checkpoint();
}

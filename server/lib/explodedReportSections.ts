import { drawExplodedPhotoPageStreamed, explodedPinLabel, type ExplodedPdfPhoto, type ExplodedPdfPin } from "./explodedPhotoPdf";
import { PDF_REPORT_THEME as theme } from "./pdfReportTheme";
import { selectPrimaryPinForEntry } from "@shared/pinLinking";

type Section = { aisle: string; section: string; photos: any[]; entries: any[] };
type LoadedPhoto = { buffer: Buffer; imgW: number; imgH: number };

/**
 * The layout-specific stage only. Inventory eligibility, formatting, opening
 * summary, navigation, closing totals and audit remain owned by the shared report.
 */
export async function renderExplodedReportSections(options: {
  doc: PDFKit.PDFDocument;
  session: { name: string; location?: string | null };
  sections: Section[];
  entries: any[];
  pins: any[];
  getPinColor?: (pin: any, photoId: number, photo: any) => string | undefined;
  loadPhoto: (photo: any) => Promise<LoadedPhoto>;
  checkpoint: () => Promise<void>;
  companyName: string | null;
  footerText: string | null;
  dateLabel: string;
  addSectionDestination: (aisle: string, section: string, y: number) => void;
  drawTable: (entries: any[], pinMap: Map<number, string>, y: number) => Promise<number>;
}) {
  const { doc, sections, entries, pins, getPinColor, loadPhoto, checkpoint, addSectionDestination, drawTable } = options;
  const photos = sections.flatMap(section => section.photos);
  const byId = new Map(photos.map(photo => [photo.id, photo]));
  const children = new Map<number, any[]>();
  const linked = new Set<number>();
  for (const photo of photos) {
    if (!photo.isDetailShot || photo.parentPhotoId == null || !byId.has(photo.parentPhotoId)) continue;
    const details = children.get(photo.parentPhotoId) || [];
    details.push(photo);
    children.set(photo.parentPhotoId, details);
    linked.add(photo.id);
  }
  // Malformed cycles have no natural root. Promote each still-unvisited photo
  // below so even legacy metadata cannot silently suppress evidence.
  const renderedPhotos = new Set<number>();
  const renderedEntries = new Set<number>();
  const activeEntryIds = new Set(entries.map(entry => entry.id));
  const pinsByPhoto = new Map<number, any[]>();
  for (const pin of pins) {
    const list = pinsByPhoto.get(pin.photoId) || [];
    list.push(pin);
    pinsByPhoto.set(pin.photoId, list);
  }
  const photoPins = (id: number): ExplodedPdfPin[] => {
    const photo = byId.get(id);
    return (pinsByPhoto.get(id) || [])
      .slice()
      .sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
      .map(pin => ({
        label: pin.label,
        xPercent: Number.isFinite(pin.xPercent) ? Math.min(100, Math.max(0, pin.xPercent)) : 50,
        yPercent: Number.isFinite(pin.yPercent) ? Math.min(100, Math.max(0, pin.yPercent)) : 50,
        color: getPinColor && photo ? getPinColor(pin, id, photo) : undefined,
      }));
  };
  const view = (photo: any, loaded: LoadedPhoto): ExplodedPdfPhoto => ({
    ...photo, ...loaded, width: loaded.imgW, height: loaded.imgH, pins: photoPins(photo.id),
  });
  const writeRows = async (rows: any[], map: Map<number, string>) => {
    if (!rows.length) return;
    doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
    doc.font("Helvetica-Bold").fontSize(14).fillColor(theme.accent)
      .text("Found Reels", 36, 36, { lineBreak: false });
    await drawTable(rows, map, 60);
    for (const entry of rows) renderedEntries.add(entry.id);
  };
  const group = async (parent: any) => {
    if (renderedPhotos.has(parent.id)) return;
    renderedPhotos.add(parent.id);
    const details = (children.get(parent.id) || []).filter(photo => !renderedPhotos.has(photo.id))
      .sort((a, b) => a.id - b.id);
    for (const photo of details) renderedPhotos.add(photo.id);
    const parentLoaded = await loadPhoto(parent);
    const parentRawPins = (pinsByPhoto.get(parent.id) || []).slice().sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    const parentPinById = new Map(parentRawPins.map(p => [p.id, p]));
    const parentPins = photoPins(parent.id);
    for (let offset = 0; offset < Math.max(1, details.length); offset += 3) {
      const detailViews = [];
      // One parent plus at most three detail buffers, independent of report size.
      for (const photo of details.slice(offset, offset + 3)) {
        const legacyReference = photo.linkedPinLabel?.trim() || null;
        let pinReference: string | null = legacyReference;
        let matchedParentPin: ExplodedPdfPin | null = legacyReference
          ? parentPins.find(pin => String(pin.label) === legacyReference) || null
          : null;
        if (!matchedParentPin) {
          const detailPins = (pinsByPhoto.get(photo.id) || []).slice().sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
          const linkedDetailPin = detailPins.find(dp => dp.parentPinId != null && parentPinById.has(dp.parentPinId));
          if (linkedDetailPin) {
            const rawParent = parentPinById.get(linkedDetailPin.parentPinId);
            if (rawParent) {
              pinReference = rawParent.label ? String(rawParent.label) : null;
              matchedParentPin = {
                label: rawParent.label,
                xPercent: Number.isFinite(rawParent.xPercent) ? Math.min(100, Math.max(0, rawParent.xPercent)) : 50,
                yPercent: Number.isFinite(rawParent.yPercent) ? Math.min(100, Math.max(0, rawParent.yPercent)) : 50,
                color: getPinColor ? getPinColor(rawParent, parent.id, parent) : undefined,
              };
            }
          }
        }
        detailViews.push({
          photo: view(photo, await loadPhoto(photo)),
          pinReference,
          pin: matchedParentPin,
        });
      }
      await drawExplodedPhotoPageStreamed(doc, {
        sessionName: options.session.name, sessionLocation: options.session.location,
        companyName: options.companyName, footerText: options.footerText, dateLabel: options.dateLabel,
        pageNumber: 0, totalPages: 0, reportPageLabels: true,
        parent: view(parent, parentLoaded), parentPins, details: detailViews,
        detailOffset: offset, totalDetails: details.length,
      }, checkpoint);
      // Resolve child locations even when their metadata differs from the parent.
      for (const photo of [parent, ...details.slice(offset, offset + 3)]) {
        addSectionDestination(photo.aisle || "", photo.section || "", 90);
      }
    }
    const groupPhotoIds = new Set([parent.id, ...details.map(photo => photo.id)]);
    const groupPins = pins.filter(pin => groupPhotoIds.has(pin.photoId));
    const pinsByEntryId = new Map<number, any[]>();
    for (const pin of groupPins) {
      if (pin.entryId != null) {
        const list = pinsByEntryId.get(pin.entryId) || [];
        list.push(pin);
        pinsByEntryId.set(pin.entryId, list);
      }
    }
    const entryPins = new Map<number, string>();
    const entryById = new Map(entries.map(e => [e.id, e]));
    for (const [entryId, candidatePins] of pinsByEntryId) {
      const primary = selectPrimaryPinForEntry(candidatePins, byId, entryById.get(entryId)?.photoId);
      if (primary?.label) {
        entryPins.set(entryId, explodedPinLabel(String(primary.label)));
      }
    }
    const entryIds = new Set(groupPins.map(pin => pin.entryId));
    const rows = entries.filter(entry => !renderedEntries.has(entry.id)
      && (entryIds.has(entry.id) || groupPhotoIds.has(entry.photoId)));
    await writeRows(rows, entryPins);
  };
  for (const section of sections) {
    await checkpoint();
    const roots = section.photos.filter(photo => !linked.has(photo.id)).sort((a, b) => a.id - b.id);
    for (const parent of roots) await group(parent);
    // Inventory without a usable pin is still report content in its own location.
    const rows = section.entries.filter(entry => activeEntryIds.has(entry.id)
      && !renderedEntries.has(entry.id)
      && !byId.has(entry.photoId)
      && !pins.some(pin => pin.entryId === entry.id && byId.has(pin.photoId)));
    const onlyExcludedEntries = section.entries.length > 0
      && section.entries.every(entry => !activeEntryIds.has(entry.id));
    // Photo-associated rows can belong to a different inventory location. Their
    // actual table row will register that destination; do not bind it to a
    // premature empty page before its photo group is rendered.
    if (rows.length || (!section.photos.length && onlyExcludedEntries)) {
      doc.addPage({ size: "LETTER", layout: "landscape", margin: 36 });
      addSectionDestination(section.aisle, section.section, 36);
      doc.font("Helvetica-Bold").fontSize(12).fillColor(theme.accent)
        .text(`Aisle ${section.aisle || "—"} / Section ${section.section || "—"}`, 36, 36, { lineBreak: false });
      if (rows.length) {
        await drawTable(rows, new Map(), 60);
        rows.forEach(entry => renderedEntries.add(entry.id));
      }
    }
  }
  for (const photo of photos) await group(photo);
  // Covers active entries with stale/missing links, independently of photo metadata.
  await writeRows(entries.filter(entry => !renderedEntries.has(entry.id)), new Map());
}

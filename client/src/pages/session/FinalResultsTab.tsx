import { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart2, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, X, CheckCircle2, AlertTriangle, XCircle, FileSpreadsheet, Info, Flag, Download, Search, MapPin, ArrowUpDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PullToRefresh } from "@/components/PullToRefresh";
import { queryClient } from "@/lib/queryClient";
import ZoomablePinPhotoViewer from "./ZoomablePinPhotoViewer";
import { useToast } from "@/hooks/use-toast";
import type { Entry, Photo, Pin, ReviewResponse } from "@shared/schema";
import { toDisplayUnit, unitLabel } from "@/lib/unit-conversion";
import type { UnitType } from "@/lib/unit-conversion";
import {
  INVENTORY_FILE_ACCEPT,
  compareInventoryRows,
  filterAndSortInventoryRows,
  getInventoryFilterCounts,
  getInventoryVarianceDelta,
  getInventoryVarianceDirection,
  parseInventoryFile,
  summarizeInventoryVariances,
  type ComparedRow as BaseComparedRow,
  type InventoryFilter,
  type InventorySort,
  type MatchStatus,
  type ParsedInventorySheet,
  type VarianceDirection,
} from "@/lib/inventoryComparison";

// ─── Types ───────────────────────────────────────────────────────────────────

interface TallyRow {
  catalog: string;
  vendorCode: string;
  totalReels: number;
  totalFootage: number;
  locations: { aisle: string; section: string; reelCount: number; footage: number | null; pinLabel?: string; photoId?: number; pinId?: number }[];
}

type ComparedRow = BaseComparedRow<TallyRow>;

type LocationPreviewChoice = { photo: Photo; pin: Pin };
type LocationPreviewState = {
  choices: LocationPreviewChoice[];
  activeIndex: number;
};

type FieldCheckPin = TallyRow["locations"][number] & {
  checkId: string;
};

interface FieldCheckCandidate {
  key: string;
  catalog: string;
  vendorCode: string;
  previewLocations: TallyRow["locations"];
  locations: FieldCheckPin[];
}

interface FieldCheckAisle {
  aisle: string;
  sections: {
    section: string;
    candidates: FieldCheckCandidate[];
  }[];
}

const locationCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function buildPositiveVarianceFieldCheckGroups(rows: ComparedRow[]): FieldCheckAisle[] {
  const aisles = new Map<string, Map<string, Map<string, FieldCheckCandidate>>>();
  for (const row of rows) {
    if (getInventoryVarianceDirection(row) !== "over") continue;

    for (const [index, location] of row.locations.entries()) {
      const aisle = location.aisle.trim();
      const section = location.section.trim();
      let sections = aisles.get(aisle);
      if (!sections) {
        sections = new Map();
        aisles.set(aisle, sections);
      }
      let candidates = sections.get(section);
      if (!candidates) {
        candidates = new Map();
        sections.set(section, candidates);
      }

      const key = JSON.stringify([row.catalog, row.vendorCode]);
      let candidate = candidates.get(key);
      if (!candidate) {
        candidate = {
          key,
          catalog: row.catalog,
          vendorCode: row.vendorCode,
          previewLocations: sortLocations(row.locations),
          locations: [],
        };
        candidates.set(key, candidate);
      }
      const identity = location.pinId != null
        ? `pin:${location.pinId}`
        : `location:${JSON.stringify([row.catalog, row.vendorCode, aisle, section, location.photoId, location.pinLabel, index])}`;
      candidate.locations.push({ ...location, checkId: identity });
    }
  }

  return Array.from(aisles, ([aisle, sections]) => ({
    aisle,
    sections: Array.from(sections, ([section, candidates]) => ({
      section,
      candidates: Array.from(candidates.values())
        .map(candidate => ({
          ...candidate,
          locations: candidate.locations.sort((a, b) =>
            locationCollator.compare(a.pinLabel ?? "", b.pinLabel ?? "") ||
            locationCollator.compare(a.checkId, b.checkId),
          ),
        }))
        .sort((a, b) =>
          locationCollator.compare(a.catalog, b.catalog) ||
          locationCollator.compare(a.vendorCode, b.vendorCode),
        ),
    })).sort((a, b) => locationCollator.compare(a.section, b.section)),
  })).sort((a, b) => locationCollator.compare(a.aisle, b.aisle));
}
// ─── LocationList (collapsible) ──────────────────────────────────────────────

function sortLocations(locations: TallyRow["locations"]) {
  return [...locations].sort((a, b) => {
    const aisleA = isNaN(Number(a.aisle)) ? a.aisle : String(Number(a.aisle)).padStart(10, "0");
    const aisleB = isNaN(Number(b.aisle)) ? b.aisle : String(Number(b.aisle)).padStart(10, "0");
    const ac = aisleA.localeCompare(aisleB);
    if (ac !== 0) return ac;
    const secA = isNaN(Number(a.section)) ? a.section : String(Number(a.section)).padStart(10, "0");
    const secB = isNaN(Number(b.section)) ? b.section : String(Number(b.section)).padStart(10, "0");
    return secA.localeCompare(secB);
  });
}

function LocationList({
  locations,
  currentUnit,
  onPinClick,
  variant = "desktop",
  rowIndex,
}: {
  locations: TallyRow["locations"];
  currentUnit: UnitType;
  onPinClick?: (
    photoId: number,
    pinId: number,
    orderedLocations: TallyRow["locations"],
  ) => void;
  variant?: "desktop" | "mobile";
  rowIndex?: number;
}) {
  const [open, setOpen] = useState(false);
  const uLabel = unitLabel(currentUnit);
  if (!locations.length) {
    return (
      <span className="text-xs text-muted-foreground">
        {variant === "mobile" ? "No session pin locations" : "—"}
      </span>
    );
  }
  const sortedLocations = sortLocations(locations);

  if (variant === "mobile") {
    return (
      <div className="space-y-1.5">
        <button
          type="button"
          className="w-full min-h-[40px] flex items-center justify-between gap-2 rounded-md border border-border/80 bg-background/80 px-3 py-2 text-xs font-medium text-foreground active:bg-muted/60 transition-colors"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
          data-testid={`mobile-toggle-locations-${rowIndex ?? 0}`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span>
              {locations.length} location{locations.length !== 1 ? "s" : ""}
            </span>
          </span>
          {open ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" /> : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />}
        </button>
        {open && (
          <ul className="space-y-1.5">
            {sortedLocations.map((loc, i) => {
              const label = `${loc.pinLabel ? `${loc.pinLabel} — ` : ""}Aisle ${loc.aisle} / Sec ${loc.section}${loc.reelCount > 1 ? ` ×${loc.reelCount}` : ""}${loc.footage != null ? ` — ${toDisplayUnit(loc.footage, currentUnit).toLocaleString()} ${uLabel}` : ""}`;
              const canLink = onPinClick && loc.photoId != null && loc.pinId != null;
              return (
                <li key={i} className="text-xs font-mono">
                  {canLink ? (
                    <button
                      type="button"
                      className="w-full min-h-[44px] flex items-center justify-between gap-2 rounded-md border border-blue-500/30 bg-blue-500/5 px-3 py-2 text-left text-xs font-mono text-blue-700 dark:text-blue-400 active:bg-blue-500/15 transition-colors break-words"
                      onClick={() => onPinClick!(loc.photoId!, loc.pinId!, sortedLocations)}
                      data-testid={`mobile-link-pin-location-${rowIndex ?? 0}-${i}`}
                    >
                      <span className="min-w-0 break-words">{label}</span>
                      <span className="text-[11px] font-sans font-medium shrink-0 underline">Photo</span>
                    </button>
                  ) : (
                    <div className="w-full rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-muted-foreground break-words">
                      {label}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => setOpen(o => !o)}
        data-testid="button-toggle-locations"
      >
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {locations.length} location{locations.length !== 1 ? "s" : ""}
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 pl-1">
          {sortedLocations.map((loc, i) => {
            const label = `${loc.pinLabel ? `${loc.pinLabel} — ` : ""}Aisle ${loc.aisle} / Sec ${loc.section}${loc.reelCount > 1 ? ` ×${loc.reelCount}` : ""}${loc.footage != null ? ` — ${toDisplayUnit(loc.footage, currentUnit).toLocaleString()} ${uLabel}` : ""}`;
            const canLink = onPinClick && loc.photoId != null && loc.pinId != null;
            return (
              <li key={i} className="text-xs font-mono">
                {canLink ? (
                  <button
                    type="button"
                    className="text-blue-600 dark:text-blue-400 underline hover:text-blue-800 dark:hover:text-blue-300 cursor-pointer transition-colors text-left"
                    onClick={() => onPinClick!(loc.photoId!, loc.pinId!, sortedLocations)}
                    data-testid={`link-pin-location-${i}`}
                  >
                    {label}
                  </button>
                ) : (
                  <span className="text-muted-foreground">{label}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ─── StatusBadge ─────────────────────────────────────────────────────────────

function StatusBadge({
  status,
  direction,
  mobile = false,
}: {
  status: MatchStatus | null;
  direction: VarianceDirection;
  mobile?: boolean;
}) {
  if (!status) return null;
  const prefix = mobile ? "mobile-" : "";
  if (status === "match") return (
    <Badge
      className="bg-muted text-muted-foreground border border-border text-[10px]"
      data-testid={`${prefix}badge-match`}
      data-variance="neutral"
    >
      <CheckCircle2 className="h-3 w-3 mr-0.5" /> Match
    </Badge>
  );
  if (status === "discrepancy") {
    const discrepancyClass =
      direction === "over"
        ? "bg-green-600/20 text-green-700 dark:text-green-400 border border-green-600/30 text-[10px]"
        : direction === "under"
          ? "bg-red-500/20 text-red-700 dark:text-red-400 border border-red-500/30 text-[10px]"
          : "bg-muted text-muted-foreground border border-border text-[10px]";
    const label = mobile
      ? direction === "over"
        ? "Over"
        : direction === "under"
          ? "Under"
          : "Differs"
      : "Differs";
    return (
      <Badge
        className={discrepancyClass}
        data-testid={`${prefix}badge-discrepancy`}
        data-variance={direction}
      >
        <AlertTriangle className="h-3 w-3 mr-0.5" /> {label}
      </Badge>
    );
  }
  return (
    <Badge
      className="bg-violet-100 dark:bg-violet-400/20 text-violet-800 dark:text-violet-200 border border-violet-300 dark:border-violet-400/40 text-[10px]"
      data-testid={`${prefix}badge-unmatched`}
      data-variance="unmatched"
    >
      <XCircle className="h-3 w-3 mr-0.5" /> Unmatched
    </Badge>
  );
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

const INVENTORY_FILTER_OPTIONS: { value: InventoryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "issues", label: "Issues" },
  { value: "over", label: "Over (+)" },
  { value: "under", label: "Under (-)" },
  { value: "unmatched", label: "Unmatched" },
  { value: "matched", label: "Matched" },
];

// ─── DropZone ────────────────────────────────────────────────────────────────

function DropZone({ onFile, compact = false, disabled = false }: {
  onFile: (file: File) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) onFile(file);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onFile(file);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div
      className={`${compact ? "border rounded-md px-3 py-2" : "border-2 border-dashed rounded-lg p-8"} text-center cursor-pointer transition-colors ${disabled ? "cursor-not-allowed opacity-60" : dragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-muted/30"}`}
      onDragOver={e => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={e => { if (!disabled) handleDrop(e); }}
      onClick={() => { if (!disabled) inputRef.current?.click(); }}
      data-testid="dropzone-inventory"
    >
      <input
        ref={inputRef}
        type="file"
        accept={INVENTORY_FILE_ACCEPT}
        className="hidden"
        disabled={disabled}
        onChange={handleChange}
        data-testid="input-inventory-file"
      />
      {compact ? (
        <p className="text-xs font-medium">{disabled ? "Saving inventory…" : "Replace inventory spreadsheet"}</p>
      ) : (
        <>
          <FileSpreadsheet className="h-10 w-10 mx-auto mb-3 text-muted-foreground" />
          <p className="text-sm font-medium mb-1">Upload inventory spreadsheet</p>
          <p className="text-xs text-muted-foreground">Drag and drop or click to select</p>
          <p className="text-xs text-muted-foreground mt-1">Accepts .xlsx, .ods, .csv, .tsv, .txt</p>
        </>
      )}
    </div>
  );
}

// ─── FinalResultsTab ─────────────────────────────────────────────────────────

export default function FinalResultsTab({
  sessionId, entries, photos, onSwitchToFlagged, onSwitchToReview, refreshDisabled = false, canEdit = true,
}: {
  sessionId: number;
  entries: Entry[];
  photos: Photo[];
  onSwitchToFlagged?: (section: "pins" | "review") => void;
  onSwitchToReview?: () => void;
  refreshDisabled?: boolean;
  canEdit?: boolean;
}) {
  const { toast } = useToast();

  const { data: settings } = useQuery<{ defaultUnit: string }>({
    queryKey: ["/api/settings"],
    select: (data: any) => ({ defaultUnit: data?.defaultUnit ?? "feet" }),
  });
  const currentUnit: UnitType = (settings?.defaultUnit as UnitType) || "feet";
  const uLabel = unitLabel(currentUnit);

  const { data: sessionPins = [] } = useQuery<Pin[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "pins"],
    enabled: sessionId > 0,
  });

  const { data: reviewResponses = [] } = useQuery<ReviewResponse[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "review-responses"],
    enabled: sessionId > 0,
  });

  const reviewStats = useMemo(() => {
    const pinFlaggedEntryIds = new Set<number>();
    for (const p of sessionPins) {
      if (p.entryId && p.flagged) pinFlaggedEntryIds.add(p.entryId);
    }
    const reviewableEntries = entries.filter(e => {
      if (pinFlaggedEntryIds.has(e.id)) return false;
      if (e.notes && e.notes.includes("[Resolved from flag")) return false;
      return true;
    });
    const total = reviewableEntries.length;
    const reviewedIds = new Set(reviewResponses.map(r => r.entryId));
    const notReviewed = reviewableEntries.filter(e => !reviewedIds.has(e.id)).length;
    const pinFlagged = sessionPins.filter(p => p.flagged).length;
    const reviewFlagged = new Set(reviewResponses.filter(r => r.verdict === "flagged").map(r => r.entryId)).size;
    return { total, notReviewed, pinFlagged, reviewFlagged };
  }, [entries, reviewResponses, sessionPins]);

  const photoMap = useMemo(() => new Map(photos.map(p => [p.id, p])), [photos]);

  const entryMap = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries]);
  const pinMap = useMemo(() => new Map(sessionPins.map(pin => [pin.id, pin])), [sessionPins]);
  const [locationPreview, setLocationPreview] = useState<LocationPreviewState | null>(null);
  const showLocationPreview = useCallback((
    photoId: number,
    pinId: number,
    orderedLocations: TallyRow["locations"],
  ) => {
    const clickedLocation = orderedLocations.find(
      location => location.photoId === photoId && location.pinId === pinId,
    );
    const clickedPhoto = photoMap.get(photoId);
    const clickedPin = pinMap.get(pinId);
    if (
      !clickedLocation ||
      !clickedPhoto ||
      !clickedPin ||
      clickedPhoto.sessionId !== sessionId ||
      clickedPin.photoId !== photoId
    ) {
      return;
    }

    const choices: LocationPreviewChoice[] = [];
    const seenPhotoIds = new Set<number>();
    for (const location of orderedLocations) {
      if (location.photoId == null || location.pinId == null || seenPhotoIds.has(location.photoId)) {
        continue;
      }
      const photo = photoMap.get(location.photoId);
      const pin = pinMap.get(location.pinId);
      if (!photo || !pin || photo.sessionId !== sessionId || pin.photoId !== photo.id) {
        continue;
      }
      seenPhotoIds.add(photo.id);
      choices.push({ photo, pin });
    }

    const activeIndex = choices.findIndex(choice => choice.photo.id === photoId);
    if (activeIndex < 0) return;
    choices[activeIndex] = { photo: clickedPhoto, pin: clickedPin };
    setLocationPreview({ choices, activeIndex });
  }, [photoMap, pinMap, sessionId]);

  const tallyRows = useMemo<TallyRow[]>(() => {
    const map = new Map<string, TallyRow>();
    for (const pin of sessionPins) {
      const entry = pin.entryId ? entryMap.get(pin.entryId) : undefined;
      const pinWire = (pin.wireDetails || "").trim();
      const entryWire = (entry?.reelTag || "").trim() || (entry?.wireType || "").trim();
      const catalog = pinWire || entryWire || "(uncataloged)";
      const pinVendor = (pin.vendorCode || "").trim();
      const entryVendor = (entry?.manufacturer || "").trim();
      const vendorCode = pinVendor || entryVendor || "";
      const key = `${catalog}|||${vendorCode}`;
      const photo = photoMap.get(pin.photoId);
      const aisle = photo?.aisle || "";
      const section = photo?.section || "";
      const reelCount = pin.reelCount ?? entry?.reelCount ?? 1;
      const footage = pin.footage ?? (entry?.footage != null ? entry.footage / Math.max(1, reelCount) : null);
      // A linked entry already stores the combined length, including indivisible totals.
      const totalFootage = entry?.footage ?? (pin.footage != null ? pin.footage * reelCount : null);

      if (!map.has(key)) {
        map.set(key, { catalog, vendorCode, totalReels: 0, totalFootage: 0, locations: [] });
      }
      const row = map.get(key)!;
      row.totalReels += reelCount;
      row.totalFootage += totalFootage ?? 0;
      const pinLabel = pin.label ? `Pin ${pin.label}` : undefined;
      const locExtra = { photoId: pin.photoId, pinId: pin.id };
      row.locations.push({ aisle, section, reelCount, footage, ...(pinLabel !== undefined ? { pinLabel } : {}), ...locExtra });
    }

    return Array.from(map.values()).sort((a, b) => {
      const cc = a.catalog.localeCompare(b.catalog);
      if (cc !== 0) return cc;
      return a.vendorCode.localeCompare(b.vendorCode);
    });
  }, [sessionPins, photoMap, entryMap]);

  const [inventory, setInventory] = useState<ParsedInventorySheet | null>(null);
  const [inventoryFileName, setInventoryFileName] = useState<string | null>(null);
  const [inventoryUpdatedBy, setInventoryUpdatedBy] = useState<string | null>(null);
  const [inventoryUpdatedAt, setInventoryUpdatedAt] = useState<string | null>(null);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [restoringInventory, setRestoringInventory] = useState(false);
  const [clearingInventory, setClearingInventory] = useState(false);
  const [downloadingInventory, setDownloadingInventory] = useState(false);
  const [tallyExpanded, setTallyExpanded] = useState(true);
  const [inventoryFilter, setInventoryFilter] = useState<InventoryFilter>("all");
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventorySort, setInventorySort] = useState<InventorySort>("catalog");
  const [hideUnmatched, setHideUnmatched] = useState(false);
  const [fieldCheckExpanded, setFieldCheckExpanded] = useState(false);
  const [checkedFieldLocations, setCheckedFieldLocations] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    setInventory(null);
    setInventoryFileName(null);
    setInventoryUpdatedBy(null);
    setInventoryUpdatedAt(null);
    setInventoryError(null);
    setInventoryFilter("all");
    setInventorySearch("");
    setInventorySort("catalog");
    setHideUnmatched(false);
    setRestoringInventory(true);
    const baseUrl = `/api/sessions/${sessionId}/inventory-file`;
    void (async () => {
      try {
        const metadataResponse = await fetch(baseUrl, { credentials: "same-origin" });
        if (metadataResponse.status === 404) return;
        if (!metadataResponse.ok) {
          throw new Error(`Could not load saved inventory (HTTP ${metadataResponse.status})`);
        }
        const metadata = await metadataResponse.json() as {
          originalFilename: string;
          fileSize: number;
          updatedBy?: string | null;
          updatedAt?: string;
        };
        if (!active) return;
        setInventoryFileName(metadata.originalFilename);
        setInventoryUpdatedBy(metadata.updatedBy ?? null);
        setInventoryUpdatedAt(metadata.updatedAt ?? null);
        const downloadResponse = await fetch(`${baseUrl}/download`, { credentials: "same-origin" });
        if (!downloadResponse.ok) {
          throw new Error(`Could not download saved inventory (HTTP ${downloadResponse.status})`);
        }
        const blob = await downloadResponse.blob();
        const file = new File([blob], metadata.originalFilename, { type: "application/octet-stream" });
        const parsed = await parseInventoryFile(file);
        if (!parsed.rows.length) {
          throw new Error("No usable rows were found in the saved spreadsheet.");
        }
        if (active) {
          setInventory(parsed);
          setInventoryError(null);
        }
      } catch (error) {
        if (active) {
          const message = error instanceof Error ? error.message : String(error);
          setInventoryError(message);
        }
      } finally {
        if (active) setRestoringInventory(false);
      }
    })();
    return () => { active = false; };
  }, [sessionId]);

  const handleFile = useCallback(async (file: File) => {
    setParsing(true);
    setInventoryError(null);
    try {
      const parsed = await parseInventoryFile(file);
      if (!parsed.rows.length) {
        throw new Error("Could not detect usable rows in the spreadsheet.");
      }
      const response = await fetch(`/api/sessions/${sessionId}/inventory-file`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Inventory-Filename": encodeURIComponent(file.name),
        },
        body: file,
      });
      if (!response.ok) {
        let message = `Could not save inventory (HTTP ${response.status})`;
        try {
          const body = await response.json();
          if (typeof body.message === "string") message = body.message;
        } catch {}
        throw new Error(message);
      }
      const saved = await response.json() as {
        originalFilename?: string;
        updatedBy?: string | null;
        updatedAt?: string;
      };
      setInventory(parsed);
      setInventoryFileName(saved.originalFilename || file.name);
      setInventoryUpdatedBy(saved.updatedBy ?? null);
      setInventoryUpdatedAt(saved.updatedAt ?? null);
      setInventoryError(null);
      toast({ title: "File loaded", description: `${parsed.rows.length} inventory rows parsed from "${file.name}"` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setInventoryError(message);
      toast({ title: "Failed to load or save inventory", description: message, variant: "destructive" });
    } finally {
      setParsing(false);
    }
  }, [sessionId, toast]);

  const downloadInventoryFile = useCallback(async () => {
    if (!inventoryFileName) return;
    setDownloadingInventory(true);
    setInventoryError(null);
    let failureMessage = "Could not download the saved workbook. Please try again.";
    try {
      const response = await fetch(`/api/sessions/${sessionId}/inventory-file/download`, {
        credentials: "same-origin",
      });
      if (!response.ok) {
        try {
          const body = await response.json();
          if (typeof body.message === "string") failureMessage = body.message;
        } catch {}
        throw new Error(failureMessage);
      }
      const blob = await response.blob();
      if (!blob.size) {
        failureMessage = "The saved workbook is empty and could not be downloaded.";
        throw new Error(failureMessage);
      }
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = inventoryFileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      toast({ title: "Download started", description: inventoryFileName });
    } catch {
      setInventoryError(failureMessage);
      toast({ title: "Could not download workbook", description: failureMessage, variant: "destructive" });
    } finally {
      setDownloadingInventory(false);
    }
  }, [inventoryFileName, sessionId, toast]);

  const clearInventory = useCallback(async () => {
    setClearingInventory(true);
    try {
      const response = await fetch(`/api/sessions/${sessionId}/inventory-file`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (!response.ok) {
        let message = `Could not clear inventory (HTTP ${response.status})`;
        try {
          const body = await response.json();
          if (typeof body.message === "string") message = body.message;
        } catch {}
        throw new Error(message);
      }
      setInventory(null);
      setInventoryFileName(null);
      setInventoryUpdatedBy(null);
      setInventoryUpdatedAt(null);
      setInventoryError(null);
      setInventoryFilter("all");
      setInventorySearch("");
      setInventorySort("catalog");
      setHideUnmatched(false);
      toast({ title: "Inventory cleared" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setInventoryError(message);
      toast({ title: "Failed to clear inventory", description: message, variant: "destructive" });
    } finally {
      setClearingInventory(false);
    }
  }, [sessionId, toast]);

  const tallySummary = useMemo(() => {
    const totalReels = tallyRows.reduce((total, row) => total + row.totalReels, 0);
    const totalFootage = tallyRows.reduce((total, row) => total + row.totalFootage, 0);
    return { totalReels, totalFootage, catalogVendorRows: tallyRows.length };
  }, [tallyRows]);

  const comparedRows = useMemo<ComparedRow[]>(() => {
    return compareInventoryRows(tallyRows, inventory, (inv) => ({
      catalog: inv.catalog,
      vendorCode: inv.vendorCode,
      totalReels: 0,
      totalFootage: 0,
      locations: [],
    }));
  }, [inventory, tallyRows]);

  const visibleComparedRows = useMemo(
    () => comparedRows.filter(row =>
      row.totalReels !== 0 ||
      row.totalFootage !== 0 ||
      (row.invReelCount != null && row.invReelCount !== 0) ||
      (row.invFootage != null && row.invFootage !== 0)
    ),
    [comparedRows],
  );

  const positiveVarianceRows = useMemo(
    () => visibleComparedRows.filter(row => getInventoryVarianceDirection(row) === "over"),
    [visibleComparedRows],
  );
  const fieldCheckGroups = useMemo(
    () => buildPositiveVarianceFieldCheckGroups(positiveVarianceRows),
    [positiveVarianceRows],
  );

  useEffect(() => {
    setCheckedFieldLocations(new Set());
  }, [inventory, tallyRows]);

  const summaryStats = useMemo(() => {
    if (!inventory) return null;
    const matched = visibleComparedRows.filter(r => r.status === "match").length;
    const discrepancy = visibleComparedRows.filter(r => r.status === "discrepancy").length;
    const unmatched = visibleComparedRows.filter(r => r.status === "unmatched").length;
    return { matched, discrepancy, unmatched };
  }, [inventory, visibleComparedRows]);

  const varianceStats = useMemo(() => {
    if (!inventory) return null;
    return summarizeInventoryVariances(visibleComparedRows);
  }, [inventory, visibleComparedRows]);

  const filterCounts = useMemo(
    () => getInventoryFilterCounts(visibleComparedRows),
    [visibleComparedRows],
  );

  const displayedRows = useMemo(() => {
    if (!inventory) return visibleComparedRows;
    return filterAndSortInventoryRows(visibleComparedRows, {
      filter: inventoryFilter,
      search: inventorySearch,
      sort: inventorySort,
      hideUnmatched,
    });
  }, [inventory, visibleComparedRows, inventoryFilter, inventorySearch, inventorySort, hideUnmatched]);

  const hasActiveFilters = inventoryFilter !== "all" || inventorySearch.trim().length > 0 || hideUnmatched;

  const resetInventoryFilters = useCallback(() => {
    setInventoryFilter("all");
    setInventorySearch("");
    setHideUnmatched(false);
  }, []);

  const rowBg = (direction: VarianceDirection) => {
    if (!inventory) return "";
    if (direction === "neutral") return "bg-muted/30 dark:bg-muted/20";
    if (direction === "over") return "bg-green-500/8 dark:bg-green-500/10";
    return "bg-red-500/8 dark:bg-red-500/10";
  };

  const mobileCardTone = (direction: VarianceDirection) => {
    if (!inventory) return "border-blue-500/50 bg-card";
    if (direction === "neutral") return "border-border bg-muted/30 dark:bg-muted/20";
    if (direction === "over") return "border-green-600/40 border-l-4 border-l-green-600 bg-green-500/8 dark:bg-green-500/10";
    return "border-red-500/40 border-l-4 border-l-red-500 bg-red-500/8 dark:bg-red-500/10";
  };

  const incompleteCount = useMemo(
    () => entries.filter(e =>
      (!(e.reelTag ?? "").trim() && !(e.wireType ?? "").trim()) || !e.footage
    ).length,
    [entries],
  );

  // Track which count value was dismissed so the notice re-appears if new
  // incomplete entries are introduced (i.e. the count grows or resets to >0).
  const [dismissedForCount, setDismissedForCount] = useState<number | null>(null);
  const incompleteNoticeDismissed = dismissedForCount === incompleteCount && incompleteCount > 0;

  const refreshFinalResults = async () => {
    const sessionRefreshKeys = new Set(["entries", "photos", "pins", "review-responses"]);
    await queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey }) => {
        if (queryKey[0] === "/api/settings" && queryKey.length === 1) return true;
        if (queryKey[0] !== "/api/sessions" || queryKey[1] !== sessionId.toString()) return false;
        if (queryKey.length === 2) return true;
        return queryKey.length === 3 && sessionRefreshKeys.has(String(queryKey[2]));
      },
    }, { throwOnError: true });
  };

  const activeLocationPreview = locationPreview?.choices[locationPreview.activeIndex] ?? null;

  return (
    <PullToRefresh
      onRefresh={refreshFinalResults}
      disabled={refreshDisabled || parsing}
      testId="button-refresh-results"
    >
    <div className="p-3 sm:p-4 space-y-6" data-testid="final-results-tab">
      <h2 className="text-lg font-bold underline text-center" data-testid="heading-final-results">Final Results</h2>

      {/* ── Review Status Banner ─────────────────────────────────────────── */}
      {reviewStats.total > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-blue-300 dark:border-blue-700/40 bg-blue-50 dark:bg-blue-900/30 px-4 py-2.5" data-testid="final-results-review-banner">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-white/70 shrink-0" />
            <span className="text-sm text-blue-900 dark:text-white">Not yet reviewed:</span>
            {reviewStats.notReviewed > 0 && onSwitchToReview ? (
              <button
                onClick={() => onSwitchToReview()}
                className="text-sm font-semibold tabular-nums text-amber-600 dark:text-amber-400 underline hover:text-amber-700 dark:hover:text-amber-300 cursor-pointer"
                data-testid="stat-not-reviewed"
              >
                {reviewStats.notReviewed}
              </button>
            ) : (
              <span className={`text-sm font-semibold tabular-nums underline ${reviewStats.notReviewed > 0 ? "text-amber-600 dark:text-amber-400" : "text-green-600 dark:text-green-400"}`} data-testid="stat-not-reviewed">
                {reviewStats.notReviewed}
              </span>
            )}
            <span className="text-sm text-blue-800/80 dark:text-white/80">/ {reviewStats.total}</span>
          </div>
          <div className="w-px h-4 bg-blue-300 dark:bg-blue-700/40 hidden sm:block" />
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-blue-600 dark:text-white/70 shrink-0" />
            <span className="text-sm text-blue-900 dark:text-white">Flagged (pins):</span>
            {reviewStats.pinFlagged > 0 && onSwitchToFlagged ? (
              <button
                onClick={() => onSwitchToFlagged("pins")}
                className="text-sm font-semibold tabular-nums text-red-600 dark:text-red-400 underline hover:text-red-700 dark:hover:text-red-300 cursor-pointer"
                data-testid="stat-flagged"
              >
                {reviewStats.pinFlagged}
              </button>
            ) : (
              <span className={`text-sm font-semibold tabular-nums underline ${reviewStats.pinFlagged > 0 ? "text-red-600 dark:text-red-400" : "text-green-600 dark:text-green-400"}`} data-testid="stat-flagged">
                {reviewStats.pinFlagged}
              </span>
            )}
          </div>
          <div className="w-px h-4 bg-blue-300 dark:bg-blue-700/40 hidden sm:block" />
          <div className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-blue-600 dark:text-white/70 shrink-0" />
            <span className="text-sm text-blue-900 dark:text-white">Flagged (review):</span>
            {reviewStats.reviewFlagged > 0 && onSwitchToFlagged ? (
              <button
                onClick={() => onSwitchToFlagged("review")}
                className="text-sm font-semibold tabular-nums text-yellow-600 dark:text-yellow-400 underline hover:text-yellow-700 dark:hover:text-yellow-300 cursor-pointer"
                data-testid="stat-review-flagged"
              >
                {reviewStats.reviewFlagged}
              </button>
            ) : (
              <span className={`text-sm font-semibold tabular-nums underline ${reviewStats.reviewFlagged > 0 ? "text-yellow-600 dark:text-yellow-400" : "text-green-600 dark:text-green-400"}`} data-testid="stat-review-flagged">
                {reviewStats.reviewFlagged}
              </span>
            )}
          </div>
        </div>
      )}

      {/* ── Incomplete Data Notice ───────────────────────────────────────── */}
      {incompleteCount > 0 && !incompleteNoticeDismissed && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-md border border-amber-400 bg-amber-500/10 px-4 py-3"
          data-testid="banner-final-results-incomplete"
        >
          <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
              {incompleteCount} {incompleteCount === 1 ? "entry is" : "entries are"} missing a wire type or footage
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-0.5">
              These entries may appear as "(uncataloged)" in the tally below. Edit them in the Entry Table to complete the data.
            </p>
            <button
              onClick={() => {
                document.getElementById("section-entry-table")?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-400 underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-300 transition-colors"
              data-testid="button-goto-entry-table"
            >
              Go to Entry Table ↓
            </button>
          </div>
          <button
            onClick={() => setDismissedForCount(incompleteCount)}
            className="text-amber-600 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-200 transition-colors shrink-0"
            aria-label="Dismiss"
            data-testid="button-dismiss-incomplete-notice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ── Tally Summary and Table ─────────────────────────────────────── */}
      <section className="space-y-3" aria-labelledby="heading-session-tally">
        <div className="grid grid-cols-3 gap-2" data-testid="summary-session-tally">
          <div className="min-w-0 rounded-md border bg-muted/30 px-2.5 py-2 sm:px-3">
            <p className="text-[11px] sm:text-xs text-muted-foreground leading-tight truncate">Total reels</p>
            <p className="text-sm sm:text-base font-semibold tabular-nums" data-testid="summary-total-reels">
              {tallySummary.totalReels.toLocaleString()}
            </p>
          </div>
          <div className="min-w-0 rounded-md border bg-muted/30 px-2.5 py-2 sm:px-3">
            <p className="text-[11px] sm:text-xs text-muted-foreground leading-tight truncate">Total footage ({uLabel})</p>
            <p className="text-sm sm:text-base font-semibold tabular-nums" data-testid="summary-total-footage">
              {toDisplayUnit(tallySummary.totalFootage, currentUnit).toLocaleString()}
            </p>
          </div>
          <div className="min-w-0 rounded-md border bg-muted/30 px-2.5 py-2 sm:px-3">
            <p className="text-[11px] sm:text-xs text-muted-foreground leading-tight truncate">Catalog/vendor rows</p>
            <p className="text-sm sm:text-base font-semibold tabular-nums" data-testid="summary-catalog-vendor-rows">
              {tallySummary.catalogVendorRows.toLocaleString()}
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <BarChart2 className="h-4 w-4 text-muted-foreground shrink-0" />
            <h2 id="heading-session-tally" className="text-sm font-semibold">
              <button
                type="button"
                className="flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                aria-expanded={tallyExpanded}
                aria-controls="session-count-tally-content"
                onClick={() => setTallyExpanded(value => !value)}
                data-testid="button-toggle-session-tally"
              >
                {tallyExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                Session Count Tally
              </button>
            </h2>
            <Badge variant="outline" className="text-xs">{tallyRows.length} catalog/vendor rows</Badge>
          </div>

          {varianceStats && (
            <div className="flex flex-wrap items-center gap-2" data-testid="tally-variance-stats">
              <div
                className="flex items-center gap-1.5 text-xs bg-green-600/20 text-green-700 dark:text-green-400 border border-green-600/30 rounded px-2 py-1"
                data-testid="stat-positive-variances"
              >
                <span>Positive Variances:</span>{" "}
                <span className="font-semibold tabular-nums">{varianceStats.positiveVariances.toLocaleString()}</span>
              </div>
              <div
                className="flex items-center gap-1.5 text-xs bg-red-500/20 text-red-700 dark:text-red-400 border border-red-500/30 rounded px-2 py-1"
                data-testid="stat-negative-variances"
              >
                <span>Negative Variances:</span>{" "}
                <span className="font-semibold tabular-nums">{varianceStats.negativeVariances.toLocaleString()}</span>
              </div>
              <div
                className="flex items-center gap-1.5 text-xs bg-muted text-muted-foreground border border-border rounded px-2 py-1"
                data-testid="stat-matched-variances"
              >
                <span>Matched:</span>{" "}
                <span className="font-semibold tabular-nums">{varianceStats.matched.toLocaleString()}</span>
              </div>
            </div>
          )}

          {tallyExpanded && (
          <div id="session-count-tally-content" className="space-y-3">
          {inventory && visibleComparedRows.length > 0 && (
            <div className="space-y-2.5" data-testid="inventory-comparison-controls">
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Filter inventory comparison rows"
                data-testid="inventory-filter-pills"
              >
                {INVENTORY_FILTER_OPTIONS.map((option) => {
                  const count = filterCounts[option.value];
                  const active = inventoryFilter === option.value;
                  const isUnmatchedPill = option.value === "unmatched";
                  const buttonToneClass = isUnmatchedPill
                    ? active
                      ? "border-violet-500 bg-violet-600 text-white dark:border-violet-300 dark:bg-violet-400 dark:text-violet-950"
                      : "border-violet-300 bg-violet-100/80 text-violet-800 hover:bg-violet-200/70 dark:border-violet-400/40 dark:bg-violet-400/15 dark:text-violet-200 dark:hover:bg-violet-400/25"
                    : active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted/60";
                  const countToneClass = isUnmatchedPill
                    ? active
                      ? "bg-white/20 text-white dark:bg-violet-950/20 dark:text-violet-950"
                      : "bg-violet-200/80 text-violet-900 dark:bg-violet-300/20 dark:text-violet-100"
                    : active
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : "bg-muted text-muted-foreground";
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setInventoryFilter(option.value)}
                      data-testid={`filter-inventory-${option.value}`}
                      className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${buttonToneClass}`}
                    >
                      <span>{option.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[11px] leading-none tabular-nums ${countToneClass}`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative flex-1 min-w-0">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="text"
                    value={inventorySearch}
                    onChange={(e) => setInventorySearch(e.target.value)}
                    placeholder="Search catalog, vendor, aisle, section…"
                    aria-label="Search comparison rows"
                    className="min-h-[40px] sm:h-9 sm:min-h-0 pl-8 pr-9 text-base sm:text-xs"
                    data-testid="input-inventory-search"
                  />
                  {inventorySearch && (
                    <button
                      type="button"
                      onClick={() => setInventorySearch("")}
                      aria-label="Clear search"
                      data-testid="button-clear-inventory-search"
                      className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:justify-start shrink-0">
                  <label
                    htmlFor="inventory-hide-unmatched"
                    data-testid="label-hide-unmatched"
                    className="inline-flex items-center gap-2 min-h-[40px] sm:h-9 sm:min-h-0 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted/60 cursor-pointer select-none whitespace-nowrap"
                  >
                    <Checkbox
                      id="inventory-hide-unmatched"
                      checked={hideUnmatched}
                      onCheckedChange={(checked) => setHideUnmatched(checked === true)}
                      data-testid="checkbox-hide-unmatched"
                    />
                    <span>Hide Unmatched</span>
                  </label>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <label htmlFor="inventory-sort-select" className="text-xs text-muted-foreground whitespace-nowrap">
                      Sort:
                    </label>
                    <select
                      id="inventory-sort-select"
                      value={inventorySort}
                      onChange={(e) => setInventorySort(e.target.value as InventorySort)}
                      aria-label="Sort comparison rows"
                      data-testid="select-inventory-sort"
                      className="min-h-[40px] sm:h-9 sm:min-h-0 flex-1 sm:flex-initial rounded-md border border-input bg-background px-2.5 text-base sm:text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <option value="catalog">Catalog</option>
                      <option value="issues">Issues first</option>
                      <option value="location">Aisle / Section</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tallyRows.length === 0 && visibleComparedRows.length === 0 ? (
            <div className="border border-dashed rounded-lg p-8 text-center text-muted-foreground text-sm" data-testid="text-no-tally">
              No pins recorded in this session yet.
            </div>
          ) : displayedRows.length === 0 ? (
            <div
              className="border border-dashed rounded-lg p-6 text-center space-y-3"
              data-testid="empty-filtered-tally"
            >
              <p className="text-sm text-muted-foreground">
                No comparison rows match the current filter or search.
              </p>
              {hasActiveFilters && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-[40px] sm:min-h-0"
                  onClick={resetInventoryFilters}
                  data-testid="button-reset-inventory-filters"
                >
                  Reset filters
                </Button>
              )}
            </div>
          ) : (
          <>
          {/* Mobile card list (zero horizontal overflow) */}
          <div className="sm:hidden space-y-2.5" data-testid="mobile-tally-list">
            {displayedRows.map((row, i) => {
              const varianceDirection = getInventoryVarianceDirection(row);
              const delta = inventory ? getInventoryVarianceDelta(row) : null;
              const displayFootageDelta =
                delta?.footageDelta != null ? toSignedDisplayUnit(delta.footageDelta, currentUnit) : null;
              const showReelDelta =
                inventory?.hasReelCountColumn && delta?.reelDelta != null && delta.reelDelta !== 0;
              const primaryDeltaText =
                displayFootageDelta != null && (displayFootageDelta !== 0 || !showReelDelta)
                  ? formatSignedNumber(displayFootageDelta, uLabel)
                  : showReelDelta && delta?.reelDelta != null
                    ? formatSignedReelDelta(delta.reelDelta)
                    : null;
              const secondaryReelDeltaText =
                displayFootageDelta != null && displayFootageDelta !== 0 && showReelDelta && delta?.reelDelta != null
                  ? formatSignedReelDelta(delta.reelDelta)
                  : null;
              const deltaToneClass =
                varianceDirection === "over"
                  ? "text-green-700 dark:text-green-400"
                  : varianceDirection === "under" || varianceDirection === "unmatched"
                    ? "text-red-700 dark:text-red-400"
                    : "text-muted-foreground";

              return (
                <article
                  key={`${row.catalog}|||${row.vendorCode}|||${i}`}
                  className={`rounded-lg border p-3.5 space-y-3 overflow-hidden ${mobileCardTone(varianceDirection)}`}
                  data-testid={`mobile-tally-card-${i}`}
                  data-variance={inventory ? varianceDirection : "none"}
                  data-catalog={row.catalog}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-sm font-semibold break-words" data-testid={`mobile-text-catalog-${i}`}>
                        {row.catalog === "(uncataloged)" ? (
                          <span className="inline-flex items-center gap-1 text-muted-foreground italic">
                            <span>(uncataloged)</span>
                            <Info className="h-3.5 w-3.5 shrink-0" />
                          </span>
                        ) : (
                          row.catalog
                        )}
                      </div>
                      <p className="text-xs font-mono text-muted-foreground truncate" data-testid={`mobile-text-vendor-${i}`}>
                        Vendor: {row.vendorCode || "—"}
                      </p>
                    </div>
                    {inventory && (
                      <div className="shrink-0 flex flex-col items-end gap-1">
                        <StatusBadge status={row.status} direction={varianceDirection} mobile />
                        {primaryDeltaText && (
                          <span
                            className={`text-xs font-mono font-semibold tabular-nums ${deltaToneClass}`}
                            data-testid={`mobile-variance-delta-${i}`}
                          >
                            {primaryDeltaText}
                            {secondaryReelDeltaText ? ` (${secondaryReelDeltaText})` : ""}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {inventory ? (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="min-w-0 rounded-md border border-border/60 bg-background/70 px-2.5 py-2">
                        <p className="text-[11px] text-muted-foreground">Found</p>
                        <p className="text-sm font-mono font-semibold tabular-nums" data-testid={`mobile-text-footage-${i}`}>
                          {row.totalFootage > 0 ? `${toDisplayUnit(row.totalFootage, currentUnit).toLocaleString()} ${uLabel}` : "—"}
                        </p>
                        {(row.totalReels > 0 || inventory.hasReelCountColumn) && (
                          <p className="text-xs font-mono text-muted-foreground tabular-nums" data-testid={`mobile-text-reels-${i}`}>
                            {row.totalReels > 0 ? `${row.totalReels} ${row.totalReels === 1 ? "reel" : "reels"}` : "—"}
                          </p>
                        )}
                      </div>
                      <div className="min-w-0 rounded-md border border-border/60 bg-background/70 px-2.5 py-2">
                        <p className="text-[11px] text-muted-foreground">Inventory</p>
                        <p className="text-sm font-mono font-semibold tabular-nums" data-testid={`mobile-text-inv-footage-${i}`}>
                          {row.invFootage != null ? `${toDisplayUnit(row.invFootage, currentUnit).toLocaleString()} ${uLabel}` : "—"}
                        </p>
                        {inventory.hasReelCountColumn && (
                          <p className="text-xs font-mono text-muted-foreground tabular-nums" data-testid={`mobile-text-inv-reels-${i}`}>
                            {row.invReelCount != null ? `${row.invReelCount} ${row.invReelCount === 1 ? "reel" : "reels"}` : "—"}
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="min-w-0 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2">
                        <p className="text-[11px] text-muted-foreground">Total Footage Found</p>
                        <p className="text-sm font-mono font-semibold tabular-nums" data-testid={`mobile-text-footage-${i}`}>
                          {row.totalFootage > 0 ? `${toDisplayUnit(row.totalFootage, currentUnit).toLocaleString()} ${uLabel}` : "—"}
                        </p>
                      </div>
                      <div className="min-w-0 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2">
                        <p className="text-[11px] text-muted-foreground"># of Reels</p>
                        <p className="text-sm font-mono font-semibold tabular-nums" data-testid={`mobile-text-reels-${i}`}>
                          {row.totalReels > 0 ? row.totalReels : "—"}
                        </p>
                      </div>
                    </div>
                  )}

                  <LocationList
                    locations={row.locations}
                    currentUnit={currentUnit}
                    onPinClick={showLocationPreview}
                    variant="mobile"
                    rowIndex={i}
                  />
                </article>
              );
            })}
          </div>

          {/* Desktop table (preserved layout and test identifiers) */}
          <div className="hidden sm:block border border-blue-500 sm:border-blue-600/50 rounded-lg overflow-x-auto">
            <table className="w-full text-xs" data-testid="table-tally">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="text-left p-2 font-bold underline">Catalog:</th>
                  <th className="hidden sm:table-cell text-left p-2 font-bold underline">Vendor:</th>
                  <th className="hidden sm:table-cell text-center p-2 font-bold underline"># of Reels:</th>
                  <th className="text-center p-2 font-bold whitespace-nowrap underline">Total Footage Found:</th>
                  {inventory?.hasReelCountColumn && <th className="text-right p-2 font-medium underline sm:no-underline after:content-[':'] sm:after:content-['']">Inv. Reels</th>}
                  {inventory && <th className="text-center p-2 font-bold whitespace-nowrap underline">Inv. Footage:</th>}
                  {inventory && <th className="p-2 text-center font-bold underline">Variance:</th>}
                  <th className="text-left p-2 font-bold underline">Location:</th>
                </tr>
              </thead>
              <tbody>
                {displayedRows.map((row, i) => {
                  const varianceDirection = getInventoryVarianceDirection(row);
                  return (
                  <tr
                    key={`${row.catalog}|||${row.vendorCode}|||${i}`}
                    className={`border-b border-border last:border-0 ${rowBg(varianceDirection)}`}
                    data-testid={`row-tally-${i}`}
                  >
                    <td className="p-2 font-mono font-medium" data-testid={`text-catalog-${i}`}>
                      {row.catalog === "(uncataloged)" ? (
                        <span className="flex items-center gap-1">
                          <span className="text-muted-foreground italic">(uncataloged)</span>
                          <span
                            title="Reels where the Wire Details field was left blank during counting"
                            className="inline-flex items-center text-muted-foreground/60 hover:text-muted-foreground"
                          >
                            <Info className="h-3 w-3" />
                          </span>
                        </span>
                      ) : (
                        <>
                          <span className="sm:hidden">{row.catalog}{row.vendorCode ? `-${row.vendorCode}` : ""}</span>
                          <span className="hidden sm:inline">{row.catalog}</span>
                        </>
                      )}
                    </td>
                    <td className="hidden sm:table-cell p-2 font-mono text-muted-foreground" data-testid={`text-vendor-${i}`}>{row.vendorCode || "—"}</td>
                    <td className="hidden sm:table-cell p-2 text-center font-mono" data-testid={`text-reels-${i}`}>{row.totalReels > 0 ? row.totalReels : "—"}</td>
                    <td className="p-2 text-center font-mono" data-testid={`text-footage-${i}`}>
                      {row.totalFootage > 0 ? toDisplayUnit(row.totalFootage, currentUnit).toLocaleString() : "—"}
                    </td>
                    {inventory?.hasReelCountColumn && (
                      <td className="p-2 text-right font-mono text-muted-foreground" data-testid={`text-inv-reels-${i}`}>
                        {row.invReelCount != null ? row.invReelCount : "—"}
                      </td>
                    )}
                    {inventory && (
                      <td className="p-2 text-center font-mono text-muted-foreground" data-testid={`text-inv-footage-${i}`}>
                        {row.invFootage != null ? toDisplayUnit(row.invFootage, currentUnit).toLocaleString() : "—"}
                      </td>
                    )}
                    {inventory && (
                      <td className="p-2 text-center" data-testid={`text-status-${i}`}>
                        <div className="flex justify-center"><StatusBadge status={row.status} direction={varianceDirection} /></div>
                      </td>
                    )}
                    <td className="p-2">
                      {row.locations.length > 0 ? (
                        <LocationList
                          locations={row.locations}
                          currentUnit={currentUnit}
                          onPinClick={showLocationPreview}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
          )}
          </div>
          )}
        </div>
      </section>

      {/* ── Inventory Comparison Section ─────────────────────────────────── */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FileSpreadsheet className="h-4 w-4 text-muted-foreground shrink-0" />
            <h2 className="text-sm font-semibold">Inventory Comparison</h2>
          </div>
          {inventoryFileName && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <Button
                variant="outline"
                size="sm"
                className="min-h-[40px] sm:min-h-0 sm:h-7 text-xs flex-1 sm:flex-initial"
                onClick={downloadInventoryFile}
                disabled={parsing || restoringInventory || downloadingInventory || clearingInventory}
                data-testid="button-download-inventory"
              >
                <Download className="h-3.5 w-3.5 sm:h-3 sm:w-3 mr-1" /> Download original
              </Button>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-[40px] sm:min-h-0 sm:h-7 text-xs text-muted-foreground hover:text-foreground"
                  onClick={clearInventory}
                  disabled={parsing || restoringInventory || clearingInventory || downloadingInventory}
                  data-testid="button-clear-inventory"
                >
                  <X className="h-3.5 w-3.5 sm:h-3 sm:w-3 mr-1" /> Clear
                </Button>
              )}
            </div>
          )}
        </div>

        {inventoryFileName && (
          <div className="space-y-3">
            {/* File info */}
            <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/40 rounded px-3 py-2">
              <FileSpreadsheet className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="truncate" data-testid="text-inventory-filename">{inventoryFileName}</span>
              {inventory && <><span>·</span><span>{inventory.rows.length} rows</span></>}
            </div>
            {inventoryUpdatedAt && (
              <p className="text-xs text-muted-foreground" data-testid="text-inventory-updated">
                Updated {inventoryUpdatedBy ? `by ${inventoryUpdatedBy} ` : ""}· {new Date(inventoryUpdatedAt).toLocaleString()}
              </p>
            )}

            {/* Summary bar */}
            {summaryStats && (
              <div className="flex flex-wrap gap-2" data-testid="summary-bar">
                <div className="flex items-center gap-1.5 text-xs bg-green-500/10 text-green-700 dark:text-green-400 border border-green-500/20 rounded px-2 py-1" data-testid="summary-matched">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{summaryStats.matched} matched</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 rounded px-2 py-1" data-testid="summary-discrepancies">
                  <AlertTriangle className="h-3 w-3" />
                  <span>{summaryStats.discrepancy} discrepancies</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs bg-violet-100/80 dark:bg-violet-400/15 text-violet-800 dark:text-violet-200 border border-violet-300/80 dark:border-violet-400/30 rounded px-2 py-1" data-testid="summary-unmatched">
                  <XCircle className="h-3 w-3" />
                  <span>{summaryStats.unmatched} unmatched</span>
                </div>
              </div>
            )}
            {inventory && (
              <section
                className="min-w-0 overflow-hidden rounded-md border border-green-600/25 bg-green-500/[0.03]"
                data-testid="positive-variance-field-check"
                aria-labelledby="heading-positive-variance-field-check"
              >
                <button
                  type="button"
                  className="flex min-h-[48px] w-full min-w-0 items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-expanded={fieldCheckExpanded}
                  aria-controls="positive-variance-field-check-content"
                  onClick={() => setFieldCheckExpanded(value => !value)}
                  data-testid="button-toggle-positive-variance-field-check"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {fieldCheckExpanded
                      ? <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
                      : <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    <span id="heading-positive-variance-field-check" className="min-w-0 text-sm font-medium">
                      Positive variance field check
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-green-600/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-green-800 dark:text-green-300" data-testid="field-check-positive-count">
                    {positiveVarianceRows.length}
                  </span>
                </button>
                {fieldCheckExpanded && (
                  <div
                    id="positive-variance-field-check-content"
                    className="min-w-0 space-y-3 border-t px-3 py-3"
                    data-testid="positive-variance-field-check-content"
                  >
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Each positive variance applies to the catalog/vendor total. It is not assigned to any individual pin.
                    </p>
                    {!visibleComparedRows.length ? (
                      <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="field-check-empty-comparison">
                        No inventory comparison rows are available to check.
                      </p>
                    ) : !positiveVarianceRows.length ? (
                      <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="field-check-no-positive-variances">
                        No positive variances to check.
                      </p>
                    ) : !fieldCheckGroups.length ? (
                      <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="field-check-no-locations">
                        Positive variances have no recorded pin locations.
                      </p>
                    ) : (
                      <div className="min-w-0 space-y-3">
                        {fieldCheckGroups.map(aisleGroup => (
                          <section
                            key={aisleGroup.aisle || "(unassigned)"}
                            className="min-w-0 space-y-2 rounded-md border bg-background/70 p-2.5 sm:p-3"
                            data-testid="field-check-aisle"
                            data-aisle={aisleGroup.aisle}
                          >
                            <h3 className="text-sm font-semibold break-words">
                              Aisle {aisleGroup.aisle || "Unassigned"}
                            </h3>
                            {aisleGroup.sections.map(sectionGroup => (
                              <section
                                key={`${aisleGroup.aisle}:${sectionGroup.section}`}
                                className="min-w-0 space-y-2 border-t pt-2"
                                data-testid="field-check-section"
                                data-section={sectionGroup.section}
                              >
                                <h4 className="text-xs font-semibold text-muted-foreground break-words">
                                  Section {sectionGroup.section || "Unassigned"}
                                </h4>
                                {sectionGroup.candidates.map(candidate => (
                                  <div key={candidate.key} className="min-w-0 space-y-1.5">
                                    <p className="break-words text-xs font-medium">
                                      {candidate.catalog}
                                      <span className="text-muted-foreground">
                                        {candidate.vendorCode ? ` · ${candidate.vendorCode}` : " · No vendor"}
                                      </span>
                                    </p>
                                    <ul className="min-w-0 space-y-1.5">
                                      {candidate.locations.map((location, index) => {
                                        const photoActionAvailable =
                                          location.photoId != null && location.pinId != null;
                                        const pinSummary = [
                                          location.pinLabel ?? "Unlabeled pin",
                                          `${location.reelCount} ${location.reelCount === 1 ? "reel" : "reels"}`,
                                          location.footage != null
                                            ? `${toDisplayUnit(location.footage, currentUnit).toLocaleString()} ${uLabel} per reel`
                                            : null,
                                        ].filter(Boolean).join(" · ");
                                        return (
                                          <li
                                            key={location.checkId}
                                            className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/70 bg-muted/20 p-2 sm:flex-row sm:items-center sm:justify-between"
                                            data-testid="field-check-pin"
                                            data-pin-id={location.pinId}
                                          >
                                            <label
                                              htmlFor={`field-check-${location.checkId}`}
                                              className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs"
                                            >
                                              <Checkbox
                                                id={`field-check-${location.checkId}`}
                                                checked={checkedFieldLocations.has(location.checkId)}
                                                onCheckedChange={checked => {
                                                  setCheckedFieldLocations(previous => {
                                                    const next = new Set(previous);
                                                    if (checked === true) next.add(location.checkId);
                                                    else next.delete(location.checkId);
                                                    return next;
                                                  });
                                                }}
                                                aria-label={`Mark ${pinSummary} at aisle ${aisleGroup.aisle || "unassigned"}, section ${sectionGroup.section || "unassigned"} checked`}
                                                data-testid={location.pinId != null
                                                  ? `checkbox-field-check-pin-${location.pinId}`
                                                  : `checkbox-field-check-${aisleGroup.aisle}-${sectionGroup.section}-${index}`}
                                              />
                                              <span className="min-w-0 break-words">{pinSummary}</span>
                                            </label>
                                            {photoActionAvailable && (
                                              <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="min-h-[44px] w-full shrink-0 text-xs sm:min-h-[40px] sm:w-auto"
                                                onClick={() => showLocationPreview(
                                                  location.photoId!,
                                                  location.pinId!,
                                                  candidate.previewLocations,
                                                )}
                                                data-testid={`button-field-check-photo-${location.pinId}`}
                                              >
                                                <MapPin className="mr-1.5 h-3.5 w-3.5" />
                                                View photo
                                              </Button>
                                            )}
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  </div>
                                ))}
                              </section>
                            ))}
                          </section>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {canEdit
            ? "Upload your master reel count spreadsheet to compare against the session tally. The original file is saved privately for this session."
            : "You can download the saved inventory workbook. Only session owners and editors can replace or clear it."}
        </p>
        {inventoryError && (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive" data-testid="text-inventory-error">
            {inventoryError}
          </div>
        )}
        {restoringInventory && (
          <div className="text-center text-xs text-muted-foreground py-2" data-testid="text-restoring-inventory">
            Restoring saved inventory…
          </div>
        )}
        {canEdit && !restoringInventory && (
          <DropZone
            onFile={handleFile}
            compact={!!inventoryFileName}
            disabled={parsing || clearingInventory || downloadingInventory}
          />
        )}
        {parsing && (
          <div className="text-center text-xs text-muted-foreground py-2" data-testid="text-parsing">
            Parsing and saving file…
          </div>
        )}
        {clearingInventory && (
          <div className="text-center text-xs text-muted-foreground py-2" data-testid="text-clearing-inventory">
            Clearing saved inventory…
          </div>
        )}
      </div>
      <Dialog open={!!locationPreview} onOpenChange={open => { if (!open) setLocationPreview(null); }}>
        {locationPreview && activeLocationPreview && (
          <DialogContent
            className="w-[calc(100vw-2rem)] max-h-[90vh] max-w-3xl overflow-y-auto p-4 sm:p-6"
            data-testid="dialog-tally-location-preview"
          >
            <DialogHeader>
              <DialogTitle>Location preview</DialogTitle>
              <DialogDescription>
                {activeLocationPreview.pin.label ? `Pin ${activeLocationPreview.pin.label}` : "Selected pin"}
                {" · "}Aisle {activeLocationPreview.photo.aisle || "—"}
                {" · "}Section {activeLocationPreview.photo.section || "—"}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {locationPreview.choices.length > 1 && (
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    className="inline-flex min-h-10 items-center gap-1 rounded-md border px-3 text-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
                    onClick={() => setLocationPreview(current => current
                      ? { ...current, activeIndex: Math.max(0, current.activeIndex - 1) }
                      : current)}
                    disabled={locationPreview.activeIndex === 0}
                    aria-label="Previous location photo"
                    data-testid="button-tally-photo-previous"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>Previous</span>
                  </button>
                  <span className="text-xs text-muted-foreground" data-testid="text-tally-photo-position">
                    Photo {locationPreview.activeIndex + 1} of {locationPreview.choices.length}
                  </span>
                  <button
                    type="button"
                    className="inline-flex min-h-10 items-center gap-1 rounded-md border px-3 text-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
                    onClick={() => setLocationPreview(current => current
                      ? {
                          ...current,
                          activeIndex: Math.min(current.choices.length - 1, current.activeIndex + 1),
                        }
                      : current)}
                    disabled={locationPreview.activeIndex === locationPreview.choices.length - 1}
                    aria-label="Next location photo"
                    data-testid="button-tally-photo-next"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
              <ZoomablePinPhotoViewer
                resetKey={`${activeLocationPreview.photo.id}:${activeLocationPreview.pin.id}`}
                photoUrl={
                  activeLocationPreview.photo.objectStorageKey.startsWith("/uploads/") ||
                  activeLocationPreview.photo.objectStorageKey.startsWith("/objects/")
                    ? activeLocationPreview.photo.objectStorageKey
                    : `/uploads/${activeLocationPreview.photo.objectStorageKey}`
                }
                alt={`Photo showing pin ${activeLocationPreview.pin.label || "location"}`}
                pin={{
                  xPercent: activeLocationPreview.pin.xPercent,
                  yPercent: activeLocationPreview.pin.yPercent,
                }}
                wrapperClassName="w-full"
                viewportClassName="min-h-[180px] max-h-[60vh] border bg-black"
                imageGroupClassName="max-h-[60vh]"
                imageClassName="max-h-[60vh]"
                testIds={{
                  viewport: "tally-location-photo-viewport",
                  transform: "tally-location-photo-transform",
                  image: "img-tally-location-preview",
                  pinHighlight: `pin-highlight-tally-${activeLocationPreview.pin.id}`,
                  zoomOut: "button-tally-photo-zoom-out",
                  zoomLabel: "text-tally-photo-zoom",
                  zoomIn: "button-tally-photo-zoom-in",
                  zoomReset: "button-tally-photo-zoom-reset",
                }}
              />
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-md border bg-muted/30 p-3 text-sm">
                <dt className="text-muted-foreground">Pin</dt>
                <dd data-testid="text-preview-pin">{activeLocationPreview.pin.label || "Unlabeled"}</dd>
                <dt className="text-muted-foreground">Catalog</dt>
                <dd>{activeLocationPreview.pin.wireDetails || "(uncataloged)"}</dd>
                <dt className="text-muted-foreground">Vendor</dt>
                <dd>{activeLocationPreview.pin.vendorCode || "—"}</dd>
                <dt className="text-muted-foreground">Aisle / section</dt>
                <dd>{activeLocationPreview.photo.aisle || "—"} / {activeLocationPreview.photo.section || "—"}</dd>
                <dt className="text-muted-foreground">Pin position</dt>
                <dd>{activeLocationPreview.pin.xPercent.toFixed(1)}%, {activeLocationPreview.pin.yPercent.toFixed(1)}%</dd>
              </dl>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
    </PullToRefresh>
  );
}

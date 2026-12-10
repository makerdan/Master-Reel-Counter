import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Flag, Loader2, MapPin, Eye, X, Check, Share2, Camera, AlertTriangle, Pencil, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Save, Copy, Trash2, ScanSearch, ArrowUpDown, CheckCircle2, ImageIcon, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PullToRefresh } from "@/components/PullToRefresh";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { createEntryWithOfflineFallback } from "@/lib/offlineEntryCreate";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import type { Entry, Pin, Photo, ReviewResponse } from "@shared/schema";
import { detectDuplicatePins, detectSameReelDuplicates, loadScannerResults, type DuplicateGroup, type DuplicatePinInfo } from "@/lib/duplicateDetector";
import { disregardedDupsKey } from "@/lib/storageKeys";
import { evictFlaggedParentPhoto, loadFlaggedParentPhoto } from "@/lib/flaggedPhotoCache";
import { lookupCatalog, type ParsedCatalogEntry } from "@/lib/wireReference";
import { toDisplayUnit, toBaseFeet, unitLabel } from "@/lib/unit-conversion";
import type { UnitType } from "@/lib/unit-conversion";
import { useVendorCodes } from "@/hooks/use-vendor-codes";
import { useEffectiveWireCatalog } from "@/hooks/use-effective-wire-catalog";
import { SharedWireCatalogStatus } from "@/components/SharedWireCatalogStatus";
import type { UndoAction } from "@/hooks/use-undo";
import { orderFlaggedDetailPhotos, flaggedDetailCaption } from "./flaggedDetailPhotos";

interface FlaggedPin {
  id: number;
  photoId: number;
  entryId: number | null;
  xPercent: number;
  yPercent: number;
  label: string;
  reelCount: number;
  wireDetails: string | null;
  vendorCode: string | null;
  footage: number | null;
  flagged: boolean;
  flagReason: string | null;
  photoUrl?: string;
  photoFilename?: string;
  photoAisle?: string | null;
  photoSection?: string | null;
  hasDetailPhoto?: boolean;
  hasNotes?: boolean;
  entryNotes?: string | null;
}

export interface FlaggedPinDetailContext {
  pinId: number;
  pinLabel: string;
  flagReason: string | null;
  entryId: number | null;
  existingNotes: string | null;
  resolve: () => Promise<unknown>;
}

interface EditingState {
  wireDetails: string;
  vendorCode: string;
  footage: string;
  notes: string;
  flagReason: string;
  reelCount: string;
}

interface FlaggedReelsProps {
  sessionId: number;
  onBack: () => void;
  onReshoot?: (aisle: string, section: string, parentPhotoId: number, pinContext: FlaggedPinDetailContext) => void;
  onViewInPhoto?: (photoId: number, pinId?: number) => void;
  pushUndo?: (action: UndoAction) => void;
  refreshDisabled?: boolean;
}

function photoUrl(key: string): string {
  return key.startsWith("/uploads/") || key.startsWith("/objects/") ? key : `/uploads/${key}`;
}


function PinLocationPhoto({
  photoUrl,
  xPercent,
  yPercent,
  photoFilename,
  onClick,
  containerClass,
  imgClass,
  dotClass,
  loading,
  cacheIdentityId,
  testId,
  children,
}: {
  photoUrl: string;
  xPercent: number;
  yPercent: number;
  photoFilename?: string;
  onClick?: () => void;
  containerClass?: string;
  imgClass?: string;
  dotClass?: string;
  loading?: "eager" | "lazy";
  cacheIdentityId?: string | null;
  testId?: string;
  children?: React.ReactNode;
}) {
  const [loaded, setLoaded] = useState(false);
  const [resolvedPhoto, setResolvedPhoto] = useState<{
    photoUrl: string;
    identityId?: string | null;
    src: string;
  } | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    setLoaded(false);
    if (cacheIdentityId) {
      setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: "" });
    } else {
      setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: photoUrl });
      return () => { active = false; };
    }

    void loadFlaggedParentPhoto(cacheIdentityId, photoUrl).then(blob => {
      if (!active) return;
      if (!blob) {
        setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: photoUrl });
        return;
      }
      const nextObjectUrl = URL.createObjectURL(blob);
      activeObjectUrlRef.current = nextObjectUrl;
      setLoaded(false);
      setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: nextObjectUrl });
    }).catch(() => {
      if (active) setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: photoUrl });
    });
    return () => {
      active = false;
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, [photoUrl, cacheIdentityId]);
  const imageSrc = resolvedPhoto?.photoUrl === photoUrl &&
      resolvedPhoto.identityId === cacheIdentityId
    ? resolvedPhoto.src || null
    : cacheIdentityId ? null : photoUrl;
  const handleImageError = useCallback(() => {
    if (!imageSrc || !imageSrc.startsWith("blob:")) {
      return;
    }
    if (activeObjectUrlRef.current === imageSrc) {
      activeObjectUrlRef.current = null;
    }
    URL.revokeObjectURL(imageSrc);
    void evictFlaggedParentPhoto(cacheIdentityId, photoUrl);
    setLoaded(false);
    setResolvedPhoto({ photoUrl, identityId: cacheIdentityId, src: photoUrl });
  }, [cacheIdentityId, imageSrc, photoUrl]);
  const isInteractive = !!onClick;
  return (
    <div
      className={`relative ${containerClass ?? ""}`}
      data-testid={testId}
      onClick={onClick}
      {...(isInteractive ? {
        role: "button",
        tabIndex: 0,
        "aria-label": photoFilename ? `View photo ${photoFilename}` : "View photo",
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick!(); } },
      } : {})}
    >
      {imageSrc && (
        <img
          key={imageSrc}
          src={imageSrc}
          alt={photoFilename || "Photo"}
          className={imgClass ?? "w-full h-full object-cover"}
          loading={loading ?? "eager"}
          onLoad={() => setLoaded(true)}
          onError={handleImageError}
        />
      )}
      {loaded && (
        <div
          className="absolute pointer-events-none"
          data-testid={testId ? `${testId}-pin-marker` : undefined}
          style={{ left: `${xPercent}%`, top: `${yPercent}%`, transform: "translate(-50%, -50%)" }}
        >
          <div className={dotClass ?? "w-8 h-8 rounded-full animate-pulse"} style={{ border: "4px solid #f97316" }} />
          <div className={`absolute inset-0 rounded-full border border-white ${dotClass ?? "w-8 h-8"}`} />
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Generates a stable DB key for a duplicate group.
 * Key format v1 — all string segments are upper-cased and trimmed so that
 * normalisation changes to aisle/section/label values do not break persisted dismissals.
 *   label-match:  `label||{LABEL}||{AISLE}||{SECTION}`
 *   same-reel:    `samereel||{ID}||{ID}||…`  (pin IDs sorted ascending)
 */
function dupGroupKey(group: DuplicateGroup): string {
  if (group.groupType === "same-reel") {
    const sortedIds = group.pins.map(p => p.pinId).sort((a, b) => a - b);
    return `samereel||${sortedIds.join("||")}`;
  }
  const normLabel = (group.label ?? "").trim().toUpperCase();
  const normAisle = (group.aisle ?? "").trim().toUpperCase();
  const normSection = (group.section ?? "").trim().toUpperCase();
  return `label||${normLabel}||${normAisle}||${normSection}`;
}

function DupPinTile({
  pin,
  siblingPinIds,
  sessionId,
  currentUnit,
  uLabel,
}: {
  pin: DuplicatePinInfo;
  siblingPinIds: number[];
  sessionId: number;
  currentUnit: UnitType;
  uLabel: string;
}) {
  const { toast } = useToast();
  const [tileLoaded, setTileLoaded] = useState(false);
  useEffect(() => { setTileLoaded(false); }, [pin.photoObjectStorageKey]);

  const keepMutation = useMutation({
    mutationFn: async () => {
      // Send one atomic request: the server keeps pinIdToKeep and deletes all
      // others in a single DB transaction, so concurrent "Keep" clicks from
      // different users can never leave a group with zero pins remaining.
      const allGroupIds = [pin.pinId, ...siblingPinIds];
      await apiRequest(
        "DELETE",
        `/api/sessions/${sessionId}/pins/keep/${pin.pinId}`,
        { pinGroupIds: allGroupIds },
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      toast({ title: "Kept", description: "Other duplicate pin(s) removed." });
    },
    onError: () => {
      toast({ title: "Failed", description: "Could not delete duplicate pins.", variant: "destructive" });
    },
  });

  const deletePhotoMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/photos/${pin.photoId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
      toast({ title: "Photo deleted", description: "Photo and its pins have been removed." });
    },
    onError: () => {
      toast({ title: "Failed", description: "Could not delete photo.", variant: "destructive" });
    },
  });

  return (
    <div
      className="flex-1 min-w-0 max-w-[47%] sm:max-w-[280px] border border-blue-600/50 rounded overflow-hidden bg-card"
      data-testid={`dup-pin-${pin.pinId}`}
    >
      {pin.photoObjectStorageKey ? (
        <div className="relative w-full bg-muted">
          <img
            src={photoUrl(pin.photoObjectStorageKey)}
            alt={`Pin ${pin.pinId}`}
            className="w-full h-auto block"
            onLoad={() => setTileLoaded(true)}
          />
          {tileLoaded && (
            <div
              className="absolute pointer-events-none"
              style={{
                left: `${pin.xPercent}%`,
                top: `${pin.yPercent}%`,
                transform: "translate(-50%, -50%)",
              }}
            >
              <div className="w-2.5 h-2.5 sm:w-5 sm:h-5 rounded-full bg-amber-400 border sm:border-2 border-white shadow-md" />
            </div>
          )}
        </div>
      ) : (
        <div className="w-full h-32 bg-muted flex items-center justify-center">
          <MapPin className="h-4 w-4 text-muted-foreground" />
        </div>
      )}
      <p
        id={`text-dup-action-effects-${pin.pinId}`}
        className="px-1.5 pt-1 text-[9px] leading-tight text-muted-foreground"
      >
        Keep removes other duplicate pins and their entries. Delete removes this photo, its pins, and entries.
      </p>
      <div className="hidden sm:block p-1.5 space-y-1">
        {pin.wireDetails && (
          <p className="text-[10px] font-mono font-semibold truncate" data-testid={`text-dup-wire-${pin.pinId}`}>
            {pin.wireDetails}
          </p>
        )}
        {pin.scannerCatalog && (
          <p className="text-[10px] font-mono text-muted-foreground truncate" data-testid={`text-dup-scanner-${pin.pinId}`}>
            Scan: {pin.scannerCatalog}
            {pin.scannerConfidence && pin.scannerConfidence !== "none" && (
              <span className={`ml-1 ${pin.scannerConfidence === "high" ? "text-green-500" : pin.scannerConfidence === "medium" ? "text-amber-500" : "text-red-400"}`}>
                ({pin.scannerConfidence})
              </span>
            )}
          </p>
        )}
        <p className="text-[10px] text-muted-foreground font-mono">
          {[pin.vendorCode, pin.footage ? `${toDisplayUnit(pin.footage, currentUnit).toLocaleString()} ${uLabel}` : null].filter(Boolean).join(" · ")}
        </p>
        <p className="text-[10px] text-muted-foreground">
          {pin.entryId ? `Entry #${pin.entryId}` : "No entry"}
        </p>
        <div className="flex flex-col sm:flex-row gap-1 pt-0.5">
          {siblingPinIds.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 min-h-8 h-auto whitespace-normal text-center leading-tight text-[10px] px-1 py-1 text-green-600 !border-blue-600/50 hover:bg-green-50 dark:hover:bg-green-950/30"
              onClick={() => keepMutation.mutate()}
              disabled={keepMutation.isPending || deletePhotoMutation.isPending}
              data-testid={`button-keep-${pin.pinId}`}
              title="Keep Pin, Remove Other Pins"
              aria-label="Keep Pin, Remove Other Pins"
              aria-describedby={`text-dup-action-effects-${pin.pinId}`}
            >
              {keepMutation.isPending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Check className="h-3 w-3 shrink-0" />}
              <span>Keep Pin, Remove Other Pins</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="flex-1 min-h-8 h-auto whitespace-normal text-center leading-tight text-[10px] px-1 py-1 text-red-600 !border-blue-600/50 hover:bg-red-50 dark:hover:bg-red-950/30"
            onClick={() => deletePhotoMutation.mutate()}
            disabled={keepMutation.isPending || deletePhotoMutation.isPending}
            data-testid={`button-delete-photo-${pin.pinId}`}
            title="Delete Photo Entirely"
            aria-label="Delete Photo Entirely"
            aria-describedby={`text-dup-action-effects-${pin.pinId}`}
          >
            {deletePhotoMutation.isPending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Trash2 className="h-3 w-3 shrink-0" />}
            <span>Delete Photo Entirely</span>
          </Button>
        </div>
      </div>
      <div className="sm:hidden flex flex-col gap-1 p-1">
        {siblingPinIds.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="w-full min-h-8 h-auto whitespace-normal text-center leading-tight text-[10px] px-1 py-1 text-green-600 !border-blue-600/50 hover:bg-green-50 dark:hover:bg-green-950/30"
            onClick={() => keepMutation.mutate()}
            disabled={keepMutation.isPending || deletePhotoMutation.isPending}
            data-testid={`button-keep-mobile-${pin.pinId}`}
            title="Keep Pin, Remove Other Pins"
            aria-label="Keep Pin, Remove Other Pins"
            aria-describedby={`text-dup-action-effects-${pin.pinId}`}
          >
            {keepMutation.isPending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Check className="h-3 w-3 shrink-0" />}
            <span>Keep Pin, Remove Other Pins</span>
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="w-full min-h-8 h-auto whitespace-normal text-center leading-tight text-[10px] px-1 py-1 text-red-600 !border-blue-600/50 hover:bg-red-50 dark:hover:bg-red-950/30"
          onClick={() => deletePhotoMutation.mutate()}
          disabled={keepMutation.isPending || deletePhotoMutation.isPending}
          data-testid={`button-delete-photo-mobile-${pin.pinId}`}
          title="Delete Photo Entirely"
          aria-label="Delete Photo Entirely"
          aria-describedby={`text-dup-action-effects-${pin.pinId}`}
        >
          {deletePhotoMutation.isPending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Trash2 className="h-3 w-3 shrink-0" />}
          <span>Delete Photo Entirely</span>
        </Button>
      </div>
    </div>
  );
}

export default function FlaggedReels({ sessionId, onBack: _onBack, onReshoot, onViewInPhoto, pushUndo, refreshDisabled = false }: FlaggedReelsProps) {
  const { identityId, isGuest } = useAuth();
  const { toast } = useToast();
  const { allCodes: vendorCodes } = useVendorCodes();
  const { supplementalCatalog: userParsedCatalog, catalog: effectiveCatalog, sharedError, retryShared } = useEffectiveWireCatalog();
  const { data: flagSettings } = useQuery<{ defaultUnit: string }>({
    queryKey: ["/api/settings"],
    select: (data: any) => ({ defaultUnit: data?.defaultUnit ?? "feet" }),
  });
  const currentUnit: UnitType = (flagSettings?.defaultUnit as UnitType) || "feet";
  const uLabel = unitLabel(currentUnit);
  const [previewPin, setPreviewPin] = useState<FlaggedPin | null>(null);
  const [previewImgLoaded, setPreviewImgLoaded] = useState(false);
  useEffect(() => { setPreviewImgLoaded(false); }, [previewPin?.id]);
  const [copied, setCopied] = useState(false);
  const [editingPinId, setEditingPinId] = useState<number | null>(null);
  const [editState, setEditState] = useState<EditingState>({ wireDetails: "", vendorCode: "", footage: "", notes: "", flagReason: "", reelCount: "1" });
  const [catalogSuggestions, setCatalogSuggestions] = useState<ParsedCatalogEntry[]>([]);
  const [showCatalogSuggestions, setShowCatalogSuggestions] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [editingReviewEntryId, setEditingReviewEntryId] = useState<number | null>(null);
  const [reviewEditState, setReviewEditState] = useState<EditingState>({ wireDetails: "", vendorCode: "", footage: "", notes: "", flagReason: "", reelCount: "1" });
  const [reviewCatalogSuggestions, setReviewCatalogSuggestions] = useState<ParsedCatalogEntry[]>([]);
  const [showReviewCatalogSuggestions, setShowReviewCatalogSuggestions] = useState(false);
  const [activeReviewSuggestionIndex, setActiveReviewSuggestionIndex] = useState(-1);
  const [linkedPreview, setLinkedPreview] = useState<{
    sessionId: number;
    parentId: number;
    photoId: number;
  } | null>(null);
  const [reviewPhotoPreview, setReviewPhotoPreview] = useState<{
    sessionId: number;
    photoId: number;
    pinLabel: string | null;
  } | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const isDragging = useRef(false);
  const dragStart = useRef({ mouseX: 0, mouseY: 0, panX: 0, panY: 0 });
  const [dupsOpen, setDupsOpen] = useState(true);
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set());
  const toggleSection = useCallback((photoId: number) => {
    setCollapsedSections(prev => {
      const next = new Set(prev);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  }, []);
  const { data: dismissedKeysFromDb = [] } = useQuery<string[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "dismissed-duplicates"],
  });
  const [localDismissed, setLocalDismissed] = useState<Set<string>>(new Set());
  const [pendingDismissalCount, setPendingDismissalCount] = useState(0);
  const [migrated, setMigrated] = useState(false);

  useEffect(() => {
    setLocalDismissed(new Set());
  }, [dismissedKeysFromDb]);

  const disregardedKeys = useMemo(() => {
    const merged = new Set(dismissedKeysFromDb);
    for (const k of localDismissed) merged.add(k);
    return merged;
  }, [dismissedKeysFromDb, localDismissed]);
  const [sortBy, setSortBy] = useState<"location" | "label" | "count">("location");

  const { data: flaggedPins = [], isLoading } = useQuery<FlaggedPin[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"],
    queryFn: async () => {
      const res = await fetch(`/api/sessions/${sessionId}/flagged-pins`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load flagged pins");
      return res.json();
    },
  });

  const { data: reviewResponses = [] } = useQuery<ReviewResponse[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "review-responses"],
    enabled: sessionId > 0 && !isGuest,
  });

  const { data: allEntries = [], isLoading: entriesLoading } = useQuery<Entry[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "entries"],
  });

  const reviewFlaggedItems = useMemo(() => {
    const entryMap = new Map(allEntries.map(e => [e.id, e]));
    const seen = new Set<number>();
    return reviewResponses
      .filter(r => r.verdict === "flagged")
      .filter(r => {
        if (seen.has(r.entryId)) return false;
        seen.add(r.entryId);
        return true;
      })
      .map(r => ({ response: r, entry: entryMap.get(r.entryId) }))
      .filter(item => item.entry);
  }, [reviewResponses, allEntries]);

  const unflagMutation = useMutation({
    mutationFn: async ({ pinId, flagReason, entryId, existingNotes }: { pinId: number; flagReason: string | null; entryId: number | null; existingNotes: string | null }) => {
      const unflagRes = await apiRequest("PATCH", `/api/pins/${pinId}/flag`, { flagged: false, flagReason: null });
      const unflagUpdated = await unflagRes.json().catch(() => null);
      const unflagToken: string | undefined = unflagUpdated?.updatedAt ? new Date(unflagUpdated.updatedAt as unknown as string).toISOString() : undefined;
      if (entryId) {
        const marker = flagReason ? `[Resolved from flag: ${flagReason}]` : "[Resolved from flag]";
        const updatedNotes = existingNotes ? `${existingNotes}\n${marker}` : marker;
        await apiRequest("PATCH", `/api/entries/${entryId}`, { notes: updatedNotes });
      }
      return { pinId, flagReason, unflagToken };
    },
    onSuccess: ({ pinId, flagReason, unflagToken }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      pushUndo?.({ type: "unflag-pin", sessionId, entityId: pinId, data: { flagged: false, flagReason: null }, previousData: { flagged: true, flagReason }, serverUpdatedAt: unflagToken });
    },
  });

  const unflagGroupMutation = useMutation({
    mutationFn: async (pins: { id: number; entryId: number | null; flagReason: string | null; entryNotes: string | null }[]) => {
      const results: { pinId: number; flagReason: string | null; unflagToken: string | undefined }[] = [];
      for (const pin of pins) {
        const unflagRes = await apiRequest("PATCH", `/api/pins/${pin.id}/flag`, { flagged: false, flagReason: null });
        const unflagUpdated = await unflagRes.json().catch(() => null);
        const unflagToken: string | undefined = unflagUpdated?.updatedAt ? new Date(unflagUpdated.updatedAt as unknown as string).toISOString() : undefined;
        results.push({ pinId: pin.id, flagReason: pin.flagReason, unflagToken });
      }
      const entryUpdates = new Map<number, { baseNotes: string | null; markers: string[] }>();
      for (const pin of pins) {
        if (pin.entryId) {
          if (!entryUpdates.has(pin.entryId)) {
            entryUpdates.set(pin.entryId, { baseNotes: pin.entryNotes || null, markers: [] });
          }
          const marker = pin.flagReason ? `[Resolved from flag: ${pin.flagReason}]` : "[Resolved from flag]";
          entryUpdates.get(pin.entryId)!.markers.push(marker);
        }
      }
      for (const [entryId, { baseNotes, markers }] of entryUpdates) {
        const combined = markers.join("\n");
        const updatedNotes = baseNotes ? `${baseNotes}\n${combined}` : combined;
        await apiRequest("PATCH", `/api/entries/${entryId}`, { notes: updatedNotes });
      }
      return results;
    },
    onSuccess: (results) => {
      if (results.length > 0) {
        pushUndo?.({
          type: "unflag-pin-group",
          sessionId,
          entityId: 0,
          data: { pins: results.map(r => ({ pinId: r.pinId, flagReason: r.flagReason, serverUpdatedAt: r.unflagToken })) },
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
    },
    onError: () => {
      toast({ title: "Un-flag failed", variant: "destructive" });
    },
  });

  const savePinMutation = useMutation({
    mutationFn: async ({ pinId, entryId, photoId, photoAisle, photoSection, data, resolve }: {
      pinId: number; entryId: number | null; photoId: number;
      photoAisle: string | null; photoSection: string | null; data: EditingState; resolve?: boolean;
    }) => {
      const displayFootage = data.footage ? Number(data.footage) : null;
      const parsedFootage = displayFootage !== null && Number.isFinite(displayFootage) ? toBaseFeet(displayFootage, currentUnit) : null;
      const parsedReelCount = data.reelCount ? parseInt(data.reelCount) : 1;
      const resolving = !!resolve;

      await apiRequest("PATCH", `/api/pins/${pinId}`, {
        wireDetails: data.wireDetails || null,
        vendorCode: data.vendorCode || null,
        footage: parsedFootage,
        reelCount: parsedReelCount > 0 ? parsedReelCount : 1,
      });

      let resolvedEntryId = entryId;
      if (resolving) {
        const flagReasonText = data.flagReason.trim() || null;
        const resolvedMarker = flagReasonText ? `[Resolved from flag: ${flagReasonText}]` : "[Resolved from flag]";
        await apiRequest("PATCH", `/api/pins/${pinId}/flag`, { flagged: false, flagReason: flagReasonText });
        if (!resolvedEntryId) {
          const totalFootage = parsedFootage ? parsedFootage * (parsedReelCount > 0 ? parsedReelCount : 1) : undefined;
          const notesWithMarker = data.notes ? `${data.notes}\n${resolvedMarker}` : resolvedMarker;
          const { entry: newEntry, queued: entryQueued } = await createEntryWithOfflineFallback(sessionId, {
            aisle: photoAisle || "",
            section: photoSection || "",
            position: "",
            reelTag: data.wireDetails.trim(),
            manufacturer: data.vendorCode || undefined,
            footage: totalFootage,
            reelCount: parsedReelCount > 0 ? parsedReelCount : 1,
            photoId,
            notes: notesWithMarker,
          }, identityId);
          resolvedEntryId = newEntry.id;
          if (!entryQueued) {
            await apiRequest("PATCH", `/api/pins/${pinId}`, { entryId: resolvedEntryId });
          }
        } else {
          const notesWithMarker = data.notes ? `${data.notes}\n${resolvedMarker}` : resolvedMarker;
          await apiRequest("PATCH", `/api/entries/${resolvedEntryId}`, {
            reelTag: data.wireDetails || undefined,
            manufacturer: data.vendorCode || undefined,
            footage: parsedFootage ? parsedFootage * (parsedReelCount > 0 ? parsedReelCount : 1) : undefined,
            reelCount: parsedReelCount > 0 ? parsedReelCount : 1,
            notes: notesWithMarker,
          });
        }
      } else {
        await apiRequest("PATCH", `/api/pins/${pinId}/flag`, { flagged: true, flagReason: data.flagReason.trim() || null });
        if (entryId && data.notes !== undefined) {
          await apiRequest("PATCH", `/api/entries/${entryId}`, { notes: data.notes || null });
        }
      }
      return { resolved: resolving };
    },
    onSuccess: ({ resolved }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      setEditingPinId(null);
      if (resolved) {
        toast({ title: "Resolved", description: "Reel details saved and flag removed." });
      } else {
        toast({ title: "Details saved", description: "Reel data updated. Fill all fields to resolve flag." });
      }
    },
    onError: () => {
      toast({ title: "Save failed", variant: "destructive" });
    },
  });

  const openEditor = useCallback((pin: FlaggedPin) => {
    setEditingPinId(pin.id);
    setEditState({
      wireDetails: pin.wireDetails || "",
      vendorCode: pin.vendorCode || "",
      footage: pin.footage ? String(toDisplayUnit(pin.footage, currentUnit)) : "",
      notes: pin.entryNotes || "",
      flagReason: pin.flagReason || "",
      reelCount: String(pin.reelCount || 1),
    });
    setCatalogSuggestions([]);
    setShowCatalogSuggestions(false);
    setActiveSuggestionIndex(-1);
  }, [currentUnit]);

  const openReviewEditor = useCallback((entry: Entry, response: ReviewResponse) => {
    setEditingReviewEntryId(entry.id);
    const rc = entry.reelCount && entry.reelCount > 0 ? entry.reelCount : 1;
    const totalFt = entry.footage ? Number(entry.footage) : null;
    const perReelFt = totalFt !== null ? totalFt / rc : null;
    setReviewEditState({
      wireDetails: entry.reelTag || entry.wireType || "",
      vendorCode: entry.manufacturer || "",
      footage: perReelFt !== null ? String(toDisplayUnit(perReelFt, currentUnit)) : "",
      notes: entry.notes || "",
      flagReason: response.flagReason || "",
      reelCount: String(rc),
    });
    setReviewCatalogSuggestions([]);
    setShowReviewCatalogSuggestions(false);
    setActiveReviewSuggestionIndex(-1);
  }, [currentUnit]);

  const applyReviewCatalogMatch = useCallback((match: ParsedCatalogEntry) => {
    setReviewEditState(s => {
      const updates: Partial<EditingState> = { wireDetails: match.catalog };
      const vendors = new Set(effectiveCatalog.filter(e => e.catalog === match.catalog).map(e => e.vendor));
      const uniqueVendor = vendors.size === 1 ? [...vendors][0] : null;
      if (uniqueVendor && !s.vendorCode) updates.vendorCode = uniqueVendor;
      if (match.footage) {
        updates.footage = String(toDisplayUnit(match.footage, currentUnit));
      }
      return { ...s, ...updates };
    });
    setReviewCatalogSuggestions([]);
    setShowReviewCatalogSuggestions(false);
    setActiveReviewSuggestionIndex(-1);
  }, [currentUnit, effectiveCatalog]);

  const saveReviewEntryMutation = useMutation({
    mutationFn: async ({ entryId, data, resolve }: {
      entryId: number; data: EditingState; resolve?: boolean;
    }) => {
      const displayFootage = data.footage ? Number(data.footage) : null;
      const parsedFootage = displayFootage !== null && Number.isFinite(displayFootage) ? toBaseFeet(displayFootage, currentUnit) : null;
      const parsedReelCount = data.reelCount ? parseInt(data.reelCount) : 1;
      const totalFootage = parsedFootage ? parsedFootage * (parsedReelCount > 0 ? parsedReelCount : 1) : undefined;

      await apiRequest("PATCH", `/api/entries/${entryId}`, {
        reelTag: data.wireDetails || undefined,
        manufacturer: data.vendorCode || undefined,
        footage: totalFootage,
        reelCount: parsedReelCount > 0 ? parsedReelCount : 1,
        notes: resolve
          ? (data.notes ? `${data.notes}\n[Resolved from review flag: ${data.flagReason || "no reason"}]` : `[Resolved from review flag: ${data.flagReason || "no reason"}]`)
          : (data.notes || undefined),
      });

      if (resolve) {
        await apiRequest("POST", `/api/sessions/${sessionId}/review-responses/resolve`, {
          entryId,
        });
      }

      return { resolved: !!resolve };
    },
    onSuccess: ({ resolved }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "review-responses"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      setEditingReviewEntryId(null);
      toast({
        title: resolved ? "Resolved" : "Saved",
        description: resolved ? "Entry updated and review flag cleared." : "Entry details saved.",
      });
    },
    onError: () => {
      toast({ title: "Save failed", variant: "destructive" });
    },
  });

  const unflagReviewMutation = useMutation({
    mutationFn: async ({ entryId, flagReason }: { entryId: number; flagReason: string | null }) => {
      await apiRequest("POST", `/api/sessions/${sessionId}/review-responses/resolve`, {
        entryId,
      });
      const marker = flagReason ? `[Resolved from review flag: ${flagReason}]` : "[Resolved from review flag]";
      const entry = allEntries.find(e => e.id === entryId);
      const updatedNotes = entry?.notes ? `${entry.notes}\n${marker}` : marker;
      await apiRequest("PATCH", `/api/entries/${entryId}`, { notes: updatedNotes });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "review-responses"] });
      toast({ title: "Un-flagged", description: "Review flag removed." });
    },
    onError: () => {
      toast({ title: "Un-flag failed", variant: "destructive" });
    },
  });

  const getUniqueVendor = (catalog: string): string | null => {
    const vendors = new Set(effectiveCatalog.filter(e => e.catalog === catalog).map(e => e.vendor));
    return vendors.size === 1 ? [...vendors][0] : null;
  };

  const applyCatalogMatch = useCallback((match: ParsedCatalogEntry) => {
    setEditState(s => {
      const updates: Partial<EditingState> = { wireDetails: match.catalog };
      const uniqueVendor = getUniqueVendor(match.catalog);
      if (uniqueVendor && !s.vendorCode) updates.vendorCode = uniqueVendor;
      if (match.footage) {
        const rc = Math.max(1, parseInt(s.reelCount) || 1);
        updates.footage = String(toDisplayUnit(match.footage, currentUnit) * rc);
      }
      return { ...s, ...updates };
    });
    setCatalogSuggestions([]);
    setShowCatalogSuggestions(false);
    setActiveSuggestionIndex(-1);
  }, [currentUnit, effectiveCatalog]);

  const { data: sessionEntries = [] } = useQuery<Entry[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "entries"],
  });

  const { data: sessionPins = [], isSuccess: pinsLoaded } = useQuery<Pin[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "pins"],
  });

  const { data: sessionPhotos = [], isSuccess: photosLoaded } = useQuery<Photo[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "photos"],
  });

  const dupDataLoaded = pinsLoaded && photosLoaded;

  const detailPhotosByParent = useMemo(() => {
    const map = new Map<number, Photo[]>();
    for (const p of sessionPhotos) {
      if (p.parentPhotoId && p.objectStorageKey) {
        const arr = map.get(p.parentPhotoId) || [];
        arr.push(p);
        map.set(p.parentPhotoId, arr);
      }
    }
    return map;
  }, [sessionPhotos]);

  const previewPhotos = linkedPreview?.sessionId === sessionId
    ? detailPhotosByParent.get(linkedPreview.parentId) ?? []
    : [];
  const previewIndex = previewPhotos.findIndex(p => p.id === linkedPreview?.photoId);
  const previewPhoto = previewPhotos[previewIndex];
  const previewPhotoUrl = previewPhoto ? photoUrl(previewPhoto.objectStorageKey) : null;
  const reviewPreviewPhoto = reviewPhotoPreview?.sessionId === sessionId
    ? sessionPhotos.find(photo => photo.id === reviewPhotoPreview.photoId && photo.objectStorageKey)
    : undefined;
  const activePreviewPhoto = reviewPhotoPreview ? reviewPreviewPhoto : previewPhoto;
  const activePreviewPhotoUrl = activePreviewPhoto ? photoUrl(activePreviewPhoto.objectStorageKey) : null;
  const activePreviewKey = reviewPhotoPreview
    ? `review:${reviewPhotoPreview.sessionId}:${reviewPhotoPreview.photoId}`
    : linkedPreview
      ? `linked:${linkedPreview.sessionId}:${linkedPreview.parentId}:${linkedPreview.photoId}`
      : null;

  useEffect(() => {
    setPreviewZoom(1);
    setPreviewPan({ x: 0, y: 0 });
    isDragging.current = false;
    dragStart.current = { mouseX: 0, mouseY: 0, panX: 0, panY: 0 };
  }, [activePreviewKey, activePreviewPhotoUrl]);

  useEffect(() => {
    if (!linkedPreview) return;
    if (linkedPreview.sessionId !== sessionId || !previewPhotos.length) {
      setLinkedPreview(null);
    } else if (previewIndex < 0) {
      // A refreshed group may lose its selected photo, never its group boundary.
      setLinkedPreview({ ...linkedPreview, photoId: previewPhotos[0].id });
    }
  }, [linkedPreview, sessionId, previewPhotos, previewIndex]);

  const navigateLinkedPreview = (offset: number) => {
    const next = previewPhotos[previewIndex + offset];
    if (linkedPreview && next) setLinkedPreview({ ...linkedPreview, photoId: next.id });
  };

  const duplicateGroups = useMemo<DuplicateGroup[]>(() => {
    if (!sessionPins.length || !sessionPhotos.length) return [];
    const scannerResults = loadScannerResults(sessionId);
    const labelDups = detectDuplicatePins(sessionPins, sessionPhotos, scannerResults);
    const sameReelDups = detectSameReelDuplicates(sessionPins, sessionPhotos, scannerResults);
    return [...labelDups, ...sameReelDups];
  }, [sessionPins, sessionPhotos, sessionId]);

  const visibleDupGroups = useMemo(
    () => duplicateGroups.filter((g) => !disregardedKeys.has(dupGroupKey(g))),
    [duplicateGroups, disregardedKeys],
  );

  useEffect(() => {
    setMigrated(false);
  }, [sessionId]);

  useEffect(() => {
    if (migrated) return;
    const lsKey = disregardedDupsKey(sessionId);
    try {
      const raw = localStorage.getItem(lsKey);
      if (!raw) { setMigrated(true); return; }
      const keys: string[] = JSON.parse(raw);
      if (!keys.length) { localStorage.removeItem(lsKey); setMigrated(true); return; }
      apiRequest("POST", `/api/sessions/${sessionId}/dismissed-duplicates`, { keys })
        .then(() => {
          localStorage.removeItem(lsKey);
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "dismissed-duplicates"] });
        })
        .finally(() => setMigrated(true));
    } catch {
      setMigrated(true);
    }
  }, [sessionId, migrated]);

  function handleDisregard(group: DuplicateGroup) {
    const key = dupGroupKey(group);
    setLocalDismissed(prev => new Set(prev).add(key));
    setPendingDismissalCount(count => count + 1);
    apiRequest("POST", `/api/sessions/${sessionId}/dismissed-duplicates`, { key })
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "dismissed-duplicates"] });
        if (pushUndo) {
          pushUndo({
            type: "dismiss-duplicate",
            sessionId,
            entityId: 0,
            data: { key },
          });
        }
      })
      .catch(() => {
        setLocalDismissed(prev => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        toast({ title: "Failed to save dismissal", variant: "destructive" });
      })
      .finally(() => setPendingDismissalCount(count => Math.max(0, count - 1)));
  }

  const photoGroups = useMemo(() => {
    const groupMap = new Map<number, FlaggedPin[]>();
    for (const pin of flaggedPins) {
      const existing = groupMap.get(pin.photoId);
      if (existing) existing.push(pin);
      else groupMap.set(pin.photoId, [pin]);
    }
    const groups = Array.from(groupMap.entries()).map(([photoId, pins]) => {
      const first = pins.length > 0 ? pins[0] : null;
      return {
        photoId,
        photoUrl: first?.photoUrl ?? null,
        photoFilename: first?.photoFilename ?? null,
        photoAisle: first?.photoAisle ?? null,
        photoSection: first?.photoSection ?? null,
        pins,
      };
    });
    if (sortBy === "location") {
      groups.sort((a, b) => {
        const cmp = (a.photoAisle || "").localeCompare(b.photoAisle || "", undefined, { numeric: true });
        if (cmp !== 0) return cmp;
        return (a.photoSection || "").localeCompare(b.photoSection || "", undefined, { numeric: true });
      });
      for (const g of groups) {
        g.pins.sort((a, b) => (a.label || "").localeCompare(b.label || "", undefined, { numeric: true }));
      }
    } else if (sortBy === "label") {
      groups.sort((a, b) => {
        const labelA = a.pins[0]?.label || "";
        const labelB = b.pins[0]?.label || "";
        return labelA.localeCompare(labelB, undefined, { numeric: true });
      });
    } else if (sortBy === "count") {
      groups.sort((a, b) => b.pins.length - a.pins.length);
    }
    return groups;
  }, [flaggedPins, sortBy]);

  const pinnedEntryIds = new Set(sessionPins.filter(p => p.entryId).map(p => p.entryId!));
  const unpinnedEntries = sessionEntries.filter(e => !pinnedEntryIds.has(e.id));
  const refreshFlagged = async () => {
    const sessionRefreshKeys = new Set(
      isGuest
        ? ["dismissed-duplicates", "flagged-pins", "entries", "pins", "photos"]
        : ["dismissed-duplicates", "flagged-pins", "review-responses", "entries", "pins", "photos"],
    );
    const sharedRefreshKeys = new Set(["/api/settings", "/api/wire-catalogs", "/api/shared-wire-catalogs"]);
    await queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey }) => {
        if (!isGuest && sharedRefreshKeys.has(String(queryKey[0])) && queryKey.length === 1) return true;
        return queryKey[0] === "/api/sessions" &&
          queryKey[1] === sessionId.toString() &&
          queryKey.length === 3 &&
          sessionRefreshKeys.has(String(queryKey[2]));
      },
    }, { throwOnError: true });
  };
  const flaggedEditActive =
    editingPinId !== null ||
    editingReviewEntryId !== null ||
    previewPin !== null ||
    previewPhotoUrl !== null ||
    pendingDismissalCount > 0;

  return (
    <PullToRefresh
      onRefresh={refreshFlagged}
      disabled={refreshDisabled || flaggedEditActive}
      testId="button-refresh-flagged"
    >
    <div className="space-y-4">
      <SharedWireCatalogStatus error={sharedError} retry={retryShared} />
      <div className="flex flex-col items-center gap-2">
        <h2 className="text-lg font-bold underline flex items-center gap-2 justify-center" data-testid="text-flagged-heading">
          <Flag className="h-5 w-5 text-yellow-500" />
          <span className="sm:hidden">Flagged</span>
          <span className="hidden sm:inline">Flagged Reels</span>
          <Badge variant="secondary" data-testid="badge-flagged-count">{flaggedPins.length + reviewFlaggedItems.length}</Badge>
        </h2>
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            data-testid="button-share-flagged"
            title="Copy shareable link"
            aria-label="Share Link"
            onClick={() => {
              const url = `${window.location.origin}/session/${sessionId}?tab=flagged`;
              navigator.clipboard.writeText(url).then(() => {
                setCopied(true);
                toast({ title: "Link copied", description: "Share this link with your team member." });
                setTimeout(() => setCopied(false), 2000);
              }).catch(() => {
                toast({ title: "Copy failed", description: url, variant: "destructive" });
              });
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5 sm:mr-1" /> : <Share2 className="h-3.5 w-3.5 sm:mr-1" />}
            <span className="hidden sm:inline">{copied ? "Copied" : "Share Link"}</span>
          </Button>
        </div>
      </div>

      {flaggedPins.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 justify-center" data-testid="flagged-sort-filter">
          <div className="flex items-center gap-1.5">
            <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="text-xs border !border-blue-600/50 rounded px-2 py-1 bg-card text-foreground"
              data-testid="select-sort"
            >
              <option value="location">Aisle / Section</option>
              <option value="label">Pin Label</option>
              <option value="count">Pin Count</option>
            </select>
          </div>
        </div>
      )}

      <div className="space-y-2" data-testid="section-duplicates">
          {visibleDupGroups.length > 0 ? (
            <button
              className="flex items-center gap-2 w-full pt-2 border-t border-blue-600/50 text-left"
              onClick={() => setDupsOpen((o) => !o)}
              data-testid="button-toggle-duplicates"
              aria-expanded={dupsOpen}
              aria-label={`${dupsOpen ? "Collapse" : "Expand"} possible duplicates (${visibleDupGroups.length})`}
            >
              <Copy className="h-4 w-4 text-orange-500 shrink-0" />
              <h3 className="text-sm font-semibold text-orange-600 dark:text-orange-400 flex-1">
                Possible Duplicates ({visibleDupGroups.length})
              </h3>
              {dupsOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
            </button>
          ) : (
            <div className="flex items-center gap-2 w-full pt-2 border-t border-blue-600/50" data-testid="header-duplicates-cleared">
              <Copy className="h-4 w-4 text-muted-foreground shrink-0" />
              <h3 className="text-sm font-semibold text-muted-foreground flex-1">Possible Duplicates</h3>
            </div>
          )}
          {visibleDupGroups.length === 0 && dupDataLoaded && (
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                duplicateGroups.length > 0
                  ? "bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-400"
                  : "bg-muted/50 text-muted-foreground"
              }`}
              data-testid="status-duplicates-cleared"
            >
              <Check className={`h-4 w-4 shrink-0 ${duplicateGroups.length > 0 ? "text-green-600 dark:text-green-400" : "text-muted-foreground"}`} />
              <span>
                {duplicateGroups.length > 0 ? "No possible duplicates remaining." : "No duplicates detected"}
              </span>
            </div>
          )}
          {dupsOpen && visibleDupGroups.length > 0 && (
            <div className="grid gap-2">
              {visibleDupGroups.map((group) => {
                const isSameReel = group.groupType === "same-reel";
                const groupKey = dupGroupKey(group);
                return (
                <div
                  key={groupKey}
                  className={`border border-blue-600/50 rounded-lg p-2 sm:p-3 overflow-hidden ${isSameReel ? "bg-violet-50/40 dark:bg-violet-950/15" : group.severity === "definite" ? "bg-orange-50/50 dark:bg-orange-950/20" : group.severity === "probable" ? "bg-amber-50/30 dark:bg-amber-950/10" : "bg-slate-50/50 dark:bg-slate-900/20"}`}
                  data-testid={`dup-group-${groupKey}`}
                >
                  <div className="flex items-center gap-1.5 sm:gap-2 mb-2 flex-wrap">
                    <span className="font-mono text-xs sm:text-sm font-semibold" data-testid={`text-dup-label-${groupKey}`}>
                      {isSameReel ? group.label : `Reel #${group.label}`}
                    </span>
                    {(group.aisle || group.section) && (
                      <span className="text-[10px] sm:text-xs text-muted-foreground font-mono">
                        {[group.aisle && `A${group.aisle}`, group.section && `S${group.section}`].filter(Boolean).join("·")}
                      </span>
                    )}
                    <Badge
                      className={`text-[9px] sm:text-[10px] px-1 ${isSameReel ? "bg-white text-black border-gray-400 dark:bg-white dark:text-black dark:border-gray-500" : group.severity === "definite" ? "bg-orange-900/50 text-orange-300 border-orange-700/40" : group.severity === "probable" ? "bg-amber-900/50 text-amber-300 border-amber-700/40" : "bg-slate-700/50 text-slate-300 border-slate-600/40"}`}
                      data-testid={`badge-dup-type-${groupKey}`}
                    >
                      {isSameReel ? "Same Reel?" : group.severity === "definite" ? "Double Count" : group.severity === "probable" ? "Probable Duplicate" : "Check Needed"}
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-auto h-8 shrink-0 gap-1 px-2 text-xs !border-orange-600/50 text-orange-700 hover:bg-orange-50 dark:text-orange-300 dark:hover:bg-orange-950/30"
                      onClick={() => handleDisregard(group)}
                      data-testid={`button-disregard-${groupKey}`}
                      title="Dismiss Warning without changing photos, pins, or entries"
                      aria-label="Dismiss Warning"
                    >
                      <X className="h-3.5 w-3.5 shrink-0" />
                      <span>Dismiss Warning</span>
                    </Button>
                  </div>
                  <div className="flex gap-1.5 sm:gap-2 flex-wrap">
                    {group.pins.map((pin) => (
                      <DupPinTile
                        key={pin.pinId}
                        pin={pin}
                        siblingPinIds={group.pins.filter(p => p.pinId !== pin.pinId).map(p => p.pinId)}
                        sessionId={sessionId}
                        currentUnit={currentUnit}
                        uLabel={uLabel}
                      />
                    ))}
                  </div>
                </div>
                );
              })}
            </div>
          )}
      </div>
      <hr className="border-t border-blue-600/50 my-2" />
      {(isLoading || entriesLoading) ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : flaggedPins.length === 0 && reviewFlaggedItems.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground" data-testid="text-no-flagged">
          <Flag className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <p className="text-sm">No flagged reels in this session.</p>
          <p className="text-xs mt-1">Use the flag button on pins in Photo Mode to mark reels for re-shoot.</p>
        </div>
      ) : (
        <div className="grid gap-4" data-testid="flagged-pins-section">
          {photoGroups.map((group) => (
            <div
              key={group.photoId}
              className="border !border-blue-600/50 rounded-lg overflow-hidden bg-card"
              data-testid={`flagged-group-${group.photoId}`}
            >
              <div
                className="bg-muted/50 px-3 py-2 flex items-center gap-2 border-b !border-blue-600/50 flex-wrap cursor-pointer select-none"
                role="button"
                aria-expanded={!collapsedSections.has(group.photoId)}
                onClick={() => toggleSection(group.photoId)}
                data-testid={`flagged-group-header-${group.photoId}`}
              >
                {collapsedSections.has(group.photoId)
                  ? <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                  : <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
                }
                <MapPin className="h-4 w-4 text-orange-500 shrink-0" />
                <span className="font-mono text-sm font-semibold text-amber-600 dark:text-amber-400">
                  {[group.photoAisle && `Aisle ${group.photoAisle}`, group.photoSection && `Section ${group.photoSection}`].filter(Boolean).join(" · ") || "No location"}
                </span>
                <Badge variant="secondary" className="text-[10px]" data-testid={`badge-group-count-${group.photoId}`}>
                  {group.pins.length} pin{group.pins.length !== 1 ? "s" : ""}
                </Badge>
                {group.photoFilename && (
                  <span className="text-xs text-muted-foreground truncate max-w-[200px] hidden sm:inline">{group.photoFilename}</span>
                )}
                <div className="flex gap-2 ml-auto shrink-0 [--button-outline:black]" onClick={e => e.stopPropagation()}>
                  {onViewInPhoto && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onViewInPhoto(group.photoId, group.pins[0]?.id)}
                      data-testid={`button-view-in-photo-group-${group.photoId}`}
                      title="Go to this photo in Reel IDs"
                    >
                      <ScanSearch className="h-4 w-4 sm:mr-1" />
                      <span className="sm:hidden text-xs">Go To Photo</span>
                      <span className="hidden sm:inline">View Reel ID Photo</span>
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    className="hidden sm:flex"
                    onClick={() => unflagGroupMutation.mutate(group.pins.map(p => ({ id: p.id, entryId: p.entryId, flagReason: p.flagReason, entryNotes: p.entryNotes || null })))}
                    disabled={unflagGroupMutation.isPending}
                    data-testid={`button-unflag-group-${group.photoId}`}
                    title="Remove flag from all pins in this group"
                  >
                    {unflagGroupMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
                    {group.pins.length > 1 ? "Un-Flag All" : "Un-Flag"}
                  </Button>
                </div>
              </div>
              {!collapsedSections.has(group.photoId) && (
              <div className="grid gap-2 p-3">
                {group.pins.map((pin) => (
                  <div
                    key={pin.id}
                    className="border !border-blue-600/50 rounded-lg p-3 hover:bg-accent/5 transition-colors"
                    data-testid={`flagged-pin-card-${pin.id}`}
                  >
                    {/* Desktop layout */}
                    <div className="hidden sm:flex items-start gap-3">
                      {pin.photoUrl ? (
                        <PinLocationPhoto
                          photoUrl={pin.photoUrl}
                          xPercent={pin.xPercent}
                          yPercent={pin.yPercent}
                          photoFilename={pin.photoFilename}
                          onClick={() => setPreviewPin(pin)}
                          containerClass="w-20 h-20 rounded overflow-hidden border border-blue-600/50 shrink-0 cursor-pointer"
                          loading="lazy"
                        >
                          <div className="absolute inset-0 flex items-center justify-center opacity-0 hover:opacity-100 bg-black/30 transition-opacity pointer-events-none">
                            <Eye className="h-4 w-4 text-white" />
                          </div>
                        </PinLocationPhoto>
                      ) : (
                        <div className="w-20 h-20 rounded bg-muted flex items-center justify-center shrink-0">
                          <MapPin className="h-5 w-5 text-muted-foreground" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-mono text-sm font-medium" data-testid={`text-pin-label-${pin.id}`}>
                            Pin {pin.label}
                          </span>
                          {pin.wireDetails && (
                            <Badge variant="outline" className="text-xs" data-testid={`badge-wire-${pin.id}`}>
                              {pin.wireDetails}
                            </Badge>
                          )}
                        </div>
                        <div className="flex gap-3 text-xs text-muted-foreground font-mono">
                          {pin.reelCount > 0 && <span>{pin.reelCount} reel{pin.reelCount !== 1 ? "s" : ""}</span>}
                          {pin.vendorCode && <span>{pin.vendorCode}</span>}
                          {pin.footage && <span>{toDisplayUnit(pin.footage, currentUnit).toLocaleString()} {uLabel}</span>}
                        </div>
                        {pin.flagReason && (
                          <p className="text-xs text-amber-600 dark:text-amber-400 mt-1" data-testid={`text-flag-reason-${pin.id}`}>
                            <Flag className="h-3 w-3 inline mr-1" />
                            {pin.flagReason}
                          </p>
                        )}
                        {pin.photoId && (detailPhotosByParent.get(pin.photoId) || []).length > 0 && (
                          <div className="flex gap-2 mt-2 flex-wrap items-start" data-testid={`detail-photos-desktop-${pin.id}`}>
                            <span className="text-[10px] text-muted-foreground flex items-center gap-1 self-center"><ImageIcon className="h-3 w-3" /> Linked:</span>
                            {orderFlaggedDetailPhotos(detailPhotosByParent.get(pin.photoId) || [], pin.label).map((dp) => (
                              <button
                                key={dp.id}
                                type="button"
                                className="relative w-16 h-16 rounded overflow-hidden border-2 border-blue-400 cursor-pointer hover:border-blue-300 hover:shadow-lg shrink-0 transition-all"
                                onClick={() => setLinkedPreview({ sessionId, parentId: pin.photoId, photoId: dp.id })}
                                data-testid={`detail-thumb-desktop-${dp.id}`}
                                title={`${flaggedDetailCaption(dp)} — click to enlarge`}
                              >
                                <img src={photoUrl(dp.objectStorageKey)} alt="detail" className="w-full h-full object-cover" />
                                <span className="absolute bottom-0 left-0 right-0 bg-blue-600/90 text-white text-[7px] text-center leading-3 py-px truncate px-0.5">{flaggedDetailCaption(dp)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col gap-2 shrink-0 [--button-outline:black]">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => editingPinId === pin.id ? setEditingPinId(null) : openEditor(pin)}
                          data-testid={`button-edit-${pin.id}`}
                          title="Edit details"
                        >
                          <Pencil className="h-4 w-4 mr-1" />
                          {editingPinId === pin.id ? "Close w/o Saving" : "Edit Reel Data"}
                        </Button>
                      </div>
                    </div>
                    {editingPinId === pin.id && (
                      <div className="hidden sm:block border-t border-blue-600/50 pt-3 mt-1">
                        {onReshoot && (
                          <div className="mb-3">
                            <Button
                              variant="outline"
                              size="sm"
                              className="w-full"
                              onClick={() => onReshoot(group.photoAisle || "", group.photoSection || "", group.photoId, {
                                pinId: pin.id,
                                pinLabel: pin.label,
                                flagReason: pin.flagReason,
                                entryId: pin.entryId,
                                existingNotes: pin.entryNotes || null,
                                resolve: () => unflagMutation.mutateAsync({
                                  pinId: pin.id,
                                  flagReason: pin.flagReason,
                                  entryId: pin.entryId,
                                  existingNotes: pin.entryNotes || null,
                                }),
                              })}
                              data-testid={`button-detail-photo-desktop-${pin.id}`}
                            >
                              <Camera className="h-4 w-4 mr-1" />
                              Take Detail Photo
                            </Button>
                          </div>
                        )}
                        <div className="grid grid-cols-4 gap-3 mb-3">
                          <div className="relative">
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Catalog / Wire Details</label>
                            <Input
                              value={editState.wireDetails}
                              onChange={(e) => {
                                const val = e.target.value.toUpperCase();
                                setEditState(s => ({ ...s, wireDetails: val }));
                                setActiveSuggestionIndex(-1);
                                if (val.length >= 2) {
                                  const matches = lookupCatalog(val, userParsedCatalog);
                                  setCatalogSuggestions(matches);
                                  setShowCatalogSuggestions(matches.length > 0);
                                } else {
                                  setCatalogSuggestions([]);
                                  setShowCatalogSuggestions(false);
                                }
                              }}
                              onFocus={() => {
                                if (editState.wireDetails.length >= 2) {
                                  const matches = lookupCatalog(editState.wireDetails, userParsedCatalog);
                                  setCatalogSuggestions(matches);
                                  setShowCatalogSuggestions(matches.length > 0);
                                  setActiveSuggestionIndex(-1);
                                }
                              }}
                              onBlur={() => setTimeout(() => { setShowCatalogSuggestions(false); setActiveSuggestionIndex(-1); }, 200)}
                              onKeyDown={(e) => {
                                if (!showCatalogSuggestions || catalogSuggestions.length === 0) return;
                                if (e.key === "ArrowDown") {
                                  e.preventDefault();
                                  setActiveSuggestionIndex(i => Math.min(i + 1, catalogSuggestions.length - 1));
                                } else if (e.key === "ArrowUp") {
                                  e.preventDefault();
                                  setActiveSuggestionIndex(i => Math.max(i - 1, 0));
                                } else if (e.key === "Enter") {
                                  if (activeSuggestionIndex >= 0 && activeSuggestionIndex < catalogSuggestions.length) {
                                    e.preventDefault();
                                    applyCatalogMatch(catalogSuggestions[activeSuggestionIndex]);
                                  }
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setShowCatalogSuggestions(false);
                                  setActiveSuggestionIndex(-1);
                                }
                              }}
                              className="uppercase"
                              autoComplete="off"
                              data-testid={`input-wire-details-${pin.id}`}
                            />
                            {showCatalogSuggestions && catalogSuggestions.length > 0 && (
                              <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-md shadow-lg max-h-48 overflow-y-auto" data-testid="catalog-suggestions-desktop">
                                {catalogSuggestions.map((s, idx) => (
                                  <button
                                    key={s.catalog}
                                    type="button"
                                    className={`w-full text-left px-3 py-2 text-sm border-b border-border/30 last:border-0 ${idx === activeSuggestionIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent hover:text-accent-foreground"}`}
                                    onMouseDown={(e) => { e.preventDefault(); applyCatalogMatch(s); }}
                                    onMouseEnter={() => setActiveSuggestionIndex(idx)}
                                    data-testid={`suggestion-desktop-${s.catalog}`}
                                  >
                                    <span className="font-mono font-semibold">{s.catalog}</span>
                                    <span className="text-muted-foreground ml-2 text-xs">{s.description}</span>
                                    {s.footage && <span className="text-orange-500 ml-1 text-xs">({toDisplayUnit(s.footage, currentUnit)}{uLabel})</span>}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          <div>
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Vendor Code</label>
                            <Input
                              value={editState.vendorCode}
                              onChange={(e) => setEditState(s => ({ ...s, vendorCode: e.target.value.toUpperCase().slice(0, 3) }))}
                              className="uppercase"
                              maxLength={3}
                              list="vendor-code-suggestions"
                              data-testid={`input-vendor-code-${pin.id}`}
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Footage ({uLabel})</label>
                            <Input
                              type="number"
                              value={editState.footage}
                              onChange={(e) => setEditState(s => ({ ...s, footage: e.target.value }))}
                              data-testid={`input-footage-${pin.id}`}
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Number of Reels:</label>
                            <Input
                              type="number"
                              value={editState.reelCount}
                              onChange={(e) => setEditState(s => ({ ...s, reelCount: e.target.value }))}
                              min={1}
                              inputMode="numeric"
                              data-testid={`input-reel-count-${pin.id}`}
                            />
                          </div>
                        </div>
                        <div className="mb-3">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setEditState(s => ({ ...s, wireDetails: "", vendorCode: "", footage: "", reelCount: "1" }))}
                            data-testid={`button-clear-details-${pin.id}`}
                          >
                            <X className="h-4 w-4 mr-1" />
                            Clear Reel Details
                          </Button>
                        </div>
                        {pin.entryId && (
                          <div className="mb-3">
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Notes</label>
                            <Textarea
                              value={editState.notes}
                              onChange={(e) => setEditState(s => ({ ...s, notes: e.target.value }))}
                              rows={2}
                              data-testid={`input-notes-${pin.id}`}
                            />
                          </div>
                        )}
                        <div className="mb-3">
                          <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Flag Reason:</label>
                          <Input
                            value={editState.flagReason}
                            onChange={(e) => setEditState(s => ({ ...s, flagReason: e.target.value }))}
                            data-testid={`input-flag-reason-${pin.id}`}
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => savePinMutation.mutate({
                              pinId: pin.id,
                              entryId: pin.entryId,
                              photoId: group.photoId,
                              photoAisle: group.photoAisle,
                              photoSection: group.photoSection,
                              data: editState,
                            })}
                            disabled={savePinMutation.isPending}
                            data-testid={`button-save-edit-${pin.id}`}
                          >
                            {savePinMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                            Save Details
                          </Button>
                          {editState.wireDetails.trim() && editState.vendorCode.trim() && editState.footage.trim() && editState.reelCount.trim() && (
                            <Button
                              size="sm"
                              onClick={() => savePinMutation.mutate({
                                pinId: pin.id,
                                entryId: pin.entryId,
                                photoId: group.photoId,
                                photoAisle: group.photoAisle,
                                photoSection: group.photoSection,
                                data: editState,
                                resolve: true,
                              })}
                              disabled={savePinMutation.isPending}
                              data-testid={`button-save-resolve-${pin.id}`}
                            >
                              {savePinMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
                              Save &amp; Resolve Flag
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Mobile layout */}
                    <div className="sm:hidden flex flex-col items-center gap-2">
                      <div className="flex items-center gap-2 w-full">
                        <span className="font-mono text-sm font-medium" data-testid={`text-pin-label-mobile-${pin.id}`}>
                          Pin {pin.label}
                        </span>
                        {pin.wireDetails && (
                          <Badge variant="outline" className="text-xs" data-testid={`badge-wire-mobile-${pin.id}`}>
                            {pin.wireDetails}
                          </Badge>
                        )}
                      </div>
                      {pin.photoUrl ? (
                        <PinLocationPhoto
                          photoUrl={pin.photoUrl}
                          xPercent={pin.xPercent}
                          yPercent={pin.yPercent}
                          photoFilename={pin.photoFilename}
                          onClick={() => setPreviewPin(pin)}
                          containerClass="w-full rounded overflow-hidden border border-blue-600/50 cursor-pointer"
                          imgClass="w-full h-auto block"
                          cacheIdentityId={identityId}
                          testId={`flagged-parent-photo-${pin.id}`}
                        />
                      ) : (
                        <div className="w-full h-24 rounded bg-muted flex items-center justify-center">
                          <MapPin className="h-5 w-5 text-muted-foreground" />
                        </div>
                      )}
                      <div className="text-xs text-muted-foreground font-mono w-full">
                        {(group.photoAisle || group.photoSection) && (
                          <p className="mb-0.5">
                            {[group.photoAisle && `Aisle ${group.photoAisle}`, group.photoSection && `Section ${group.photoSection}`].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        <div className="flex gap-3">
                          {pin.reelCount > 0 && <span>{pin.reelCount} reel{pin.reelCount !== 1 ? "s" : ""}</span>}
                          {pin.vendorCode && <span>{pin.vendorCode}</span>}
                          {pin.footage && <span>{toDisplayUnit(pin.footage, currentUnit).toLocaleString()} {uLabel}</span>}
                        </div>
                      </div>
                      {pin.flagReason && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 w-full" data-testid={`text-flag-reason-mobile-${pin.id}`}>
                          <Flag className="h-3 w-3 inline mr-1" />
                          {pin.flagReason}
                        </p>
                      )}
                      {pin.photoId && (detailPhotosByParent.get(pin.photoId) || []).length > 0 && (
                        <div className="flex gap-2 w-full flex-wrap items-start" data-testid={`detail-photos-mobile-${pin.id}`}>
                          <p className="w-full text-[10px] text-muted-foreground flex items-center gap-1">
                            <ImageIcon className="h-3 w-3" /> Linked photos — tap to enlarge:
                          </p>
                          {orderFlaggedDetailPhotos(detailPhotosByParent.get(pin.photoId) || [], pin.label).map((dp) => (
                            <button
                              key={dp.id}
                              type="button"
                              className="relative w-16 h-16 rounded overflow-hidden border-2 border-blue-400 cursor-pointer active:border-blue-300 shrink-0"
                              onClick={() => setLinkedPreview({ sessionId, parentId: pin.photoId, photoId: dp.id })}
                              data-testid={`detail-thumb-mobile-${dp.id}`}
                              title={`${flaggedDetailCaption(dp)} — tap to enlarge`}
                            >
                              <img src={photoUrl(dp.objectStorageKey)} alt="detail" className="w-full h-full object-cover" />
                              <span className="absolute bottom-0 left-0 right-0 bg-blue-600/90 text-white text-[7px] text-center leading-3 py-px truncate px-0.5">{flaggedDetailCaption(dp)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-center gap-4 w-full py-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="!border-blue-600/50"
                          onClick={() => editingPinId === pin.id ? setEditingPinId(null) : openEditor(pin)}
                          data-testid={`button-edit-mobile-${pin.id}`}
                          title="Edit Reel Data"
                        >
                          Edit Reel Data
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="!border-blue-600/50"
                          onClick={() => unflagMutation.mutate({ pinId: pin.id, flagReason: pin.flagReason, entryId: pin.entryId, existingNotes: pin.entryNotes || null })}
                          disabled={unflagMutation.isPending}
                          data-testid={`button-resolve-mobile-${pin.id}`}
                          title="Un-Flag"
                        >
                          Un-Flag
                        </Button>
                      </div>
                      {editingPinId === pin.id && (
                        <div className="w-full border-t border-blue-600/50 pt-3 mt-1 space-y-3">
                          {onReshoot && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="w-full"
                              onClick={() => onReshoot(group.photoAisle || "", group.photoSection || "", group.photoId, {
                                pinId: pin.id,
                                pinLabel: pin.label,
                                flagReason: pin.flagReason,
                                entryId: pin.entryId,
                                existingNotes: pin.entryNotes || null,
                                resolve: () => unflagMutation.mutateAsync({
                                  pinId: pin.id,
                                  flagReason: pin.flagReason,
                                  entryId: pin.entryId,
                                  existingNotes: pin.entryNotes || null,
                                }),
                              })}
                              data-testid={`button-reshoot-mobile-${pin.id}`}
                            >
                              <Camera className="h-4 w-4 mr-1" />
                              Take Detail Photo
                            </Button>
                          )}
                          <div className="relative">
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Catalog / Wire Details</label>
                            <Input
                              value={editState.wireDetails}
                              onChange={(e) => {
                                const val = e.target.value.toUpperCase();
                                setEditState(s => ({ ...s, wireDetails: val }));
                                setActiveSuggestionIndex(-1);
                                if (val.length >= 2) {
                                  const matches = lookupCatalog(val, userParsedCatalog);
                                  setCatalogSuggestions(matches);
                                  setShowCatalogSuggestions(matches.length > 0);
                                } else {
                                  setCatalogSuggestions([]);
                                  setShowCatalogSuggestions(false);
                                }
                              }}
                              onFocus={() => {
                                if (editState.wireDetails.length >= 2) {
                                  const matches = lookupCatalog(editState.wireDetails, userParsedCatalog);
                                  setCatalogSuggestions(matches);
                                  setShowCatalogSuggestions(matches.length > 0);
                                  setActiveSuggestionIndex(-1);
                                }
                              }}
                              onBlur={() => setTimeout(() => { setShowCatalogSuggestions(false); setActiveSuggestionIndex(-1); }, 200)}
                              onKeyDown={(e) => {
                                if (!showCatalogSuggestions || catalogSuggestions.length === 0) return;
                                if (e.key === "ArrowDown") {
                                  e.preventDefault();
                                  setActiveSuggestionIndex(i => Math.min(i + 1, catalogSuggestions.length - 1));
                                } else if (e.key === "ArrowUp") {
                                  e.preventDefault();
                                  setActiveSuggestionIndex(i => Math.max(i - 1, 0));
                                } else if (e.key === "Enter") {
                                  if (activeSuggestionIndex >= 0 && activeSuggestionIndex < catalogSuggestions.length) {
                                    e.preventDefault();
                                    applyCatalogMatch(catalogSuggestions[activeSuggestionIndex]);
                                  }
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setShowCatalogSuggestions(false);
                                  setActiveSuggestionIndex(-1);
                                }
                              }}
                              className="uppercase"
                              autoComplete="off"
                              data-testid={`input-wire-details-mobile-${pin.id}`}
                            />
                            {showCatalogSuggestions && catalogSuggestions.length > 0 && (
                              <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-md shadow-lg max-h-48 overflow-y-auto" data-testid="catalog-suggestions-mobile">
                                {catalogSuggestions.map((s, idx) => (
                                  <button
                                    key={s.catalog}
                                    type="button"
                                    className={`w-full text-left px-3 py-2 text-sm border-b border-border/30 last:border-0 ${idx === activeSuggestionIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent hover:text-accent-foreground"}`}
                                    onMouseDown={(e) => { e.preventDefault(); applyCatalogMatch(s); }}
                                    onMouseEnter={() => setActiveSuggestionIndex(idx)}
                                    data-testid={`suggestion-mobile-${s.catalog}`}
                                  >
                                    <span className="font-mono font-semibold">{s.catalog}</span>
                                    <span className="text-muted-foreground ml-2 text-xs">{s.description}</span>
                                    {s.footage && <span className="text-orange-500 ml-1 text-xs">({toDisplayUnit(s.footage, currentUnit)}{uLabel})</span>}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Vendor</label>
                              <Input
                                value={editState.vendorCode}
                                onChange={(e) => setEditState(s => ({ ...s, vendorCode: e.target.value.toUpperCase().slice(0, 3) }))}
                                className="uppercase"
                                maxLength={3}
                                list="vendor-code-suggestions"
                                data-testid={`input-vendor-code-mobile-${pin.id}`}
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Footage ({uLabel})</label>
                              <Input
                                type="number"
                                value={editState.footage}
                                onChange={(e) => setEditState(s => ({ ...s, footage: e.target.value }))}
                                data-testid={`input-footage-mobile-${pin.id}`}
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-medium text-muted-foreground mb-1 block"># Reels</label>
                              <Input
                                type="number"
                                value={editState.reelCount}
                                onChange={(e) => setEditState(s => ({ ...s, reelCount: e.target.value }))}
                                min={1}
                                inputMode="numeric"
                                data-testid={`input-reel-count-mobile-${pin.id}`}
                              />
                            </div>
                          </div>
                          {pin.entryId && (
                            <div>
                              <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Notes</label>
                              <Textarea
                                value={editState.notes}
                                onChange={(e) => setEditState(s => ({ ...s, notes: e.target.value }))}
                                rows={2}
                                data-testid={`input-notes-mobile-${pin.id}`}
                              />
                            </div>
                          )}
                          <div>
                            <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Flag Reason:</label>
                            <Input
                              value={editState.flagReason}
                              onChange={(e) => setEditState(s => ({ ...s, flagReason: e.target.value }))}
                              data-testid={`input-flag-reason-mobile-${pin.id}`}
                            />
                          </div>
                          <div className="flex justify-end gap-2 flex-wrap">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => savePinMutation.mutate({
                                pinId: pin.id,
                                entryId: pin.entryId,
                                photoId: group.photoId,
                                photoAisle: group.photoAisle,
                                photoSection: group.photoSection,
                                data: editState,
                              })}
                              disabled={savePinMutation.isPending}
                              data-testid={`button-save-edit-mobile-${pin.id}`}
                            >
                              {savePinMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                              Save Details
                            </Button>
                            {editState.wireDetails.trim() && editState.vendorCode.trim() && editState.footage.trim() && editState.reelCount.trim() && (
                              <Button
                                size="sm"
                                onClick={() => savePinMutation.mutate({
                                  pinId: pin.id,
                                  entryId: pin.entryId,
                                  photoId: group.photoId,
                                  photoAisle: group.photoAisle,
                                  photoSection: group.photoSection,
                                  data: editState,
                                  resolve: true,
                                })}
                                disabled={savePinMutation.isPending}
                                data-testid={`button-save-resolve-mobile-${pin.id}`}
                              >
                                {savePinMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
                                Save &amp; Resolve Flag
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              )}
            </div>
          ))}
        </div>
      )}

      {unpinnedEntries.length > 0 && (
        <div className="space-y-2" data-testid="section-issues">
          <div className="flex items-center gap-2 pt-2 border-t border-blue-600/50">
            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
            <h3 className="text-sm font-semibold text-amber-600 dark:text-amber-400">
              Entries Without Photos ({unpinnedEntries.length})
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">These entries have no linked photo. They can be edited or deleted from Table View.</p>
          <div className="grid gap-2">
            {unpinnedEntries.map((e) => (
              <div
                key={e.id}
                className="border border-blue-600/50 rounded-lg p-3 bg-amber-50/50 dark:bg-amber-950/20"
                data-testid={`issue-entry-card-${e.id}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-medium truncate" data-testid={`text-issue-label-${e.id}`}>
                      {e.reelTag || e.wireType || "Entry"}
                    </p>
                    <p className="text-xs text-muted-foreground" data-testid={`text-issue-location-${e.id}`}>
                      Aisle {e.aisle} / Section {e.section}
                    </p>
                  </div>
                  <div className="text-xs font-mono text-muted-foreground text-right shrink-0">
                    {e.reelCount && e.reelCount > 0 && <div>{e.reelCount} reel{e.reelCount !== 1 ? "s" : ""}</div>}
                    {e.footage && <div>{Number(e.footage).toLocaleString()} ft</div>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {previewPin && previewPin.photoUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setPreviewPin(null)}
          data-testid="modal-pin-preview"
        >
          <div className="relative max-w-2xl max-h-[80vh]" onClick={(e) => e.stopPropagation()}>
            <Button
              variant="ghost"
              size="icon"
              className="absolute -top-10 right-0 text-white hover:text-white/80"
              onClick={() => setPreviewPin(null)}
              data-testid="button-close-preview"
            >
              <X className="h-5 w-5" />
            </Button>
            <div className="relative">
              <img
                src={previewPin.photoUrl}
                alt="Flagged pin location"
                className="max-w-full max-h-[75vh] rounded-lg"
                onLoad={() => setPreviewImgLoaded(true)}
              />
              {previewImgLoaded && (
                <div
                  className="absolute pointer-events-none"
                  style={{
                    left: `${previewPin.xPercent}%`,
                    top: `${previewPin.yPercent}%`,
                    transform: "translate(-50%, -50%)",
                  }}
                >
                  <div className="w-24 h-24 rounded-full animate-pulse opacity-100" style={{ border: "12px solid #f97316" }} />
                  <div className="absolute inset-0 w-24 h-24 rounded-full border-2 border-white opacity-100" />
                </div>
              )}
            </div>
            <div className="mt-2 text-white text-sm text-center">
              <span className="font-mono">Pin {previewPin.label}</span>
              {previewPin.wireDetails && <span className="ml-2">&mdash; {previewPin.wireDetails}</span>}
            </div>
          </div>
        </div>
      )}

      {/* ── Review-Flagged Entries ───────────────────────────────────── */}
      {reviewFlaggedItems.length > 0 && (
        <div className="min-w-0 max-w-full border !border-yellow-600/50 rounded-lg overflow-hidden bg-card" data-testid="section-review-flagged">
          <div className="bg-yellow-500/10 px-3 py-2 flex flex-wrap items-center gap-2 min-w-0 border-b !border-yellow-600/50" data-testid="header-review-flagged">
            <Flag className="h-4 w-4 text-yellow-600 shrink-0" />
            <span className="font-semibold text-sm min-w-0 break-words [overflow-wrap:anywhere]">Flagged During Review</span>
            <Badge variant="secondary" className="text-[10px] shrink-0" data-testid="badge-review-flagged-count">
              {reviewFlaggedItems.length}
            </Badge>
          </div>
          <div className="divide-y divide-yellow-600/20">
            {reviewFlaggedItems.map(({ response, entry }) => {
              const matchingPin = sessionPins.find(p => p.entryId === entry!.id);
              const reviewPhoto = entry!.photoId
                ? sessionPhotos.find(photo => photo.id === entry!.photoId && photo.objectStorageKey)
                : undefined;
              const isEditing = editingReviewEntryId === entry!.id;
              return (
              <div key={response.id} className="px-3 py-2.5 min-w-0" data-testid={`review-flagged-entry-${response.entryId}`}>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 min-w-0">
                  <div className="w-full sm:w-auto sm:flex-1 min-w-0" data-testid={`review-flagged-content-${response.entryId}`}>
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      {matchingPin?.label && (
                        onViewInPhoto && entry!.photoId ? (
                          <button
                            className="font-mono text-sm font-bold text-blue-500 hover:text-blue-400 underline underline-offset-2 cursor-pointer bg-transparent border-none p-0 max-w-full text-left break-words [overflow-wrap:anywhere]"
                            onClick={() => onViewInPhoto(entry!.photoId!, matchingPin.id)}
                            data-testid={`link-pin-review-flagged-${response.entryId}`}
                          >
                            P{matchingPin.label}
                          </button>
                        ) : (
                          <span className="font-mono text-sm font-bold text-blue-500 max-w-full break-words [overflow-wrap:anywhere]">P{matchingPin.label}</span>
                        )
                      )}
                      <span className="font-mono text-sm font-semibold min-w-0 max-w-full break-words [overflow-wrap:anywhere]" data-testid={`text-review-flagged-location-${response.entryId}`}>
                        {[entry!.aisle && `Aisle ${entry!.aisle}`, entry!.section && `Section ${entry!.section}`].filter(Boolean).join(" · ") || "No location"}
                      </span>
                      {entry!.reelTag && (
                        <Badge
                          variant="outline"
                          className="text-[10px] font-mono whitespace-normal break-words [overflow-wrap:anywhere] max-w-full text-left"
                          data-testid={`badge-review-flagged-reel-tag-${response.entryId}`}
                        >
                          {entry!.reelTag}
                        </Badge>
                      )}
                      {entry!.manufacturer && (
                        <Badge
                          variant="outline"
                          className="text-[10px] whitespace-normal break-words [overflow-wrap:anywhere] max-w-full text-left"
                          data-testid={`badge-review-flagged-manufacturer-${response.entryId}`}
                        >
                          {entry!.manufacturer}
                        </Badge>
                      )}
                    </div>
                    {response.flagReason && (
                      <p
                        className="text-xs text-yellow-700 dark:text-yellow-400 mt-0.5 break-words [overflow-wrap:anywhere]"
                        data-testid={`text-review-flagged-reason-${response.entryId}`}
                      >
                        <AlertTriangle className="h-3 w-3 inline mr-1 shrink-0 align-text-bottom" />
                        {response.flagReason}
                      </p>
                    )}
                    <p
                      className="text-[10px] text-muted-foreground mt-0.5 break-words [overflow-wrap:anywhere]"
                      data-testid={`text-review-flagged-attribution-${response.entryId}`}
                    >
                      Flagged by {response.username || "unknown"} during review
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:shrink-0" data-testid={`review-flagged-actions-${response.entryId}`}>
                    {reviewPhoto && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="!border-black dark:!border-white"
                        onClick={() => {
                          setLinkedPreview(null);
                          setReviewPhotoPreview({
                            sessionId,
                            photoId: reviewPhoto.id,
                            pinLabel: matchingPin?.label ?? null,
                          });
                        }}
                        aria-label={`Preview photo for entry ${entry!.id}`}
                        title="Preview photo"
                        data-testid={`button-preview-review-flagged-${response.entryId}`}
                      >
                        <ImageIcon className="h-4 w-4" />
                      </Button>
                    )}
                    {onViewInPhoto && entry!.photoId && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="!border-black dark:!border-white"
                        onClick={() => onViewInPhoto(entry!.photoId!, matchingPin?.id)}
                        data-testid={`button-view-review-flagged-${response.entryId}`}
                      >
                        <Eye className="h-4 w-4 sm:mr-1" />
                        <span className="hidden sm:inline">View in Reel IDs</span>
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="!border-black dark:!border-white"
                      onClick={() => isEditing ? setEditingReviewEntryId(null) : openReviewEditor(entry!, response)}
                      data-testid={`button-edit-review-flagged-${response.entryId}`}
                    >
                      <Pencil className="h-4 w-4 sm:mr-1" />
                      <span className="hidden sm:inline">{isEditing ? "Close w/o Saving" : "Edit Reel Data"}</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="!border-black dark:!border-white"
                      onClick={() => unflagReviewMutation.mutate({ entryId: entry!.id, flagReason: response.flagReason })}
                      disabled={unflagReviewMutation.isPending}
                      data-testid={`button-unflag-review-${response.entryId}`}
                    >
                      {unflagReviewMutation.isPending ? <Loader2 className="h-4 w-4 sm:mr-1 animate-spin" /> : <Check className="h-4 w-4 sm:mr-1" />}
                      <span className="hidden sm:inline">Un-Flag</span>
                    </Button>
                  </div>
                </div>
                {isEditing && (
                  <div className="border-t border-yellow-600/30 pt-3 mt-2 min-w-0" data-testid={`form-review-edit-${entry!.id}`}>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 mb-3 min-w-0">
                      <div className="relative min-w-0">
                        <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Catalog / Wire Details</label>
                        <Input
                          value={reviewEditState.wireDetails}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setReviewEditState(s => ({ ...s, wireDetails: val }));
                            if (val.length >= 2) {
                              const matches = lookupCatalog(val, userParsedCatalog);
                              setReviewCatalogSuggestions(matches);
                              setShowReviewCatalogSuggestions(matches.length > 0);
                              setActiveReviewSuggestionIndex(-1);
                            } else {
                              setReviewCatalogSuggestions([]);
                              setShowReviewCatalogSuggestions(false);
                              setActiveReviewSuggestionIndex(-1);
                            }
                          }}
                          onFocus={() => {
                            if (reviewEditState.wireDetails.length >= 2) {
                              const matches = lookupCatalog(reviewEditState.wireDetails, userParsedCatalog);
                              setReviewCatalogSuggestions(matches);
                              setShowReviewCatalogSuggestions(matches.length > 0);
                            }
                          }}
                          onBlur={() => setTimeout(() => { setShowReviewCatalogSuggestions(false); setActiveReviewSuggestionIndex(-1); }, 200)}
                          onKeyDown={(e) => {
                            if (!showReviewCatalogSuggestions || reviewCatalogSuggestions.length === 0) return;
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setActiveReviewSuggestionIndex(i => Math.min(i + 1, reviewCatalogSuggestions.length - 1));
                            } else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setActiveReviewSuggestionIndex(i => Math.max(i - 1, 0));
                            } else if (e.key === "Enter") {
                              if (activeReviewSuggestionIndex >= 0 && activeReviewSuggestionIndex < reviewCatalogSuggestions.length) {
                                e.preventDefault();
                                applyReviewCatalogMatch(reviewCatalogSuggestions[activeReviewSuggestionIndex]);
                              }
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setShowReviewCatalogSuggestions(false);
                              setActiveReviewSuggestionIndex(-1);
                            }
                          }}
                          className="uppercase w-full min-w-0"
                          autoComplete="off"
                          data-testid={`input-review-wire-details-${entry!.id}`}
                        />
                        {showReviewCatalogSuggestions && reviewCatalogSuggestions.length > 0 && (
                          <div className="absolute left-0 right-0 z-50 w-full max-w-full mt-1 bg-popover border border-border rounded-md shadow-lg max-h-48 overflow-y-auto overflow-x-hidden" data-testid="review-catalog-suggestions">
                            {reviewCatalogSuggestions.map((s, idx) => (
                              <button
                                key={s.catalog}
                                type="button"
                                className={`w-full text-left px-3 py-2 text-sm whitespace-normal break-words [overflow-wrap:anywhere] border-b border-border/30 last:border-0 ${idx === activeReviewSuggestionIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent hover:text-accent-foreground"}`}
                                onMouseDown={(e) => { e.preventDefault(); applyReviewCatalogMatch(s); }}
                                onMouseEnter={() => setActiveReviewSuggestionIndex(idx)}
                                data-testid={`review-suggestion-${s.catalog}`}
                              >
                                <span className="font-mono font-semibold break-words [overflow-wrap:anywhere]">{s.catalog}</span>
                                <span className="text-muted-foreground ml-2 text-xs break-words [overflow-wrap:anywhere]">{s.description}</span>
                                {s.footage && <span className="text-orange-500 ml-1 text-xs whitespace-normal">({toDisplayUnit(s.footage, currentUnit)}{uLabel})</span>}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Vendor Code</label>
                        <Input
                          value={reviewEditState.vendorCode}
                          onChange={(e) => setReviewEditState(s => ({ ...s, vendorCode: e.target.value.toUpperCase().slice(0, 3) }))}
                          className="uppercase w-full min-w-0"
                          maxLength={3}
                          list="vendor-code-suggestions"
                          data-testid={`input-review-vendor-code-${entry!.id}`}
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Footage ({uLabel})</label>
                        <Input
                          type="number"
                          value={reviewEditState.footage}
                          onChange={(e) => setReviewEditState(s => ({ ...s, footage: e.target.value }))}
                          className="w-full min-w-0"
                          data-testid={`input-review-footage-${entry!.id}`}
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Number of Reels:</label>
                        <Input
                          type="number"
                          value={reviewEditState.reelCount}
                          onChange={(e) => setReviewEditState(s => ({ ...s, reelCount: e.target.value }))}
                          min={1}
                          inputMode="numeric"
                          className="w-full min-w-0"
                          data-testid={`input-review-reel-count-${entry!.id}`}
                        />
                      </div>
                    </div>
                    <div className="mb-3 min-w-0">
                      <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Notes</label>
                      <Textarea
                        value={reviewEditState.notes}
                        onChange={(e) => setReviewEditState(s => ({ ...s, notes: e.target.value }))}
                        rows={2}
                        className="w-full min-w-0"
                        data-testid={`input-review-notes-${entry!.id}`}
                      />
                    </div>
                    <div className="mb-3 min-w-0">
                      <label className="text-[11px] font-medium text-muted-foreground mb-1 block break-words">Flag Reason:</label>
                      <Input
                        value={reviewEditState.flagReason}
                        onChange={(e) => setReviewEditState(s => ({ ...s, flagReason: e.target.value }))}
                        className="w-full min-w-0"
                        data-testid={`input-review-flag-reason-${entry!.id}`}
                        disabled
                      />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2" data-testid={`review-edit-footer-${entry!.id}`}>
                      <Button
                        variant="outline"
                        size="sm"
                        className="!border-black dark:!border-white max-w-full"
                        onClick={() => saveReviewEntryMutation.mutate({
                          entryId: entry!.id,
                          data: reviewEditState,
                        })}
                        disabled={saveReviewEntryMutation.isPending}
                        data-testid={`button-save-review-edit-${entry!.id}`}
                      >
                        {saveReviewEntryMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                        Save Details
                      </Button>
                      {reviewEditState.wireDetails.trim() && reviewEditState.vendorCode.trim() && reviewEditState.footage.trim() && reviewEditState.reelCount.trim() && (
                        <Button
                          size="sm"
                          className="max-w-full"
                          onClick={() => saveReviewEntryMutation.mutate({
                            entryId: entry!.id,
                            data: reviewEditState,
                            resolve: true,
                          })}
                          disabled={saveReviewEntryMutation.isPending}
                          data-testid={`button-save-resolve-review-${entry!.id}`}
                        >
                          {saveReviewEntryMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
                          Save &amp; Resolve
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );})}
          </div>
        </div>
      )}

      {activePreviewPhotoUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => {
            setLinkedPreview(null);
            setReviewPhotoPreview(null);
          }}
          data-testid={reviewPhotoPreview ? "modal-review-photo-preview" : "modal-detail-photo-preview"}
          role="dialog"
          aria-modal="true"
          aria-label={reviewPhotoPreview ? "Review-flagged photo preview" : "Linked detail photo preview"}
        >
          <div
            ref={previewContainerRef}
            className="relative max-w-3xl w-full h-[90dvh] overflow-hidden rounded-lg shadow-2xl border border-blue-400 bg-black flex items-center justify-center"
            data-testid={reviewPhotoPreview ? "review-photo-preview-stage" : "detail-photo-preview-stage"}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => {
              if (previewZoom <= 1) return;
              e.preventDefault();
              isDragging.current = true;
              dragStart.current = { mouseX: e.clientX, mouseY: e.clientY, panX: previewPan.x, panY: previewPan.y };
            }}
            onMouseMove={(e) => {
              if (!isDragging.current) return;
              const dx = e.clientX - dragStart.current.mouseX;
              const dy = e.clientY - dragStart.current.mouseY;
              const imgRect = previewImgRef.current?.getBoundingClientRect();
              const containerRect = previewContainerRef.current?.getBoundingClientRect();
              const maxX = imgRect && containerRect ? Math.max(0, (imgRect.width - containerRect.width) / 2) : 0;
              const maxY = imgRect && containerRect ? Math.max(0, (imgRect.height - containerRect.height) / 2) : 0;
              setPreviewPan({
                x: Math.max(-maxX, Math.min(maxX, dragStart.current.panX + dx)),
                y: Math.max(-maxY, Math.min(maxY, dragStart.current.panY + dy)),
              });
            }}
            onMouseUp={() => { isDragging.current = false; }}
            onMouseLeave={() => { isDragging.current = false; }}
            onTouchStart={(e) => {
              e.stopPropagation();
              if (previewZoom <= 1 || e.touches.length !== 1) return;
              isDragging.current = true;
              dragStart.current = { mouseX: e.touches[0].clientX, mouseY: e.touches[0].clientY, panX: previewPan.x, panY: previewPan.y };
            }}
            onTouchMove={(e) => {
              e.stopPropagation();
              if (!isDragging.current || e.touches.length !== 1) return;
              e.preventDefault();
              const dx = e.touches[0].clientX - dragStart.current.mouseX;
              const dy = e.touches[0].clientY - dragStart.current.mouseY;
              const imgRect = previewImgRef.current?.getBoundingClientRect();
              const containerRect = previewContainerRef.current?.getBoundingClientRect();
              const maxX = imgRect && containerRect ? Math.max(0, (imgRect.width - containerRect.width) / 2) : 0;
              const maxY = imgRect && containerRect ? Math.max(0, (imgRect.height - containerRect.height) / 2) : 0;
              setPreviewPan({
                x: Math.max(-maxX, Math.min(maxX, dragStart.current.panX + dx)),
                y: Math.max(-maxY, Math.min(maxY, dragStart.current.panY + dy)),
              });
            }}
            onTouchEnd={(e) => { e.stopPropagation(); isDragging.current = false; }}
            onTouchCancel={(e) => { e.stopPropagation(); isDragging.current = false; }}
            style={{ cursor: previewZoom > 1 ? "grab" : "default", touchAction: previewZoom > 1 ? "none" : "auto" }}
          >
            <img
              ref={previewImgRef}
              src={activePreviewPhotoUrl}
              alt={activePreviewPhoto?.originalFilename || "Photo preview"}
              className="max-w-full max-h-full w-auto h-auto object-contain select-none"
              draggable={false}
              style={{
                transform: `scale(${previewZoom}) translate(${previewPan.x / previewZoom}px, ${previewPan.y / previewZoom}px)`,
                transformOrigin: "center center",
                transition: isDragging.current ? "none" : "transform 0.15s ease",
              }}
              data-testid={reviewPhotoPreview ? "img-review-flag-preview" : "img-detail-preview"}
              data-photo-id={activePreviewPhoto?.id}
              data-zoom={previewZoom}
              data-pan-x={previewPan.x}
              data-pan-y={previewPan.y}
            />
            {reviewPhotoPreview?.pinLabel && (
              <div className="absolute left-2 top-2 z-10 rounded bg-black/70 px-2 py-1 text-sm text-white">
                Pin {reviewPhotoPreview.pinLabel}
              </div>
            )}

            <div
              className="absolute inset-0 pointer-events-none"
              onMouseDown={e => e.stopPropagation()}
              onTouchStart={e => e.stopPropagation()}
              onTouchMove={e => e.stopPropagation()}
            >
            <Button
              size="sm"
              variant="secondary"
              className="!absolute top-2 right-2 z-10 w-11 h-11 p-0 pointer-events-auto"
              aria-label={reviewPhotoPreview ? "Close photo preview" : "Close detail photo"}
              onClick={() => {
                setLinkedPreview(null);
                setReviewPhotoPreview(null);
              }}
              data-testid={reviewPhotoPreview ? "button-close-review-photo-preview" : "button-close-detail-preview"}
            >
              <X className="h-4 w-4" />
            </Button>

            {linkedPreview && (
              <>
            <Button
              variant="secondary"
              className="!absolute bottom-2 left-2 w-11 h-11 p-0 pointer-events-auto disabled:!pointer-events-auto"
              aria-label="Previous linked photo"
              data-testid="button-previous-detail-preview"
              disabled={previewIndex <= 0}
              onClick={() => navigateLinkedPreview(-1)}
            ><ChevronLeft className="h-5 w-5" /></Button>
            <Button
              variant="secondary"
              className="!absolute bottom-2 right-2 w-11 h-11 p-0 pointer-events-auto disabled:!pointer-events-auto"
              aria-label="Next linked photo"
              data-testid="button-next-detail-preview"
              disabled={previewIndex >= previewPhotos.length - 1}
              onClick={() => navigateLinkedPreview(1)}
            ><ChevronRight className="h-5 w-5" /></Button>
              </>
            )}
            <div className="absolute right-2 top-16 flex flex-col gap-[52px] z-10 [@media(max-height:360px)]:right-1/2 [@media(max-height:360px)]:translate-x-1/2 [@media(max-height:360px)]:top-1/2 [@media(max-height:360px)]:-translate-y-1/2">
              <Button
                size="sm"
                variant="secondary"
                className="w-11 h-11 p-0 pointer-events-auto disabled:!pointer-events-auto"
                aria-label="Zoom in"
                onClick={() => {
                  const next = Math.min(5, parseFloat((previewZoom + 0.5).toFixed(1)));
                  setPreviewZoom(next);
                  const img = previewImgRef.current;
                  const container = previewContainerRef.current;
                  if (img && container) {
                    const maxX = Math.max(0, (img.offsetWidth * next - container.offsetWidth) / 2);
                    const maxY = Math.max(0, (img.offsetHeight * next - container.offsetHeight) / 2);
                    setPreviewPan(p => ({
                      x: Math.max(-maxX, Math.min(maxX, p.x)),
                      y: Math.max(-maxY, Math.min(maxY, p.y)),
                    }));
                  }
                }}
                disabled={previewZoom >= 5}
                data-testid="button-zoom-in"
              >
                <ZoomIn className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="w-11 h-11 p-0 pointer-events-auto disabled:!pointer-events-auto"
                aria-label="Zoom out"
                onClick={() => {
                  const next = Math.max(1, parseFloat((previewZoom - 0.5).toFixed(1)));
                  setPreviewZoom(next);
                  if (next <= 1) {
                    setPreviewPan({ x: 0, y: 0 });
                  } else {
                    const img = previewImgRef.current;
                    const container = previewContainerRef.current;
                    if (img && container) {
                      const maxX = Math.max(0, (img.offsetWidth * next - container.offsetWidth) / 2);
                      const maxY = Math.max(0, (img.offsetHeight * next - container.offsetHeight) / 2);
                      setPreviewPan(p => ({
                        x: Math.max(-maxX, Math.min(maxX, p.x)),
                        y: Math.max(-maxY, Math.min(maxY, p.y)),
                      }));
                    }
                  }
                }}
                disabled={previewZoom <= 1}
                data-testid="button-zoom-out"
              >
                <ZoomOut className="h-4 w-4" />
              </Button>
              {previewZoom > 1 && (
                <span className="absolute top-full right-0 mt-2 text-[10px] text-white/70 text-center font-mono leading-none">
                  {previewZoom.toFixed(1)}×
                </span>
              )}
            </div>
            </div>
          </div>
        </div>
      )}
      <datalist id="vendor-code-suggestions">
        {vendorCodes.map(code => (
          <option key={code} value={code} />
        ))}
      </datalist>
    </div>
    </PullToRefresh>
  );
}

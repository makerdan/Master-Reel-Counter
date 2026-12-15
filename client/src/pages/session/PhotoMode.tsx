import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Camera, Plus, Trash2, RotateCw, ZoomIn, ZoomOut, ChevronLeft, ChevronRight,
  Loader2, RotateCcw, AlertTriangle, Move, StickyNote, Focus, Eye, EyeOff,
  AlertCircle, Flag, ImagePlus, Pencil, ListPlus, ChevronDown, ChevronUp,
  ScanLine, Sparkles, X as PanelCloseX, Pipette, Link2, CheckCircle2,
} from "lucide-react";
import type { ReviewFlagNavigationContext } from "./reviewPhotoContext";
import { Button } from "@/components/ui/button";
import { PullToRefresh } from "@/components/PullToRefresh";
import { Skeleton } from "@/components/ui/skeleton";
import { ToastAction } from "@/components/ui/toast";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Sheet, SheetContent,
} from "@/components/ui/sheet";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { buildDetachedDetailPhotoSummaries } from "./detachedDetailPhotos";
import { committedPinFootagePatch } from "@shared/committed-pin-footage";
import { createEntryOperationId, createEntryWithOfflineFallback } from "@/lib/offlineEntryCreate";
import {
  getQueuedPhotos,
  initializeOfflineQueueIdentity,
  onQueueChange,
  saveToQueue,
  type QueuedPhoto,
  reserveAutoSections,
} from "@/lib/offlineQueue";
import { getNextAutoSection, isAutoNumberedAisle, type AutoSectionRecord } from "@/lib/autoSection";
import { useUpload } from "@/hooks/use-upload";
import type { UploadResponse } from "@/hooks/use-upload";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { lookupCatalog, countCatalogMatchesForReview, type ParsedCatalogEntry } from "@/lib/wireReference";
import {
  AISLE_SECTION_AUTO_PIN_GUARDRAILS,
  filterDetectionsByAisleSectionGuardrails,
  isAisleSectionPhoto,
} from "@shared/autoPinGuardrails";
import {
  createGreenStickerGeometry,
  type GreenStickerGeometry,
  type StickerRect,
} from "@shared/greenStickerGeometry";
import { toDisplayUnit, toBaseFeet, unitLabel } from "@/lib/unit-conversion";
import type { UnitType } from "@/lib/unit-conversion";
import { useEffectiveWireCatalog } from "@/hooks/use-effective-wire-catalog";
import { SharedWireCatalogStatus } from "@/components/SharedWireCatalogStatus";
import type { Photo, Pin, Entry } from "@shared/schema";
import { buildPinBlueShadeResolver } from "@shared/pinLinking";
import ReelCropPreview from "./ReelCropPreview";
import ParentPinPickerDialog, { type ParentPinPickerTarget } from "./ParentPinPickerDialog";
import type { LocalPin } from "./types";
import GreenStickerOverlay from "./GreenStickerOverlay";
import GreenStickerDrawLayer from "./GreenStickerDrawLayer";
import {
  DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD,
  fetchStickerPhotoSnapshot,
  runGreenStickerScan,
  runHybridAutoPinScan,
  type HybridAutoPinProgress,
  type StickerScanProgress,
  type StickerPhotoSnapshot,
  type StickerPhotoTarget,
  type StickerScanRun,
} from "./greenStickerScan";
import { deriveVendorCode, formatPinLabel, generateDetailPinLabel } from "./utils";
import { useVendorCodes } from "@/hooks/use-vendor-codes";
import { useTimezone } from "@/hooks/use-timezone";
import { formatFullTimestamp } from "@/lib/timezone";
import { createDirectPhotoRegistrationKey, directPhotoFileKey } from "@/lib/directPhotoRegistration";
import SingleEntryMode from "./SingleEntryMode";
import LabelScannerTab from "./LabelScannerTab";
import { scanPanelOpenKey, scannerBatchKey } from "@/lib/storageKeys";
import { PhotoPinCache } from "@/lib/photoPinCache";

const BLUE_SHADES_CSS = [
  "rgba(59,130,246,1)",
  "rgba(56,189,248,1)",
  "rgba(99,102,241,1)",
  "rgba(29,78,216,1)",
  "rgba(6,182,212,1)",
  "rgba(139,92,246,1)",
];


type OnlineUser = { userId: string; username: string };

export default function PhotoMode({ sessionId, photos, navigateToPhotoId, navigateToPinId, onNavigated, canEdit = true, initialPhotoIndex = 0, onPushUndo, onClearUndoHistory, undoRedoSignal, onDraftPinsHint, pinRefreshSignal, onCurrentPhotoChange, isAdmin = false, onPinDataChanged, onlineUsers = [], initialScanPanelOpen = false, onJumpToStripPhoto, flushRef, onScanApplied, onPanStateChange, onTriggerUndo, refreshDisabled = false, reviewFlagContext = null, onDismissReviewFlagContext, onResolveReviewFlagAndReturn }: { sessionId: number; photos: Photo[]; navigateToPhotoId?: number | null; navigateAisle?: string; navigateSection?: string; navigateToPinId?: number | null; onNavigated?: () => void; canEdit?: boolean; initialPhotoIndex?: number; onPushUndo?: (action: any) => void; onClearUndoHistory?: () => void; undoRedoSignal?: number; onDraftPinsHint?: (aisle: string, section: string) => void; pinRefreshSignal?: number; onCurrentPhotoChange?: (photoId: number | null) => void; isAdmin?: boolean; onPinDataChanged?: () => void; onlineUsers?: OnlineUser[]; initialScanPanelOpen?: boolean; onJumpToStripPhoto?: (photoId: number) => void; flushRef?: React.MutableRefObject<(() => Promise<void>) | null>; onScanApplied?: (sectionKey: string) => void; onPanStateChange?: (active: boolean) => void; onTriggerUndo?: () => void; refreshDisabled?: boolean; reviewFlagContext?: ReviewFlagNavigationContext | null; onDismissReviewFlagContext?: () => void; onResolveReviewFlagAndReturn?: (ctx: ReviewFlagNavigationContext) => Promise<void> }) {
  const [resolvingReviewFlag, setResolvingReviewFlag] = useState(false);
  const tz = useTimezone();
  const { identityId, identityAliases, isGuest } = useAuth();
  const { toast } = useToast();
  const onTriggerUndoRef = useRef(onTriggerUndo);
  useEffect(() => { onTriggerUndoRef.current = onTriggerUndo; }, [onTriggerUndo]);
  const { uploadFile, isUploading, retryAt, cancelUpload } = useUpload();
  const uploadBatchCancelledRef = useRef(false);
  useEffect(() => () => { uploadBatchCancelledRef.current = true; }, []);
  const { allCodes: vendorCodes, addCustomCode } = useVendorCodes();
  const { supplementalCatalog: userParsedCatalog, sharedError, retryShared } = useEffectiveWireCatalog();
  const { data: photoSettings } = useQuery<{ defaultUnit: string; autoLinkChildPins: boolean }>({
    queryKey: ["/api/settings"],
    select: (data: any) => ({
      defaultUnit: data?.defaultUnit ?? "feet",
      autoLinkChildPins: Boolean(data?.autoLinkChildPins),
    }),
  });
  const currentUnit: UnitType = (photoSettings?.defaultUnit as UnitType) || "feet";
  const autoLinkChildPinsEnabled = Boolean(photoSettings?.autoLinkChildPins);
  const uLabel = unitLabel(currentUnit);
  const [customCodeInput, setCustomCodeInput] = useState("");
  const [customCodePinId, setCustomCodePinId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const pendingRegistrationKeysRef = useRef(new Map<string, string>());
  const pendingUploadResultsRef = useRef(new Map<string, UploadResponse>());
  const [aisle, setAisle] = useState("");
  const [jumpAisle, setJumpAisle] = useState("");
  const [jumpSection, setJumpSection] = useState("");
  const [uploadedPhotos, setUploadedPhotos] = useState<Array<{ url: string; objectPath: string; section: string; aisle?: string; dbId?: number; filename?: string; timestamp?: string; notes?: string; isDetailShot?: boolean; isAlternateViewpoint?: boolean; parentPhotoId?: number; linkedPinLabel?: string; pinScale?: number; rotation?: number }>>([]);
  const pendingPhotoLocationEditsRef = useRef(new Map<number, { aisle?: string; section?: string }>());
  const deletedPhotoIdsRef = useRef(new Set<number>());
  const photoLocationSaveQueuesRef = useRef(new Map<string, Promise<void>>());
  const [queuedPhotos, setQueuedPhotos] = useState<QueuedPhoto[]>([]);
  const [currentPhotoIdx, setCurrentPhotoIdx] = useState(0);
  const initialRestoredRef = useRef(false);
  const saveEnabledRef = useRef(false);
  const [viewingNearbyIdx, setViewingNearbyIdx] = useState<number | null>(null);
  const [nearbyPinLoad, setNearbyPinLoad] = useState<{ photoId: number; status: "loading" | "success" | "error" } | null>(null);
  const [nearbyPinLoadKey, setNearbyPinLoadKey] = useState(0);
  const pinFetchCache = useRef(new PhotoPinCache());
  const pinFetchVersionRef = useRef<Map<number, number>>(new Map());
  const pinFetchSequenceRef = useRef(0);
  const activePinPhotoIdRef = useRef<number | undefined>(undefined);
  const nextPinFetchVersion = useCallback((photoId: number) => {
    const next = ++pinFetchSequenceRef.current;
    pinFetchVersionRef.current.set(photoId, next);
    return next;
  }, []);
  const invalidatePinFetch = useCallback((photoId: number) => {
    pinFetchVersionRef.current.delete(photoId);
    pinFetchCache.current.delete(photoId);
  }, []);
  const invalidateAllPinFetches = useCallback(() => {
    pinFetchVersionRef.current.clear();
    pinFetchCache.current.clear();
  }, []);

  const { data: incompletePinsData } = useQuery<{ photoId: number; incompleteCount: number }[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"],
    enabled: sessionId > 0,
    refetchInterval: 10000,
  });

  const { data: sessionEntries } = useQuery<Entry[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "entries"],
    enabled: sessionId > 0,
  });

  useEffect(() => {
    let cancelled = false;
    if (!identityId) {
      setQueuedPhotos([]);
      return;
    }
    const refreshQueuedPhotos = async () => {
      await initializeOfflineQueueIdentity(identityId, identityAliases);
      const items = await getQueuedPhotos(sessionId, identityId);
      if (!cancelled) setQueuedPhotos(items);
    };
    const refreshSafely = () => {
      void refreshQueuedPhotos().catch(error => {
        console.error("Failed to read queued photos for section numbering:", error);
      });
    };
    refreshSafely();
    const unsubscribe = onQueueChange(refreshSafely);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [identityId, identityAliases, sessionId]);

  const incompletePinsMap = new Map<number, number>();
  if (incompletePinsData) {
    for (const item of incompletePinsData) {
      incompletePinsMap.set(item.photoId, item.incompleteCount);
    }
  }

  const totalIncompletePins = incompletePinsData ? incompletePinsData.reduce((sum, item) => sum + item.incompleteCount, 0) : 0;

  useEffect(() => {
    if (viewingNearbyIdx !== null && viewingNearbyIdx >= uploadedPhotos.length) {
      setViewingNearbyIdx(null);
    }
  }, [uploadedPhotos.length, viewingNearbyIdx]);

  useEffect(() => {
    if (viewingNearbyIdx === null || viewingNearbyIdx === currentPhotoIdx) {
      setNearbyCommittedPins([]);
      setNearbyPinLoad(null);
      return;
    }
    const nearbyPhoto = uploadedPhotos[viewingNearbyIdx];
    if (!nearbyPhoto?.dbId) {
      setNearbyCommittedPins([]);
      setNearbyPinLoad(null);
      return;
    }
    let cancelled = false;
    setNearbyCommittedPins([]);
    setNearbyPinLoad({ photoId: nearbyPhoto.dbId, status: "loading" });
    (async () => {
      try {
        const res = await apiRequest("GET", `/api/photos/${nearbyPhoto.dbId}/pins`);
        const dbPins: Pin[] = await res.json();
        if (cancelled) return;
        const committed = dbPins.filter(p => !!p.entryId);
        setNearbyCommittedPins(committed.map(p => ({
          id: `nearby-committed-${p.id}`,
          x: p.xPercent,
          y: p.yPercent,
          label: p.label || "001",
          reelCount: p.reelCount || 1,
        })));
        setNearbyPinLoad({ photoId: nearbyPhoto.dbId!, status: "success" });
      } catch {
        if (!cancelled) {
          setNearbyCommittedPins([]);
          setNearbyPinLoad({ photoId: nearbyPhoto.dbId!, status: "error" });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [viewingNearbyIdx, currentPhotoIdx, uploadedPhotos, nearbyPinLoadKey, pinRefreshSignal]);
  const [localPins, _setLocalPins] = useState<LocalPin[]>([]);
  const localPinsRef = useRef<LocalPin[]>([]);
  // Tracks draftClientIds that the user has explicitly removed since the last
  // successful save. Sent as `deletedClientIds` in PUT draft-pins requests so the
  // server can delete those specific rows without touching any collaborator pins.
  const deletedDraftClientIdsRef = useRef<Set<string>>(new Set());
  const setLocalPins = useCallback((updater: LocalPin[] | ((prev: LocalPin[]) => LocalPin[])) => {
    const photoId = activePinPhotoIdRef.current;
    if (photoId !== undefined) invalidatePinFetch(photoId);
    _setLocalPins((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      // Track pins explicitly removed from the local list so we can send
      // deletedClientIds to the server on the next save.
      if (next.length < prev.length) {
        const nextIds = new Set(next.map(p => p.draftClientId || p.id));
        for (const removed of prev) {
          const clientId = removed.draftClientId || removed.id;
          if (!nextIds.has(clientId)) {
            deletedDraftClientIdsRef.current.add(clientId);
          }
        }
      }
      localPinsRef.current = next;
      return next;
    });
  }, [invalidatePinFetch]);
  /** Reset pins from a DB load — clears the pending-delete set so we don't
   *  accidentally delete pins that were just fetched from the server. */
  const resetLocalPins = useCallback((newPins: LocalPin[]) => {
    deletedDraftClientIdsRef.current.clear();
    _setLocalPins(newPins);
    localPinsRef.current = newPins;
  }, []);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [highlightedCommittedPinDbId, setHighlightedCommittedPinDbId] = useState<number | null>(null);
  const [pinsVisible, setPinsVisible] = useState(true);
  const [photoLoadedKey, setPhotoLoadedKey] = useState("");
  const [photoErrorKey, setPhotoErrorKey] = useState("");
  const [previewHeight, setPreviewHeight] = useState(0);
  const [focusedFootagePinId, setFocusedFootagePinId] = useState<string | null>(null);
  const [committedPins, setCommittedPins] = useState<Array<{ id: string; dbId?: number; x: number; y: number; label: string; reelCount: number; entryId?: number; parentPinId?: number | null; flagged?: boolean; updatedAt?: string }>>([]);
  const [linkingChildPin, setLinkingChildPin] = useState<ParentPinPickerTarget | null>(null);
  const [pinLoadKey, setPinLoadKey] = useState(0);
  const [nearbyCommittedPins, setNearbyCommittedPins] = useState<Array<{ id: string; x: number; y: number; label: string; reelCount: number }>>([]);
  const [pinsLoadedPhotoId, setPinsLoadedPhotoId] = useState<number | null>(null);
  const [pinLoadErrorPhotoId, setPinLoadErrorPhotoId] = useState<number | null>(null);
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipAutoSave = useRef(false);
  const globalMaxPinRef = useRef<number>(0);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const prevPhotoDbIdRef = useRef<number | undefined>(undefined);
  const [relabelPinId, setRelabelPinId] = useState<string | null>(null);
  const [relabelValue, setRelabelValue] = useState("");
  const [relabelIsCommitted, setRelabelIsCommitted] = useState(false);
  const [editingCommittedPinId, setEditingCommittedPinId] = useState<string | null>(null);
  const [committedEditState, setCommittedEditState] = useState<{ label: string; wireDetails: string; vendorCode: string; footage: string; reelCount: string }>({ label: "", wireDetails: "", vendorCode: "", footage: "", reelCount: "1" });
  const committedOriginalPerReelFeet = useRef<number | null>(null);
  const committedOriginalReelCount = useRef<number>(1);
  const committedEditedFeet = useRef<number | null | undefined>(undefined);
  const [committedCatalogSuggestions, setCommittedCatalogSuggestions] = useState<ParsedCatalogEntry[]>([]);
  const [showCommittedCatalogSuggestions, setShowCommittedCatalogSuggestions] = useState(false);
  const dragRef = useRef<{
    isDragging: boolean;
    pinId: string | null;
    startX: number;
    startY: number;
    moved: boolean;
  }>({ isDragging: false, pinId: null, startX: 0, startY: 0, moved: false });
  const justDraggedRef = useRef(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number; errors: string[] } | null>(null);
  const [conflictDialog, setConflictDialog] = useState<{ conflicts: Array<{ label: string; entryId?: number; dbPinId?: number }>; pinsToCommit: LocalPin[] } | null>(null);
  const [detailWarnLabels, setDetailWarnLabels] = useState<string[]>([]);
  const dismissedDetailWarn = useRef<Set<string>>(new Set());
  const detectedPinIdsRef = useRef<Set<string>>(new Set());
  const [showQuickEntry, setShowQuickEntry] = useState(false);
  const [quickEntrySections, setQuickEntrySections] = useState<AutoSectionRecord[]>([]);
  const [photoInputValue, setPhotoInputValue] = useState<string | null>(null);
  const [flagPopoverPinId, setFlagPopoverPinId] = useState<string | null>(null);
  const [flagReasonDraft, setFlagReasonDraft] = useState("");
  const [activeSuggestionPin, setActiveSuggestionPin] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<ParsedCatalogEntry[]>([]);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const [suggestionPos, setSuggestionPos] = useState<{ top: number; bottom: number; left: number; width: number } | null>(null);
  const suggestionsRef = useRef<HTMLDivElement | null>(null);
  const suggestionBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const committedSuggestionBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 768,
  );
  const hasFullReelAccess = !isNarrowViewport;

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 767px)");
    const syncViewport = () => setIsNarrowViewport(window.innerWidth < 768);
    mediaQuery.addEventListener("change", syncViewport);
    window.addEventListener("resize", syncViewport);
    window.addEventListener("orientationchange", syncViewport);
    syncViewport();
    return () => {
      mediaQuery.removeEventListener("change", syncViewport);
      window.removeEventListener("resize", syncViewport);
      window.removeEventListener("orientationchange", syncViewport);
    };
  }, []);

  useEffect(() => {
    if (!isNarrowViewport) return;
    setScanPanelOpen(false);
    try { localStorage.setItem(scanPanelOpenKey(sessionId), "false"); } catch {}
    setViewingNearbyIdx(null);
    setStickerEditMode(false);
    setManualStickerDraw(false);
    setColorPickMode(false);
    setRelabelPinId(null);
    setRelabelValue("");
    setRelabelIsCommitted(false);
    setEditingCommittedPinId(null);
    setStickerConfirmOpen(false);
    setStickerConfirmPhotos(null);
    setConflictDialog(null);
    setSelectedPinId(null);
    setPreviewHeight(0);
    if (stickerScanRunRef.current) {
      stickerScanRunRef.current.cancelled = true;
      stickerScanRunRef.current = null;
      setStickerScanActive(false);
      setStickerQueueLoading(false);
    }
  }, [isNarrowViewport, sessionId]);

  const clearSuggestionBlurTimer = useCallback(() => {
    if (suggestionBlurTimerRef.current) {
      clearTimeout(suggestionBlurTimerRef.current);
      suggestionBlurTimerRef.current = null;
    }
  }, []);

  const clearCommittedSuggestionBlurTimer = useCallback(() => {
    if (committedSuggestionBlurTimerRef.current) {
      clearTimeout(committedSuggestionBlurTimerRef.current);
      committedSuggestionBlurTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearSuggestionBlurTimer();
      clearCommittedSuggestionBlurTimer();
    };
  }, [clearSuggestionBlurTimer, clearCommittedSuggestionBlurTimer]);

  useEffect(() => {
    if (!activeSuggestionPin) return;
    const close = (e: Event) => {
      if (suggestionsRef.current?.contains(e.target as Node)) return;
      setActiveSuggestionPin(null);
      setSuggestions([]);
      setSuggestionIndex(-1);
      setSuggestionPos(null);
    };
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [activeSuggestionPin]);

  useEffect(() => {
    if (!selectedPinId) return;
    rowRefs.current.get(selectedPinId)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [selectedPinId]);

  const { data: sessionPins = [] } = useQuery<Pin[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "pins"],
    enabled: sessionId > 0,
  });

  useEffect(() => {
    if (sessionPins.length === 0) return;
    const max = sessionPins.reduce((m, p) => {
      const n = parseInt(p.label || "0", 10);
      return isNaN(n) ? m : Math.max(m, n);
    }, 0);
    globalMaxPinRef.current = Math.max(globalMaxPinRef.current, max);
  }, [sessionPins]);

  const [scanPanelOpen, setScanPanelOpen] = useState(() => {
    if (isGuest) return false;
    if (initialScanPanelOpen) return true;
    try {
      return localStorage.getItem(scanPanelOpenKey(sessionId)) === "true";
    } catch { return false; }
  });
  const [scanBatchMode, setScanBatchMode] = useState(() => {
    try { return sessionStorage.getItem(scannerBatchKey(sessionId)) === "true"; } catch { return false; }
  });
  const [scanPanelCurrentPhotoId, setScanPanelCurrentPhotoId] = useState<number | null>(null);
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.innerWidth < 640);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    setIsMobile(mq.matches);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const toggleScanPanel = useCallback(() => {
    if (!hasFullReelAccess) return;
    setScanPanelOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem(scanPanelOpenKey(sessionId), String(next)); } catch {}
      return next;
    });
  }, [sessionId, hasFullReelAccess]);

  const [scale, setScale] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [panMode, setPanMode] = useState(false);
  const [isDetectingReceived, setIsDetectingReceived] = useState(false);
  const [stickerScanProgress, setStickerScanProgress] = useState<StickerScanProgress | null>(null);
  const [stickerConfirmPhotos, setStickerConfirmPhotos] = useState<StickerPhotoSnapshot | null>(null);
  const [stickerConfirmOpen, setStickerConfirmOpen] = useState(false);
  const [stickerQueueLoading, setStickerQueueLoading] = useState(false);
  const [stickerScanActive, setStickerScanActive] = useState(false);
  const [stickerEditMode, setStickerEditMode] = useState(false);
  const [manualStickerDraw, setManualStickerDraw] = useState(false);
  const [stickerSourceDimensionsByPhoto, setStickerSourceDimensionsByPhoto] = useState<Record<number, {
    photoId: number; width: number; height: number;
  }>>({});
  const stickerScanRunRef = useRef<StickerScanRun | null>(null);
  const [autoPinProgress, setAutoPinProgress] = useState<HybridAutoPinProgress | null>(null);
  const [autoPinConfirmPhotos, setAutoPinConfirmPhotos] = useState<StickerPhotoSnapshot | null>(null);
  const [autoPinConfirmOpen, setAutoPinConfirmOpen] = useState(false);
  const [autoPinQueueLoading, setAutoPinQueueLoading] = useState(false);
  const [autoPinActive, setAutoPinActive] = useState(false);
  const [autoPinConfidence, setAutoPinConfidence] = useState<number>(DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD);
  const [autoPinScanLabels, setAutoPinScanLabels] = useState<boolean>(false);
  const autoPinRunRef = useRef<StickerScanRun | null>(null);
  useEffect(() => {
    const activeRun = stickerScanRunRef.current;
    if (activeRun &&
        (activeRun.sessionId !== sessionId || activeRun.identityId !== identityId)) {
      activeRun.cancelled = true;
      activeRun.abortController?.abort();
      stickerScanRunRef.current = null;
    }
    const activeAutoPin = autoPinRunRef.current;
    if (activeAutoPin &&
        (activeAutoPin.sessionId !== sessionId || activeAutoPin.identityId !== identityId)) {
      activeAutoPin.cancelled = true;
      activeAutoPin.abortController?.abort();
      autoPinRunRef.current = null;
    }
    setStickerScanActive(false);
    setStickerQueueLoading(false);
    setStickerScanProgress(null);
    setStickerConfirmPhotos(null);
    setStickerConfirmOpen(false);
    setStickerSourceDimensionsByPhoto({});
    setAutoPinActive(false);
    setAutoPinQueueLoading(false);
    setAutoPinProgress(null);
    setAutoPinConfirmPhotos(null);
    setAutoPinConfirmOpen(false);
  }, [sessionId, identityId]);
  useEffect(() => {
    const cancelLeavingPage = () => {
      if (stickerScanRunRef.current) {
        stickerScanRunRef.current.cancelled = true;
        stickerScanRunRef.current.abortController?.abort();
        stickerScanRunRef.current = null;
      }
      if (autoPinRunRef.current) {
        autoPinRunRef.current.cancelled = true;
        autoPinRunRef.current.abortController?.abort();
        autoPinRunRef.current = null;
      }
    };
    window.addEventListener("beforeunload", cancelLeavingPage);
    window.addEventListener("pagehide", cancelLeavingPage);
    return () => {
      window.removeEventListener("beforeunload", cancelLeavingPage);
      window.removeEventListener("pagehide", cancelLeavingPage);
      cancelLeavingPage();
    };
  }, []);
  const [colorPickMode, setColorPickMode] = useState(false);
  const [, setDetectedBoxes] = useState<{ x1: number; y1: number; x2: number; y2: number }[]>([]);
  const [pinScale, setPinScale] = useState(1);
  const [zoomLevel, setZoomLevel] = useState(0.15);
  const pinScaleSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rotationSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinTableRef = useRef<HTMLTableElement>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const photoImgRef = useRef<HTMLImageElement>(null);
  const [photoNotes, setPhotoNotes] = useState("");
  const noteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationSaveTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const batchProgressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (noteSaveTimer.current) clearTimeout(noteSaveTimer.current);
      for (const timer of locationSaveTimersRef.current.values()) clearTimeout(timer);
      locationSaveTimersRef.current.clear();
      for (const [photoId, pending] of pendingPhotoLocationEditsRef.current) {
        for (const field of ["aisle", "section"] as const) {
          const value = pending[field];
          if (value === undefined) continue;
          const queueKey = `${photoId}:${field}`;
          const save = (photoLocationSaveQueuesRef.current.get(queueKey) || Promise.resolve())
            .catch(() => {})
            .then(async () => {
              await apiRequest("PATCH", `/api/photos/${photoId}`, { [field]: value });
              await queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
            });
          photoLocationSaveQueuesRef.current.set(queueKey, save);
          void save.catch(error => {
            console.error(`Failed to save photo ${field} while leaving Reel IDs:`, error);
          });
        }
      }
      if (pinScaleSaveTimer.current) clearTimeout(pinScaleSaveTimer.current);
      if (batchProgressTimer.current) clearTimeout(batchProgressTimer.current);
    };
  }, [sessionId]);

  const clampPan = useCallback((px: number, py: number, s: number) => {
    const el = containerRef.current;
    if (!el || s <= 1) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const maxPanX = (rect.width * (s - 1)) / (2 * s);
    const maxPanY = (rect.height * (s - 1)) / (2 * s);
    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, px)),
      y: Math.max(-maxPanY, Math.min(maxPanY, py)),
    };
  }, []);

  useEffect(() => {
    const clamped = clampPan(panX, panY, scale);
    if (clamped.x !== panX || clamped.y !== panY) {
      setPanX(clamped.x);
      setPanY(clamped.y);
    }
  }, [scale, panX, panY, clampPan]);

  const currentPhoto = uploadedPhotos[currentPhotoIdx];
  const updatePhotoLocation = (photoId: number, field: "aisle" | "section", value: string) => {
    if (!hasFullReelAccess) return;
    const pending = pendingPhotoLocationEditsRef.current.get(photoId) || {};
    pendingPhotoLocationEditsRef.current.set(photoId, { ...pending, [field]: value });
    setUploadedPhotos(previous => previous.map(photo =>
      photo.dbId === photoId ? { ...photo, [field]: value } : photo
    ));

    const timerKey = `${photoId}:${field}`;
    const existingTimer = locationSaveTimersRef.current.get(timerKey);
    if (existingTimer) clearTimeout(existingTimer);
    let timer: ReturnType<typeof setTimeout>;
    timer = setTimeout(() => {
      if (locationSaveTimersRef.current.get(timerKey) === timer) {
        locationSaveTimersRef.current.delete(timerKey);
      }
      const save = (photoLocationSaveQueuesRef.current.get(timerKey) || Promise.resolve())
        .catch(() => {})
        .then(async () => {
          await apiRequest("PATCH", `/api/photos/${photoId}`, { [field]: value });
          await queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
        });
      photoLocationSaveQueuesRef.current.set(timerKey, save);
      void save.catch(err => {
        console.error(`Failed to save photo ${field}:`, err);
        toast({ title: `Could not save ${field}`, variant: "destructive" });
      }).finally(() => {
        if (photoLocationSaveQueuesRef.current.get(timerKey) === save) {
          photoLocationSaveQueuesRef.current.delete(timerKey);
        }
      });
    }, 800);
    locationSaveTimersRef.current.set(timerKey, timer);
  };
  const togglePhotoAlternateViewpoint = async (photoId: number, enabled: boolean) => {
    if (!hasFullReelAccess || !effectiveCanEdit) return;
    setUploadedPhotos(previous => previous.map(photo =>
      photo.dbId === photoId ? { ...photo, isAlternateViewpoint: enabled } : photo
    ));
    try {
      await apiRequest("PATCH", `/api/photos/${photoId}`, { isAlternateViewpoint: enabled });
      await queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
    } catch (err) {
      console.error("Failed to save photo alternate viewpoint flag:", err);
      setUploadedPhotos(previous => previous.map(photo =>
        photo.dbId === photoId ? { ...photo, isAlternateViewpoint: !enabled } : photo
      ));
      toast({ title: "Could not update Alternate Viewpoint", variant: "destructive" });
    }
  };
  activePinPhotoIdRef.current = currentPhoto?.dbId;
  useEffect(() => {
    setJumpAisle(currentPhoto?.aisle || "");
    setJumpSection(currentPhoto?.section || "");
  }, [currentPhoto?.dbId]);
  const pinsLoaded = currentPhoto?.dbId != null && pinsLoadedPhotoId === currentPhoto.dbId;
  const savedStickerGeometry = pinsLoaded
    ? localPins.find((pin) => pin.stickerGeometry)?.stickerGeometry : undefined;
  const stickerSourceDimensions = currentPhoto?.dbId
    ? stickerSourceDimensionsByPhoto[currentPhoto.dbId] ??
      (savedStickerGeometry ? {
        photoId: currentPhoto.dbId,
        width: savedStickerGeometry.sourceWidth,
        height: savedStickerGeometry.sourceHeight,
      } : undefined)
    : undefined;
  const pinLoadError = currentPhoto?.dbId != null && pinLoadErrorPhotoId === currentPhoto.dbId;
  const effectiveCanEdit = canEdit;
  const otherPhotosIncompleteCount = totalIncompletePins - (currentPhoto?.dbId ? (incompletePinsMap.get(currentPhoto.dbId) || 0) : 0);
  const nextReelCount = localPins.length + otherPhotosIncompleteCount;
  const displayedPhotoIdx = viewingNearbyIdx !== null ? viewingNearbyIdx : currentPhotoIdx;
  const displayedPhoto = uploadedPhotos[displayedPhotoIdx];
  const detachedDetailPhotoSummaries = useMemo(
    () => buildDetachedDetailPhotoSummaries(photos),
    [photos],
  );
  const detachedDetailPhotoSummary = displayedPhoto?.dbId
    ? detachedDetailPhotoSummaries.get(displayedPhoto.dbId) ?? null
    : null;
  const photoSrc = displayedPhoto?.url || currentPhoto?.url || "";

  const pinBlueShadeResolver = useMemo(
    () => buildPinBlueShadeResolver(photos, sessionPins),
    [photos, sessionPins],
  );

  const displayedPhotoRecord = useMemo(
    () => (displayedPhoto?.dbId ? photos.find(p => p.id === displayedPhoto.dbId) ?? null : null),
    [photos, displayedPhoto?.dbId],
  );

  const currentParentPhotoRecord = useMemo(
    () => (currentPhoto?.parentPhotoId ? photos.find(p => p.id === currentPhoto.parentPhotoId) ?? null : null),
    [photos, currentPhoto?.parentPhotoId],
  );

  const isDisplayedPhotoDetail = displayedPhoto?.isDetailShot || false;
  const isDisplayedAisleSectionPhoto = isAisleSectionPhoto(displayedPhoto);

  const [showLinkedBanner, setShowLinkedBanner] = useState(false);
  const linkedBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (linkedBannerTimerRef.current !== null) clearTimeout(linkedBannerTimerRef.current);
    if (isDisplayedPhotoDetail) {
      setShowLinkedBanner(true);
      linkedBannerTimerRef.current = setTimeout(() => {
        setShowLinkedBanner(false);
        linkedBannerTimerRef.current = null;
      }, 3000);
    } else {
      setShowLinkedBanner(false);
    }
    return () => {
      if (linkedBannerTimerRef.current !== null) clearTimeout(linkedBannerTimerRef.current);
    };
  }, [currentPhotoIdx, isDisplayedPhotoDetail]);

  const photoLoaded = photoLoadedKey === photoSrc;
  const imageError = photoErrorKey === photoSrc && !!photoSrc;

  useEffect(() => {
    for (const deletedId of deletedPhotoIdsRef.current) {
      if (!photos.some(photo => photo.id === deletedId)) deletedPhotoIdsRef.current.delete(deletedId);
    }
    const currentPhotoId = uploadedPhotos[currentPhotoIdx]?.dbId;
    const nearbyPhotoId = viewingNearbyIdx === null
      ? null
      : uploadedPhotos[viewingNearbyIdx]?.dbId;
    const mapped = photos
      .filter(photo => !deletedPhotoIdsRef.current.has(photo.id))
      .map((p) => {
      const pending = pendingPhotoLocationEditsRef.current.get(p.id);
      if (pending?.aisle !== undefined && pending.aisle === (p.aisle || "")) {
        delete pending.aisle;
      }
      if (pending?.section !== undefined && pending.section === (p.section || "")) {
        delete pending.section;
      }
      if (pending && pending.aisle === undefined && pending.section === undefined) {
        pendingPhotoLocationEditsRef.current.delete(p.id);
      }
      const filename = p.originalFilename || `Photo_${p.id}`;
      return {
        url: p.objectStorageKey.startsWith("/uploads/") ? p.objectStorageKey : p.objectStorageKey.startsWith("/objects/") ? p.objectStorageKey : `/uploads/${p.objectStorageKey}`,
        objectPath: p.objectStorageKey,
        section: pending?.section ?? p.section ?? "",
        aisle: pending?.aisle ?? p.aisle ?? "",
        dbId: p.id,
        filename,
        timestamp: p.createdAt ? formatFullTimestamp(p.createdAt, tz) : undefined,
        notes: p.notes || "",
        isDetailShot: p.isDetailShot || false,
        isAlternateViewpoint: p.isAlternateViewpoint || false,
        parentPhotoId: p.parentPhotoId || undefined,
        linkedPinLabel: p.linkedPinLabel || undefined,
        pinScale: p.pinScale ?? 1,
        rotation: p.rotation ?? 0,
      };
    });
    mapped.sort((a, b) => {
      const aisleA = (a.aisle || "").toLowerCase();
      const aisleB = (b.aisle || "").toLowerCase();
      if (aisleA !== aisleB) return aisleA.localeCompare(aisleB);
      const secA = parseInt(a.section || "0", 10) || 0;
      const secB = parseInt(b.section || "0", 10) || 0;
      if (secA !== secB) return secA - secB;
      return (a.dbId || 0) - (b.dbId || 0);
    });
    const detailsByParent = new Map<number, typeof mapped>();
    const mainPhotos: typeof mapped = [];
    for (const photo of mapped) {
      if (photo.isDetailShot && photo.parentPhotoId != null) {
        if (!detailsByParent.has(photo.parentPhotoId)) detailsByParent.set(photo.parentPhotoId, []);
        detailsByParent.get(photo.parentPhotoId)!.push(photo);
      } else {
        mainPhotos.push(photo);
      }
    }
    const placedDetailIds = new Set<number>();
    const ordered: typeof mapped = [];
    for (const photo of mainPhotos) {
      ordered.push(photo);
      for (const detail of detailsByParent.get(photo.dbId!) || []) {
        ordered.push(detail);
        if (detail.dbId != null) placedDetailIds.add(detail.dbId);
      }
    }
    for (const details of detailsByParent.values()) {
      for (const d of details) {
        if (d.dbId == null || !placedDetailIds.has(d.dbId)) ordered.push(d);
      }
    }
    const samePhotos = ordered.length === uploadedPhotos.length
      && ordered.every((photo, index) =>
        JSON.stringify(photo) === JSON.stringify(uploadedPhotos[index])
      );
    if (!samePhotos) setUploadedPhotos(ordered);

    const currentIndexFromId = currentPhotoId == null
      ? -1
      : ordered.findIndex(photo => photo.dbId === currentPhotoId);
    if (currentIndexFromId >= 0) {
      if (currentIndexFromId !== currentPhotoIdx) setCurrentPhotoIdx(currentIndexFromId);
    } else if (ordered.length > 0 && !initialRestoredRef.current && !navigateToPhotoId) {
      const restoredIndex = Math.min(initialPhotoIndex, ordered.length - 1);
      setCurrentPhotoIdx(restoredIndex);
      initialRestoredRef.current = true;
      setTimeout(() => { saveEnabledRef.current = true; }, 3000);
    } else if (ordered.length > 0) {
      const fallbackIndex = Math.min(currentPhotoIdx, ordered.length - 1);
      if (fallbackIndex !== currentPhotoIdx) setCurrentPhotoIdx(fallbackIndex);
      if (!initialRestoredRef.current) {
        initialRestoredRef.current = true;
        setTimeout(() => { saveEnabledRef.current = true; }, 3000);
      }
    } else if (currentPhotoIdx !== 0) {
      setCurrentPhotoIdx(0);
    }
    if (nearbyPhotoId != null) {
      const nearbyIndex = ordered.findIndex(photo => photo.dbId === nearbyPhotoId);
      setViewingNearbyIdx(nearbyIndex >= 0 ? nearbyIndex : null);
    }
  }, [photos, uploadedPhotos, currentPhotoIdx, viewingNearbyIdx, initialPhotoIndex, navigateToPhotoId, tz]);

  useEffect(() => {
    if (!navigateToPhotoId) return;
    const idx = uploadedPhotos.findIndex(p => p.dbId === navigateToPhotoId);
    if (idx >= 0) {
      setCurrentPhotoIdx(idx);
      setViewingNearbyIdx(null);
      if (navigateToPinId) {
        setTimeout(() => {
          setHighlightedCommittedPinDbId(navigateToPinId);
          setTimeout(() => setHighlightedCommittedPinDbId(null), 9000);
        }, 200);
      }
      setTimeout(() => {
        const photoEl = document.querySelector('[data-testid="text-photo-info"], [data-testid="bottom-photo-nav"]');
        if (photoEl) photoEl.scrollIntoView({ behavior: "smooth", block: "center" });
        else window.scrollTo({ top: 0, behavior: "smooth" });
      }, 100);
      onNavigated?.();
    }
  }, [navigateToPhotoId, uploadedPhotos]);

  useEffect(() => {
    const photo = uploadedPhotos[currentPhotoIdx];
    setAisle(photo?.aisle || "");
  }, [currentPhotoIdx, uploadedPhotos]);

  useEffect(() => {
    const photo = uploadedPhotos[currentPhotoIdx];
    const photoId = photo?.dbId ?? null;
    onCurrentPhotoChange?.(photoId);
    setScanPanelCurrentPhotoId(photoId);
  }, [currentPhotoIdx, uploadedPhotos]);

  const photoIdxSaveTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!saveEnabledRef.current) return;
    if (uploadedPhotos.length === 0) return;
    const clampedIdx = Math.min(currentPhotoIdx, uploadedPhotos.length - 1);
    clearTimeout(photoIdxSaveTimer.current);
    photoIdxSaveTimer.current = setTimeout(() => {
      apiRequest("PATCH", `/api/sessions/${sessionId}`, { lastPhotoIndex: clampedIdx }).catch(() => {});
    }, 2000);
    return () => clearTimeout(photoIdxSaveTimer.current);
  }, [currentPhotoIdx, sessionId, uploadedPhotos.length]);

  const flushSavePins = useCallback(async () => {
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    const photoDbId = uploadedPhotos[currentPhotoIdx]?.dbId;
    const pins = localPinsRef.current;
    if (!photoDbId || pinsLoadedPhotoId !== photoDbId) return;
    try {
      const deletedIds = [...deletedDraftClientIdsRef.current];
      deletedDraftClientIdsRef.current.clear();
      try {
        await apiRequest("PUT", `/api/photos/${photoDbId}/draft-pins`, {
          pins: pins.map(p => ({
            pinId: p.pinId,
            xPercent: p.x,
            yPercent: p.y,
            label: p.label,
            reelCount: p.reelCount,
            wireDetails: p.wireDetails || null,
            vendorCode: p.vendorCode || null,
            footage: p.footage || null,
            flagged: p.flagged || false,
            flagReason: p.flagReason || null,
            draftClientId: p.draftClientId || p.id,
            stickerGeometry: p.stickerGeometry || null,
          })),
          deletedClientIds: deletedIds,
        });
      } catch (err) {
        // Restore pending deletes so they're retried on the next save attempt.
        for (const id of deletedIds) deletedDraftClientIdsRef.current.add(id);
        throw err;
      }
    } catch {
    }
  }, [uploadedPhotos, currentPhotoIdx, pinsLoadedPhotoId]);

  useEffect(() => {
    if (flushRef) flushRef.current = flushSavePins;
    return () => { if (flushRef) flushRef.current = null; };
  }, [flushRef, flushSavePins]);

  const detectReceivedLabels = useCallback(async () => {
    if (!hasFullReelAccess) return;
    const photoId = currentPhoto?.dbId;
    if (!photoId || !pinsLoaded || isDetectingReceived) return;
    setIsDetectingReceived(true);
    setDetectedBoxes([]);
    try {
      const res = await apiRequest("POST", `/api/photos/${photoId}/detect-received`, {});
      const data = await res.json();
      type Detection = { xPercent: number; yPercent: number; x1Percent: number; y1Percent: number; x2Percent: number; y2Percent: number };
      const { detections: rawDetections, guardrailExcludedCount } = data as {
        detections: Detection[];
        guardrailExcludedCount?: number;
      };
      const { kept: detections, excludedCount: clientGuardrailExcluded } =
        filterDetectionsByAisleSectionGuardrails(currentPhoto, rawDetections, {
          coordinatesAlreadyRotated: true,
        });
      const guardrailExcluded = (typeof guardrailExcludedCount === "number" && guardrailExcludedCount > 0 ? guardrailExcludedCount : 0)
        + clientGuardrailExcluded;
      if (detections.length === 0) {
        toast(
          guardrailExcluded > 0
            ? {
                title: "No pins added",
                description: `${guardrailExcluded} detection${guardrailExcluded !== 1 ? "s" : ""} excluded by aisle-section guardrails.`,
              }
            : {
                title: "No RECEIVED labels found",
                description: "No bright green RECEIVED labels detected in this photo.",
              },
        );
        return;
      }
      const PROXIMITY_THRESHOLD = 3; // percent — detections within this distance of an existing pin are skipped
      const existingPins = localPinsRef.current;
      const uniqueDetections = detections.filter(d =>
        !existingPins.some(p =>
          Math.abs(p.x - d.xPercent) < PROXIMITY_THRESHOLD &&
          Math.abs(p.y - d.yPercent) < PROXIMITY_THRESHOLD
        )
      );
      const skipped = detections.length - uniqueDetections.length;
      if (uniqueDetections.length === 0) {
        const guardrailNote = guardrailExcluded > 0
          ? ` (${guardrailExcluded} excluded by guardrails)`
          : "";
        toast({
          title: "No new pins added",
          description: `All ${detections.length} detected label${detections.length !== 1 ? "s" : ""} already ${detections.length !== 1 ? "have" : "has"} a pin nearby${guardrailNote}.`,
        });
        return;
      }
      const newPinIds: string[] = [];
      const newPins: LocalPin[] = uniqueDetections.map((d) => {
        const nextNumber = ++globalMaxPinRef.current;
        const id = `pin-detect-${Date.now()}-${nextNumber}`;
        newPinIds.push(id);
        return {
          id,
          x: d.xPercent,
          y: d.yPercent,
          label: String(nextNumber).padStart(3, "0"),
          reelCount: 1,
        };
      });
      detectedPinIdsRef.current = new Set(newPinIds);
      setDetectedBoxes(uniqueDetections.map(d => ({ x1: d.x1Percent, y1: d.y1Percent, x2: d.x2Percent, y2: d.y2Percent })));
      const merged = [...localPinsRef.current, ...newPins].sort(
        (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })
      );
      setLocalPins(merged);
      // Snapshot and clear before the async call so new deletions that arrive
      // during the await are not incorrectly discarded on retry.
      const deletedIds = [...deletedDraftClientIdsRef.current];
      deletedDraftClientIdsRef.current.clear();
      let autoLinkSummary: {
        enabled: boolean;
        linkedCount: number;
        skippedCount: number;
        linked: Array<{ childPinId: number; parentPinId: number }>;
      } | null = null;
      try {
        const saveRes = await apiRequest("PUT", `/api/photos/${photoId}/draft-pins`, {
          pins: merged.map(p => ({
            pinId: p.pinId,
            xPercent: p.x,
            yPercent: p.y,
            label: p.label,
            reelCount: p.reelCount,
            wireDetails: p.wireDetails || null,
            vendorCode: p.vendorCode || null,
            footage: p.footage || null,
            flagged: p.flagged || false,
            flagReason: p.flagReason || null,
            draftClientId: p.draftClientId || p.id,
            stickerGeometry: p.stickerGeometry || null,
          })),
          deletedClientIds: deletedIds,
        });
        const savedPins: Pin[] = await saveRes.json().catch(() => []);
        if (Array.isArray(savedPins) && savedPins.length > 0) {
          setLocalPins(prev => prev.map(p => {
            const key = p.draftClientId || p.id;
            const found = savedPins.find(s => s.draftClientId === key || (s.label && s.label === p.label));
            return found ? { ...p, pinId: found.id, parentPinId: found.parentPinId ?? null } : p;
          }));
        }
        if (autoLinkChildPinsEnabled && currentPhoto?.isDetailShot && currentPhoto?.parentPhotoId) {
          try {
            const linkRes = await apiRequest("POST", `/api/photos/${photoId}/auto-link-pins`, {});
            autoLinkSummary = await linkRes.json();
            if (autoLinkSummary?.linkedCount && autoLinkSummary.linkedCount > 0) {
              for (const item of autoLinkSummary.linked) {
                onPushUndo?.({
                  type: "update-pin-parent-link",
                  sessionId,
                  entityId: item.childPinId,
                  data: { parentPinId: item.parentPinId },
                  previousData: { parentPinId: null },
                });
              }
              invalidatePinFetch(photoId);
              setPinLoadKey(k => k + 1);
              queryClient.invalidateQueries({ queryKey: ["/api/photos", String(photoId), "pins"] });
              queryClient.invalidateQueries({ queryKey: ["/api/sessions", String(sessionId), "pins"] });
              onPinDataChanged?.();
            }
          } catch (autoLinkErr) {
            console.error("Failed to auto-link child pins after Auto-Pin:", autoLinkErr);
          }
        }
      } catch (err) {
        for (const id of deletedIds) deletedDraftClientIdsRef.current.add(id);
        console.error("Failed to save auto-detected draft pins:", err);
      }
      const toastDetails: string[] = [];
      if (skipped > 0) {
        toastDetails.push(`${skipped} detection${skipped !== 1 ? "s" : ""} skipped — pin already nearby`);
      }
      if (guardrailExcluded > 0) {
        toastDetails.push(`${guardrailExcluded} excluded by guardrails`);
      }
      const baseDescription = toastDetails.length > 0
        ? toastDetails.join(" · ")
        : `${uniqueDetections.length} RECEIVED label${uniqueDetections.length !== 1 ? "s" : ""} detected`;
      const autoLinkNote = autoLinkSummary?.enabled && (autoLinkSummary.linkedCount > 0 || autoLinkSummary.skippedCount > 0)
        ? ` · Auto-linked ${autoLinkSummary.linkedCount} pin${autoLinkSummary.linkedCount !== 1 ? "s" : ""}${autoLinkSummary.skippedCount > 0 ? `, ${autoLinkSummary.skippedCount} skipped for manual review` : ""}`
        : "";
      toast({
        title: `Placed ${uniqueDetections.length} pin${uniqueDetections.length !== 1 ? "s" : ""} automatically`,
        description: `${baseDescription}${autoLinkNote}`,
      });
    } catch {
      toast({ title: "Detection failed", description: "Could not analyze the photo. Please try again.", variant: "destructive" });
    } finally {
      setIsDetectingReceived(false);
    }
  }, [currentPhoto, autoLinkChildPinsEnabled, isDetectingReceived, pinsLoaded, setLocalPins, toast, hasFullReelAccess, onPushUndo, sessionId, invalidatePinFetch, onPinDataChanged]);

  const savePendingPinsBeforeStickerScan = async (photoId: number) => {
    if (activePinPhotoIdRef.current !== photoId || pinsLoadedPhotoId !== photoId) return;
    const deletedIds = [...deletedDraftClientIdsRef.current];
    const pending = localPinsRef.current;
    try {
      await apiRequest("PUT", `/api/photos/${photoId}/draft-pins`, {
        pins: pending.map((pin) => ({
          pinId: pin.pinId,
          xPercent: pin.x,
          yPercent: pin.y,
          label: pin.label,
          reelCount: pin.reelCount,
          wireDetails: pin.wireDetails || null,
          vendorCode: pin.vendorCode || null,
          footage: pin.footage || null,
          flagged: pin.flagged || false,
          flagReason: pin.flagReason || null,
          draftClientId: pin.draftClientId || pin.id,
          stickerGeometry: pin.stickerGeometry || null,
        })),
        deletedClientIds: deletedIds,
      });
      for (const id of deletedIds) deletedDraftClientIdsRef.current.delete(id);
    } catch (error) {
      for (const id of deletedIds) deletedDraftClientIdsRef.current.add(id);
      throw error;
    }
  };

  const handleStickerPinsSaved = (photoId: number, savedPins: Pin[]) => {
    invalidatePinFetch(photoId);
    queryClient.setQueryData<Pin[]>(["/api/photos", String(photoId), "pins"], (previous = []) => {
      const byId = new Map(previous.map((pin) => [pin.id, pin]));
      for (const pin of savedPins) {
        const prior = byId.get(pin.id);
        if (!prior?.entryId) byId.set(pin.id, pin);
      }
      return [...byId.values()];
    });
    queryClient.invalidateQueries({ queryKey: ["/api/sessions", String(sessionId), "pins"] });
    queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] });
    for (const pin of savedPins) {
      const parsed = Number.parseInt(pin.label || "", 10);
      if (Number.isFinite(parsed) && parsed > globalMaxPinRef.current) {
        globalMaxPinRef.current = parsed;
      }
    }
    // The saved rows are merged below. A full own-photo reload here can race
    // the next correction and re-enable hydration-only autosave suppression.

    if (activePinPhotoIdRef.current !== photoId) return;
    setLocalPins((previous) => {
      const previousByClient = new Map(previous.map((pin) => [pin.draftClientId || pin.id, pin]));
      const savedIds = new Set(savedPins.map((pin) => pin.id));
      const savedClients = new Set(savedPins.map((pin) => pin.draftClientId).filter(Boolean));
      const untouched = previous.filter((pin) =>
        !(pin.pinId && savedIds.has(pin.pinId)) && !savedClients.has(pin.draftClientId || pin.id));
      return [...untouched, ...savedPins.filter((pin) => !pin.entryId).map((pin) => {
        const clientId = pin.draftClientId || `pin-${pin.id}`;
        const local = previousByClient.get(clientId) ?? previous.find((localPin) => localPin.pinId === pin.id);
        return {
          ...(local ?? {
            id: clientId,
            label: pin.label || "001",
            reelCount: pin.reelCount || 1,
          }),
          label: pin.label || "001",
          reelCount: pin.reelCount || 1,
          wireDetails: pin.wireDetails || undefined,
          vendorCode: pin.vendorCode || undefined,
          footage: pin.footage ?? undefined,
          flagged: pin.flagged || false,
          flagReason: pin.flagReason || undefined,
          ...local,
          pinId: pin.id,
          draftClientId: pin.draftClientId || local?.draftClientId,
          x: local?.stickerGeometry ? local.x : pin.xPercent,
          y: local?.stickerGeometry ? local.y : pin.yPercent,
          stickerGeometry: local?.stickerGeometry ?? pin.stickerGeometry ?? undefined,
        };
      })];
    });
  };

  const startStickerScan = async (
    scope: "photo" | "all",
    targetPhotos: StickerPhotoTarget[],
  ) => {
    if (!hasFullReelAccess || !effectiveCanEdit || stickerScanRunRef.current || autoPinRunRef.current || targetPhotos.length === 0) return;
    const run: StickerScanRun = {
      id: crypto.randomUUID(),
      sessionId,
      identityId,
      cancelled: false,
    };
    stickerScanRunRef.current = run;
    setStickerScanActive(true);
    setStickerScanProgress({
      scope,
      status: "running",
      done: 0,
      total: targetPhotos.length,
      summary: { completed: 0, noStickerOrSkipped: 0, needsReview: 0, failed: 0, guardrailExcluded: 0 },
    });
    try {
      if (currentPhoto?.dbId && pinsLoadedPhotoId === currentPhoto.dbId) {
        await savePendingPinsBeforeStickerScan(currentPhoto.dbId);
      }
      if (run.cancelled) return;
      const result = await runGreenStickerScan({
        sessionId,
        photos: targetPhotos,
        scope,
        run,
        getLocalPins: (photoId) =>
          activePinPhotoIdRef.current === photoId ? localPinsRef.current : [],
        onPinsSaved: handleStickerPinsSaved,
        onSourceDimensions: (photoId, width, height) =>
          setStickerSourceDimensionsByPhoto((previous) => ({
            ...previous, [photoId]: { photoId, width, height },
          })),
        onResultsSaved: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", String(sessionId), "scan-results"] });
        },
        catalogSuggestionCount: (rawText) => countCatalogMatchesForReview(rawText, userParsedCatalog),
        onProgress: (progress) => {
          if (stickerScanRunRef.current === run &&
              run.sessionId === sessionId && run.identityId === identityId) {
            setStickerScanProgress(progress);
          }
        },
      });
      if (stickerScanRunRef.current === run &&
          run.sessionId === sessionId && run.identityId === identityId) {
        setStickerScanProgress(result);
        if (result.summary.completed > 0 || result.summary.needsReview > 0) {
          setScanPanelOpen(true);
          try { localStorage.setItem(scanPanelOpenKey(sessionId), "true"); } catch {}
        }
      }
    } catch (error) {
      if (stickerScanRunRef.current === run &&
          run.sessionId === sessionId && run.identityId === identityId) {
        setStickerScanProgress({
          scope,
          status: run.cancelled ? "cancelled" : "complete",
          done: 0,
          total: targetPhotos.length,
          summary: {
            completed: 0,
            noStickerOrSkipped: 0,
            needsReview: 0,
            failed: run.cancelled ? 0 : targetPhotos.length,
            guardrailExcluded: 0,
          },
        });
        if (!run.cancelled) {
          toast({
            title: "Green sticker scan failed",
            description: error instanceof Error ? error.message : "Could not prepare the scan.",
            variant: "destructive",
          });
        }
      }
    } finally {
      if (stickerScanRunRef.current === run) {
        stickerScanRunRef.current = null;
        setStickerScanActive(false);
      }
    }
  };

  const scanThisPhotoForGreenStickers = () => {
    if (!hasFullReelAccess) return;
    if (!currentPhoto?.dbId) {
      toast({ title: "No photo selected", description: "Select a saved photo to scan." });
      return;
    }
    void startStickerScan("photo", [{
      id: currentPhoto.dbId,
      rotation: currentPhoto.rotation ?? 0,
      originalFilename: currentPhoto.filename ?? `Photo ${currentPhoto.dbId}`,
      aisle: currentPhoto.aisle ?? null,
      section: currentPhoto.section ?? null,
      isDetailShot: currentPhoto.isDetailShot ?? false,
    }]);
  };

  const prepareAllPhotosStickerScan = async () => {
    if (!hasFullReelAccess || !effectiveCanEdit || stickerScanActive || stickerQueueLoading || stickerScanRunRef.current || autoPinActive || autoPinQueueLoading || autoPinRunRef.current) return;
    setStickerQueueLoading(true);
    const run: StickerScanRun = {
      id: crypto.randomUUID(),
      sessionId,
      identityId,
      cancelled: false,
    };
    stickerScanRunRef.current = run;
    try {
      const snapshot = await fetchStickerPhotoSnapshot(sessionId, run);
      if (run.cancelled || stickerScanRunRef.current !== run ||
          identityId !== run.identityId || sessionId !== run.sessionId) return;
      if (snapshot.photos.length === 0) {
        setStickerScanProgress({
          scope: "all",
          status: "complete",
          done: 0,
          total: 0,
          summary: { completed: 0, noStickerOrSkipped: 0, needsReview: 0, failed: 0, guardrailExcluded: 0 },
        });
        toast({ title: "No photos to scan", description: "This session has no saved photos." });
        return;
      }
      setStickerConfirmPhotos(snapshot);
      setStickerConfirmOpen(true);
    } catch (error) {
      if (!run.cancelled) {
        toast({
          title: "Could not list session photos",
          description: error instanceof Error ? error.message : "Please try again.",
          variant: "destructive",
        });
      }
    } finally {
      if (stickerScanRunRef.current === run) {
        stickerScanRunRef.current = null;
        setStickerQueueLoading(false);
      }
    }
  };

  const cancelStickerScan = () => {
    const run = stickerScanRunRef.current;
    if (!run) return;
    run.cancelled = true;
    run.abortController?.abort();
    setStickerScanProgress((current) => current ? { ...current, status: "cancelled" } : current);
  };

  const startHybridAutoPin = async (
    scope: "photo" | "section" | "all",
    targetPhotos: StickerPhotoTarget[],
  ) => {
    if (!hasFullReelAccess || !effectiveCanEdit || autoPinRunRef.current || stickerScanRunRef.current || targetPhotos.length === 0) return;
    const run: StickerScanRun = {
      id: crypto.randomUUID(),
      sessionId,
      identityId,
      cancelled: false,
      abortController: new AbortController(),
    };
    autoPinRunRef.current = run;
    setAutoPinActive(true);
    setAutoPinProgress({
      scope,
      status: "running",
      done: 0,
      total: targetPhotos.length,
      confidenceThreshold: autoPinConfidence,
      autoScanLabels: autoPinScanLabels,
      summary: {
        placed: 0,
        placedForegroundStickers: 0,
        placedVisionReels: 0,
        skippedExisting: 0,
        lowConfidenceSkipped: 0,
        backgroundExcluded: 0,
        falsePositiveExcluded: 0,
        guardrailExcluded: 0,
        multiAngleConsolidated: 0,
        failed: 0,
        labelsScanned: 0,
        needsReview: 0,
      },
    });
    try {
      if (currentPhoto?.dbId && pinsLoadedPhotoId === currentPhoto.dbId) {
        await savePendingPinsBeforeStickerScan(currentPhoto.dbId);
      }
      if (run.cancelled) return;
      const result = await runHybridAutoPinScan({
        sessionId,
        photos: targetPhotos,
        scope,
        run,
        confidenceThreshold: autoPinConfidence,
        autoScanLabels: autoPinScanLabels,
        getLocalPins: (photoId) =>
          activePinPhotoIdRef.current === photoId ? localPinsRef.current : [],
        onPinsSaved: handleStickerPinsSaved,
        onSourceDimensions: (photoId, width, height) =>
          setStickerSourceDimensionsByPhoto((previous) => ({
            ...previous, [photoId]: { photoId, width, height },
          })),
        onResultsSaved: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", String(sessionId), "scan-results"] });
        },
        catalogSuggestionCount: (rawText) => countCatalogMatchesForReview(rawText, userParsedCatalog),
        onProgress: (progress) => {
          if (autoPinRunRef.current === run &&
              run.sessionId === sessionId && run.identityId === identityId) {
            setAutoPinProgress(progress);
          }
        },
      });
      if (autoPinRunRef.current === run &&
          run.sessionId === sessionId && run.identityId === identityId) {
        setAutoPinProgress(result);
        if (result.summary.placed > 0) {
          onPinDataChanged?.();
        }
        if (autoPinScanLabels && (result.summary.labelsScanned > 0 || result.summary.needsReview > 0)) {
          setScanPanelOpen(true);
          try { localStorage.setItem(scanPanelOpenKey(sessionId), "true"); } catch {}
        }
      }
    } catch (error) {
      if (autoPinRunRef.current === run &&
          run.sessionId === sessionId && run.identityId === identityId) {
        setAutoPinProgress({
          scope,
          status: run.cancelled ? "cancelled" : "complete",
          done: 0,
          total: targetPhotos.length,
          confidenceThreshold: autoPinConfidence,
          autoScanLabels: autoPinScanLabels,
          summary: {
            placed: 0,
            placedForegroundStickers: 0,
            placedVisionReels: 0,
            skippedExisting: 0,
            lowConfidenceSkipped: 0,
            backgroundExcluded: 0,
            falsePositiveExcluded: 0,
            guardrailExcluded: 0,
            multiAngleConsolidated: 0,
            failed: run.cancelled ? 0 : targetPhotos.length,
            labelsScanned: 0,
            needsReview: 0,
          },
        });
        if (!run.cancelled) {
          toast({
            title: "Auto-Pin failed",
            description: error instanceof Error ? error.message : "Could not run Auto-Pin.",
            variant: "destructive",
          });
        }
      }
    } finally {
      if (autoPinRunRef.current === run) {
        autoPinRunRef.current = null;
        setAutoPinActive(false);
      }
    }
  };

  const currentSectionMultiAnglePhotos: StickerPhotoTarget[] = (() => {
    if (!currentPhoto?.dbId || currentPhoto.isDetailShot) return [];
    const targetAisle = (currentPhoto.aisle || "").trim().toLowerCase();
    const targetSection = (currentPhoto.section || "").trim().toLowerCase();
    if (!targetAisle || !targetSection) return [];
    const sameSection = uploadedPhotos.filter(
      (p) =>
        p.dbId != null &&
        !p.isDetailShot &&
        (p.aisle || "").trim().toLowerCase() === targetAisle &&
        (p.section || "").trim().toLowerCase() === targetSection,
    );
    if (sameSection.length < 2 || !sameSection.some((p) => p.isAlternateViewpoint === true)) {
      return [];
    }
    return sameSection.map((p) => ({
      id: p.dbId!,
      rotation: p.rotation ?? 0,
      originalFilename: p.filename ?? `Photo ${p.dbId}`,
      aisle: p.aisle ?? null,
      section: p.section ?? null,
      isDetailShot: false,
      isAlternateViewpoint: p.isAlternateViewpoint ?? false,
    }));
  })();

  const autoPinThisPhoto = () => {
    if (!hasFullReelAccess) return;
    if (!currentPhoto?.dbId) {
      toast({ title: "No photo selected", description: "Select a saved photo to auto-pin." });
      return;
    }
    void startHybridAutoPin("photo", [{
      id: currentPhoto.dbId,
      rotation: currentPhoto.rotation ?? 0,
      originalFilename: currentPhoto.filename ?? `Photo ${currentPhoto.dbId}`,
      aisle: currentPhoto.aisle ?? null,
      section: currentPhoto.section ?? null,
      isDetailShot: currentPhoto.isDetailShot ?? false,
      isAlternateViewpoint: currentPhoto.isAlternateViewpoint ?? false,
    }]);
  };

  const autoPinThisSection = () => {
    if (!hasFullReelAccess || currentSectionMultiAnglePhotos.length < 2) return;
    void startHybridAutoPin("section", currentSectionMultiAnglePhotos);
  };

  const prepareAllPhotosAutoPin = async () => {
    if (!hasFullReelAccess || !effectiveCanEdit || autoPinActive || autoPinQueueLoading || autoPinRunRef.current || stickerScanActive || stickerQueueLoading || stickerScanRunRef.current) return;
    setAutoPinQueueLoading(true);
    const run: StickerScanRun = {
      id: crypto.randomUUID(),
      sessionId,
      identityId,
      cancelled: false,
      abortController: new AbortController(),
    };
    autoPinRunRef.current = run;
    try {
      const snapshot = await fetchStickerPhotoSnapshot(sessionId, run);
      if (run.cancelled || autoPinRunRef.current !== run ||
          identityId !== run.identityId || sessionId !== run.sessionId) return;
      if (snapshot.photos.length === 0) {
        setAutoPinProgress({
          scope: "all",
          status: "complete",
          done: 0,
          total: 0,
          confidenceThreshold: autoPinConfidence,
          autoScanLabels: autoPinScanLabels,
          summary: {
            placed: 0,
            placedForegroundStickers: 0,
            placedVisionReels: 0,
            skippedExisting: 0,
            lowConfidenceSkipped: 0,
            backgroundExcluded: 0,
            falsePositiveExcluded: 0,
            guardrailExcluded: 0,
            multiAngleConsolidated: 0,
            failed: 0,
            labelsScanned: 0,
            needsReview: 0,
          },
        });
        toast({ title: "No photos to auto-pin", description: "This session has no saved photos." });
        return;
      }
      setAutoPinConfirmPhotos(snapshot);
      setAutoPinConfirmOpen(true);
    } catch (error) {
      if (!run.cancelled) {
        toast({
          title: "Could not list session photos",
          description: error instanceof Error ? error.message : "Please try again.",
          variant: "destructive",
        });
      }
    } finally {
      if (autoPinRunRef.current === run) {
        autoPinRunRef.current = null;
        setAutoPinQueueLoading(false);
      }
    }
  };

  const cancelAutoPinScan = () => {
    const run = autoPinRunRef.current;
    if (!run) return;
    run.cancelled = true;
    run.abortController?.abort();
    setAutoPinProgress((current) => current ? { ...current, status: "cancelled" } : current);
  };

  const updateStickerGeometry = (pinId: string, edited: GreenStickerGeometry) => {
    if (!hasFullReelAccess) return;
    try {
      const geometry = createGreenStickerGeometry(
        edited.sticker,
        edited.sourceWidth,
        edited.sourceHeight,
        edited.regionId,
        crypto.randomUUID(),
        rotation,
      );
      skipAutoSave.current = false;
      setLocalPins((previous) => previous.map((pin) => pin.id === pinId ? {
        ...pin,
        x: (geometry.sticker.left + geometry.sticker.width / 2) / geometry.sourceWidth * 100,
        y: (geometry.sticker.top + geometry.sticker.height / 2) / geometry.sourceHeight * 100,
        stickerGeometry: geometry,
      } : pin));
    } catch (error) {
      toast({
        title: "Sticker bounds are invalid",
        description: error instanceof Error ? error.message : "Adjust the box and try again.",
        variant: "destructive",
      });
    }
  };

  const addManuallyDrawnSticker = (sticker: StickerRect) => {
    if (!hasFullReelAccess) return;
    const photoId = currentPhoto?.dbId;
    const dimensions = stickerSourceDimensions?.photoId === photoId
      ? stickerSourceDimensions
      : null;
    if (!photoId || !dimensions || !pinsLoaded) {
      setManualStickerDraw(false);
      toast({
        title: "Photo dimensions are unavailable",
        description: "Run sticker detection first, then draw the missed box.",
        variant: "destructive",
      });
      return;
    }
    try {
      const id = `green-sticker:${crypto.randomUUID()}`;
      const geometry = createGreenStickerGeometry(
        sticker,
        dimensions.width,
        dimensions.height,
        crypto.randomUUID(),
        crypto.randomUUID(),
        rotation,
      );
      const nextNumber = ++globalMaxPinRef.current;
      // An explicit edit must not be lost inside the initial hydration's
      // short autosave suppression window.
      skipAutoSave.current = false;
      setLocalPins((previous) => [...previous, {
        id,
        draftClientId: id,
        x: (geometry.sticker.left + geometry.sticker.width / 2) / geometry.sourceWidth * 100,
        y: (geometry.sticker.top + geometry.sticker.height / 2) / geometry.sourceHeight * 100,
        label: String(nextNumber).padStart(3, "0"),
        reelCount: 1,
        stickerGeometry: geometry,
      }]);
      setStickerEditMode(true);
      setManualStickerDraw(false);
    } catch (error) {
      toast({
        title: "Sticker box is invalid",
        description: error instanceof Error ? error.message : "Draw a larger box within the photo.",
        variant: "destructive",
      });
    }
  };

  const applyPins = useCallback((dbPins: Pin[]) => {
    const draftPins = dbPins.filter(p => !p.entryId);
    const committed = dbPins.filter(p => !!p.entryId);
    const photoMax = dbPins.reduce((m, p) => {
      const n = parseInt(p.label || "0", 10);
      return isNaN(n) ? m : Math.max(m, n);
    }, 0);
    globalMaxPinRef.current = Math.max(globalMaxPinRef.current, photoMax);
    setCommittedPins(committed.map(p => ({
      id: `committed-${p.id}`,
      dbId: p.id,
      x: p.xPercent,
      y: p.yPercent,
      label: p.label || "001",
      reelCount: p.reelCount || 1,
      entryId: p.entryId ?? undefined,
      parentPinId: p.parentPinId ?? null,
      flagged: p.flagged || false,
      updatedAt: p.updatedAt ? (p.updatedAt instanceof Date ? p.updatedAt.toISOString() : new Date(p.updatedAt as unknown as string).toISOString()) : undefined,
    })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })));
    if (draftPins.length > 0) {
      resetLocalPins(draftPins.map(p => ({
        id: p.draftClientId || `pin-${p.id}`,
        draftClientId: p.draftClientId || undefined,
        pinId: p.id,
        parentPinId: p.parentPinId ?? null,
        x: p.xPercent,
        y: p.yPercent,
        label: p.label || "001",
        reelCount: p.reelCount || 1,
        wireDetails: p.wireDetails || undefined,
        vendorCode: p.vendorCode || undefined,
        footage: p.footage || undefined,
        flagged: p.flagged || false,
        flagReason: p.flagReason || undefined,
        stickerGeometry: p.stickerGeometry ?? undefined,
      })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })));
    } else {
      resetLocalPins([]);
    }
  }, []);

  useEffect(() => {
    if (!currentPhoto?.dbId) {
      activePinPhotoIdRef.current = undefined;
      setPinsLoadedPhotoId(null);
      setPinLoadErrorPhotoId(null);
      return;
    }
    let isActive = true;
    dismissedDetailWarn.current.clear();
    setDetectedBoxes([]);
    detectedPinIdsRef.current = new Set();
    // Evict the cache for the photo we just left (its pins may have been modified)
    if (prevPhotoDbIdRef.current && prevPhotoDbIdRef.current !== currentPhoto.dbId) {
      invalidatePinFetch(prevPhotoDbIdRef.current);
    }
    prevPhotoDbIdRef.current = currentPhoto.dbId;

    skipAutoSave.current = true;
    const cached = pinFetchCache.current.get(currentPhoto.dbId);
    if (cached) {
      pinFetchVersionRef.current.delete(currentPhoto.dbId);
      applyPins(cached);
      setPinsLoadedPhotoId(currentPhoto.dbId);
      setPinLoadErrorPhotoId(null);
      const saveSuppressionTimer = setTimeout(() => {
        if (isActive) skipAutoSave.current = false;
      }, 500);
      return () => {
        isActive = false;
        clearTimeout(saveSuppressionTimer);
      };
    }
    setPinsLoadedPhotoId(null);
    setPinLoadErrorPhotoId(null);
    const requestVersion = nextPinFetchVersion(currentPhoto.dbId);
    const loadPins = async () => {
      try {
        const res = await apiRequest("GET", `/api/photos/${currentPhoto.dbId}/pins`);
        const dbPins: Pin[] = await res.json();
        if (!isActive || pinFetchVersionRef.current.get(currentPhoto.dbId!) !== requestVersion) return;
        pinFetchCache.current.set(currentPhoto.dbId!, dbPins);
        applyPins(dbPins);
        setPinLoadErrorPhotoId(null);
        setPinsLoadedPhotoId(currentPhoto.dbId!);
      } catch {
        if (!isActive || pinFetchVersionRef.current.get(currentPhoto.dbId!) !== requestVersion) return;
        setPinLoadErrorPhotoId(currentPhoto.dbId!);
      }
      if (!isActive || pinFetchVersionRef.current.get(currentPhoto.dbId!) !== requestVersion) return;
      setTimeout(() => {
        if (isActive) skipAutoSave.current = false;
      }, 500);
      if (pinFetchVersionRef.current.get(currentPhoto.dbId!) === requestVersion) {
        pinFetchVersionRef.current.delete(currentPhoto.dbId!);
      }
    };
    loadPins();
    return () => {
      isActive = false;
      if (pinFetchVersionRef.current.get(currentPhoto.dbId!) === requestVersion) {
        pinFetchVersionRef.current.delete(currentPhoto.dbId!);
      }
    };
  }, [currentPhoto?.dbId, applyPins, invalidatePinFetch, nextPinFetchVersion, pinLoadKey]);

  useEffect(() => {
    setEditingCommittedPinId(null);
  }, [currentPhotoIdx]);

  useEffect(() => {
    if (!pinRefreshSignal) return;
    invalidateAllPinFetches();
    setPinLoadKey(k => k + 1);
  }, [pinRefreshSignal, invalidateAllPinFetches]);

  useEffect(() => {
    if (!undoRedoSignal || !currentPhoto?.dbId) return;
    invalidatePinFetch(currentPhoto.dbId);
    if (currentPhoto.parentPhotoId) invalidatePinFetch(currentPhoto.parentPhotoId);
    setPinLoadKey(k => k + 1);
  }, [undoRedoSignal, currentPhoto?.dbId, currentPhoto?.parentPhotoId, invalidatePinFetch]);

  useEffect(() => {
    if (currentPhoto && onDraftPinsHint) {
      onDraftPinsHint(currentPhoto.aisle || "—", currentPhoto.section || "—");
    }
  }, [currentPhoto?.aisle, currentPhoto?.section, onDraftPinsHint]);

  // Preload images and prefetch pins for adjacent photos to eliminate navigation lag
  useEffect(() => {
    if (uploadedPhotos.length <= 1) return;
    let cancelled = false;
    const pending = new Map<number, number>();
    const offsets = [-1, 1, 2];
    for (const offset of offsets) {
      const idx = (currentPhotoIdx + offset + uploadedPhotos.length) % uploadedPhotos.length;
      const photo = uploadedPhotos[idx];
      if (!photo) continue;
      const img = new window.Image();
      img.src = photo.url;
      if (photo.dbId && idx !== currentPhotoIdx &&
        !pending.has(photo.dbId) && !pinFetchCache.current.has(photo.dbId)) {
        const photoDbId = photo.dbId;
        const requestVersion = nextPinFetchVersion(photoDbId);
        pending.set(photoDbId, requestVersion);
        apiRequest("GET", `/api/photos/${photoDbId}/pins`)
          .then(res => res.json())
          .then((dbPins: Pin[]) => {
            if (cancelled || pinFetchVersionRef.current.get(photoDbId) !== requestVersion ||
              pinFetchCache.current.has(photoDbId)) return;
            pinFetchCache.current.set(photoDbId, dbPins);
          })
          .catch(() => {})
          .finally(() => {
            if (pinFetchVersionRef.current.get(photoDbId) === requestVersion) {
              pinFetchVersionRef.current.delete(photoDbId);
            }
          });
      }
    }
    return () => {
      cancelled = true;
      for (const [photoId, version] of pending) {
        if (pinFetchVersionRef.current.get(photoId) === version) {
          pinFetchVersionRef.current.delete(photoId);
        }
      }
    };
  }, [currentPhotoIdx, nextPinFetchVersion, uploadedPhotos]);

  useEffect(() => {
    if (pinScaleSaveTimer.current) {
      clearTimeout(pinScaleSaveTimer.current);
      pinScaleSaveTimer.current = null;
    }
    setPinScale(displayedPhoto?.pinScale ?? 1);
  }, [displayedPhoto?.dbId]);

  const savePinScale = useCallback((newScale: number) => {
    const clamped = Math.max(0.5, Math.min(5, newScale));
    setPinScale(clamped);
    const photoId = displayedPhoto?.dbId;
    if (!photoId) return;
    setUploadedPhotos(prev => prev.map(p => p.dbId === photoId ? { ...p, pinScale: clamped } : p));
    if (pinScaleSaveTimer.current) clearTimeout(pinScaleSaveTimer.current);
    pinScaleSaveTimer.current = setTimeout(async () => {
      try {
        await apiRequest("PATCH", `/api/photos/${photoId}`, { pinScale: clamped });
      } catch (err) {
        console.error("Failed to save pin scale:", err);
      }
    }, 500);
  }, [displayedPhoto?.dbId]);

  useEffect(() => {
    if (!currentPhoto?.dbId || !pinsLoaded || skipAutoSave.current) return;
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(async () => {
      // Snapshot and clear before the async call so new deletions that happen
      // during the await are not incorrectly discarded.
      const deletedIds = [...deletedDraftClientIdsRef.current];
      deletedDraftClientIdsRef.current.clear();
      try {
        await apiRequest("PUT", `/api/photos/${currentPhoto.dbId}/draft-pins`, {
          pins: localPins.map(p => ({
            pinId: p.pinId,
            xPercent: p.x,
            yPercent: p.y,
            label: p.label,
            reelCount: p.reelCount,
            wireDetails: p.wireDetails || null,
            vendorCode: p.vendorCode || null,
            footage: p.footage || null,
            flagged: p.flagged || false,
            flagReason: p.flagReason || null,
            draftClientId: p.draftClientId || p.id,
            stickerGeometry: p.stickerGeometry || null,
          })),
          deletedClientIds: deletedIds,
        });
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", String(sessionId), "scan-results"] });
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] });
      } catch {
        // Restore pending deletes so they're retried on the next auto-save.
        for (const id of deletedIds) deletedDraftClientIdsRef.current.add(id);
      }
    }, 1000);
    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    };
  }, [localPins, currentPhoto?.dbId, pinsLoaded]);


  useEffect(() => {
    if (noteSaveTimer.current) {
      clearTimeout(noteSaveTimer.current);
      noteSaveTimer.current = null;
    }
    if (currentPhoto) {
      setPhotoNotes(currentPhoto.notes || "");
      setRotation(currentPhoto.rotation ?? 0);
    }
  }, [currentPhotoIdx, currentPhoto?.dbId]);

  const savePhotoMeta = useCallback(async (notes: string) => {
    if (!currentPhoto?.dbId) return;
    try {
      await apiRequest("PATCH", `/api/photos/${currentPhoto.dbId}`, {
        notes: notes || null,
      });
      setUploadedPhotos((prev) =>
        prev.map((p, i) =>
          i === currentPhotoIdx ? { ...p, notes } : p
        )
      );
    } catch (err) {
      console.error("Failed to save photo notes:", err);
      toast({ title: "Could not save photo notes", variant: "destructive" });
    }
  }, [currentPhoto?.dbId, currentPhotoIdx, toast]);

  const handleNotesChange = useCallback((val: string) => {
    setPhotoNotes(val);
    if (noteSaveTimer.current) clearTimeout(noteSaveTimer.current);
    noteSaveTimer.current = setTimeout(() => {
      savePhotoMeta(val);
    }, 1200);
  }, [savePhotoMeta]);

  const appendAliasToPhotoNotes = useCallback((aliasLabel: string, pinLabel: string) => {
    const tag = `Alias: ${aliasLabel} (pin ${pinLabel})`;
    setPhotoNotes(prev => {
      if (prev.includes(tag)) return prev;
      const updated = prev ? `${prev}\n${tag}` : tag;
      if (noteSaveTimer.current) clearTimeout(noteSaveTimer.current);
      noteSaveTimer.current = setTimeout(() => savePhotoMeta(updated), 1200);
      return updated;
    });
  }, [savePhotoMeta]);

  const getNextAutoSectionForAisle = useCallback((
    targetAisle: string,
    additionalRecords: readonly AutoSectionRecord[] = [],
    queuedPhotoRecords: readonly AutoSectionRecord[] = queuedPhotos,
  ) => getNextAutoSection(
    targetAisle,
    [
      ...photos,
      ...uploadedPhotos,
      ...(sessionEntries || []),
      ...queuedPhotoRecords,
      ...quickEntrySections,
      ...additionalRecords,
    ],
  ), [photos, uploadedPhotos, sessionEntries, queuedPhotos, quickEntrySections]);

  const getNextReceivingSection = useCallback(
    () => getNextAutoSectionForAisle("Receiving"),
    [getNextAutoSectionForAisle],
  );
  const handleQuickEntrySaved = useCallback((record: AutoSectionRecord) => {
    setQuickEntrySections(previous => [...previous, record]);
  }, []);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    uploadBatchCancelledRef.current = false;
    const isRec = aisle.trim().toLowerCase() === "receiving";
    const autoNumberedAisle = isAutoNumberedAisle(aisle);
    let queuedPhotosForNumbering = queuedPhotos;
    if (autoNumberedAisle && identityId) {
      try {
        await initializeOfflineQueueIdentity(identityId, identityAliases);
        queuedPhotosForNumbering = await getQueuedPhotos(sessionId, identityId);
        setQueuedPhotos(queuedPhotosForNumbering);
      } catch (error) {
        console.error("Failed to read queued photos for section numbering:", error);
        toast({
          title: "Could not check pending photo sections",
          description: error instanceof Error && error.message.includes("another open tab")
            ? "Close other app tabs and try uploading again."
            : "No photos were uploaded. Check your connection or device storage and try again.",
          variant: "destructive",
        });
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
    }
    let automaticSections: string[] = [];
    if (autoNumberedAisle) {
      try {
        automaticSections = await reserveAutoSections(
          sessionId,
          identityId ?? "",
          aisle,
          Number.parseInt(getNextAutoSectionForAisle(aisle, [], queuedPhotosForNumbering), 10),
          files.length,
        );
      } catch (error) {
        console.error("Failed to reserve automatic photo sections:", error);
        toast({
          title: "Could not check pending photo sections",
          description: error instanceof Error && error.message.includes("another open tab")
            ? "Close other app tabs and try uploading again."
            : "No photos were uploaded. Check your connection or device storage and try again.",
          variant: "destructive",
        });
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
    }

    for (const [fileIndex, file] of files.entries()) {
      if (uploadBatchCancelledRef.current) break;
      const fileKey = await directPhotoFileKey(file);
      if (uploadBatchCancelledRef.current) break;
      const registrationKey = pendingRegistrationKeysRef.current.get(fileKey)
        ?? createDirectPhotoRegistrationKey();
      pendingRegistrationKeysRef.current.set(fileKey, registrationKey);
      try {
        let result = pendingUploadResultsRef.current.get(fileKey);
        if (!result) {
          const uploadResult = await uploadFile(file);
          if (!uploadResult.success) {
            if (uploadResult.cancelled) break;
            if (uploadResult.networkError) {
              const blob = file.slice(0, file.size, file.type);
              const queueId = `photo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
              const sectionVal = autoNumberedAisle ? automaticSections[fileIndex] : "";
              await saveToQueue({
                id: queueId, registrationKey: queueId, sessionId, userId: identityId, blob,
                aisle, section: sectionVal, notes: "", isReceiving: isRec, isOnFloor: false,
                autoSection: autoNumberedAisle, autoSectionStep: 1, createdAt: Date.now(),
              });
              toast({ title: "Photo queued", description: `${file.name} will upload when back online` });
            } else {
              toast({ title: "Upload failed", description: `Could not upload ${file.name}. Please try again.`, variant: "destructive" });
            }
            continue;
          }
          result = uploadResult.data;
          pendingUploadResultsRef.current.set(fileKey, result);
        }
        const sectionVal = autoNumberedAisle ? automaticSections[fileIndex] : "";
        const res = await apiRequest("POST", `/api/sessions/${sessionId}/photos`, {
          registrationKey,
          objectStorageKey: result.objectPath,
          originalFilename: file.name,
          mimeType: file.type,
          fileSize: result.metadata?.size || file.size,
          aisle,
          section: sectionVal,
          autoSection: autoNumberedAisle,
          autoSectionStep: 1,
        });
        const savedPhoto = await res.json();
        pendingRegistrationKeysRef.current.delete(fileKey);
        pendingUploadResultsRef.current.delete(fileKey);
        const savedObjectPath = savedPhoto.objectStorageKey || result.objectPath;
        const savedPhotoView = {
          url: savedObjectPath.startsWith("/uploads/") || savedObjectPath.startsWith("/objects/")
            ? savedObjectPath
            : `/uploads/${savedObjectPath}`,
          objectPath: savedObjectPath,
          section: savedPhoto.section || "",
          aisle: savedPhoto.aisle || "",
          dbId: savedPhoto.id,
          filename: savedPhoto.originalFilename || `Photo_${savedPhoto.id}`,
          timestamp: savedPhoto.createdAt ? formatFullTimestamp(savedPhoto.createdAt, tz) : undefined,
          notes: savedPhoto.notes || "",
          isDetailShot: savedPhoto.isDetailShot || false,
          isAlternateViewpoint: savedPhoto.isAlternateViewpoint || false,
          parentPhotoId: savedPhoto.parentPhotoId || undefined,
          linkedPinLabel: savedPhoto.linkedPinLabel || undefined,
          pinScale: savedPhoto.pinScale ?? 1,
          rotation: savedPhoto.rotation ?? 0,
        };
        setUploadedPhotos((prev) => {
          const existingIndex = prev.findIndex(photo => photo.dbId === savedPhoto.id);
          if (existingIndex === -1) return [...prev, savedPhotoView];
          return prev.map((photo, index) => index === existingIndex ? savedPhotoView : photo);
        });
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString()] });
      } catch (err) {
        console.error("Photo upload error:", err);
        toast({ title: "Upload failed", description: `Error uploading ${file.name}: ${err instanceof Error ? err.message : "Unknown error"}`, variant: "destructive" });
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const lastTouchPanRef = useRef(false);
  const handleContainerClick = (e: React.MouseEvent) => {
    if (!hasFullReelAccess) return;
    if (stickerEditMode || manualStickerDraw) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isPanning || panMode) return;
    if (lastTouchPanRef.current) { lastTouchPanRef.current = false; return; }
    if (viewingNearbyIdx !== null && viewingNearbyIdx !== currentPhotoIdx) return;
    if (!pinsLoaded && !colorPickMode) return;
    if (!effectiveCanEdit && !colorPickMode) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const rawX = (e.clientX - rect.left) / rect.width;
    const rawY = (e.clientY - rect.top) / rect.height;

    if (
      rawX < AISLE_SECTION_AUTO_PIN_GUARDRAILS.leftPercent / 100 ||
      rawX > 1 - AISLE_SECTION_AUTO_PIN_GUARDRAILS.rightPercent / 100
    ) return;

    const cx = 0.5, cy = 0.5;
    let relX = rawX - cx;
    let relY = rawY - cy;

    relX /= scale;
    relY /= scale;

    relX -= panX / rect.width;
    relY -= panY / rect.height;

    const rad = -(rotation * Math.PI) / 180;
    const rotatedX = relX * Math.cos(rad) - relY * Math.sin(rad);
    const rotatedY = relX * Math.sin(rad) + relY * Math.cos(rad);

    const x = (rotatedX + cx) * 100;
    const y = (rotatedY + cy) * 100;

    if (x < 0 || x > 100 || y < 0 || y > 100) return;

    if (colorPickMode) {
      const photoId = currentPhoto?.dbId;
      if (!photoId) return;
      apiRequest("POST", `/api/photos/${photoId}/sample-pixel`, { xPercent: x, yPercent: y })
        .then(r => r.json())
        .then((data: { exact: { r: number; g: number; b: number }; avg: { r: number; g: number; b: number } }) => {
          const { r, g, b } = data.exact;
          const a = data.avg;
          // RGB → HSV (same algorithm used by detect-received)
          const rn = r / 255, gn = g / 255, bn = b / 255;
          const cmax = Math.max(rn, gn, bn);
          const cmin = Math.min(rn, gn, bn);
          const delta = cmax - cmin;
          let hue = 0;
          if (delta > 0) {
            if (cmax === rn) hue = 60 * (((gn - bn) / delta) % 6);
            else if (cmax === gn) hue = 60 * ((bn - rn) / delta + 2);
            else hue = 60 * ((rn - gn) / delta + 4);
          }
          if (hue < 0) hue += 360;
          const sat = cmax === 0 ? 0 : delta / cmax;
          const val = cmax;
          const wouldDetect =
            hue >= 90 && hue <= 160 && sat > 0.40 && val > 0.25;
          toast({
            title: `Color at (${x.toFixed(1)}%, ${y.toFixed(1)}%) — ${wouldDetect ? "✓ Green label MATCH" : "✗ No green label match"}`,
            description: `RGB (${r}, ${g}, ${b}) · 5×5 avg (${a.r}, ${a.g}, ${a.b}) · HSV H:${hue.toFixed(0)}° S:${(sat * 100).toFixed(0)}% V:${(val * 100).toFixed(0)}%  [need H:90–160° S>40% V>25%]`,
          });
        })
        .catch(() => toast({ title: "Could not sample pixel", variant: "destructive" }));
      return;
    }

    if (!effectiveCanEdit) return;

    let label: string;
    const isDetailWithPin = currentPhoto?.isDetailShot && currentPhoto?.linkedPinLabel;
    if (isDetailWithPin) {
      const existingLabels = [
        ...localPins.map(p => p.label),
        ...committedPins.map(p => p.label),
      ];
      label = generateDetailPinLabel(currentPhoto.linkedPinLabel!, existingLabels);
    } else {
      const nextNumber = globalMaxPinRef.current + 1;
      globalMaxPinRef.current = nextNumber;
      label = String(nextNumber).padStart(3, "0");
    }
    const newPin: LocalPin = {
      id: `pin-${Date.now()}`,
      x,
      y,
      label,
      reelCount: 1,
    };
    setLocalPins((prev) => [...prev, newPin]);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (stickerEditMode || manualStickerDraw) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".pin-marker")) return;
    if (!panMode && scale <= 1) return;
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, panX, panY };
    containerRef.current?.classList.add("grabbing");
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isPanning) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    const rawX = panStart.current.panX + dx / scale;
    const rawY = panStart.current.panY + dy / scale;
    const clamped = clampPan(rawX, rawY, scale);
    setPanX(clamped.x);
    setPanY(clamped.y);
  }, [isPanning, scale, clampPan]);

  const handleMouseUp = useCallback(() => {
    setIsPanning(false);
    containerRef.current?.classList.remove("grabbing");
  }, []);

  useEffect(() => {
    if (isPanning) {
      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
      return () => {
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
      };
    }
  }, [isPanning, handleMouseMove, handleMouseUp]);

  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const panXRef = useRef(panX);
  panXRef.current = panX;
  const panYRef = useRef(panY);
  panYRef.current = panY;

  const zoomAtPoint = useCallback((clientX: number, clientY: number, newScale: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const oldScale = scaleRef.current;
    if (newScale === oldScale) return;
    const cursorX = (clientX - rect.left) / rect.width - 0.5;
    const cursorY = (clientY - rect.top) / rect.height - 0.5;
    const adjX = panXRef.current + cursorX * (1 / newScale - 1 / oldScale) * rect.width;
    const adjY = panYRef.current + cursorY * (1 / newScale - 1 / oldScale) * rect.height;
    const clamped = clampPan(adjX, adjY, newScale);
    setScale(newScale);
    setPanX(clamped.x);
    setPanY(clamped.y);
  }, [clampPan]);

  const zoomAtPointRef = useRef(zoomAtPoint);
  zoomAtPointRef.current = zoomAtPoint;

  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      const el = containerRef.current;
      if (!el) return;
      if (!el.contains(e.target as Node)) return;
      const target = e.target as HTMLElement;
      if (target.closest(".photo-scroll-strip") || target.closest(".photo-overlay-controls")) return;
      e.preventDefault();
      e.stopPropagation();
      const oldScale = scaleRef.current;
      const delta = e.ctrlKey ? -e.deltaY * 0.01 : (e.deltaY < 0 ? 0.2 : -0.2);
      const newScale = Math.min(12, Math.max(1, oldScale + delta));
      zoomAtPointRef.current(e.clientX, e.clientY, newScale);
    };

    const onGestureStart = (e: Event) => {
      const el = containerRef.current;
      if (el && el.contains(e.target as Node)) e.preventDefault();
    };
    const onGestureChange = (e: Event) => {
      const el = containerRef.current;
      if (el && el.contains(e.target as Node)) e.preventDefault();
    };

    document.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("gesturestart", onGestureStart, { passive: false } as any);
    document.addEventListener("gesturechange", onGestureChange, { passive: false } as any);
    return () => {
      document.removeEventListener("wheel", onWheel);
      document.removeEventListener("gesturestart", onGestureStart);
      document.removeEventListener("gesturechange", onGestureChange);
    };
  }, []);

  const pinchRef = useRef<{ dist: number; midX: number; midY: number; scale: number } | null>(null);
  const touchPanRef = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  const panModeRef = useRef(panMode);
  panModeRef.current = panMode;

  const onPanStateChangeRef = useRef(onPanStateChange);
  useEffect(() => { onPanStateChangeRef.current = onPanStateChange; }, [onPanStateChange]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        touchPanRef.current = null;
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        pinchRef.current = {
          dist: Math.hypot(dx, dy),
          midX: (e.touches[0].clientX + e.touches[1].clientX) / 2,
          midY: (e.touches[0].clientY + e.touches[1].clientY) / 2,
          scale: scaleRef.current,
        };
        onPanStateChangeRef.current?.(true);
      } else if (e.touches.length === 1 && (panModeRef.current || scaleRef.current > 1)) {
        if ((e.target as HTMLElement).closest(".pin-marker")) return;
        e.preventDefault();
        touchPanRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          panX: panXRef.current,
          panY: panYRef.current,
          moved: false,
        };
        onPanStateChangeRef.current?.(true);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const dist = Math.hypot(dx, dy);
        const ratio = dist / pinchRef.current.dist;
        const newScale = Math.min(12, Math.max(1, pinchRef.current.scale * ratio));
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        zoomAtPoint(midX, midY, newScale);
      } else if (e.touches.length === 1 && touchPanRef.current) {
        e.preventDefault();
        const dx = e.touches[0].clientX - touchPanRef.current.x;
        const dy = e.touches[0].clientY - touchPanRef.current.y;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) touchPanRef.current.moved = true;
        const rawX = touchPanRef.current.panX + dx / scaleRef.current;
        const rawY = touchPanRef.current.panY + dy / scaleRef.current;
        const clamped = clampPan(rawX, rawY, scaleRef.current);
        setPanX(clamped.x);
        setPanY(clamped.y);
      }
    };

    const onTouchEnd = () => {
      if (touchPanRef.current?.moved) {
        lastTouchPanRef.current = true;
      }
      pinchRef.current = null;
      touchPanRef.current = null;
      onPanStateChangeRef.current?.(false);
    };

    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      onPanStateChangeRef.current?.(false);
    };
  }, [zoomAtPoint, clampPan]);

  const screenToImagePercent = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const rawX = (clientX - rect.left) / rect.width;
    const rawY = (clientY - rect.top) / rect.height;
    const cx = 0.5, cy = 0.5;
    let relX = rawX - cx;
    let relY = rawY - cy;
    relX /= scale;
    relY /= scale;
    relX -= panX / rect.width;
    relY -= panY / rect.height;
    const rad = -(rotation * Math.PI) / 180;
    const rX = relX * Math.cos(rad) - relY * Math.sin(rad);
    const rY = relX * Math.sin(rad) + relY * Math.cos(rad);
    const x = Math.max(0, Math.min(100, (rX + cx) * 100));
    const y = Math.max(0, Math.min(100, (rY + cy) * 100));
    return { x, y };
  }, [scale, panX, panY, rotation]);

  const startPinDrag = useCallback((e: React.MouseEvent | React.TouchEvent, pinId: string) => {
    if (!hasFullReelAccess) return;
    e.preventDefault();
    e.stopPropagation();
    if (localPinsRef.current.find(pin => pin.id === pinId)?.stickerGeometry) {
      toast({ title: "Move the sticker box instead", description: "Use Edit Sticker Boxes to keep the calibrated pin and reading square aligned." });
      return;
    }
    const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
    const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
    dragRef.current = { isDragging: true, pinId, startX: clientX, startY: clientY, moved: false };

    const moveHandler = (ev: MouseEvent | TouchEvent) => {
      if (!dragRef.current.isDragging) return;
      ev.preventDefault();
      const cx = "touches" in ev ? (ev as TouchEvent).touches[0].clientX : (ev as MouseEvent).clientX;
      const cy = "touches" in ev ? (ev as TouchEvent).touches[0].clientY : (ev as MouseEvent).clientY;
      if (Math.abs(cx - dragRef.current.startX) > 3 || Math.abs(cy - dragRef.current.startY) > 3) {
        dragRef.current.moved = true;
      }
      const pos = screenToImagePercent(cx, cy);
      if (!pos) return;
      const marker = document.querySelector(`[data-pin-id="${pinId}"]`) as HTMLElement;
      if (marker) {
        marker.classList.add("dragging");
        marker.style.left = `${pos.x}%`;
        marker.style.top = `${pos.y}%`;
      }
    };

    const endHandler = (ev: MouseEvent | TouchEvent) => {
      if (!dragRef.current.isDragging) return;
      const cx = "changedTouches" in ev ? (ev as TouchEvent).changedTouches[0].clientX : (ev as MouseEvent).clientX;
      const cy = "changedTouches" in ev ? (ev as TouchEvent).changedTouches[0].clientY : (ev as MouseEvent).clientY;
      const pos = screenToImagePercent(cx, cy);
      const marker = document.querySelector(`[data-pin-id="${pinId}"]`) as HTMLElement;
      if (marker) marker.classList.remove("dragging");

      if (pos && dragRef.current.moved) {
        justDraggedRef.current = true;
        skipAutoSave.current = false;
        setLocalPins((prev) =>
          prev.map((p) => p.id === pinId ? { ...p, x: pos.x, y: pos.y } : p)
        );
      }
      dragRef.current = { isDragging: false, pinId: null, startX: 0, startY: 0, moved: false };
      document.removeEventListener("mousemove", moveHandler);
      document.removeEventListener("mouseup", endHandler);
      document.removeEventListener("touchmove", moveHandler);
      document.removeEventListener("touchend", endHandler);
    };

    document.addEventListener("mousemove", moveHandler);
    document.addEventListener("mouseup", endHandler);
    document.addEventListener("touchmove", moveHandler, { passive: false });
    document.addEventListener("touchend", endHandler);
  }, [screenToImagePercent, toast, hasFullReelAccess]);

  const openRelabel = useCallback((pinId: string) => {
    if (!hasFullReelAccess) return;
    const localPin = localPins.find((p) => p.id === pinId);
    if (localPin) {
      setRelabelPinId(pinId);
      setRelabelValue(localPin.label);
      setRelabelIsCommitted(false);
      return;
    }
    const committed = committedPins.find((p) => p.id === pinId);
    if (committed) {
      const matchedEntry = committed.entryId && sessionEntries ? sessionEntries.find(e => e.id === committed.entryId) : null;
      const rc = matchedEntry?.reelCount && matchedEntry.reelCount > 0 ? matchedEntry.reelCount : (committed.reelCount || 1);
      const totalFt = matchedEntry?.footage != null ? Number(matchedEntry.footage) : null;
      const perReelFt = totalFt !== null ? totalFt / rc : null;
      committedOriginalPerReelFeet.current = perReelFt;
      committedOriginalReelCount.current = rc;
      committedEditedFeet.current = undefined;
      setEditingCommittedPinId(pinId);
      setCommittedEditState({
        label: committed.label,
        wireDetails: matchedEntry?.reelTag || matchedEntry?.wireType || "",
        vendorCode: matchedEntry?.manufacturer || "",
        footage: perReelFt !== null ? String(toDisplayUnit(perReelFt, currentUnit)) : "",
        reelCount: String(rc),
      });
      setCommittedCatalogSuggestions([]);
      setShowCommittedCatalogSuggestions(false);
    }
  }, [localPins, committedPins, sessionEntries, currentUnit, hasFullReelAccess]);

  useEffect(() => {
    if (!editingCommittedPinId) return;
    const feet = committedEditedFeet.current !== undefined
      ? committedEditedFeet.current
      : committedOriginalPerReelFeet.current;
    setCommittedEditState(s => ({ ...s, footage: feet === null ? "" : String(toDisplayUnit(feet, currentUnit)) }));
  }, [currentUnit, editingCommittedPinId]);

  const applyRelabel = useCallback(async () => {
    if (!relabelPinId || !relabelValue.trim()) return;
    const newLabel = relabelValue.trim();
    if (relabelIsCommitted) {
      const pin = committedPins.find((p) => p.id === relabelPinId);
      if (pin?.dbId) {
        try {
          await apiRequest("PATCH", `/api/pins/${pin.dbId}`, { label: newLabel });
          setCommittedPins((prev) =>
            prev.map((p) => p.id === relabelPinId ? { ...p, label: newLabel } : p)
          );
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
        } catch {
        }
      }
    } else {
      setLocalPins((prev) =>
        prev.map((p) => p.id === relabelPinId ? { ...p, label: newLabel } : p)
      );
    }
    setRelabelPinId(null);
    setRelabelValue("");
    setRelabelIsCommitted(false);
  }, [relabelPinId, relabelValue, relabelIsCommitted, committedPins, sessionId]);

  const applyCommittedCatalogMatch = useCallback((match: ParsedCatalogEntry) => {
    if (match.footage != null) committedEditedFeet.current = match.footage;
    setCommittedEditState(s => {
      const updates: Partial<typeof s> = { wireDetails: match.catalog };
      if (match.vendor) updates.vendorCode = match.vendor;
      if (match.footage != null) {
        updates.footage = String(toDisplayUnit(match.footage, currentUnit));
      }
      return { ...s, ...updates };
    });
    setCommittedCatalogSuggestions([]);
    setShowCommittedCatalogSuggestions(false);
  }, [currentUnit]);

  const saveCommittedPinEdit = useCallback(async () => {
    if (!editingCommittedPinId) return;
    const pin = committedPins.find(p => p.id === editingCommittedPinId);
    if (!pin?.dbId) return;
    const newLabel = committedEditState.label.trim();
    const parsedReelCount = committedEditState.reelCount ? parseInt(committedEditState.reelCount) : 1;

    try {
      if (newLabel && newLabel !== pin.label) {
        await apiRequest("PATCH", `/api/pins/${pin.dbId}`, { label: newLabel });
        setCommittedPins(prev => prev.map(p => p.id === editingCommittedPinId ? { ...p, label: newLabel } : p));
      }
      if (pin.entryId) {
        const safeReelCount = parsedReelCount > 0 ? parsedReelCount : 1;
        await apiRequest("PATCH", `/api/entries/${pin.entryId}`, {
          reelTag: committedEditState.wireDetails || undefined,
          manufacturer: committedEditState.vendorCode || undefined,
          ...committedPinFootagePatch(
            committedEditedFeet.current,
            safeReelCount,
            committedOriginalPerReelFeet.current,
            committedOriginalReelCount.current,
          ),
          reelCount: safeReelCount,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      setEditingCommittedPinId(null);
      toast({ title: "Saved", description: "Pin details updated." });
      onPinDataChanged?.();
    } catch {
      toast({ title: "Save failed", variant: "destructive" });
    }
  }, [editingCommittedPinId, committedPins, committedEditState, currentUnit, sessionId, toast, onPinDataChanged]);

  const updatePinField = useCallback((pinId: string, field: keyof LocalPin, value: any) => {
    skipAutoSave.current = false;
    setLocalPins((prev) =>
      prev.map((p) => {
        if (p.id !== pinId) return p;
        const updates: Partial<LocalPin> = { [field]: value };
        if (field === "wireDetails") {
          const derived = deriveVendorCode(String(value || ""));
          if (derived) updates.vendorCode = derived;
        }
        return { ...p, ...updates };
      })
    );
  }, []);

  const doFlagPin = useCallback((pinId: string, flagged: boolean, flagReason?: string) => {
    const beforePins = localPinsRef.current;
    const afterPins = beforePins.map(p =>
      p.id === pinId
        ? { ...p, flagged, flagReason: flagged ? (flagReason ?? p.flagReason) : undefined }
        : p
    );
    if (onPushUndo && currentPhoto?.dbId) {
      const toWire = (arr: typeof beforePins) => arr.map(p => ({
        pinId: p.pinId,
        xPercent: p.x, yPercent: p.y, label: p.label,
        reelCount: p.reelCount, wireDetails: p.wireDetails || null,
        vendorCode: p.vendorCode || null, footage: p.footage || null,
        flagged: p.flagged || false, flagReason: p.flagReason || null,
        draftClientId: p.draftClientId || p.id,
        stickerGeometry: p.stickerGeometry || null,
      }));
      onPushUndo({
        type: "restore-draft-pins",
        sessionId,
        entityId: currentPhoto.dbId,
        data: { photoId: currentPhoto.dbId, pins: toWire(afterPins) },
        previousData: { photoId: currentPhoto.dbId, pins: toWire(beforePins) },
      });
    }
    updatePinField(pinId, "flagged", flagged);
    if (flagged && flagReason) updatePinField(pinId, "flagReason", flagReason);
    if (!flagged) updatePinField(pinId, "flagReason", undefined);
    let consumed = false;
    toast({
      title: flagged ? "Pin flagged" : "Flag removed",
      action: onTriggerUndoRef.current
        ? <ToastAction altText="Undo" onClick={(e) => { if (consumed) return; consumed = true; (e.currentTarget as HTMLButtonElement).disabled = true; onTriggerUndoRef.current?.(); }}>Undo</ToastAction>
        : undefined,
    });
  }, [onPushUndo, currentPhoto?.dbId, sessionId, updatePinField, toast]);


  const deleteCommittedPin = useCallback(async (pin: { id: string; dbId?: number; x?: number; y?: number; label?: string; reelCount?: number; entryId?: number; flagged?: boolean; updatedAt?: string | Date }) => {
    if (!hasFullReelAccess) return;
    if (pin.dbId) {
      try {
        await apiRequest("DELETE", `/api/pins/${pin.dbId}`);
        if (onPushUndo && currentPhoto?.dbId) {
          const pinToken: string | undefined = pin.updatedAt
            ? (pin.updatedAt instanceof Date ? pin.updatedAt.toISOString() : new Date(pin.updatedAt as unknown as string).toISOString())
            : undefined;
          onPushUndo({
            type: "delete-pin",
            sessionId,
            entityId: pin.dbId,
            data: { photoId: currentPhoto.dbId },
            previousData: {
              xPercent: pin.x,
              yPercent: pin.y,
              label: pin.label,
              reelCount: pin.reelCount,
              entryId: pin.entryId,
              flagged: pin.flagged || false,
            },
            serverUpdatedAt: pinToken,
          });
        }
      } catch {
        toast({ title: "Failed to delete pin", variant: "destructive" });
        return;
      }
      let consumed = false;
      toast({
        title: "Pin deleted",
        action: onTriggerUndoRef.current
          ? <ToastAction altText="Undo" onClick={(e) => { if (consumed) return; consumed = true; (e.currentTarget as HTMLButtonElement).disabled = true; onTriggerUndoRef.current?.(); }}>Undo</ToastAction>
          : undefined,
      });
    }
    setCommittedPins(prev => prev.filter(p => p.id !== pin.id));
    queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
  }, [toast, sessionId, onPushUndo, currentPhoto?.dbId, hasFullReelAccess]);

  const applyAutoFill = useCallback((pinId: string) => {
    const pin = localPinsRef.current.find(p => p.id === pinId);
    if (!pin?.wireDetails) return;
    const normalized = pin.wireDetails.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const matches = lookupCatalog(pin.wireDetails, userParsedCatalog);
    if (matches.length === 0) return;
    const exactMatch = matches.find(m => m.catalog === normalized || m.aliasLabel === normalized);
    const match = exactMatch || (matches.length === 1 ? matches[0] : null);
    if (!match) {
      toast({ title: "Ambiguous catalog entry", description: "Multiple matches found — select one from the dropdown.", variant: "destructive" });
      return;
    }
    updatePinField(pinId, "wireDetails", match.catalog);
    if (!pin.vendorCode && match.vendor) updatePinField(pinId, "vendorCode", match.vendor);
    if (match.footage) updatePinField(pinId, "footage", match.footage);
    if (match.aliasLabel) {
      updatePinField(pinId, "aliasUsed", match.aliasLabel);
      appendAliasToPhotoNotes(match.aliasLabel, pin.label);
    }
  }, [updatePinField, appendAliasToPhotoNotes, userParsedCatalog]);

  const clearRow = useCallback((pinId: string) => {
    setLocalPins((prev) =>
      prev.map((p) =>
        p.id === pinId
          ? { ...p, wireDetails: undefined, vendorCode: undefined, footage: undefined, reelCount: 1, aliasUsed: undefined }
          : p
      )
    );
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const { placeholderId, realId, sessionId: eventSessionId, pinId } = (
        event as CustomEvent<{
          placeholderId: number;
          realId: number;
          sessionId: number;
          pinId?: number;
        }>
      ).detail;
      if (eventSessionId !== sessionId) return;
      setCommittedPins((prev) => prev.map((pin) =>
        pin.entryId === placeholderId
          ? { ...pin, entryId: realId, dbId: pinId ?? pin.dbId }
          : pin,
      ));
    };
    window.addEventListener("reelcounter:entry-synced", handler);
    return () => window.removeEventListener("reelcounter:entry-synced", handler);
  }, [sessionId]);

  const createEntries = useMutation({
    mutationFn: async ({ overwrite = false }: { overwrite?: boolean } = {}) => {
      const allPins = [...localPinsRef.current];
      const pinsToCommit = allPins.filter(p => p.wireDetails && p.wireDetails.trim().length > 0 && p.footage && p.footage > 0 && !p.flagged);
      if (pinsToCommit.length === 0) {
        const withDetails = allPins.filter(p => p.wireDetails && p.wireDetails.trim().length > 0 && !p.flagged);
        if (withDetails.length > 0 && withDetails.some(p => !p.footage || p.footage <= 0)) {
          throw new Error("All pins with catalog entries are missing footage. Fill in footage before committing.");
        }
        const flaggedWithDetails = allPins.filter(p => p.wireDetails && p.wireDetails.trim().length > 0 && p.flagged);
        if (flaggedWithDetails.length > 0) {
          throw new Error(`${flaggedWithDetails.length} pin(s) with catalog entries are flagged for re-shoot. Unflag them first to commit.`);
        }
        return { successful: [], errors: [] };
      }
      if (overwrite) {
        const conflicting = committedPins.filter(cp => pinsToCommit.some(p => p.label === cp.label));
        for (const cp of conflicting) {
          if (cp.entryId) {
            try { await apiRequest("DELETE", `/api/entries/${cp.entryId}`); } catch (err) {
              console.error(`Failed to delete conflicting entry ${cp.entryId}:`, err);
            }
          }
        }
      }
      const isDetail = currentPhoto?.isDetailShot || false;
      const parentPhoto = isDetail && currentPhoto?.parentPhotoId
        ? uploadedPhotos.find(p => p.dbId === currentPhoto.parentPhotoId)
        : undefined;
      const entryAisle = isDetail && parentPhoto?.aisle ? parentPhoto.aisle : (currentPhoto?.aisle || aisle || "");
      const entrySection = currentPhoto?.section || parentPhoto?.section || "";
      const entryPhotoId = isDetail && parentPhoto?.dbId ? parentPhoto.dbId : currentPhoto?.dbId;
      const pinPhotoId = currentPhoto?.dbId;
      const errors: string[] = [];
      const totalEntries = pinsToCommit.length;
      let completed = 0;
      setBatchProgress({ current: 0, total: totalEntries, errors: [] });

      const withRetry = async <T,>(fn: () => Promise<T>, retries = 2, delay = 500): Promise<T> => {
        for (let attempt = 0; attempt <= retries; attempt++) {
          try { return await fn(); }
          catch (e) { if (attempt === retries) throw e; await new Promise(r => setTimeout(r, delay)); }
        }
        throw new Error("unreachable");
      };

      for (const pin of pinsToCommit) {
        try {
          const reelLabel = pin.wireDetails || `Pin ${pin.label}`;
          const totalFootage = pin.footage ? pin.footage * pin.reelCount : undefined;
          const noteParts: string[] = [];
          if (isDetail) noteParts.push(`From detail shot: ${currentPhoto?.filename || "detail"}`);
          if (pin.aliasUsed) noteParts.push(`Alias: ${pin.aliasUsed}`);
          const operationId = createEntryOperationId();
          const pinCommit = pinPhotoId ? {
            photoId: pinPhotoId,
            draftClientId: pin.draftClientId || pin.id,
            xPercent: pin.x,
            yPercent: pin.y,
            label: pin.label,
            reelCount: pin.reelCount,
            wireDetails: pin.wireDetails || null,
            vendorCode: pin.vendorCode || null,
            footage: pin.footage || null,
            flagged: false,
            flagReason: null,
          } : undefined;
          const { entry } = await withRetry(async () => {
            return await createEntryWithOfflineFallback(sessionId, {
              aisle: entryAisle,
              section: entrySection,
              position: pin.label != null ? String(pin.label) : "",
              reelTag: reelLabel,
              manufacturer: pin.vendorCode || undefined,
              footage: totalFootage,
              reelCount: pin.reelCount,
              photoId: entryPhotoId || undefined,
              notes: noteParts.length > 0 ? noteParts.join(" | ") : undefined,
              ...(pinCommit ? { pinCommit } : {}),
            }, identityId, operationId);
          });
          if (typeof entry.committedPinId === "number") {
            (pin as any)._dbPinId = entry.committedPinId;
          }
          (pin as any)._entryId = entry.id;
          completed++;
          setBatchProgress({ current: completed, total: totalEntries, errors });
        } catch (commitErr: any) {
          const commitErrMsg: string = commitErr?.message || "";
          if (commitErrMsg === "pin-label-taken") {
            errors.push(`${pin.label} (label already taken)`);
          } else {
            errors.push(`Pin ${pin.label}`);
          }
          setBatchProgress({ current: completed, total: totalEntries, errors });
        }
      }
      const successfulPins = pinsToCommit.filter(p => (p as any)._entryId);
      const committedSet = new Set(successfulPins.map(p => p.id));
      const remainingDraftPins = allPins.filter(p => !committedSet.has(p.id));
      if (pinPhotoId) {
        try {
          await apiRequest("PUT", `/api/photos/${pinPhotoId}/draft-pins`, {
            pins: remainingDraftPins.map(p => ({
              pinId: p.pinId,
              xPercent: p.x,
              yPercent: p.y,
              label: p.label,
              reelCount: p.reelCount,
              wireDetails: p.wireDetails || null,
              vendorCode: p.vendorCode || null,
              footage: p.footage || null,
              flagged: p.flagged || false,
              flagReason: p.flagReason || null,
              draftClientId: p.draftClientId || p.id,
              stickerGeometry: p.stickerGeometry || null,
            })),
            deletedClientIds: [...deletedDraftClientIdsRef.current],
          });
          deletedDraftClientIdsRef.current.clear();
        } catch (err) {
          console.error("Failed to save remaining draft pins after commit:", err);
        }
      }
      return { successful: successfulPins, errors };
    },
    onSuccess: ({ successful, errors: commitErrors }, variables) => {
      if (successful.length === 0 && commitErrors.length === 0) {
        toast({ title: "No pins have catalog details entered yet" });
        return;
      }
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] });
      if (successful.length > 0) {
        const totalCreated = successful.reduce((sum, pin) => sum + pin.reelCount, 0);
        const committedIds = new Set(successful.map(p => p.id));
        const skippedNoFootage = localPinsRef.current.filter(p => p.wireDetails && p.wireDetails.trim().length > 0 && (!p.footage || p.footage <= 0) && !p.flagged && !committedIds.has(p.id)).length;
        const overwrittenLabels = variables?.overwrite ? new Set(successful.map(p => p.label)) : new Set<string>();
        setCommittedPins(prev => [
          ...prev.filter(cp => !overwrittenLabels.has(cp.label)),
          ...successful.map(p => ({
            id: `committed-${p.id}-${Date.now()}`,
            dbId: (p as any)._dbPinId as number | undefined,
            x: p.x,
            y: p.y,
            label: p.label,
            reelCount: p.reelCount,
            entryId: (p as any)._entryId as number | undefined,
            parentPinId: p.parentPinId ?? null,
            flagged: p.flagged || false,
          })),
        ]);
        setLocalPins(prev => prev.filter(p => !committedIds.has(p.id)));
        setSelectedPinId(prev => prev && committedIds.has(prev) ? null : prev);
        const parts: string[] = [`Created ${totalCreated} entries from ${successful.length} pins`];
        if (commitErrors.length > 0) parts.push(`${commitErrors.length} failed: ${commitErrors.join(", ")}`);
        if (skippedNoFootage > 0) parts.push(`${skippedNoFootage} skipped (missing footage)`);
        toast({ title: parts.join(". ") + ".", variant: commitErrors.length > 0 || skippedNoFootage > 0 ? "destructive" : "default" });
      } else if (commitErrors.length > 0) {
        toast({ title: `All ${commitErrors.length} pins failed to commit: ${commitErrors.join(", ")}`, variant: "destructive" });
      }
      setBatchProgress(null);
    },
    onError: (error: Error) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
      toast({ title: error.message, variant: "destructive" });
      batchProgressTimer.current = setTimeout(() => setBatchProgress(null), 3000);
    },
  });

  const openParentPinPickerForDraft = useCallback(async (pin: LocalPin) => {
    if (!hasFullReelAccess || !currentPhoto?.dbId || !currentPhoto.isDetailShot || !currentPhoto.parentPhotoId) return;
    let resolvedDbId = pin.pinId;
    if (!resolvedDbId) {
      try {
        if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
        const allDrafts = localPinsRef.current;
        const res = await apiRequest("PUT", `/api/photos/${currentPhoto.dbId}/draft-pins`, {
          pins: allDrafts.map(p => ({
            pinId: p.pinId,
            xPercent: p.x,
            yPercent: p.y,
            label: p.label,
            reelCount: p.reelCount,
            wireDetails: p.wireDetails || null,
            vendorCode: p.vendorCode || null,
            footage: p.footage || null,
            flagged: p.flagged || false,
            flagReason: p.flagReason || null,
            draftClientId: p.draftClientId || p.id,
            stickerGeometry: p.stickerGeometry || null,
          })),
          deletedClientIds: [...deletedDraftClientIdsRef.current],
        });
        const saved: Pin[] = await res.json();
        deletedDraftClientIdsRef.current.clear();
        const clientKey = pin.draftClientId || pin.id;
        const match = saved.find(s => s.draftClientId === clientKey || (s.label && s.label === pin.label));
        if (match) {
          resolvedDbId = match.id;
          setLocalPins(prev => prev.map(p => {
            const k = p.draftClientId || p.id;
            const found = saved.find(s => s.draftClientId === k);
            return found ? { ...p, pinId: found.id, parentPinId: found.parentPinId ?? null } : p;
          }));
        }
      } catch {
        toast({ title: "Could not save draft pin before linking", variant: "destructive" });
        return;
      }
    }
    if (!resolvedDbId) {
      toast({ title: "Pin must be saved before linking", variant: "destructive" });
      return;
    }
    setLinkingChildPin({
      id: pin.id,
      dbId: resolvedDbId,
      label: pin.label,
      isCommitted: false,
      parentPinId: pin.parentPinId ?? null,
      wireDetails: pin.wireDetails,
      vendorCode: pin.vendorCode,
      footage: pin.footage,
      reelCount: pin.reelCount,
    });
  }, [hasFullReelAccess, currentPhoto?.dbId, currentPhoto?.isDetailShot, currentPhoto?.parentPhotoId, toast]);

  const handleParentPinLinked = useCallback(async (change?: { pinId: number; previousParentPinId: number | null; parentPinId: number | null; deletedEntryId?: number | null }) => {
    if (
      change &&
      change.previousParentPinId !== change.parentPinId &&
      change.deletedEntryId == null
    ) {
      onPushUndo?.({
        type: "update-pin-parent-link",
        sessionId,
        entityId: change.pinId,
        data: { parentPinId: change.parentPinId },
        previousData: { parentPinId: change.previousParentPinId },
      });
    }
    if (currentPhoto?.dbId) {
      invalidatePinFetch(currentPhoto.dbId);
      try {
        const res = await apiRequest("GET", `/api/photos/${currentPhoto.dbId}/pins`);
        const dbPins: Pin[] = await res.json();
        pinFetchCache.current.set(currentPhoto.dbId, dbPins);
        applyPins(dbPins);
      } catch {
        setPinLoadKey(k => k + 1);
      }
    }
    if (currentPhoto?.parentPhotoId) {
      invalidatePinFetch(currentPhoto.parentPhotoId);
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] }),
    ]);
    onPinDataChanged?.();
  }, [currentPhoto?.dbId, currentPhoto?.parentPhotoId, applyPins, sessionId, onPinDataChanged, onPushUndo]);

  const handleCommitClick = useCallback(() => {
    if (!pinsLoaded) return;
    const allPins = [...localPinsRef.current];
    const pinsToCommit = allPins.filter(p => p.wireDetails && p.wireDetails.trim().length > 0 && p.footage && p.footage > 0 && !p.flagged);
    if (!currentPhoto?.isDetailShot && currentPhoto?.dbId) {
      const warnedLabels = pinsToCommit
        .filter(p => pinBlueShadeResolver.isParentPinLinked(currentPhoto.dbId!, { id: p.pinId, label: p.label }) && !dismissedDetailWarn.current.has(p.label))
        .map(p => p.label);
      if (warnedLabels.length > 0) {
        setDetailWarnLabels(warnedLabels);
        return;
      }
    }
    const conflicts = committedPins
      .filter(cp => pinsToCommit.some(p => p.label === cp.label))
      .map(cp => ({ label: cp.label, entryId: cp.entryId, dbPinId: cp.dbId }));
    if (conflicts.length > 0) {
      if (!hasFullReelAccess) {
        toast({
          title: "Pin labels conflict",
          description: "Resolve pin-label conflicts on a tablet or desktop screen (768px+).",
          variant: "destructive",
        });
        return;
      }
      setConflictDialog({ conflicts, pinsToCommit });
    } else {
      createEntries.mutate({});
    }
  }, [committedPins, createEntries, currentPhoto?.isDetailShot, currentPhoto?.dbId, pinBlueShadeResolver, pinsLoaded, hasFullReelAccess, toast]);

  const resetView = () => {
    setScale(1);
    setPanX(0);
    setPanY(0);
  };

  const jumpToEnteredLocation = async (enteredAisle: string, enteredSection: string) => {
    const orderedPhotos = uploadedPhotos
      .map((photo, index) => ({ photo, index }))
      .sort((a, b) => {
        const aisleA = (a.photo.aisle || "").toLowerCase();
        const aisleB = (b.photo.aisle || "").toLowerCase();
        if (aisleA !== aisleB) return aisleA.localeCompare(aisleB);
        const sectionA = parseInt(a.photo.section || "0", 10) || 0;
        const sectionB = parseInt(b.photo.section || "0", 10) || 0;
        if (sectionA !== sectionB) return sectionA - sectionB;
        return (a.photo.dbId || 0) - (b.photo.dbId || 0);
      });
    const otherPhotos = orderedPhotos.filter(({ index }) => index !== currentPhotoIdx);
    if (otherPhotos.length === 0) return;

    const exactMatch = otherPhotos.find(({ photo }) =>
      photo.aisle === enteredAisle && photo.section === enteredSection
    );
    const compareLocationToInput = (photo: typeof uploadedPhotos[number]) => {
      const aisleOrder = (photo.aisle || "").toLowerCase()
        .localeCompare((enteredAisle || "").toLowerCase());
      if (aisleOrder !== 0) return aisleOrder;
      const photoSection = parseInt(photo.section || "0", 10) || 0;
      const enteredSectionOrder = parseInt(enteredSection || "0", 10) || 0;
      return photoSection - enteredSectionOrder;
    };
    const target = exactMatch
      ?? otherPhotos.find(({ photo }) => compareLocationToInput(photo) > 0)
      ?? otherPhotos[0];

    await flushSavePins();
    skipAutoSave.current = true;
    setLocalPins([]);
    setViewingNearbyIdx(null);
    setCurrentPhotoIdx(target.index);
    resetView();
  };

  const navigateToNextIncomplete = async () => {
    if (!incompletePinsData || incompletePinsData.length === 0) return;
    const incompletePhotoIds = new Set(incompletePinsData.map(d => d.photoId));
    for (let offset = 1; offset <= uploadedPhotos.length; offset++) {
      const idx = (currentPhotoIdx + offset) % uploadedPhotos.length;
      if (idx === currentPhotoIdx) continue;
      const photo = uploadedPhotos[idx];
      if (photo?.dbId && incompletePhotoIds.has(photo.dbId)) {
        await flushSavePins();
        skipAutoSave.current = true;
        setLocalPins([]);
        setViewingNearbyIdx(null);
        setCurrentPhotoIdx(idx);
        resetView();
        setTimeout(() => {
          pinTableRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 400);
        return;
      }
    }
    toast({ title: "Last remaining entry", description: "This is the only uncommitted reel — use Add Reel(s) from Image to commit it." });
  };

  const scrollInputIntoView = useCallback((el: HTMLElement) => {
    const fixedOffset = 53 + previewHeight + 8;
    const rect = el.getBoundingClientRect();
    if (rect.top < fixedOffset) {
      const scrollTop = window.scrollY + rect.top - fixedOffset;
      window.scrollTo({ top: scrollTop, behavior: "smooth" });
    }
  }, [previewHeight]);

  const refreshPhotoMode = async () => {
    const sessionRefreshKeys = new Set(["photos", "pins", "entries", "incomplete-pins"]);
    const sharedRefreshKeys = new Set(["/api/settings", "/api/wire-catalogs", "/api/shared-wire-catalogs"]);
    await queryClient.refetchQueries({
      type: "active",
      predicate: ({ queryKey }) => {
        if (!isGuest && sharedRefreshKeys.has(String(queryKey[0])) && queryKey.length === 1) return true;
        if (queryKey[0] !== "/api/sessions" || queryKey[1] !== sessionId.toString()) return false;
        if (queryKey.length === 2) return true;
        return queryKey.length === 3 && sessionRefreshKeys.has(String(queryKey[2]));
      },
    }, { throwOnError: true });
    if (currentPhoto?.dbId && !autoSaveTimer.current && deletedDraftClientIdsRef.current.size === 0) {
      invalidatePinFetch(currentPhoto.dbId);
      setPinLoadKey((k) => k + 1);
    }
  };

  const photoModeRefreshDisabled = Boolean(
    refreshDisabled ||
    isUploading ||
    isPanning ||
    panMode ||
    scale > 1 ||
    editingCommittedPinId !== null ||
    relabelPinId !== null ||
    flagPopoverPinId !== null ||
    conflictDialog !== null ||
    showQuickEntry ||
    stickerScanActive ||
    stickerQueueLoading ||
    stickerConfirmOpen ||
    autoPinActive ||
    autoPinQueueLoading ||
    autoPinConfirmOpen ||
    isDetectingReceived ||
    stickerEditMode ||
    manualStickerDraw ||
    colorPickMode ||
    batchProgress !== null ||
    customCodePinId !== null ||
    photoInputValue !== null
  );

  return (
    <PullToRefresh
      onRefresh={refreshPhotoMode}
      disabled={photoModeRefreshDisabled}
      testId="button-refresh-photo"
    >
    <div className="rounded-lg border border-blue-500 sm:!border-blue-600/50 bg-[hsl(210_10%_96%)] dark:bg-[hsl(215_10%_13%)] p-4 overflow-hidden">
      <div className="space-y-4 min-w-0">
      <SharedWireCatalogStatus error={sharedError} retry={retryShared} />
      {reviewFlagContext && (
        <div
          className="rounded-md border border-yellow-600/50 bg-yellow-500/10 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          data-testid="banner-reel-ids-review-flag"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Flag className="h-3.5 w-3.5 text-yellow-600 dark:text-yellow-400 shrink-0" />
              <span className="text-xs font-semibold text-yellow-800 dark:text-yellow-300">
                Review Flag{reviewFlagContext.pinLabel?.trim() ? ` · P${reviewFlagContext.pinLabel.trim()}` : ""}
              </span>
            </div>
            <div className="text-xs text-yellow-900/90 dark:text-yellow-200/90 break-words space-y-0.5">
              {reviewFlagContext.reasons.length > 1 ? (
                reviewFlagContext.reasons.map((item, idx) => (
                  <p key={`${item.username}-${idx}`} className="leading-snug">
                    <span className="font-medium">{item.username}:</span>{" "}
                    {item.flagReason?.trim() || "Flagged during review"}
                  </p>
                ))
              ) : (
                <p className="leading-snug">
                  {reviewFlagContext.combinedReason || "Flagged during review"}
                  {reviewFlagContext.reasons[0]?.username ? (
                    <span className="text-muted-foreground ml-1">({reviewFlagContext.reasons[0].username})</span>
                  ) : null}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {onResolveReviewFlagAndReturn && (
              <Button
                type="button"
                size="sm"
                className="h-8 text-xs"
                disabled={resolvingReviewFlag}
                onClick={async () => {
                  setResolvingReviewFlag(true);
                  try {
                    await onResolveReviewFlagAndReturn(reviewFlagContext);
                  } catch {
                    toast({ title: "Could not resolve review flag", variant: "destructive" });
                  } finally {
                    setResolvingReviewFlag(false);
                  }
                }}
                data-testid="button-resolve-return-flagged"
              >
                {resolvingReviewFlag ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                )}
                Resolve &amp; Return to Flagged
              </Button>
            )}
            {onDismissReviewFlagContext && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 shrink-0"
                aria-label="Dismiss review flag banner"
                onClick={onDismissReviewFlagContext}
                data-testid="button-dismiss-review-flag-banner"
              >
                <PanelCloseX className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFileUpload}
        data-testid="input-photo-file"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFileUpload}
        data-testid="input-photo-camera"
      />
      <h2 className="sm:hidden text-lg font-semibold underline text-center mb-2">Reel IDs</h2>
      {isNarrowViewport && (
        <p className="rounded-md bg-blue-500/5 px-3 py-2 text-center text-xs text-muted-foreground" data-testid="text-narrow-reel-access-notice">
          Pin placement, scanning, and advanced pin editing require a tablet or desktop screen (768px+).
        </p>
      )}
      {isUploading && (
        <div className="flex items-center gap-2">
          <span role="status">{retryAt ? "Upload busy. Waiting to retry…" : "Uploading photo…"}</span>
          <Button type="button" variant="outline" onClick={() => {
            uploadBatchCancelledRef.current = true;
            cancelUpload();
          }} data-testid="button-cancel-photo-upload">Cancel upload</Button>
        </div>
      )}
      <div className="flex items-end gap-2 flex-wrap" data-testid="photo-location-jump-controls">
        <div>
          <label className="block text-xs font-semibold mb-1">Jump to Aisle</label>
          <Input
            value={jumpAisle}
            onChange={event => setJumpAisle(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === "Return") {
                event.preventDefault();
                void jumpToEnteredLocation(jumpAisle, jumpSection);
              }
            }}
            placeholder="Aisle..."
            className="w-28"
            data-testid="input-photo-jump-aisle"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Jump to Section</label>
          <Input
            value={jumpSection}
            onChange={event => setJumpSection(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === "Return") {
                event.preventDefault();
                void jumpToEnteredLocation(jumpAisle, jumpSection);
              }
            }}
            placeholder="Section..."
            className="w-28"
            data-testid="input-photo-jump-section"
          />
        </div>
        <Button
          type="button"
          onClick={() => void jumpToEnteredLocation(jumpAisle, jumpSection)}
          disabled={uploadedPhotos.length <= 1}
          data-testid="button-jump-photo-location"
        >
          Jump
        </Button>
      </div>
      <div className="space-y-2 sm:space-y-0">
        <div className="flex items-end gap-2 flex-wrap justify-center sm:justify-start">
          {hasFullReelAccess ? (
            <div>
              <label className="block text-sm font-bold text-[hsl(18_80%_40%)] dark:text-[hsl(18_80%_60%)] mb-1">Photo Aisle:</label>
              <Input
                value={aisle}
                onChange={(e) => {
                  let val = e.target.value;
                  if (val.toLowerCase() === "rec") val = "Receiving";
                  setAisle(val);
                  const photoDbId = currentPhoto?.dbId;
                  if (photoDbId) updatePhotoLocation(photoDbId, "aisle", val);
                }}
                placeholder="Aisle..."
                className={`w-24 border-2 !border-blue-600 dark:!border-blue-400 focus-visible:ring-blue-500 bg-white dark:bg-[hsl(215_10%_10%)] placeholder:text-blue-700 placeholder:font-semibold ${aisle.trim() ? "input-filled" : "input-pulse-empty"}`}
                enterKeyHint="next"
                onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                data-testid="input-photo-aisle"
              />
            </div>
          ) : (
            <div className="text-sm" data-testid="text-photo-location-mobile">
              <span className="font-semibold text-[hsl(18_80%_60%)]">Photo location:</span>{" "}
              <span className="font-mono">{aisle.trim() || "—"} · {(currentPhoto?.section || "").trim() || "—"}</span>
            </div>
          )}
          {hasFullReelAccess && (
            <div className="sm:hidden">
              <label className="block text-sm font-bold text-[hsl(18_80%_40%)] dark:text-[hsl(18_80%_60%)] mb-1">Photo Section:</label>
              <Input
                value={currentPhoto?.section || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  const photoDbId = currentPhoto?.dbId;
                  if (photoDbId) updatePhotoLocation(photoDbId, "section", val);
                }}
                placeholder="Sec..."
                className={`w-14 border-2 !border-blue-600 dark:!border-blue-400 focus-visible:ring-blue-500 bg-white dark:bg-[hsl(215_10%_10%)] placeholder:text-blue-700 placeholder:font-semibold ${(currentPhoto?.section || "").trim() ? "input-filled" : "input-pulse-empty"}`}
                enterKeyHint="done"
                onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                data-testid="input-photo-section-top"
              />
            </div>
          )}
          <div className="hidden sm:flex items-center gap-2">
            <Button
              className={`bg-blue-700 text-white border-blue-800 transition-opacity ${showQuickEntry ? "opacity-30 pointer-events-none" : ""}`}
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading || !canEdit || showQuickEntry}
              data-testid="button-upload-photos"
              title="Upload Photos"
            >
              {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4 mr-1" />}
              Upload Photos
            </Button>
            <Button
              className={`bg-blue-700 text-white border-blue-800 transition-opacity ${showQuickEntry ? "opacity-30 pointer-events-none" : ""}`}
              onClick={() => cameraInputRef.current?.click()}
              disabled={isUploading || !canEdit || showQuickEntry}
              data-testid="button-take-photo"
              title="Take Photo"
            >
              {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />}
              Take Photo
            </Button>
            <Button
              variant="outline"
              className="border-[hsl(200_50%_40%/0.5)] text-[hsl(200_60%_50%)] dark:text-[hsl(200_60%_70%)] dark:border-[hsl(200_50%_40%/0.4)]"
              onClick={() => setShowQuickEntry(prev => !prev)}
              data-testid="button-quick-entry-toggle"
            >
              <ListPlus className="h-4 w-4 mr-1" />
              <span className="font-bold">Quick Entry</span>
              {showQuickEntry ? <ChevronUp className="h-3.5 w-3.5 ml-1" /> : <ChevronDown className="h-3.5 w-3.5 ml-1" />}
            </Button>
            {hasFullReelAccess && !isGuest && <Button
              variant={scanPanelOpen ? "default" : "outline"}
              className={scanPanelOpen ? "bg-[hsl(280_60%_35%)] text-white border-[hsl(280_60%_25%)]" : "border-[hsl(280_50%_40%/0.5)] text-[hsl(280_60%_50%)] dark:text-[hsl(280_60%_70%)] dark:border-[hsl(280_50%_40%/0.4)]"}
              onClick={toggleScanPanel}
              data-testid="button-scan-panel-toggle"
              title={scanPanelOpen ? "Close Scan Panel" : "Open Scan Panel"}
            >
              <ScanLine className="h-4 w-4 mr-1" />
              <span className="font-bold">Scan</span>
              {scanPanelOpen ? <ChevronUp className="h-3.5 w-3.5 ml-1" /> : <ChevronDown className="h-3.5 w-3.5 ml-1" />}
            </Button>}
          </div>
        </div>
        <div className="flex sm:hidden items-center justify-center gap-4">
          <Button
            className={`bg-blue-700 text-white border-blue-800 transition-opacity ${showQuickEntry ? "opacity-30 pointer-events-none" : ""}`}
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading || !canEdit || showQuickEntry}
            data-testid="button-upload-photos-mobile"
            title="Upload Photos"
          >
            {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
          </Button>
          <Button
            className={`bg-blue-700 text-white border-blue-800 transition-opacity ${showQuickEntry ? "opacity-30 pointer-events-none" : ""}`}
            onClick={() => cameraInputRef.current?.click()}
            disabled={isUploading || !canEdit || showQuickEntry}
            data-testid="button-take-photo-mobile"
            title="Take Photo"
          >
            {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
          </Button>
          <Button
            variant="outline"
            className="border-[hsl(200_50%_40%/0.5)] text-[hsl(200_60%_50%)] dark:text-[hsl(200_60%_70%)] dark:border-[hsl(200_50%_40%/0.4)]"
            onClick={() => setShowQuickEntry(prev => !prev)}
            data-testid="button-quick-entry-toggle-mobile"
            title="Quick Entry"
          >
            <ListPlus className="h-4 w-4" />
          </Button>
          {hasFullReelAccess && !isGuest && <Button
            variant={scanPanelOpen ? "default" : "outline"}
            className={scanPanelOpen ? "bg-[hsl(280_60%_35%)] text-white border-[hsl(280_60%_25%)]" : "border-[hsl(280_50%_40%/0.5)] text-[hsl(280_60%_50%)] dark:text-[hsl(280_60%_70%)] dark:border-[hsl(280_50%_40%/0.4)]"}
            onClick={toggleScanPanel}
            data-testid="button-scan-panel-toggle-mobile"
            title="Scan"
          >
            <ScanLine className="h-4 w-4" />
          </Button>}
        </div>
      </div>

      {showQuickEntry && (
        <div className="mt-2 p-3 rounded-md border border-[hsl(200_50%_40%/0.3)] bg-[hsl(25_10%_95%)] dark:bg-[hsl(25_10%_12%)]" data-testid="quick-entry-panel">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-[hsl(200_60%_35%)] dark:text-[hsl(200_60%_70%)] flex items-center gap-1.5">
              <ListPlus className="h-4 w-4" />
              Quick Entry (no pin)
            </h3>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground hover:text-foreground"
              onClick={() => setShowQuickEntry(false)}
              data-testid="button-quick-entry-close"
            >
              ×
            </Button>
          </div>
          <SingleEntryMode
            sessionId={sessionId}
            editingEntry={null}
            onDoneEditing={() => {}}
            onUndoableSave={onPushUndo}
            canEdit={effectiveCanEdit}
            defaultAisle={currentPhoto?.aisle || aisle || ""}
            defaultSection={currentPhoto?.section || ""}
            getNextReceivingSection={getNextReceivingSection}
            getNextAutoSection={getNextAutoSectionForAisle}
            onQuickEntrySaved={handleQuickEntrySaved}
          />
        </div>
      )}

      {uploadedPhotos.length > 0 && (
        <>
          <div className="hidden sm:block bg-[hsl(25_15%_14%)] dark:bg-[hsl(25_8%_10%)] rounded-md px-3 py-2 space-y-1">
            <div className="flex items-center w-full">
              <div className="flex-1 flex items-center">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 text-[hsl(30_40%_85%)] hover:bg-[hsl(18_60%_30%/0.4)]"
                  onClick={() => setPinsVisible(v => !v)}
                  title={pinsVisible ? "Hide pins" : "Show pins"}
                  data-testid="button-toggle-pins-visible"
                >
                  {pinsVisible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </Button>
              </div>
              <div className="flex items-center gap-3">
                <Button
                  size="icon"
                  className="bg-blue-600 text-white border border-blue-700 disabled:opacity-40"
                  disabled={uploadedPhotos.length <= 1}
                  onClick={async () => { if (uploadedPhotos.length <= 1) return; await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i - 1 + uploadedPhotos.length) % uploadedPhotos.length); resetView(); }}
                  data-testid="button-prev-photo"
                >
                  <ChevronLeft className="h-5 w-5" />
                </Button>
                <div className="flex items-center gap-1 text-sm mono text-[hsl(30_40%_85%)]" data-testid="text-photo-counter">
                  <input
                    type="text"
                    inputMode="numeric"
                    className="w-10 text-center bg-transparent border border-[hsl(215_30%_50%/0.4)] rounded px-1 py-0.5 text-sm mono text-[hsl(30_40%_85%)] focus:outline-none focus:border-blue-500"
                    value={photoInputValue ?? String(currentPhotoIdx + 1).padStart(2, "0")}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9]/g, "").slice(0, 3);
                      setPhotoInputValue(raw);
                      const val = parseInt(raw, 10);
                      if (!isNaN(val) && val >= 1 && val <= uploadedPhotos.length) {
                        flushSavePins().then(() => {
                          skipAutoSave.current = true;
                          setLocalPins([]);
                          setViewingNearbyIdx(null);
                          setCurrentPhotoIdx(val - 1);
                          resetView();
                        });
                      }
                    }}
                    onFocus={(e) => { setPhotoInputValue(String(currentPhotoIdx + 1)); e.target.select(); }}
                    onBlur={() => setPhotoInputValue(null)}
                    data-testid="input-photo-number-top"
                  />
                  <span>/ {String(uploadedPhotos.length).padStart(2, "0")}</span>
                </div>
                <Button
                  size="icon"
                  className="bg-blue-600 text-white border border-blue-700 disabled:opacity-40"
                  disabled={uploadedPhotos.length <= 1}
                  onClick={async () => { if (uploadedPhotos.length <= 1) return; await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i + 1) % uploadedPhotos.length); resetView(); }}
                  data-testid="button-next-photo"
                >
                  <ChevronRight className="h-5 w-5" />
                </Button>
              </div>
              <div className="flex-1 justify-end gap-2 flex">
                <div>
                  <label className="block text-sm font-bold text-[hsl(18_80%_40%)] dark:text-[hsl(18_80%_60%)] mb-1">Photo Section:</label>
                  {hasFullReelAccess && <Input
                    value={currentPhoto?.section || ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      const photoDbId = currentPhoto?.dbId;
                      if (photoDbId) updatePhotoLocation(photoDbId, "section", val);
                    }}
                    placeholder="Section..."
                    className={`w-24 border-2 !border-blue-600 dark:!border-blue-400 focus-visible:ring-blue-500 bg-white dark:bg-[hsl(215_10%_10%)] placeholder:text-blue-700 placeholder:font-semibold ${(currentPhoto?.section || "").trim() ? "input-filled" : "input-pulse-empty"}`}
                    enterKeyHint="done"
                    data-testid="input-photo-section"
                  />}
                </div>
              </div>
            </div>
            {currentPhoto && (
              <div className="hidden sm:flex items-center justify-center gap-3 text-xs mono text-[hsl(25_40%_60%)]" data-testid="text-photo-info">
                {currentPhoto.filename && <span className="truncate max-w-[200px]" title={currentPhoto.filename}>{currentPhoto.filename}</span>}
                {currentPhoto.timestamp && <span className="whitespace-nowrap">{currentPhoto.timestamp}</span>}
                {currentPhoto.isDetailShot && (() => {
                  const parentPhoto = currentPhoto.parentPhotoId
                    ? uploadedPhotos.find(p => p.dbId === currentPhoto.parentPhotoId)
                    : undefined;
                  const parentFilename = parentPhoto?.filename || (parentPhoto?.dbId ? `S${sessionId}_P${String(parentPhoto.dbId).padStart(4, "0")}.jpg` : null);
                  return (
                    <span className="inline-flex items-center gap-1 text-[hsl(200_70%_55%)]">
                      <Focus className="h-3 w-3" aria-label="Detail Shot" />
                      {hasFullReelAccess && parentFilename && onJumpToStripPhoto && parentPhoto?.dbId ? (
                        <button
                          className="text-[hsl(200_70%_55%)] hover:text-[hsl(200_70%_65%)] underline transition-colors cursor-pointer"
                          onClick={() => onJumpToStripPhoto(parentPhoto.dbId!)}
                          data-testid="link-detail-shot-parent"
                        >
                          Detail shot of photo {parentFilename}
                        </button>
                      ) : (
                        <span title="Detail Shot">Detail shot</span>
                      )}
                    </span>
                  );
                })()}
                {!currentPhoto.isDetailShot && currentPhoto.dbId && (
                  hasFullReelAccess && effectiveCanEdit ? (
                    <label
                      className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[hsl(200_60%_65%)]"
                      title="Mark this photo as an alternate viewpoint of the same aisle section so Auto-Pin places each reel on the clearest angle"
                      data-testid="toggle-photo-alternate-viewpoint"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(currentPhoto.isAlternateViewpoint)}
                        onChange={(e) => void togglePhotoAlternateViewpoint(currentPhoto.dbId!, e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-input accent-blue-600"
                        data-testid="checkbox-photo-alternate-viewpoint"
                      />
                      <span className="whitespace-nowrap">Alternate Viewpoint</span>
                    </label>
                  ) : currentPhoto.isAlternateViewpoint ? (
                    <span className="inline-flex items-center gap-1 text-[hsl(200_70%_55%)]" data-testid="badge-photo-alternate-viewpoint">
                      Alternate Viewpoint
                    </span>
                  ) : null
                )}
                {currentPhoto.notes && (
                  <span className="inline-flex items-center gap-1 text-[hsl(18_70%_55%)]" title={currentPhoto.notes}>
                    <StickyNote className="h-3 w-3" />
                  </span>
                )}
              </div>
            )}
          </div>


          {hasFullReelAccess && viewingNearbyIdx !== null && viewingNearbyIdx !== currentPhotoIdx && (
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-blue-600/15 border border-blue-600/30 rounded-md text-xs text-[hsl(30_40%_85%)]" data-testid="nearby-viewing-banner">
              <Eye className="h-3 w-3 flex-shrink-0" />
              <span>Viewing nearby photo {viewingNearbyIdx + 1} — pin table still shows photo {currentPhotoIdx + 1}</span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-xs"
                onClick={() => setViewingNearbyIdx(null)}
                data-testid="button-return-to-current"
              >
                Return
              </Button>
            </div>
          )}

          {hasFullReelAccess && <section
            className="rounded-md border border-blue-500/25 bg-blue-950/10 p-3 space-y-2"
            aria-label="Hybrid Auto-Pin"
            data-testid="hybrid-auto-pin-controls"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={autoPinThisPhoto}
                disabled={!effectiveCanEdit || !currentPhoto?.dbId || !pinsLoaded || autoPinActive || autoPinQueueLoading || stickerScanActive || stickerQueueLoading || isDetectingReceived}
                data-testid="button-auto-pin-this-photo"
              >
                {autoPinActive && autoPinProgress?.scope === "photo"
                  ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  : <Sparkles className="mr-1.5 h-4 w-4" />}
                Auto-Pin — This Photo
              </Button>
              {currentSectionMultiAnglePhotos.length >= 2 && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={autoPinThisSection}
                  disabled={!effectiveCanEdit || !currentPhoto?.dbId || !pinsLoaded || autoPinActive || autoPinQueueLoading || stickerScanActive || stickerQueueLoading || isDetectingReceived}
                  data-testid="button-auto-pin-this-section"
                >
                  {autoPinActive && autoPinProgress?.scope === "section"
                    ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    : <Sparkles className="mr-1.5 h-4 w-4" />}
                  Auto-Pin — This Section ({currentSectionMultiAnglePhotos.length} angles)
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={prepareAllPhotosAutoPin}
                disabled={!effectiveCanEdit || uploadedPhotos.length === 0 || autoPinActive || autoPinQueueLoading || stickerScanActive || stickerQueueLoading || isDetectingReceived}
                data-testid="button-auto-pin-all-photos"
              >
                {autoPinQueueLoading || (autoPinActive && autoPinProgress?.scope === "all")
                  ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  : <Sparkles className="mr-1.5 h-4 w-4" />}
                Auto-Pin — All Photos
              </Button>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>Confidence:</span>
                <select
                  value={String(autoPinConfidence)}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) setAutoPinConfidence(parsed);
                  }}
                  disabled={!effectiveCanEdit || autoPinActive || autoPinQueueLoading}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                  aria-label="Auto-Pin confidence threshold"
                  data-testid="select-auto-pin-confidence"
                >
                  <option value="0.5">50% (More pins)</option>
                  <option value="0.65">65% (Balanced)</option>
                  <option value="0.75">75% (Strict)</option>
                  <option value="0.85">85% (Very strict)</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoPinScanLabels}
                  onChange={(e) => setAutoPinScanLabels(e.target.checked)}
                  disabled={!effectiveCanEdit || autoPinActive || autoPinQueueLoading}
                  className="h-3.5 w-3.5 rounded border-input accent-blue-600"
                  data-testid="checkbox-auto-pin-scan-labels"
                />
                <span>Auto-scan labels</span>
              </label>
              {autoPinActive && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={cancelAutoPinScan}
                  data-testid="button-cancel-auto-pin"
                >
                  Cancel Auto-Pin
                </Button>
              )}
            </div>
            {autoPinActive && autoPinProgress?.status === "running" && (
              <div className="space-y-1" role="status" aria-live="polite" data-testid="hybrid-auto-pin-progress">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    Photo {autoPinProgress.done} of {autoPinProgress.total}
                    {autoPinProgress.currentPhoto ? ` — ${autoPinProgress.currentPhoto}` : ""}
                  </span>
                  <span>
                    {autoPinProgress.summary.placed} placed so far · Draft pins stay editable; nothing is committed automatically.
                  </span>
                </div>
                <Progress
                  value={autoPinProgress.total
                    ? autoPinProgress.done / autoPinProgress.total * 100
                    : 0}
                  aria-label="Auto-pin progress"
                />
              </div>
            )}
            {autoPinProgress && autoPinProgress.status !== "running" && (() => {
              const s = autoPinProgress.summary;
              const totalExcluded = s.backgroundExcluded + s.falsePositiveExcluded + s.guardrailExcluded;
              const exclusionParts: string[] = [];
              if (s.backgroundExcluded > 0) exclusionParts.push(`${s.backgroundExcluded} background`);
              if (s.falsePositiveExcluded > 0) exclusionParts.push(`${s.falsePositiveExcluded} non-reel`);
              if (s.guardrailExcluded > 0) exclusionParts.push(`${s.guardrailExcluded} guardrail`);
              return (
                <div
                  className="text-xs text-muted-foreground space-y-1"
                  role="status"
                  aria-live="polite"
                  data-testid="hybrid-auto-pin-summary"
                >
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <strong>{autoPinProgress.status === "cancelled" ? "Auto-Pin stopped." : "Auto-Pin finished."}</strong>
                    <span>
                      {s.placed} placed
                      {s.placed > 0 && s.placedForegroundStickers > 0 && s.placedVisionReels > 0
                        ? ` (${s.placedForegroundStickers} sticker, ${s.placedVisionReels} vision)`
                        : ""}
                    </span>
                    <span>· {s.skippedExisting} skipped existing</span>
                    <span>· {s.lowConfidenceSkipped} low-confidence</span>
                    <span>
                      · {totalExcluded} excluded
                      {exclusionParts.length > 0 ? ` (${exclusionParts.join(", ")})` : ""}
                    </span>
                    {s.multiAngleConsolidated > 0 && (
                      <span data-testid="text-auto-pin-multi-angle-consolidated">
                        · {s.multiAngleConsolidated} consolidated across angles
                      </span>
                    )}
                    <span>· {s.failed} failed</span>
                    {autoPinProgress.autoScanLabels && (
                      <span>
                        · {s.labelsScanned} label{s.labelsScanned !== 1 ? "s" : ""} scanned
                        {s.needsReview > 0 ? ` (${s.needsReview} need review)` : ""}
                      </span>
                    )}
                    {s.placed > 0 && !scanPanelOpen && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs ml-1"
                        onClick={() => {
                          setScanPanelOpen(true);
                          try { localStorage.setItem(scanPanelOpenKey(sessionId), "true"); } catch {}
                        }}
                        data-testid="button-auto-pin-open-scanner"
                      >
                        <ScanLine className="mr-1 h-3 w-3" />
                        Open AI Label Scanner
                      </Button>
                    )}
                  </div>
                  {autoPinProgress.warnings?.map((warning) => (
                    <span className="block text-amber-200" key={warning}>{warning}</span>
                  ))}
                </div>
              );
            })()}
          </section>}

          {hasFullReelAccess && <section
            className="rounded-md border border-emerald-500/25 bg-emerald-950/10 p-3 space-y-2"
            aria-label="Green sticker scanning"
            data-testid="green-sticker-scan-controls"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={scanThisPhotoForGreenStickers}
                disabled={!effectiveCanEdit || !currentPhoto?.dbId || !pinsLoaded || stickerScanActive || stickerQueueLoading || autoPinActive || autoPinQueueLoading || isDetectingReceived}
                data-testid="button-scan-green-stickers-this-photo"
              >
                {stickerScanActive && stickerScanProgress?.scope === "photo"
                  ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  : <ScanLine className="mr-1.5 h-4 w-4" />}
                Scan Green Stickers — This Photo
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={prepareAllPhotosStickerScan}
                disabled={!effectiveCanEdit || uploadedPhotos.length === 0 || stickerScanActive || stickerQueueLoading || autoPinActive || autoPinQueueLoading || isDetectingReceived}
                data-testid="button-scan-green-stickers-all-photos"
              >
                {stickerQueueLoading || (stickerScanActive && stickerScanProgress?.scope === "all")
                  ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  : <ScanLine className="mr-1.5 h-4 w-4" />}
                Scan Green Stickers — All Photos
              </Button>
              {localPins.some((pin) => pin.stickerGeometry) && (
                <Button
                  type="button"
                  size="sm"
                  variant={stickerEditMode ? "default" : "outline"}
                  onClick={() => setStickerEditMode((editing) => !editing)}
                  disabled={!effectiveCanEdit || stickerScanActive || autoPinActive}
                  data-testid="button-edit-green-sticker-boxes"
                >
                  {stickerEditMode ? "Finish Editing Boxes" : "Edit Sticker Boxes"}
                </Button>
              )}
              {stickerSourceDimensions?.photoId === currentPhoto?.dbId && (
                <Button
                  type="button"
                  size="sm"
                  variant={manualStickerDraw ? "default" : "outline"}
                  onClick={() => setManualStickerDraw((drawing) => !drawing)}
                  disabled={!effectiveCanEdit || stickerScanActive || autoPinActive || !pinsLoaded}
                  data-testid="button-add-missed-green-sticker"
                >
                  {manualStickerDraw ? "Cancel Drawing" : "Add Missed Sticker"}
                </Button>
              )}
              {stickerScanActive && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={cancelStickerScan}
                  data-testid="button-cancel-green-sticker-scan"
                >
                  Stop After Current Request
                </Button>
              )}
            </div>
            {!effectiveCanEdit && (
              <p className="text-xs text-muted-foreground" data-testid="green-sticker-permission-state">
                You can view this photo, but only session editors can create sticker drafts or run AI reading.
              </p>
            )}
            {uploadedPhotos.length === 0 && (
              <p className="text-xs text-muted-foreground" data-testid="green-sticker-empty-state">
                Add a saved photo to scan green stickers.
              </p>
            )}
            {stickerScanActive && stickerScanProgress?.status === "running" && (
              <div className="space-y-1" role="status" aria-live="polite" data-testid="green-sticker-scan-progress">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>
                    Photo {stickerScanProgress.done} of {stickerScanProgress.total}
                    {stickerScanProgress.currentPhoto ? ` — ${stickerScanProgress.currentPhoto}` : ""}
                  </span>
                  <span>AI reads sticker regions for review; nothing is committed automatically.</span>
                </div>
                <Progress
                  value={stickerScanProgress.total
                    ? stickerScanProgress.done / stickerScanProgress.total * 100
                    : 0}
                  aria-label="Green sticker scan progress"
                />
              </div>
            )}
            {stickerScanProgress && stickerScanProgress.status !== "running" && (
              <div
                className="text-xs text-muted-foreground"
                role="status"
                aria-live="polite"
                data-testid="green-sticker-scan-summary"
              >
                <strong>{stickerScanProgress.status === "cancelled" ? "Scan stopped." : "Scan finished."}</strong>{" "}
                {stickerScanProgress.summary.completed} completed ·{" "}
                {stickerScanProgress.summary.noStickerOrSkipped} no-sticker/skipped ·{" "}
                {stickerScanProgress.summary.needsReview} need review ·{" "}
                {stickerScanProgress.summary.failed} failed
                {stickerScanProgress.summary.guardrailExcluded > 0 && (
                  <> · {stickerScanProgress.summary.guardrailExcluded} excluded by guardrails</>
                )}
                {((stickerScanProgress.summary.autoLinked ?? 0) > 0 || (stickerScanProgress.summary.autoLinkSkipped ?? 0) > 0) && (
                  <>
                    {" "}· {stickerScanProgress.summary.autoLinked ?? 0} auto-linked
                    {(stickerScanProgress.summary.autoLinkSkipped ?? 0) > 0 && (
                      <> · {stickerScanProgress.summary.autoLinkSkipped} left for manual link</>
                    )}
                  </>
                )}
                {stickerScanProgress.warnings?.map((warning) => (
                  <span className="block text-amber-200" key={warning}>{warning}</span>
                ))}
              </div>
            )}
          </section>}

          {currentPhoto && (
            <div className="relative flex items-stretch">
              {uploadedPhotos.length > 1 && (
                <button
                  className="hidden sm:flex w-7 min-w-[28px] items-center justify-center bg-transparent hover:bg-[hsl(18_85%_40%)] text-white/0 hover:text-white rounded-l-md transition-all shrink-0"
                  onClick={async (e) => { e.stopPropagation(); await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i - 1 + uploadedPhotos.length) % uploadedPhotos.length); resetView(); }}
                  data-testid="btn-photo-prev-edge"
                  title="Previous photo"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}
            <div
              ref={containerRef}
              className="photo-viewer-container w-full min-w-0"
              style={{ cursor: hasFullReelAccess
                ? (panMode ? "grab" : (viewingNearbyIdx !== null && viewingNearbyIdx !== currentPhotoIdx) ? "default" : colorPickMode ? "cell" : effectiveCanEdit ? "crosshair" : "not-allowed")
                : (panMode || scale > 1 ? "grab" : "default") }}
              onMouseDown={handleMouseDown}
              onClick={handleContainerClick}
              data-pull-to-refresh-ignore
              data-testid="photo-viewer"
            >
              {showLinkedBanner && (
                <div
                  className="fixed top-[53px] left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 bg-blue-600/90 text-white text-sm font-medium px-4 py-2 rounded-full shadow-lg pointer-events-none animate-in fade-in slide-in-from-top-3 duration-300"
                  data-testid="banner-linked-photo"
                  role="status"
                  aria-live="polite"
                >
                  <Link2 className="h-4 w-4 flex-shrink-0" />
                  <span>This is a linked photo</span>
                </div>
              )}
              <div
                className={`photo-scroll-strip left${isDisplayedAisleSectionPhoto ? " guardrail-active" : ""}`}
                style={{ width: `${AISLE_SECTION_AUTO_PIN_GUARDRAILS.leftPercent}%` }}
                data-guardrail-active={isDisplayedAisleSectionPhoto ? "true" : "false"}
                data-testid="photo-scroll-strip-left"
                title={isDisplayedAisleSectionPhoto ? "Scroll strip & auto-pin guardrail zone" : undefined}
                onWheel={(e) => e.stopPropagation()}
              />
              <div
                className={`photo-scroll-strip right${isDisplayedAisleSectionPhoto ? " guardrail-active" : ""}`}
                style={{ width: `${AISLE_SECTION_AUTO_PIN_GUARDRAILS.rightPercent}%` }}
                data-guardrail-active={isDisplayedAisleSectionPhoto ? "true" : "false"}
                data-testid="photo-scroll-strip-right"
                title={isDisplayedAisleSectionPhoto ? "Scroll strip & auto-pin guardrail zone" : undefined}
                onWheel={(e) => e.stopPropagation()}
              />
              <div
                className="relative w-full"
                style={{
                  transform: `scale(${scale}) translate(${panX}px, ${panY}px) rotate(${rotation}deg)`,
                  transformOrigin: "center center",
                  ["--pin-scale" as string]: pinScale,
                }}
              >
              {!photoLoaded && !imageError && (
                <Skeleton className="w-full aspect-[4/3]" />
              )}
              {imageError && (
                <div className="w-full aspect-[4/3] flex items-center justify-center bg-muted/20">
                  <div className="flex flex-col items-center gap-2 text-muted-foreground">
                    <AlertTriangle className="h-8 w-8 text-muted-foreground/60" />
                    <span className="text-sm">Photo unavailable</span>
                  </div>
                </div>
              )}
              <img
                ref={photoImgRef}
                src={displayedPhoto?.url || currentPhoto.url}
                alt="Section photo"
                draggable={false}
                className={`w-full select-none transition-opacity duration-300 ${photoLoaded ? "opacity-100" : "absolute inset-0 w-full h-full opacity-0"}`}
                style={{ display: imageError ? "none" : "block" }}
                onLoad={() => { setPhotoLoadedKey(displayedPhoto?.url || currentPhoto?.url || ""); setPhotoErrorKey(""); }}
                onError={() => setPhotoErrorKey(displayedPhoto?.url || currentPhoto?.url || "")}
              />
              {photoLoaded && pinsLoaded && (viewingNearbyIdx === null || viewingNearbyIdx === currentPhotoIdx) &&
                localPins.filter((pin) => pin.stickerGeometry).map((pin) => (
                  <GreenStickerOverlay
                    key={`sticker-geometry-${pin.id}`}
                    geometry={pin.stickerGeometry!}
                    editing={hasFullReelAccess && stickerEditMode && effectiveCanEdit && !stickerScanActive}
                    onChange={(geometry) => updateStickerGeometry(pin.id, geometry)}
                    onRemove={() => {
                      skipAutoSave.current = false;
                      setLocalPins((previous) => previous.filter((item) => item.id !== pin.id));
                    }}
                  />
                ))}
              {hasFullReelAccess && photoLoaded && manualStickerDraw && !stickerScanActive && stickerSourceDimensions?.photoId === currentPhoto?.dbId && (
                <GreenStickerDrawLayer
                  sourceWidth={stickerSourceDimensions!.width}
                  sourceHeight={stickerSourceDimensions!.height}
                  onDraw={addManuallyDrawnSticker}
                  onCancel={() => setManualStickerDraw(false)}
                />
              )}
              {viewingNearbyIdx !== null && viewingNearbyIdx !== currentPhotoIdx &&
                nearbyPinLoad !== null && nearbyPinLoad.photoId === displayedPhoto?.dbId && nearbyPinLoad.status !== "success" && (
                <div
                  className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-sm shadow"
                  role={nearbyPinLoad.status === "error" ? "alert" : "status"}
                  data-testid={nearbyPinLoad.status === "error" ? "alert-nearby-pin-load-error" : "status-nearby-pin-loading"}
                >
                  {nearbyPinLoad.status === "error" ? (
                    <>
                      <AlertCircle className="h-4 w-4 shrink-0 text-destructive" />
                      <span>Could not load pins for this nearby photo.</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setNearbyPinLoad({ photoId: nearbyPinLoad.photoId, status: "loading" });
                          setNearbyPinLoadKey(key => key + 1);
                        }}
                        data-testid="button-retry-nearby-pin-load"
                      >
                        Retry
                      </Button>
                    </>
                  ) : (
                    <><Loader2 className="h-4 w-4 animate-spin" /><span>Loading nearby photo pins…</span></>
                  )}
                </div>
              )}
              {(viewingNearbyIdx === null || viewingNearbyIdx === currentPhotoIdx) && pinLoadError && !pinsLoaded && (
                <div
                  className="absolute top-3 left-3 right-3 z-20 flex items-center justify-center gap-2 rounded-md border border-destructive/50 bg-background/95 px-3 py-2 text-sm text-destructive shadow"
                  role="alert"
                  data-testid="alert-pin-load-error"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>Could not load pins for this photo.</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPinLoadErrorPhotoId(null);
                      setPinsLoadedPhotoId(null);
                      setPinLoadKey(key => key + 1);
                    }}
                    data-testid="button-retry-pin-load"
                  >
                    Retry
                  </Button>
                </div>
              )}
              {viewingNearbyIdx === null || viewingNearbyIdx === currentPhotoIdx ? (
                <>
                  {photoLoaded && pinsLoaded && pinsVisible && localPins.map((pin) => (
                    <div
                      key={pin.id}
                      className={`pin-marker ${selectedPinId === pin.id ? "selected" : ""} ${pin.flagged ? "flagged" : ""}`}
                      style={{ left: `${pin.x}%`, top: `${pin.y}%`, cursor: pin.stickerGeometry ? "default" : undefined }}
                      data-pin-id={pin.id}
                      title={hasFullReelAccess && pin.stickerGeometry ? "Move this calibrated pin using Edit Sticker Boxes" : undefined}
                      onPointerDown={(e) => {
                        if (!hasFullReelAccess || !pin.stickerGeometry ||
                            (e.target as HTMLElement).closest(".pin-label, .pin-delete-btn, .pin-count-btn, .pin-link-btn")) return;
                        // Keep the release/click on this marker: a rejected drag
                        // must not turn into a new pin on the underlying photo.
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onMouseDown={(e) => {
                        if ((e.target as HTMLElement).closest(".pin-label, .pin-delete-btn, .pin-count-btn, .pin-link-btn")) return;
                        startPinDrag(e, pin.id);
                      }}
                      onTouchStart={(e) => {
                        if ((e.target as HTMLElement).closest(".pin-label, .pin-delete-btn, .pin-count-btn, .pin-link-btn")) return;
                        startPinDrag(e, pin.id);
                      }}
                      onClick={(e) => { e.stopPropagation(); if (justDraggedRef.current) { justDraggedRef.current = false; } }}
                      data-testid={`pin-${pin.id}`}
                    >
                      <div className="pin-top-row">
                        {hasFullReelAccess && <button
                          className="pin-delete-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            const beforePins = localPinsRef.current;
                            const afterPins = beforePins.filter(p => p.id !== pin.id);
                            if (onPushUndo && currentPhoto?.dbId) {
                              const toWire = (arr: typeof beforePins) => arr.map(p => ({
                                pinId: p.pinId,
                                xPercent: p.x, yPercent: p.y, label: p.label,
                                reelCount: p.reelCount, wireDetails: p.wireDetails || null,
                                vendorCode: p.vendorCode || null, footage: p.footage || null,
                                flagged: p.flagged || false, flagReason: p.flagReason || null,
                                draftClientId: p.draftClientId || p.id,
                                stickerGeometry: p.stickerGeometry || null,
                              }));
                              onPushUndo({
                                type: "restore-draft-pins",
                                sessionId,
                                entityId: currentPhoto.dbId,
                                data: { photoId: currentPhoto.dbId, pins: toWire(afterPins) },
                                previousData: { photoId: currentPhoto.dbId, pins: toWire(beforePins) },
                              });
                            }
                            // A deliberate edit must save even during the short
                            // post-hydration autosave-suppression window.
                            skipAutoSave.current = false;
                            setLocalPins(afterPins);
                            if (detectedPinIdsRef.current.size > 0) {
                              const remaining = afterPins.filter(p => detectedPinIdsRef.current.has(p.id));
                              if (remaining.length === 0) {
                                detectedPinIdsRef.current = new Set();
                                setDetectedBoxes([]);
                              }
                            }
                          }}
                          title="Delete pin"
                          data-testid={`button-delete-pin-${pin.id}`}
                        >
                          &times;
                        </button>}
                        <div
                          className="pin-label"
                          onClick={(e) => { e.stopPropagation(); openRelabel(pin.id); }}
                          title={hasFullReelAccess ? "Click to rename" : undefined}
                          data-testid={`label-pin-${pin.id}`}
                        >
                          {formatPinLabel(pin.label)}
                        </div>
                        {hasFullReelAccess && isDisplayedPhotoDetail && displayedPhoto?.parentPhotoId && (
                          <button
                            type="button"
                            className={`pin-link-btn${pin.parentPinId != null ? " is-linked" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void openParentPinPickerForDraft(pin);
                            }}
                            title={pin.parentPinId != null ? "Linked to parent pin — click to change or unlink" : "Link to Parent Pin"}
                            aria-label="Link to Parent Pin"
                            data-testid={`button-link-draft-${pin.id}`}
                          >
                            <Link2 className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                      <div className="pin-bottom-row">
                        {hasFullReelAccess && <button
                          className="pin-count-btn minus"
                          onClick={(e) => {
                            e.stopPropagation();
                            skipAutoSave.current = false;
                            setLocalPins((prev) =>
                              prev.map((p) => p.id === pin.id ? { ...p, reelCount: Math.max(1, p.reelCount - 1) } : p)
                            );
                          }}
                          title="Decrease count"
                          data-testid={`button-minus-pin-${pin.id}`}
                        >
                          &minus;
                        </button>}
                        <span className="pin-reel-count" data-testid={`count-pin-${pin.id}`}>{pin.reelCount}</span>
                        {hasFullReelAccess && <button
                          className="pin-count-btn plus"
                          onClick={(e) => {
                            e.stopPropagation();
                            skipAutoSave.current = false;
                            setLocalPins((prev) =>
                              prev.map((p) => p.id === pin.id ? { ...p, reelCount: Math.min(99, p.reelCount + 1) } : p)
                            );
                          }}
                          title="Increase count"
                          data-testid={`button-plus-pin-${pin.id}`}
                        >
                          +
                        </button>}
                      </div>
                    </div>
                  ))}
                  {photoLoaded && pinsLoaded && pinsVisible && committedPins.map((pin) => {
                    const shadeIdx = displayedPhotoRecord
                      ? pinBlueShadeResolver.getShadeIndex(
                          { id: pin.dbId, label: pin.label, parentPinId: pin.parentPinId },
                          displayedPhotoRecord,
                        )
                      : undefined;
                    const hasShade = shadeIdx !== undefined && shadeIdx >= 0;
                    return (
                    <div
                      key={pin.id}
                      className={`pin-marker committed${pin.y < 15 ? " topbar-below" : ""}${highlightedCommittedPinDbId && pin.dbId === highlightedCommittedPinDbId ? " pin-highlight-pulse" : ""}${hasShade ? " pin-linked" : ""}`}
                      style={{ left: `${pin.x}%`, top: `${pin.y}%`, ...(hasShade ? { "--pin-linked-color": BLUE_SHADES_CSS[shadeIdx! % BLUE_SHADES_CSS.length] } as React.CSSProperties : {}) }}
                      data-testid={`pin-committed-${pin.id}`}
                    >
                      <div className="pin-committed-topbar">
                        {hasFullReelAccess && <button
                          className="pin-delete-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCommittedPin(pin);
                          }}
                          title="Delete committed pin"
                          data-testid={`button-delete-committed-${pin.id}`}
                        >
                          &times;
                        </button>}
                        {hasFullReelAccess && <button
                          className="pin-delete-btn hidden sm:inline-flex"
                          onClick={(e) => {
                            e.stopPropagation();
                            openRelabel(pin.id);
                          }}
                          title="Relabel pin"
                          data-testid={`button-relabel-committed-${pin.id}`}
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>}
                        {hasFullReelAccess && isDisplayedPhotoDetail && displayedPhoto?.parentPhotoId && pin.dbId && (
                          <button
                            type="button"
                            className="pin-link-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLinkingChildPin({
                                id: pin.id,
                                dbId: pin.dbId!,
                                label: pin.label,
                                isCommitted: true,
                                entryId: pin.entryId,
                                parentPinId: pin.parentPinId ?? null,
                                reelCount: pin.reelCount,
                              });
                            }}
                            title={pin.parentPinId != null ? "Linked to parent pin — click to change or unlink" : "Link to Parent Pin"}
                            aria-label="Link to Parent Pin"
                            data-testid={`button-link-committed-${pin.id}`}
                          >
                            <Link2 className="w-2.5 h-2.5" />
                          </button>
                        )}
                        <div className="pin-label">{formatPinLabel(pin.label)}</div>
                        {pin.reelCount >= 2 && (
                          <div className="pin-reel-badge" data-testid={`badge-reel-count-${pin.id}`}>
                            X{pin.reelCount}
                          </div>
                        )}
                      </div>
                    </div>
                  );})}
                </>
              ) : (
                <>
                  {photoLoaded && pinsVisible && nearbyPinLoad !== null && nearbyPinLoad.photoId === displayedPhoto?.dbId &&
                    nearbyPinLoad.status === "success" && nearbyCommittedPins.map((pin) => (
                    <div
                      key={pin.id}
                      className={`pin-marker committed${pin.y < 15 ? " topbar-below" : ""}`}
                      style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
                      data-testid={`pin-nearby-committed-${pin.id}`}
                    >
                      <div className="pin-committed-topbar">
                        <div className="pin-label">{formatPinLabel(pin.label)}</div>
                        {pin.reelCount >= 2 && (
                          <div className="pin-reel-badge">
                            X{pin.reelCount}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </>
              )}
              </div>
              <div className="photo-overlay-controls right-strip">
                <button
                  className={`photo-overlay-btn ${!pinsVisible ? "photo-overlay-btn-active" : ""}`}
                  onClick={(e) => { e.stopPropagation(); setPinsVisible((v) => !v); }}
                  title={pinsVisible ? "Hide pins" : "Show pins"}
                  data-testid="button-overlay-hide-pins"
                >
                  {pinsVisible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </button>
                <div className="photo-overlay-divider" />
                <button
                  className="photo-overlay-btn"
                  onClick={(e) => { e.stopPropagation(); setScale((s) => Math.min(12, s + 0.5)); }}
                  title="Zoom in"
                  data-testid="button-zoom-in"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                <button
                  className="photo-overlay-btn"
                  onClick={(e) => { e.stopPropagation(); setScale((s) => Math.max(1, s - 0.5)); }}
                  title="Zoom out"
                  data-testid="button-zoom-out"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <button
                  className={`photo-overlay-btn ${panMode ? "photo-overlay-btn-active" : ""}`}
                  onClick={(e) => { e.stopPropagation(); setPanMode((m) => !m); }}
                  title={panMode
                    ? (hasFullReelAccess ? "Exit pan mode (tap to place pins)" : "Exit pan mode")
                    : (hasFullReelAccess ? "Enter pan mode (drag to move)" : "Enter pan mode (drag to inspect)")}
                  data-testid="button-pan-mode"
                >
                  <Move className="h-4 w-4" />
                </button>
                {hasFullReelAccess && <button
                  className="photo-overlay-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    const newRot = (rotation + 90) % 360;
                    setRotation(newRot);
                    const photoId = currentPhoto?.dbId;
                    if (!photoId) return;
                    setUploadedPhotos(prev => prev.map(p => p.dbId === photoId ? { ...p, rotation: newRot } : p));
                    if (rotationSaveTimer.current) clearTimeout(rotationSaveTimer.current);
                    rotationSaveTimer.current = setTimeout(async () => {
                      try { await apiRequest("PATCH", `/api/photos/${photoId}`, { rotation: newRot }); } catch (err) {
                        console.error("Failed to save photo rotation:", err);
                      }
                    }, 80);
                  }}
                  title="Rotate clockwise"
                  data-testid="button-rotate-cw"
                >
                  <RotateCw className="h-4 w-4" />
                </button>}
                {hasFullReelAccess && <button
                  className="photo-overlay-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    const newRot = (rotation - 90 + 360) % 360;
                    setRotation(newRot);
                    const photoId = currentPhoto?.dbId;
                    if (!photoId) return;
                    setUploadedPhotos(prev => prev.map(p => p.dbId === photoId ? { ...p, rotation: newRot } : p));
                    if (rotationSaveTimer.current) clearTimeout(rotationSaveTimer.current);
                    rotationSaveTimer.current = setTimeout(async () => {
                      try { await apiRequest("PATCH", `/api/photos/${photoId}`, { rotation: newRot }); } catch (err) {
                        console.error("Failed to save photo rotation:", err);
                      }
                    }, 80);
                  }}
                  title="Rotate counter-clockwise"
                  data-testid="button-rotate-ccw"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>}
                {hasFullReelAccess && <div className="photo-overlay-divider" />}
                {hasFullReelAccess && effectiveCanEdit && (
                  <button
                    className="photo-overlay-btn"
                    onClick={(e) => { e.stopPropagation(); detectReceivedLabels(); }}
                    disabled={!pinsLoaded || isDetectingReceived}
                    title="Auto-detect green RECEIVED labels"
                    data-testid="button-detect-received"
                  >
                    {isDetectingReceived
                      ? <Loader2 className="h-4 w-4 animate-spin" />
                      : <span className="inline-block w-3 h-3 rounded-sm" style={{ backgroundColor: "#46D700" }} />}
                  </button>
                )}
                {hasFullReelAccess && <button
                  className={`photo-overlay-btn ${colorPickMode ? "photo-overlay-btn-active" : ""}`}
                  onClick={(e) => { e.stopPropagation(); setColorPickMode(m => !m); }}
                  title={colorPickMode ? "Exit color picker (click to exit)" : "Color picker: click any spot to read its RGB"}
                  data-testid="button-color-pick-mode"
                >
                  <Pipette className="h-4 w-4" />
                </button>}
                {hasFullReelAccess && <div className="photo-overlay-divider" />}
                {hasFullReelAccess && <button
                  className="photo-overlay-btn"
                  onClick={(e) => { e.stopPropagation(); savePinScale(Math.min(7, +(pinScale + 0.25).toFixed(2))); }}
                  title="Increase pin size"
                  data-testid="button-pin-size-up"
                >
                  <span className="inline-block w-4 h-4 border-2 border-current rounded-sm" />
                </button>}
                {hasFullReelAccess && <button
                  className="photo-overlay-btn"
                  onClick={(e) => { e.stopPropagation(); savePinScale(Math.max(0.5, +(pinScale - 0.25).toFixed(2))); }}
                  title="Decrease pin size"
                  data-testid="button-pin-size-down"
                >
                  <span className="inline-block w-2.5 h-2.5 border-2 border-current rounded-sm" />
                </button>}
              </div>
            </div>
              {uploadedPhotos.length > 1 && (
                <button
                  className="hidden sm:flex w-7 min-w-[28px] items-center justify-center bg-transparent hover:bg-[hsl(18_85%_40%)] text-white/0 hover:text-white rounded-r-md transition-all shrink-0"
                  onClick={async (e) => { e.stopPropagation(); await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i + 1) % uploadedPhotos.length); resetView(); }}
                  data-testid="btn-photo-next-edge"
                  title="Next photo"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
              {hasFullReelAccess && scanPanelOpen && (
                <div className={`hidden sm:flex flex-col gap-0 absolute top-0 right-0 ${scanBatchMode ? "w-full" : "w-1/2"} h-full z-[25] overflow-y-auto overflow-x-hidden bg-[hsl(25_8%_13%)] border-l border-[hsl(280_50%_30%/0.4)] p-4`} data-testid="scan-panel-desktop">
                  {!scanBatchMode && (
                    <div className="flex items-center justify-between gap-2 mb-3 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <ScanLine className="h-4 w-4 shrink-0 text-[hsl(280_60%_55%)]" />
                        <span className="text-sm font-semibold text-[hsl(280_60%_70%)] truncate">Scan Panel</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0 text-white/85 hover:text-white hover:bg-white/15"
                        onClick={toggleScanPanel}
                        aria-label="Close Scan Panel"
                        title="Close Scan Panel"
                        data-testid="button-scan-panel-close-desktop"
                      >
                        <PanelCloseX className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                  <LabelScannerTab
                    sessionId={sessionId}
                    photos={photos}
                    currentPhotoId={scanPanelCurrentPhotoId}
                    canEdit={canEdit}
                    isAdmin={isAdmin}
                    onPinDataChanged={onPinDataChanged}
                    onlineUsers={onlineUsers}
                    pushUndo={onPushUndo}
                    onApplied={onScanApplied}
                    onBatchModeChange={setScanBatchMode}
                    onClose={toggleScanPanel}
                  />
                </div>
              )}
            </div>
          )}

          {currentPhoto && (
            <div className="bg-[hsl(25_15%_14%)] dark:bg-[hsl(25_8%_10%)] rounded-md px-3 py-2 flex flex-col items-center gap-1" data-testid="bottom-photo-nav">
              {currentPhoto.filename && (
                <span className="hidden sm:inline text-xs mono text-[hsl(25_40%_60%)] truncate max-w-[260px]" title={currentPhoto.filename} data-testid="text-photo-name-bottom">
                  {currentPhoto.filename}
                </span>
              )}
              <div className="flex items-center gap-3 text-xs w-full" data-testid="bottom-nav-aisle-section">
                <span>
                  <span className="text-[hsl(18_80%_60%)] font-semibold mr-1">Aisle:</span>
                  <span className="font-mono text-[hsl(30_40%_85%)]">{aisle.trim() || "—"}</span>
                </span>
                <span className="text-[hsl(25_20%_40%)]">·</span>
                <span>
                  <span className="text-[hsl(18_80%_60%)] font-semibold mr-1">Section:</span>
                  <span className="font-mono text-[hsl(30_40%_85%)]">{(currentPhoto?.section || "").trim() || "—"}</span>
                </span>
              </div>
              <div className="flex items-center w-full">
                <div className="flex-1 flex items-center">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="hidden sm:inline-flex h-8 w-8 text-[hsl(30_40%_85%)] hover:bg-[hsl(18_60%_30%/0.4)]"
                    onClick={() => setPinsVisible(v => !v)}
                    title={pinsVisible ? "Hide pins" : "Show pins"}
                    data-testid="button-toggle-pins-visible-bottom"
                  >
                    {pinsVisible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                  </Button>
                </div>
                <div className="flex items-center gap-1.5 sm:gap-3">
                  <Button
                    size="icon"
                    className="h-7 w-7 sm:h-9 sm:w-9 bg-blue-600 text-white border border-blue-700 disabled:opacity-40"
                    disabled={uploadedPhotos.length <= 1}
                    onClick={async () => { if (uploadedPhotos.length <= 1) return; await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i - 1 + uploadedPhotos.length) % uploadedPhotos.length); resetView(); }}
                    data-testid="button-prev-photo-bottom"
                  >
                    <ChevronLeft className="h-4 w-4 sm:h-5 sm:w-5" />
                  </Button>
                  <div className="flex items-center gap-0.5 sm:gap-1 text-xs sm:text-sm mono text-[hsl(30_40%_85%)]" data-testid="text-photo-counter-bottom">
                    <input
                      type="text"
                      inputMode="numeric"
                      className="w-8 sm:w-10 text-center bg-transparent border border-[hsl(215_30%_50%/0.4)] rounded px-0.5 py-0.5 text-xs sm:text-sm mono text-[hsl(30_40%_85%)] focus:outline-none focus:border-blue-500"
                      value={photoInputValue ?? String(currentPhotoIdx + 1).padStart(2, "0")}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^0-9]/g, "").slice(0, 3);
                        setPhotoInputValue(raw);
                        const val = parseInt(raw, 10);
                        if (!isNaN(val) && val >= 1 && val <= uploadedPhotos.length) {
                          flushSavePins().then(() => {
                            skipAutoSave.current = true;
                            setLocalPins([]);
                            setViewingNearbyIdx(null);
                            setCurrentPhotoIdx(val - 1);
                            resetView();
                          });
                        }
                      }}
                      onFocus={(e) => { setPhotoInputValue(String(currentPhotoIdx + 1)); e.target.select(); }}
                      onBlur={() => setPhotoInputValue(null)}
                      data-testid="input-photo-number"
                    />
                    <span>/ {String(uploadedPhotos.length).padStart(2, "0")}</span>
                  </div>
                  <Button
                    size="icon"
                    className="h-7 w-7 sm:h-9 sm:w-9 bg-blue-600 text-white border border-blue-700 disabled:opacity-40"
                    disabled={uploadedPhotos.length <= 1}
                    onClick={async () => { if (uploadedPhotos.length <= 1) return; await flushSavePins(); skipAutoSave.current = true; setLocalPins([]); setViewingNearbyIdx(null); setCurrentPhotoIdx((i) => (i + 1) % uploadedPhotos.length); resetView(); }}
                    data-testid="button-next-photo-bottom"
                  >
                    <ChevronRight className="h-4 w-4 sm:h-5 sm:w-5" />
                  </Button>
                </div>
                <div className="flex-1 flex justify-end ml-2">
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      size="lg"
                      variant="ghost"
                      className="text-red-400 px-2"
                      data-testid="button-delete-photo"
                    >
                      <Trash2 className="h-8 w-8" />
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete Photo?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {viewingNearbyIdx !== null && viewingNearbyIdx !== currentPhotoIdx
                        ? "This deletes the nearby photo currently displayed, not the active photo. Its pins will be removed; you can undo this action afterward."
                        : "This photo and all its pins will be removed. You can undo this action afterward."}
                    </AlertDialogDescription>
                      {detachedDetailPhotoSummary && (
                        <p className="text-sm text-destructive" data-testid="text-detached-detail-warning">
                          {detachedDetailPhotoSummary.warning}
                        </p>
                      )}
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={async () => {
                          const photoDbId = displayedPhoto?.dbId;
                          if (!photoDbId) return;
                          const deletingActivePhoto = photoDbId === currentPhoto?.dbId;
                          const deletedIndex = uploadedPhotos.findIndex(photo => photo.dbId === photoDbId);
                          const detailSummary = detachedDetailPhotoSummary;
                          try {
                            await flushSavePins();
                            const photoRecord = photos.find(p => p.id === photoDbId);
                            const capturedPins = deletingActivePhoto ? [...localPins] : [];
                            const pinnedEntryIds = capturedPins.filter((p: any) => p.entryId).map((p: any) => p.entryId!);
                            const cachedEntries: any[] = queryClient.getQueryData<any[]>(["/api/sessions", sessionId.toString(), "entries"]) ?? [];
                            const capturedEntries = cachedEntries.filter(
                              (e: any) => pinnedEntryIds.includes(e.id) || e.photoId === photoDbId
                            );
                            for (const field of ["aisle", "section"] as const) {
                              const timerKey = `${photoDbId}:${field}`;
                              const timer = locationSaveTimersRef.current.get(timerKey);
                              if (timer) clearTimeout(timer);
                              locationSaveTimersRef.current.delete(timerKey);
                              await photoLocationSaveQueuesRef.current.get(timerKey)?.catch(() => {});
                              photoLocationSaveQueuesRef.current.delete(timerKey);
                            }
                            await apiRequest("DELETE", `/api/photos/${photoDbId}?keepFile=1`);
                            deletedPhotoIdsRef.current.add(photoDbId);
                            pendingPhotoLocationEditsRef.current.delete(photoDbId);
                            const remainingPhotos = uploadedPhotos.filter(photo => photo.dbId !== photoDbId);
                            setUploadedPhotos(remainingPhotos);
                            if (deletingActivePhoto) {
                              setCurrentPhotoIdx(Math.min(deletedIndex, Math.max(0, remainingPhotos.length - 1)));
                              setLocalPins([]);
                              localPinsRef.current = [];
                            }
                            setViewingNearbyIdx(null);
                            resetView();
                            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
                            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] });
                            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] });
                            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] });
                            if (onPushUndo && photoRecord) {
                              const { id, createdAt, ...photoData } = photoRecord as any;
                              onPushUndo({
                                type: "delete-photo",
                                sessionId,
                                entityId: photoDbId,
                                data: photoData,
                                previousData: { ...photoData, pins: capturedPins, entries: capturedEntries },
                              });
                            } else {
                              onClearUndoHistory?.();
                            }
                            toast({
                              title: "Photo deleted",
                              ...(detailSummary ? { description: detailSummary.movedNotice } : {}),
                            });
                          } catch {
                            toast({ title: "Failed to delete photo", variant: "destructive" });
                          }
                        }}
                        data-testid="button-confirm-delete-photo"
                      >
                        Delete
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
                </div>
              </div>
            </div>
          )}

          {currentPhoto && (
            <div className="space-y-3 bg-[hsl(25_12%_16%)] dark:bg-[hsl(25_8%_11%)] rounded-md p-3 border border-[hsl(215_30%_50%/0.25)]">
              <div className="flex items-center gap-2 flex-wrap">
                <StickyNote className="h-4 w-4 text-[hsl(18_70%_50%)]" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[hsl(25_60%_70%)]">Photo Notes:</span>
              </div>
              <Textarea
                value={photoNotes}
                onChange={(e) => handleNotesChange(e.target.value)}
                placeholder=""
                className="resize-none border-[hsl(215_30%_50%/0.4)] bg-white dark:bg-[hsl(25_10%_10%)] text-sm min-h-[60px]"
                rows={2}
                data-testid="textarea-photo-notes"
              />
            </div>
          )}

          {hasFullReelAccess && uploadedPhotos.length > 1 && (() => {
            const isMobileView = window.innerWidth < 640;
            if (isMobileView) return null;
            const sortedByLocation = uploadedPhotos
              .map((photo, origIdx) => ({ photo, origIdx }))
              .sort((a, b) => {
                const aisleA = (a.photo.aisle || "").toLowerCase();
                const aisleB = (b.photo.aisle || "").toLowerCase();
                if (aisleA !== aisleB) return aisleA.localeCompare(aisleB);
                const secA = parseInt(a.photo.section || "0", 10) || 0;
                const secB = parseInt(b.photo.section || "0", 10) || 0;
                return secA - secB;
              });
            const currentSortedIdx = sortedByLocation.findIndex(s => s.origIdx === currentPhotoIdx);
            const windowSize = 7;
            const halfWindow = Math.floor(windowSize / 2);
            let startIdx = Math.max(0, currentSortedIdx - halfWindow);
            let endIdx = startIdx + windowSize;
            if (endIdx > sortedByLocation.length) {
              endIdx = sortedByLocation.length;
              startIdx = Math.max(0, endIdx - windowSize);
            }
            const nearbyPhotos = sortedByLocation.slice(startIdx, endIdx);
            return (
              <div className="space-y-1">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Nearby Photos ({startIdx + 1}-{endIdx} of {uploadedPhotos.length})
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1 pt-3">
                  {nearbyPhotos.map(({ photo, origIdx }) => {
                    const isCurrent = origIdx === currentPhotoIdx;
                    const isViewing = origIdx === viewingNearbyIdx;
                    return (
                      <button
                        key={origIdx}
                        type="button"
                        className={`flex-shrink-0 rounded-md border-2 p-0.5 transition-colors relative ${
                          isCurrent
                            ? "border-primary"
                            : isViewing
                            ? "border-[hsl(200_70%_50%)]"
                            : "border-transparent hover-elevate"
                        }`}
                        onClick={async () => {
                          if (isCurrent || isViewing) {
                            setViewingNearbyIdx(null);
                          } else {
                            setViewingNearbyIdx(origIdx);
                          }
                        }}
                        title={`${photo.aisle ? `Aisle ${photo.aisle} - ` : ""}${photo.section ? `Section ${photo.section}` : photo.filename || `Photo ${origIdx + 1}`}${photo.dbId && incompletePinsMap.has(photo.dbId) ? ` (${incompletePinsMap.get(photo.dbId)} incomplete)` : ""}`}
                        data-testid={`nearby-photo-${origIdx}`}
                      >
                        {photo.dbId && incompletePinsMap.has(photo.dbId) && (
                          <span className="absolute -top-1.5 -right-1.5 inline-flex items-center justify-center min-w-[16px] h-[16px] rounded-full bg-[hsl(30_90%_45%)] text-white text-[9px] font-bold px-0.5 z-10" data-testid={`badge-nearby-incomplete-${origIdx}`}>
                            {incompletePinsMap.get(photo.dbId)}
                          </span>
                        )}
                        <img
                          src={photo.url}
                          alt={photo.filename || `Photo ${origIdx + 1}`}
                          className="w-16 h-12 object-cover rounded-[4px]"
                        />
                        <div className="text-[10px] text-center truncate max-w-[64px] text-muted-foreground mt-0.5">
                          {photo.aisle && photo.section ? `${photo.aisle}-${photo.section}` : photo.section || `#${origIdx + 1}`}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <div className="space-y-3">
              {hasFullReelAccess && pinsLoaded && selectedPinId && localPins.length > 0 && currentPhoto && (() => {
                const selectedPin = localPins.find(p => p.id === selectedPinId);
                if (!selectedPin) return null;
                return (
                  <>
                    <div
                      ref={(el) => {
                        if (el) {
                          const h = el.offsetHeight;
                          if (h !== previewHeight) setPreviewHeight(h);
                        }
                      }}
                      className="fixed top-[53px] left-4 z-30 w-fit bg-background/95 backdrop-blur-sm rounded-md pb-1"
                    >
                      <ReelCropPreview
                        photoUrl={currentPhoto.url}
                        pinX={selectedPin.x}
                        pinY={selectedPin.y}
                        label={formatPinLabel(selectedPin.label)}
                        zoomLevel={zoomLevel}
                        onZoomChange={setZoomLevel}
                        onClose={() => setSelectedPinId(null)}
                      />
                    </div>
                    <div style={{ height: previewHeight }} />
                  </>
                );
              })()}
              <div className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-[hsl(18_60%_40%)] dark:text-[hsl(25_70%_60%)]" data-testid="text-pin-table-title">Enter Details for Each Pin #</div>
              <div className="overflow-x-auto">
                <table className="pin-entry-table" ref={pinTableRef} data-testid="pin-entry-table">
                  <thead>
                    <tr>
                      <th style={{ width: 70, textAlign: "center" }}>PIN #:</th>
                      <th style={{ minWidth: 140 }}>Catalog:</th>
                      <th style={{ width: 80, textAlign: "center" }}><span className="hidden sm:inline">Vendor Code:</span><span className="sm:hidden">VEN:</span></th>
                      <th style={{ width: 80 }}><span className="hidden sm:inline">Reel Footage:</span><span className="sm:hidden">LENGTH:</span></th>
                      <th style={{ width: 60, textAlign: "center" }}># of Reels:</th>
                      <th style={{ width: 40 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {(pinsLoaded ? localPins : []).map((pin, index) => (
                      <tr
                        key={pin.id}
                        ref={(el) => { if (el) rowRefs.current.set(pin.id, el); else rowRefs.current.delete(pin.id); }}
                        data-testid={`pin-entry-row-${index}`}
                        className={`${selectedPinId === pin.id ? "ring-1 ring-primary/40" : ""} ${pin.flagged ? "flagged-row" : ""}`}
                      >
                        <td style={{ textAlign: "center" }}>
                          <span
                            className="pin-position-cell cursor-pointer"
                            onClick={() => {
                              setSelectedPinId(pin.id);
                              const pinEl = containerRef.current?.querySelector(`[data-pin-id="${pin.id}"]`);
                              if (pinEl) pinEl.scrollIntoView({ behavior: "smooth", block: "center" });
                            }}
                            data-testid={`pin-label-link-${pin.id}`}
                          >{formatPinLabel(pin.label)}</span>
                        </td>
                        <td className="relative">
                          <input
                            type="text"
                            className="input-caps"
                            value={pin.wireDetails || ""}
                            onChange={(e) => {
                              clearSuggestionBlurTimer();
                              const val = e.target.value.toUpperCase();
                              updatePinField(pin.id, "wireDetails", val);
                              const matches = lookupCatalog(val, userParsedCatalog, "footage-ascending");
                              setSuggestions(matches);
                              setSuggestionIndex(-1);
                              if (matches.length > 0) {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setSuggestionPos({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width });
                                setActiveSuggestionPin(pin.id);
                              } else {
                                setActiveSuggestionPin(null);
                                setSuggestionPos(null);
                              }
                            }}
                            onFocus={(e) => {
                              clearSuggestionBlurTimer();
                              setSelectedPinId(pin.id);
                              setSuggestionIndex(-1);
                              scrollInputIntoView(e.currentTarget);
                              if (pin.wireDetails) {
                                const matches = lookupCatalog(pin.wireDetails, userParsedCatalog, "footage-ascending");
                                setSuggestions(matches);
                                if (matches.length > 0) {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setSuggestionPos({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width });
                                  setActiveSuggestionPin(pin.id);
                                }
                              }
                            }}
                            onBlur={() => {
                              clearSuggestionBlurTimer();
                              suggestionBlurTimerRef.current = setTimeout(() => {
                                suggestionBlurTimerRef.current = null;
                                setActiveSuggestionPin(null);
                                setSuggestionIndex(-1);
                                setSuggestionPos(null);
                              }, 200);
                              // Always attempt auto-fill on blur/tab so ambiguous-match
                              // toast fires even when the dropdown was open but nothing
                              // was highlighted. Suggestion-click race is safe: onMouseDown
                              // on suggestion items fires before onBlur, so the match is
                              // already applied and applyAutoFill will find an exact hit.
                              applyAutoFill(pin.id);
                            }}
                            onKeyDown={(e) => {
                              if (activeSuggestionPin === pin.id && suggestions.length > 0) {
                                if (e.key === "ArrowDown") {
                                  e.preventDefault();
                                  setSuggestionIndex(prev => Math.min(prev + 1, suggestions.length - 1));
                                } else if (e.key === "ArrowUp") {
                                  e.preventDefault();
                                  setSuggestionIndex(prev => Math.max(prev - 1, -1));
                                } else if (e.key === "Enter") {
                                  e.preventDefault();
                                  let s = suggestionIndex >= 0 ? suggestions[suggestionIndex] : null;
                                  if (!s) {
                                    // No arrow-key selection — resolve using same logic as applyAutoFill:
                                    // exact normalized match first, then sole candidate, else ambiguous.
                                    const typed = (e.currentTarget as HTMLInputElement).value;
                                    const normalized = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
                                    const exact = suggestions.find(m => m.catalog === normalized || m.aliasLabel === normalized);
                                    if (exact) {
                                      s = exact;
                                    } else if (suggestions.length === 1) {
                                      s = suggestions[0];
                                    } else {
                                      toast({ title: "Ambiguous catalog entry", description: "Multiple matches found — select one from the dropdown.", variant: "destructive" });
                                    }
                                  }
                                  if (s) {
                                    updatePinField(pin.id, "wireDetails", s.catalog);
                                    if (s.vendor) updatePinField(pin.id, "vendorCode", s.vendor);
                                    if (s.footage) updatePinField(pin.id, "footage", s.footage);
                                    if (s.aliasLabel) {
                                      updatePinField(pin.id, "aliasUsed", s.aliasLabel);
                                      appendAliasToPhotoNotes(s.aliasLabel, pin.label);
                                    }
                                    clearSuggestionBlurTimer();
                                    setActiveSuggestionPin(null);
                                    setSuggestions([]);
                                    setSuggestionIndex(-1);
                                    setSuggestionPos(null);
                                    const nextInput = document.querySelector(`[data-testid="input-wire-details-${index + 1}"]`) as HTMLInputElement | null;
                                    if (nextInput) setTimeout(() => nextInput.focus(), 0);
                                  }
                                } else if (e.key === "Escape") {
                                  clearSuggestionBlurTimer();
                                  setActiveSuggestionPin(null);
                                  setSuggestions([]);
                                  setSuggestionIndex(-1);
                                  setSuggestionPos(null);
                                }
                              }
                            }}
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="characters"
                            placeholder="Type catalog..."
                            data-testid={`input-wire-details-${index}`}
                          />
                          {activeSuggestionPin === pin.id && suggestions.length > 0 && suggestionPos && (() => {
                            const dropDown = window.innerHeight - suggestionPos.bottom >= 180;
                            return (
                              <div
                                ref={suggestionsRef}
                                style={{
                                  position: "fixed",
                                  left: suggestionPos.left,
                                  width: Math.max(suggestionPos.width, 220),
                                  zIndex: 9999,
                                  ...(dropDown
                                    ? { top: suggestionPos.bottom + 2 }
                                    : { bottom: window.innerHeight - suggestionPos.top + 2 }),
                                }}
                                className="max-h-48 overflow-y-auto rounded-md border bg-popover shadow-lg"
                                data-testid={`suggestions-${index}`}
                              >
                                {suggestions.map((s, si) => (
                                  <button
                                    key={`${s.vendor}-${s.catalog}`}
                                    type="button"
                                    className={`w-full text-left px-2 py-1.5 text-xs cursor-pointer border-b last:border-b-0 border-border/50 ${si === suggestionIndex ? "bg-primary text-primary-foreground font-medium" : ""}`}
                                    onMouseEnter={() => setSuggestionIndex(si)}
                                    onMouseDown={(e) => {
                                      e.preventDefault();
                                      updatePinField(pin.id, "wireDetails", s.catalog);
                                      if (s.vendor) updatePinField(pin.id, "vendorCode", s.vendor);
                                      if (s.footage) updatePinField(pin.id, "footage", s.footage);
                                      if (s.aliasLabel) {
                                        updatePinField(pin.id, "aliasUsed", s.aliasLabel);
                                        appendAliasToPhotoNotes(s.aliasLabel, pin.label);
                                      }
                                      clearSuggestionBlurTimer();
                                      setActiveSuggestionPin(null);
                                      setSuggestions([]);
                                      setSuggestionIndex(-1);
                                      setSuggestionPos(null);
                                      const nextInput = document.querySelector(`[data-testid="input-wire-details-${index + 1}"]`) as HTMLInputElement | null;
                                      if (nextInput) setTimeout(() => nextInput.focus(), 0);
                                    }}
                                    data-testid={`suggestion-${s.catalog}`}
                                  >
                                    {s.aliasLabel ? (
                                      <>
                                        <span className="font-mono font-semibold">{s.aliasLabel}</span>
                                        <span className="text-muted-foreground mx-1">→</span>
                                        <span className="font-mono">{s.catalog}</span>
                                        <span className="text-muted-foreground ml-1">({s.vendor})</span>
                                      </>
                                    ) : (
                                      <>
                                        <span className="font-mono font-semibold">{s.catalog}</span>
                                        <span className="text-muted-foreground ml-2">{s.description}</span>
                                        {s.footage && <span className="text-muted-foreground ml-1">({toDisplayUnit(s.footage, currentUnit)}{uLabel})</span>}
                                      </>
                                    )}
                                  </button>
                                ))}
                              </div>
                            );
                          })()}
                        </td>
                        <td style={{ textAlign: "center" }}>
                          <select
                            value={customCodePinId === pin.id ? "__custom__" : (pin.vendorCode || "")}
                            onChange={(e) => {
                              if (e.target.value === "__custom__") {
                                setCustomCodeInput("");
                                setCustomCodePinId(pin.id);
                              } else {
                                updatePinField(pin.id, "vendorCode", e.target.value);
                              }
                            }}
                            onFocus={(e) => { setSelectedPinId(pin.id); scrollInputIntoView(e.currentTarget); }}
                            data-testid={`select-vendor-code-${index}`}
                          >
                            <option value="">--</option>
                            {vendorCodes.map(code => (
                              <option key={code} value={code}>{code}</option>
                            ))}
                            <option value="__custom__">Custom...</option>
                          </select>
                          {customCodePinId === pin.id && (
                            <div className="flex items-center gap-1 mt-1">
                              <input
                                type="text"
                                value={customCodeInput}
                                onChange={(e) => setCustomCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3))}
                                maxLength={3}
                                placeholder="ABC"
                                className="w-14 text-center uppercase border rounded px-1"
                                autoFocus
                                data-testid={`input-custom-vendor-${index}`}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && customCodeInput.length === 3) {
                                    addCustomCode(customCodeInput);
                                    updatePinField(pin.id, "vendorCode", customCodeInput);
                                    setCustomCodePinId(null);
                                    setCustomCodeInput("");
                                  } else if (e.key === "Escape") {
                                    setCustomCodePinId(null);
                                    setCustomCodeInput("");
                                  }
                                }}
                              />
                              <button
                                onClick={() => {
                                  if (customCodeInput.length === 3) {
                                    addCustomCode(customCodeInput);
                                    updatePinField(pin.id, "vendorCode", customCodeInput);
                                    setCustomCodePinId(null);
                                    setCustomCodeInput("");
                                  }
                                }}
                                className="text-xs px-1 border rounded"
                                data-testid={`button-save-custom-vendor-${index}`}
                              >OK</button>
                            </div>
                          )}
                        </td>
                        <td>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={
                              focusedFootagePinId === pin.id || pin.footage == null
                                ? (pin.footage != null ? toDisplayUnit(pin.footage, currentUnit) : "")
                                : toDisplayUnit(pin.footage, currentUnit).toLocaleString()
                            }
                            onChange={(e) => {
                              const raw = e.target.value.replace(/,/g, "");
                              updatePinField(pin.id, "footage", raw ? toBaseFeet(parseInt(raw), currentUnit) : undefined);
                            }}
                            onFocus={(e) => { setSelectedPinId(pin.id); setFocusedFootagePinId(pin.id); scrollInputIntoView(e.currentTarget); }}
                            onBlur={() => setFocusedFootagePinId(null)}
                            autoComplete="off"
                            data-testid={`input-footage-${index}`}
                          />
                        </td>
                        <td style={{ textAlign: "center" }}>
                          <input
                            type="number"
                            value={pin.reelCount}
                            onChange={(e) => updatePinField(pin.id, "reelCount", Math.max(1, parseInt(e.target.value) || 1))}
                            onFocus={(e) => { setSelectedPinId(pin.id); scrollInputIntoView(e.currentTarget); }}
                            min={1}
                            inputMode="numeric"
                            autoComplete="off"
                            style={{ width: "100%", textAlign: "center" }}
                            data-testid={`input-reels-${index}`}
                          />
                        </td>
                        <td style={{ whiteSpace: "nowrap", textAlign: "center" }}>
                          <button
                            type="button"
                            className="clear-row-btn"
                            onClick={() => clearRow(pin.id)}
                            title="Clear row"
                            data-testid={`button-clear-row-${index}`}
                          >
                            &#10005;
                          </button>
                          {pin.flagged ? (
                            <button
                              type="button"
                              className="flag-btn flagged"
                              onClick={(e) => {
                                e.stopPropagation();
                                doFlagPin(pin.id, false);
                              }}
                              title="Remove re-shoot flag"
                              data-testid={`button-flag-${index}`}
                            >
                              <Flag className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <Popover
                              open={flagPopoverPinId === pin.id}
                              onOpenChange={(open) => {
                                if (open) {
                                  setFlagPopoverPinId(pin.id);
                                  setFlagReasonDraft("");
                                } else {
                                  setFlagPopoverPinId(null);
                                }
                              }}
                            >
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  className="flag-btn"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Flag for re-shoot"
                                  data-testid={`button-flag-${index}`}
                                >
                                  <Flag className="h-3.5 w-3.5" />
                                </button>
                              </PopoverTrigger>
                              <PopoverContent
                                className="w-64 p-3 space-y-2"
                                onClick={(e) => e.stopPropagation()}
                                data-testid={`popover-flag-reason-${index}`}
                              >
                                <p className="text-xs font-medium">Flag for re-shoot</p>
                                <Input
                                  placeholder="Reason (optional)"
                                  value={flagReasonDraft}
                                  onChange={(e) => setFlagReasonDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      doFlagPin(pin.id, true, flagReasonDraft.trim() || undefined);
                                      setFlagPopoverPinId(null);
                                    }
                                  }}
                                  data-testid={`input-flag-reason-${index}`}
                                  autoFocus
                                />
                                <div className="flex justify-end gap-1">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setFlagPopoverPinId(null)}
                                    data-testid={`button-flag-cancel-${index}`}
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    size="sm"
                                    onClick={() => {
                                      doFlagPin(pin.id, true, flagReasonDraft.trim() || undefined);
                                      setFlagPopoverPinId(null);
                                    }}
                                    data-testid={`button-flag-confirm-${index}`}
                                  >
                                    <Flag className="h-3.5 w-3.5 mr-1" />
                                    Flag
                                  </Button>
                                </div>
                              </PopoverContent>
                            </Popover>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {batchProgress && (
                <div className="space-y-2" data-testid="batch-progress">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Creating entries...</span>
                    <span>{batchProgress.current} / {batchProgress.total}</span>
                  </div>
                  <Progress value={(batchProgress.current / batchProgress.total) * 100} />
                  {batchProgress.errors.length > 0 && (
                    <div className="flex items-center gap-1 text-xs text-destructive">
                      <AlertTriangle className="h-3 w-3" />
                      Failed: {batchProgress.errors.join(", ")}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  className="bg-[hsl(145_60%_28%)] text-white border-[hsl(145_60%_22%)]"
                  onClick={handleCommitClick}
                  disabled={!pinsLoaded || createEntries.isPending || !aisle || !effectiveCanEdit || localPins.length === 0}
                  data-testid="button-create-entries-from-pins"
                >
                  {createEntries.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  Add Reel(s) from Image
                </Button>
                {nextReelCount > 0 && (
                  <Button
                    size="sm"
                    className="bg-[hsl(30_90%_45%)] text-white border border-[hsl(30_90%_35%)]"
                    onClick={navigateToNextIncomplete}
                    data-testid="button-next-incomplete"
                  >
                    <AlertCircle className="h-3.5 w-3.5 mr-1" />
                    <span className="text-xs font-semibold">Go To Next Reel ({nextReelCount})</span>
                  </Button>
                )}
              </div>
              {!aisle && (
                <p className="text-xs text-center text-muted-foreground" data-testid="text-create-entries-hint">
                  Fill in Aisle above to enable this button
                </p>
              )}

              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  variant="outline"
                  className="border-[hsl(18_40%_50%/0.5)] text-[hsl(18_60%_40%)] dark:text-[hsl(25_60%_70%)] dark:border-[hsl(215_30%_50%/0.4)]"
                  onClick={() => {
                    setLocalPins((prev) => prev.map((p) => ({
                      ...p,
                      wireDetails: undefined,
                      vendorCode: undefined,
                      footage: undefined,
                      reelCount: 1,
                    })));
                  }}
                  disabled={!pinsLoaded || createEntries.isPending || !localPins.some(p => p.wireDetails || p.vendorCode || p.footage != null || (p.reelCount ?? 1) !== 1)}
                  data-testid="button-clear-pins"
                >
                  Clear All Details
                </Button>
              </div>

          </div>
        </>
      )}

      <Dialog open={hasFullReelAccess && !!relabelPinId} onOpenChange={(open) => { if (!open) { setRelabelPinId(null); setRelabelValue(""); setRelabelIsCommitted(false); } }}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>Rename Pin</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Enter new shelf/spot code:</p>
          <Input
            value={relabelValue}
            onChange={(e) => setRelabelValue(e.target.value)}
            placeholder="e.g., 9001"
            className="text-center font-mono text-lg"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); applyRelabel(); }
              if (e.key === "Escape") { setRelabelPinId(null); setRelabelValue(""); setRelabelIsCommitted(false); }
            }}
            data-testid="input-relabel-pin"
          />
          <div className="flex gap-3">
            <Button variant="outline" className="flex-1" onClick={() => { setRelabelPinId(null); setRelabelValue(""); setRelabelIsCommitted(false); }} data-testid="button-cancel-relabel">
              Cancel
            </Button>
            <Button className="flex-1" onClick={applyRelabel} disabled={!relabelValue.trim()} data-testid="button-save-relabel">
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={detailWarnLabels.length > 0} onOpenChange={(open) => { if (!open) setDetailWarnLabels([]); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Detail photo available</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <p className="mb-2">
                  {detailWarnLabels.length === 1
                    ? <>Pin <span className="font-mono font-semibold text-foreground">{detailWarnLabels[0]}</span> has a detail photo.</>
                    : <>Pins <span className="font-mono font-semibold text-foreground">{detailWarnLabels.join(", ")}</span> each have a detail photo.</>
                  }
                </p>
                <p>For the most accurate data, fill in and commit from the detail shot instead of the overview photo.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogAction
              className="bg-secondary text-secondary-foreground hover:bg-secondary/80"
              onClick={() => {
                detailWarnLabels.forEach(l => dismissedDetailWarn.current.add(l));
                setDetailWarnLabels([]);
                handleCommitClick();
              }}
              data-testid="button-detail-warn-commit-anyway"
            >
              Commit anyway
            </AlertDialogAction>
            <AlertDialogAction
              onClick={() => {
                const targetLabel = detailWarnLabels[0];
                const targetDbId = photos.find(
                  ph => ph.parentPhotoId === currentPhoto?.dbId && ph.linkedPinLabel === targetLabel
                )?.id;
                if (targetDbId != null) {
                  const idx = uploadedPhotos.findIndex(p => p.dbId === targetDbId);
                  if (idx !== -1) setCurrentPhotoIdx(idx);
                }
                setDetailWarnLabels([]);
              }}
              data-testid="button-detail-warn-go-to-detail"
            >
              Go to detail shot
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={hasFullReelAccess && stickerConfirmOpen}
        onOpenChange={(open) => {
          setStickerConfirmOpen(open);
          if (!open) setStickerConfirmPhotos(null);
        }}
      >
        <AlertDialogContent data-testid="green-sticker-all-photos-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Scan all {stickerConfirmPhotos?.total ?? 0} photos in this session?</AlertDialogTitle>
            <AlertDialogDescription>
              The scan checks every saved, non-deleted photo in this session, including photos on later pages.
              Green sticker regions are sent for AI text reading. Results and catalog suggestions stay review-only;
              no inventory entry or catalog item is created. You can stop after the current request, and completed
              results will remain saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-all-green-sticker-scan">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!stickerConfirmPhotos || stickerScanActive}
              onClick={(event) => {
                event.preventDefault();
                const snapshot = stickerConfirmPhotos;
                setStickerConfirmOpen(false);
                setStickerConfirmPhotos(null);
                if (snapshot) void startStickerScan("all", snapshot.photos);
              }}
              data-testid="button-confirm-all-green-sticker-scan"
            >
              Start Scan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={hasFullReelAccess && autoPinConfirmOpen}
        onOpenChange={(open) => {
          setAutoPinConfirmOpen(open);
          if (!open) setAutoPinConfirmPhotos(null);
        }}
      >
        <AlertDialogContent data-testid="hybrid-auto-pin-all-photos-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Auto-Pin all {autoPinConfirmPhotos?.total ?? 0} photos in this session?</AlertDialogTitle>
            <AlertDialogDescription>
              Auto-Pin checks every saved, non-deleted photo in this session, including photos on later pages, at a{" "}
              {Math.round(autoPinConfidence * 100)}% confidence threshold. Confident foreground reels are placed as
              editable draft pins synced to collaborators without duplicating existing pins or committing inventory
              entries.
              {autoPinScanLabels
                ? " Eligible newly placed pins will also be sent to the AI Label Scanner for review."
                : " You can review or edit placed draft pins and run the AI Label Scanner afterward."}{" "}
              You can cancel immediately at any time, and already-placed draft pins will remain saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-all-auto-pin">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!autoPinConfirmPhotos || autoPinActive}
              onClick={(event) => {
                event.preventDefault();
                const snapshot = autoPinConfirmPhotos;
                setAutoPinConfirmOpen(false);
                setAutoPinConfirmPhotos(null);
                if (snapshot) void startHybridAutoPin("all", snapshot.photos);
              }}
              data-testid="button-confirm-all-auto-pin"
            >
              Start Auto-Pin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={hasFullReelAccess && !!conflictDialog} onOpenChange={(open) => { if (!open) setConflictDialog(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Pin label conflict detected</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <p className="mb-2">The following pin labels already have committed entries for this photo:</p>
                <p className="font-mono font-semibold text-foreground mb-3">
                  {conflictDialog?.conflicts.map(c => c.label).join(", ")}
                </p>
                <p>How would you like to proceed?</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogCancel onClick={() => setConflictDialog(null)} data-testid="button-conflict-cancel">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={() => { setConflictDialog(null); createEntries.mutate({ overwrite: false }); }}
              data-testid="button-conflict-duplicates"
            >
              Create duplicates
            </AlertDialogAction>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90 text-white"
              onClick={() => { setConflictDialog(null); createEntries.mutate({ overwrite: true }); }}
              data-testid="button-conflict-overwrite"
            >
              Overwrite existing
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      </div>

      {hasFullReelAccess && isMobile && (
        <Sheet open={scanPanelOpen} onOpenChange={(open) => {
          if (!open) {
            setScanPanelOpen(false);
            try { localStorage.setItem(scanPanelOpenKey(sessionId), "false"); } catch {}
          }
        }}>
          <SheetContent
            side="bottom"
            className="h-[65vh] bg-[hsl(25_12%_12%)] border-t border-[hsl(280_50%_30%/0.4)] p-4 overflow-y-auto"
            data-testid="scan-panel-mobile-sheet"
          >
            <div className="flex items-center gap-2 mb-3">
              <ScanLine className="h-4 w-4 text-[hsl(280_60%_55%)]" />
              <span className="text-sm font-semibold text-[hsl(280_60%_70%)]">Scan Panel</span>
            </div>
            <LabelScannerTab
              sessionId={sessionId}
              photos={photos}
              currentPhotoId={scanPanelCurrentPhotoId}
              canEdit={canEdit}
              isAdmin={isAdmin}
              onPinDataChanged={onPinDataChanged}
              onlineUsers={onlineUsers}
              pushUndo={onPushUndo}
              onApplied={onScanApplied}
              onBatchModeChange={setScanBatchMode}
              onClose={toggleScanPanel}
            />
          </SheetContent>
        </Sheet>
      )}
      <Sheet open={hasFullReelAccess && !!editingCommittedPinId} onOpenChange={(open) => {
        if (!open) setEditingCommittedPinId(null);
      }}>
        <SheetContent
          side="bottom"
          className="bg-card border-t border-border p-4 overflow-y-auto"
          style={{ maxHeight: "60vh" }}
          data-testid="committed-pin-edit-sheet"
        >
          <div className="space-y-3 max-w-md mx-auto">
            <div className="flex items-center gap-2 mb-1">
              <Pencil className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm font-semibold">Edit Pin P{committedEditState.label}</span>
            </div>
            <div>
              <label className="text-[11px] font-medium text-muted-foreground mb-0.5 block">Relabel Pin:</label>
              <Input
                value={committedEditState.label}
                onChange={(e) => setCommittedEditState(s => ({ ...s, label: e.target.value }))}
                className="h-8 text-sm font-mono"
                data-testid="input-committed-relabel"
              />
            </div>
            <div className="relative">
              <label className="text-[11px] font-medium text-muted-foreground mb-0.5 block">Catalog:</label>
              <Input
                value={committedEditState.wireDetails}
                onChange={(e) => {
                  clearCommittedSuggestionBlurTimer();
                  const val = e.target.value.toUpperCase();
                  setCommittedEditState(s => ({ ...s, wireDetails: val }));
                  if (val.length >= 2) {
                    const matches = lookupCatalog(val, userParsedCatalog, "footage-ascending");
                    setCommittedCatalogSuggestions(matches);
                    setShowCommittedCatalogSuggestions(matches.length > 0);
                  } else {
                    setCommittedCatalogSuggestions([]);
                    setShowCommittedCatalogSuggestions(false);
                  }
                }}
                onFocus={() => {
                  clearCommittedSuggestionBlurTimer();
                  if (committedEditState.wireDetails.length >= 2) {
                    const matches = lookupCatalog(committedEditState.wireDetails, userParsedCatalog, "footage-ascending");
                    setCommittedCatalogSuggestions(matches);
                    setShowCommittedCatalogSuggestions(matches.length > 0);
                  }
                }}
                onBlur={() => {
                  clearCommittedSuggestionBlurTimer();
                  committedSuggestionBlurTimerRef.current = setTimeout(() => {
                    committedSuggestionBlurTimerRef.current = null;
                    setShowCommittedCatalogSuggestions(false);
                  }, 200);
                }}
                className="h-8 text-sm uppercase"
                autoComplete="off"
                data-testid="input-committed-catalog"
              />
              {showCommittedCatalogSuggestions && committedCatalogSuggestions.length > 0 && (
                <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-md shadow-lg max-h-36 overflow-y-auto" data-testid="committed-catalog-suggestions">
                  {committedCatalogSuggestions.map((s) => (
                    <button
                      key={s.catalog}
                      type="button"
                      className="w-full text-left px-2 py-1.5 text-xs hover:bg-accent hover:text-accent-foreground border-b border-border/30 last:border-0"
                      onMouseDown={(e) => { e.preventDefault(); clearCommittedSuggestionBlurTimer(); applyCommittedCatalogMatch(s); }}
                      data-testid={`committed-suggestion-${s.catalog}`}
                    >
                      <span className="font-mono font-semibold">{s.catalog}</span>
                      {s.footage && <span className="text-orange-500 ml-1">({toDisplayUnit(s.footage, currentUnit)}{uLabel})</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="text-[11px] font-medium text-muted-foreground mb-0.5 block">Vendor Code:</label>
              <Input
                value={committedEditState.vendorCode}
                onChange={(e) => setCommittedEditState(s => ({ ...s, vendorCode: e.target.value.toUpperCase().slice(0, 3) }))}
                className="h-8 text-sm uppercase"
                maxLength={3}
                list="vendor-code-suggestions-committed"
                data-testid="input-committed-vendor"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-medium text-muted-foreground mb-0.5 block">Per-reel footage ({uLabel}):</label>
                <Input
                  type="number"
                  value={committedEditState.footage}
                  onChange={(e) => {
                    const value = e.target.value;
                    committedEditedFeet.current = value === "" ? null : toBaseFeet(Number(value), currentUnit);
                    setCommittedEditState(s => ({ ...s, footage: value }));
                  }}
                  className="h-8 text-sm"
                  data-testid="input-committed-footage"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-muted-foreground mb-0.5 block"># Reels:</label>
                <Input
                  type="number"
                  value={committedEditState.reelCount}
                  onChange={(e) => setCommittedEditState(s => ({ ...s, reelCount: e.target.value }))}
                  min={1}
                  className="h-8 text-sm"
                  data-testid="input-committed-reel-count"
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Per-reel footage stays fixed when # Reels changes. Saving updates total footage across all reels.</p>
            <div className="flex gap-2 pt-1">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 h-8"
                onClick={() => setEditingCommittedPinId(null)}
                data-testid="button-cancel-committed-edit"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                className="flex-1 h-8"
                onClick={saveCommittedPinEdit}
                data-testid="button-save-committed-edit"
              >
                Save
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <ParentPinPickerDialog
        open={linkingChildPin !== null}
        onOpenChange={(open) => {
          if (!open) setLinkingChildPin(null);
        }}
        childPin={linkingChildPin}
        parentPhoto={currentParentPhotoRecord}
        entries={sessionEntries ?? []}
        sessionPins={sessionPins}
        onLinked={handleParentPinLinked}
      />
      <datalist id="vendor-code-suggestions-committed">
        {vendorCodes.map(code => (
          <option key={code} value={code} />
        ))}
      </datalist>
    </div>
    </PullToRefresh>
  );
}

import { useState, useRef, useCallback, useEffect, useReducer } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Camera, X, Loader2, AlertTriangle, Check,
  ImagePlus, RotateCw, ChevronLeft, Smartphone, Plus, Minus,
  ListPlus, Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import {
  saveToQueue,
  removeFromQueue,
  getQueuedPhotos,
  getPhotoUploadCooldown,
  clearQueuedPhotos,
  beginQueuedPhotoDiscard,
  completeQueuedPhotoDiscard,
  cancelQueuedPhotoDiscard,
  isQueuedPhotoDiscardRequested,
  claimPhotoInFlight,
  clearPhotoInFlight,
  ensurePhotoRegistrationKey,
  persistPhotoUploadedObjectPath,
  registerQueuedPhoto,
  onQueueChange,
  initializeOfflineQueueIdentity,
  deferPhotoUpload,
  isPhotoWaiting,
  reserveAutoSections,
} from "@/lib/offlineQueue";
import { UploadWaitError, computeUploadWaitMs, isUploadWaitStatus } from "@/lib/uploadBackoff";
import { MobileImageFormatError, prepareMobileImage } from "@/lib/prepareMobileImage";
import { getNextAutoSection, isAutoNumberedAisle } from "@/lib/autoSection";
import type { AutoSectionRecord } from "@/lib/autoSection";
import SingleEntryMode from "./SingleEntryMode";
import type { FlaggedPinDetailContext } from "./FlaggedReels";
import type { Entry, Photo } from "@shared/schema";

const MAX_AUTO_RETRIES = 3;

function replaceLastOccurrence(value: string, search: string, replacement: string): string {
  const index = value.lastIndexOf(search);
  if (index < 0) return value;
  return value.slice(0, index) + replacement + value.slice(index + search.length);
}

function removeLastOccurrenceWithSeparator(value: string, search: string): string {
  const index = value.lastIndexOf(search);
  if (index < 0) return value;
  const start = index > 0 && value[index - 1] === "\n" ? index - 1 : index;
  return value.slice(0, start) + value.slice(index + search.length);
}

type UploadQueueItem = {
  queueId: string;
  registrationKey: string;
  file: File;
  originalFilename: string;
  uploadFilename: string;
  width?: number;
  height?: number;
  photoQuality: number;
  blobUrl: string;
  aisle: string;
  section: string;
  autoSection: boolean;
  autoSectionStep?: number;
  notes: string;
  isOnFloor: boolean;
  isAlternateViewpoint: boolean;
  status: "pending" | "uploading" | "waiting" | "failed" | "terminal";
  errorMessage?: string;
  retries: number;
  waitUntil?: number;
  uploadedObjectPath?: string;
};

type DiscardSnapshot = {
  ids: string[];
  sessionId: number;
  identityId: string;
};

type MobileCaptureLocation = {
  aisle: string;
  section: string;
  defaultAisle: string | null;
  prefixApplied: boolean;
  userEditVersion: number;
  preReceivingSnapshot: { aisle: string; section: string } | null;
};

type MobileCaptureLocationAction =
  | { type: "aisle-changed"; value: string; userEditVersion: number }
  | { type: "section-changed"; value: string; userEditVersion: number }
  | { type: "step-aisle"; direction: -1 | 1; userEditVersion: number }
  | { type: "step-section"; direction: -1 | 1; userEditVersion: number }
  | { type: "set-receiving"; enabled: boolean; defaultAisle: string | null; userEditVersion: number }
  | {
      type: "settings-loaded";
      defaultAisle: string;
      hasInitialAisle: boolean;
      userEditVersion: number;
    }
  | { type: "clear"; userEditVersion: number };

function isReceivingAisle(aisle: string): boolean {
  return aisle.trim().toLowerCase() === "receiving";
}

function mobileCaptureLocationReducer(
  state: MobileCaptureLocation,
  action: MobileCaptureLocationAction,
): MobileCaptureLocation {
  switch (action.type) {
    case "aisle-changed":
      return { ...state, aisle: action.value, userEditVersion: action.userEditVersion };
    case "section-changed":
      return { ...state, section: action.value, userEditVersion: action.userEditVersion };
    case "step-aisle": {
      const current = parseInt(state.aisle, 10);
      const value = action.direction < 0
        ? (Number.isNaN(current) ? 0 : Math.max(0, current - 1))
        : (Number.isNaN(current) ? 1 : current + 1);
      return {
        ...state,
        aisle: String(value).padStart(Math.max(state.aisle.length, 1), "0"),
        userEditVersion: action.userEditVersion,
      };
    }
    case "step-section": {
      const current = parseInt(state.section, 10);
      const value = action.direction < 0
        ? (Number.isNaN(current) ? 0 : Math.max(0, current - 1))
        : (Number.isNaN(current) ? 1 : current + 1);
      return {
        ...state,
        section: String(value).padStart(Math.max(state.section.length, 1), "0"),
        userEditVersion: action.userEditVersion,
      };
    }
    case "set-receiving":
      if (action.enabled) {
        return {
          ...state,
          aisle: "Receiving",
          section: "",
          userEditVersion: action.userEditVersion,
          preReceivingSnapshot: { aisle: state.aisle, section: state.section },
        };
      } else {
        const snapshot = state.preReceivingSnapshot;
        return {
          ...state,
          aisle: snapshot?.aisle || state.defaultAisle || action.defaultAisle || "",
          section: snapshot?.section ?? "",
          userEditVersion: action.userEditVersion,
          preReceivingSnapshot: null,
        };
      }
    case "settings-loaded":
      if (action.userEditVersion < state.userEditVersion) {
        const snapshot = state.preReceivingSnapshot;
        const receivingActive = isReceivingAisle(state.aisle);
        return {
          ...state,
          defaultAisle: action.defaultAisle,
          prefixApplied: state.prefixApplied || receivingActive,
          preReceivingSnapshot: receivingActive && snapshot && !snapshot.aisle
            ? { ...snapshot, aisle: action.defaultAisle }
            : snapshot,
        };
      }
      if (action.hasInitialAisle) {
        return state.defaultAisle === action.defaultAisle
          ? state
          : { ...state, defaultAisle: action.defaultAisle };
      }
      if (state.prefixApplied) {
        return state.defaultAisle === action.defaultAisle
          ? state
          : { ...state, defaultAisle: action.defaultAisle };
      }
      if (isReceivingAisle(state.aisle)) {
        const snapshot = state.preReceivingSnapshot;
        return {
          ...state,
          defaultAisle: action.defaultAisle,
          prefixApplied: true,
          preReceivingSnapshot: snapshot && !snapshot.aisle
            ? { ...snapshot, aisle: action.defaultAisle }
            : snapshot,
        };
      }
      if (!state.aisle) {
        return {
          ...state,
          aisle: action.defaultAisle,
          defaultAisle: action.defaultAisle,
          prefixApplied: true,
        };
      }
      return state.defaultAisle === action.defaultAisle
        ? state
        : { ...state, defaultAisle: action.defaultAisle };
    case "clear":
      return {
        ...state,
        aisle: "",
        section: "",
        userEditVersion: action.userEditVersion,
        preReceivingSnapshot: null,
      };
  }
}

function MobileCaptureView({ sessionId, photos, initialAisle, initialSection, detailParentPhotoId, detailFlagContext, onDetailCaptured, onBackToFlagged, onClearUndoHistory }: { sessionId: number; photos: Photo[]; initialAisle?: string; initialSection?: string; detailParentPhotoId?: number | null; detailFlagContext?: FlaggedPinDetailContext | null; onDetailCaptured?: () => void; onBackToFlagged?: () => void; onClearUndoHistory?: () => void }) {
  const { identityId, identityAliases } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const { data: captureSettings } = useQuery<{
    defaultAislePrefix: string | null;
    sectionAdvanceStep: number;
    largerTouchTargets: boolean;
    photoQuality: number;
  }>({
    queryKey: ["/api/settings"],
    select: (data: any) => ({
      defaultAislePrefix: data?.defaultAislePrefix ?? null,
      sectionAdvanceStep: data?.sectionAdvanceStep ?? 1,
      largerTouchTargets: data?.largerTouchTargets ?? false,
      photoQuality: data?.photoQuality ?? 95,
    }),
  });
  const { data: sessionEntries } = useQuery<Entry[]>({
    queryKey: ["/api/sessions", sessionId.toString(), "entries"],
    enabled: sessionId > 0,
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const aisleInputRef = useRef<HTMLInputElement>(null);
  const sectionInputRef = useRef<HTMLInputElement>(null);
  const [location, dispatchLocation] = useReducer(mobileCaptureLocationReducer, {
    aisle: initialAisle || "",
    section: initialSection || "",
    defaultAisle: null,
    prefixApplied: false,
    userEditVersion: 0,
    preReceivingSnapshot: null,
  });
  const locationEditVersionRef = useRef(0);
  const nextLocationEditVersion = () => ++locationEditVersionRef.current;
  const { aisle, section, prefixApplied } = location;
  const isReceiving = isReceivingAisle(aisle);
  const isAutoNumbered = isAutoNumberedAisle(aisle);
  const [activeDetailParentId, setActiveDetailParentId] = useState<number | null>(detailParentPhotoId ?? null);
  const activeDetailRef = useRef(activeDetailParentId);
  activeDetailRef.current = activeDetailParentId;
  const [detailNotes, setDetailNotes] = useState("");
  const [detailReviewPhoto, setDetailReviewPhoto] = useState<{ id: number; objectPath: string; blobUrl?: string } | null>(null);
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailReviewError, setDetailReviewError] = useState<string | null>(null);
  const [recentPhotos, setRecentPhotos] = useState<Array<{ id: number; objectPath: string; notes: string; aisle: string; section: string; isDetailShot: boolean }>>([]);
  const [captureNotes, setCaptureNotes] = useState("");
  const captureNotesRef = useRef(captureNotes);
  const [onFloorChecked, setOnFloorChecked] = useState(false);
  const [damagesAreaChecked, setDamagesAreaChecked] = useState(false);
  const [alternateViewpointChecked, setAlternateViewpointChecked] = useState(false);
  const [showQuickEntry, setShowQuickEntry] = useState(false);
  const [quickEntrySections, setQuickEntrySections] = useState<AutoSectionRecord[]>([]);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [discardSnapshot, setDiscardSnapshot] = useState<DiscardSnapshot | null>(null);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const processingRef = useRef(false);
  const mountedRef = useRef(true);
  const blobUrlsRef = useRef<Set<string>>(new Set());
  const retryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const activeUploadAbortRef = useRef<AbortController | null>(null);
  const activeUploadQueueIdRef = useRef<string | null>(null);
  const activeUploadPromiseRef = useRef<Promise<void> | null>(null);
  const activeIdentityRef = useRef(identityId);
  const discardingIdsRef = useRef<Set<string>>(new Set());
  const discardedIdsRef = useRef<Set<string>>(new Set());
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [clockNow, setClockNow] = useState(Date.now());

  const prevOnFloorTextRef = useRef("");
  const floorNoteManuallyEditedRef = useRef(false);

  const writeCaptureNotes = useCallback((value: string) => {
    captureNotesRef.current = value;
    setCaptureNotes(value);
  }, []);

  const closeDetailReview = useCallback(() => {
    if (detailReviewPhoto?.blobUrl) {
      URL.revokeObjectURL(detailReviewPhoto.blobUrl);
      blobUrlsRef.current.delete(detailReviewPhoto.blobUrl);
    }
    setDetailReviewPhoto(null);
    setDetailNotes("");
    setDetailReviewError(null);
    setActiveDetailParentId(null);
    onDetailCaptured?.();
    onBackToFlagged?.();
  }, [detailReviewPhoto, onBackToFlagged, onDetailCaptured]);

  const completeDetailReview = useCallback(async (unflagSelectedPin: boolean) => {
    if (!detailReviewPhoto || detailSaving) return;
    setDetailSaving(true);
    setDetailReviewError(null);
    let stage: "save" | "unflag" = "save";
    try {
      await apiRequest("PATCH", `/api/photos/${detailReviewPhoto.id}`, { notes: detailNotes.trim() });
      if (unflagSelectedPin) {
        if (!detailFlagContext) throw new Error("The selected flagged reel is unavailable.");
        stage = "unflag";
        await detailFlagContext.resolve();
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "review-responses"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] }),
      ]);
      toast({ title: unflagSelectedPin ? "Detail shot saved and reel un-flagged" : "Detail shot saved" });
      closeDetailReview();
    } catch {
      const message = stage === "unflag"
        ? "Could not un-flag the selected reel. Your review is still open."
        : "Could not save the detail photo notes. Your review is still open.";
      setDetailReviewError(message);
      toast({ title: message, variant: "destructive" });
    } finally {
      setDetailSaving(false);
    }
  }, [closeDetailReview, detailFlagContext, detailNotes, detailReviewPhoto, detailSaving, sessionId, toast]);

  const cancelDetailReview = useCallback(async () => {
    if (!detailReviewPhoto || detailSaving) return;
    setDetailSaving(true);
    setDetailReviewError(null);
    try {
      await apiRequest("DELETE", `/api/photos/${detailReviewPhoto.id}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "entries"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "pins"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "incomplete-pins"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "flagged-pins"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "review-responses"] }),
      ]);
      onClearUndoHistory?.();
      toast({ title: "Detail photo canceled" });
      closeDetailReview();
    } catch {
      const message = "Could not delete the captured detail photo. Your review is still open.";
      setDetailReviewError(message);
      toast({ title: message, variant: "destructive" });
    } finally {
      setDetailSaving(false);
    }
  }, [closeDetailReview, detailReviewPhoto, detailSaving, onClearUndoHistory, sessionId, toast]);

  useEffect(() => {
    if (activeIdentityRef.current !== identityId) {
      activeUploadAbortRef.current?.abort();
      activeUploadAbortRef.current = null;
      setUploadQueue([]);
      processingRef.current = false;
    }
    activeIdentityRef.current = identityId;
  }, [identityId]);

  useEffect(() => {
    const savedSize = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = "16px";
    return () => { document.documentElement.style.fontSize = savedSize; };
  }, []);

  useEffect(() => {
    const defaultAisle = captureSettings?.defaultAislePrefix;
    if (!defaultAisle) return;
    dispatchLocation({
      type: "settings-loaded",
      defaultAisle,
      hasInitialAisle: Boolean(initialAisle),
      userEditVersion: locationEditVersionRef.current,
    });
  }, [captureSettings?.defaultAislePrefix, initialAisle, aisle, prefixApplied]);

  useEffect(() => {
    if (!onFloorChecked || floorNoteManuallyEditedRef.current || !prevOnFloorTextRef.current) return;
    const oldText = prevOnFloorTextRef.current;
    const newText = aisle.trim() || section.trim()
      ? `This reel is on the floor in front of aisle ${aisle.trim() || "##"}, section ${section.trim() || "##"}.`
      : "This reel is on the floor in front of the recorded aisle and section.";
    if (newText === oldText) return;
    writeCaptureNotes(replaceLastOccurrence(captureNotesRef.current, oldText, newText));
    prevOnFloorTextRef.current = newText;
  }, [aisle, section, onFloorChecked, writeCaptureNotes]);

  useEffect(() => {
    const goOnline = () => {
      setIsOnline(true);
      setUploadQueue(prev => {
        const retryable = prev.filter(q => q.status === "failed" && q.retries < MAX_AUTO_RETRIES);
        if (retryable.length === 0) return prev;
        for (const item of retryable) {
          const timer = retryTimersRef.current.get(item.queueId);
          if (timer !== undefined) {
            clearTimeout(timer);
            retryTimersRef.current.delete(item.queueId);
          }
        }
        setTimeout(() => toast({
          title: `Reconnected — retrying ${retryable.length} failed upload${retryable.length > 1 ? "s" : ""}`,
        }), 0);
        return prev.map(q =>
          q.status === "failed" && q.retries < MAX_AUTO_RETRIES
            ? { ...q, status: "pending" as const }
            : q
        );
      });
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    if (!identityId) return;
    initializeOfflineQueueIdentity(identityId, identityAliases)
      .then(() => getQueuedPhotos(sessionId, identityId))
      .then(items => {
      if (cancelled || items.length === 0) return;
      const restored: UploadQueueItem[] = items.map(item => ({
        queueId: item.id,
        registrationKey: item.registrationKey || item.id,
        file: new File([item.blob], item.uploadFilename || `restored-${item.id}.jpg`, { type: "image/jpeg" }),
        originalFilename: item.originalFilename || `restored-${item.id}.jpg`,
        uploadFilename: item.uploadFilename || `restored-${item.id}.jpg`,
        width: item.width,
        height: item.height,
        photoQuality: item.photoQuality ?? 95,
        blobUrl: URL.createObjectURL(item.blob),
        aisle: item.aisle,
        section: item.section,
        autoSection: item.autoSection === true,
        autoSectionStep: item.autoSectionStep,
        notes: (item as any).notes || "",
        isOnFloor: item.isOnFloor ?? false,
        isAlternateViewpoint: item.isAlternateViewpoint === true,
        status: "pending" as const,
        retries: 0,
        uploadedObjectPath: item.uploadedObjectPath,
      }));
      void Promise.all(items
        .filter(item => !item.registrationKey)
        .map(item => ensurePhotoRegistrationKey(item)))
        .catch(err => console.error("Failed to persist restored photo registration keys:", err));
      for (const r of restored) blobUrlsRef.current.add(r.blobUrl);
      setUploadQueue(prev => {
        const existingIds = new Set(prev.map(q => q.queueId));
        return [...prev, ...restored.filter(r =>
          !existingIds.has(r.queueId) && !discardedIdsRef.current.has(r.queueId),
        )];
      });
    }).catch(err => {
      if (cancelled) return;
      console.error("Failed to restore queued photos from IndexedDB:", err);
      toast({ title: "Could not restore queued photos", variant: "destructive" });
    });
    return () => { cancelled = true; };
  }, [sessionId, identityId, identityAliases, toast]);

  useEffect(() => onQueueChange(() => {
    getQueuedPhotos(sessionId, identityId).then(items => {
      const persistedById = new Map(items.map(item => [item.id, item]));
      setUploadQueue(prev => prev.flatMap(item => {
        if (discardedIdsRef.current.has(item.queueId)) return [];
        if (item.status === "terminal") return [item];
        const persisted = persistedById.get(item.queueId);
        if (!persisted) {
          URL.revokeObjectURL(item.blobUrl);
          blobUrlsRef.current.delete(item.blobUrl);
          return [];
        }
        if (!persisted.inFlight && item.status === "uploading" && !processingRef.current) {
          return [{ ...item, status: "pending" as const }];
        }
        return [item];
      }));
    }).catch(() => {});
  }), [sessionId, identityId]);

  useEffect(() => {
    if (photos.length > 0) {
      const mapped = photos.map(p => ({
        id: p.id,
        objectPath: p.objectStorageKey,
        notes: p.notes || "",
        aisle: p.aisle || "",
        section: p.section || "",
        isDetailShot: p.isDetailShot || false,
      }));
      setRecentPhotos(mapped);
    }
  }, [photos]);

  const scheduleWaitingRetry = useCallback((queueId: string, waitUntil: number) => {
    const existing = retryTimersRef.current.get(queueId);
    if (existing !== undefined) clearTimeout(existing);
    setUploadQueue(prev => prev.map(q =>
      q.queueId === queueId ? { ...q, status: "waiting" as const, waitUntil } : q
    ));
    const timer = setTimeout(() => {
      retryTimersRef.current.delete(queueId);
      if (!mountedRef.current) return;
      setUploadQueue(prev => prev.map(q =>
        q.queueId === queueId && q.status === "waiting"
          ? { ...q, status: "pending" as const, waitUntil: undefined }
          : q
      ));
    }, Math.max(0, waitUntil - Date.now()));
    retryTimersRef.current.set(queueId, timer);
  }, []);

  useEffect(() => {
    if (!isOnline || processingRef.current) return;
    const nextItem = uploadQueue.find(q => q.status === "pending");
    if (!nextItem) return;
    if (
      isQueuedPhotoDiscardRequested(nextItem.queueId)
      || discardingIdsRef.current.has(nextItem.queueId)
      || discardedIdsRef.current.has(nextItem.queueId)
    ) return;
    processingRef.current = true;
    activeUploadQueueIdRef.current = nextItem.queueId;
    setUploadQueue(prev =>
      prev.map(q =>
        q.queueId === nextItem.queueId ? { ...q, status: "uploading" as const } : q,
      ),
    );

    const uploadTask = (async () => {
      const uploadIdentity = identityId;
      const abortController = new AbortController();
      activeUploadAbortRef.current = abortController;
      let claimed = false;
      const assertIdentityUnchanged = () => {
        if (
          !mountedRef.current
          || abortController.signal.aborted
          || !uploadIdentity
          || activeIdentityRef.current !== uploadIdentity
        ) {
          throw new DOMException("Authenticated identity changed", "AbortError");
        }
      };
      try {
        assertIdentityUnchanged();
        claimed = await claimPhotoInFlight(nextItem.queueId, uploadIdentity);
        assertIdentityUnchanged();
        if (!claimed) {
          const persisted = (await getQueuedPhotos(sessionId, identityId))
            .find(item => item.id === nextItem.queueId);
          if (!persisted) {
            URL.revokeObjectURL(nextItem.blobUrl);
            blobUrlsRef.current.delete(nextItem.blobUrl);
            setUploadQueue(prev => prev.filter(item => item.queueId !== nextItem.queueId));
          } else if (!persisted.inFlight) {
            const ownerCooldown = await getPhotoUploadCooldown(identityId ?? "");
            const retryNotBefore = Math.max(
              persisted.retryNotBefore ?? 0,
              ownerCooldown ?? 0,
            );
            if (isPhotoWaiting({ retryNotBefore })) {
              scheduleWaitingRetry(nextItem.queueId, retryNotBefore);
            }
          }
          return;
        }

        const claimedPhoto = (await getQueuedPhotos(sessionId, identityId))
          .find(item => item.id === nextItem.queueId);
        assertIdentityUnchanged();
        if (!claimedPhoto) return;
        let uploadedObjectPath = claimedPhoto.uploadedObjectPath;
        let uploadedSize: number | undefined;
        if (!uploadedObjectPath) {
          const formData = new FormData();
          formData.append("file", nextItem.file);
          const uploadRes = await fetch("/api/uploads/direct", { method: "POST", body: formData, credentials: "include", signal: abortController.signal });
          if (isUploadWaitStatus(uploadRes.status)) {
            throw new UploadWaitError(
              uploadRes.status,
              computeUploadWaitMs(uploadRes.headers.get("Retry-After"), claimedPhoto.uploadWaitCount ?? 0),
            );
          }
          if (!uploadRes.ok) throw new Error("Upload failed");
          const uploadResult = await uploadRes.json();
          if (typeof uploadResult.objectPath !== "string" || uploadResult.objectPath.length === 0) {
            throw new Error("Upload response did not include an object path");
          }
          uploadedObjectPath = uploadResult.objectPath;
          uploadedSize = uploadResult.metadata?.size;
          assertIdentityUnchanged();
          await persistPhotoUploadedObjectPath(nextItem.queueId, uploadResult.objectPath, uploadIdentity);
          setUploadQueue(prev => prev.map(item =>
            item.queueId === nextItem.queueId ? { ...item, uploadedObjectPath } : item
          ));
        }
        if (!uploadedObjectPath) throw new Error("Uploaded object path is unavailable");
        assertIdentityUnchanged();

        if (
          isQueuedPhotoDiscardRequested(nextItem.queueId)
          || discardingIdsRef.current.has(nextItem.queueId)
          || discardedIdsRef.current.has(nextItem.queueId)
        ) {
          await clearPhotoInFlight(nextItem.queueId, uploadIdentity).catch(() => {});
          processingRef.current = false;
          return;
        }

        const photoPayload: Record<string, any> = {
          registrationKey: nextItem.registrationKey,
          objectStorageKey: uploadedObjectPath,
          originalFilename: nextItem.originalFilename,
          mimeType: "image/jpeg",
          fileSize: uploadedSize || nextItem.file.size,
          width: nextItem.width,
          height: nextItem.height,
          aisle: nextItem.aisle,
          section: claimedPhoto.autoSection ? "" : nextItem.section,
          autoSection: claimedPhoto.autoSection === true,
          autoSectionStep: claimedPhoto.autoSectionStep ?? 1,
          notes: nextItem.notes || undefined,
        };
        // Use the durable claimed capture, never the currently active screen.
        const isDetail = claimedPhoto.isDetailShot === true;
        photoPayload.isDetailShot = claimedPhoto.isDetailShot;
        photoPayload.isAlternateViewpoint = claimedPhoto.isAlternateViewpoint === true;
        photoPayload.parentPhotoId = claimedPhoto.parentPhotoId;
        photoPayload.linkedPinLabel = claimedPhoto.linkedPinLabel;
        const res = await registerQueuedPhoto(
          { ...claimedPhoto, registrationKey: nextItem.registrationKey },
          () => {
            assertIdentityUnchanged();
            return apiRequest("POST", `/api/sessions/${sessionId}/photos`, photoPayload, { signal: abortController.signal });
          },
        );
        if (!res) {
          URL.revokeObjectURL(nextItem.blobUrl);
          blobUrlsRef.current.delete(nextItem.blobUrl);
          setUploadQueue(prev => prev.filter(item => item.queueId !== nextItem.queueId));
          return;
        }
        const savedPhoto = await res.json();
        assertIdentityUnchanged();

        // A recovered capture must not acquire another pin's review callback.
        // Reopening an interrupted review is a separate recovery workflow.
        const canReviewDetail = isDetail &&
          claimedPhoto.parentPhotoId === activeDetailRef.current &&
          claimedPhoto.linkedPinLabel === detailFlagContext?.pinLabel;
        if (canReviewDetail) {
          try {
            try {
              await removeFromQueue(nextItem.queueId, uploadIdentity);
            } catch {
              setUploadQueue(prev => prev.map(q => q.queueId === nextItem.queueId ? {
                ...q,
                status: "terminal" as const,
                errorMessage: "Photo uploaded, but its offline copy could not be cleared. Tap dismiss to try cleanup again.",
              } : q));
              toast({ title: "Photo uploaded but queue cleanup failed", variant: "destructive" });
              return;
            }
            if (mountedRef.current) {
              const reviewBlobUrl = URL.createObjectURL(nextItem.file);
              blobUrlsRef.current.add(reviewBlobUrl);
              setDetailReviewPhoto({ id: savedPhoto.id, objectPath: uploadedObjectPath, blobUrl: reviewBlobUrl });
              setUploadQueue(prev => prev.filter(q => q.queueId !== nextItem.queueId));
              queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
            }
          } finally {
            processingRef.current = false;
          }
          return;
        }

        try {
          await removeFromQueue(nextItem.queueId, uploadIdentity);
        } catch {
          setUploadQueue(prev => prev.map(q => q.queueId === nextItem.queueId ? {
            ...q,
            status: "terminal" as const,
            errorMessage: "Photo uploaded, but its offline copy could not be cleared. Tap dismiss to try cleanup again.",
          } : q));
          toast({ title: "Photo uploaded but queue cleanup failed", variant: "destructive" });
          return;
        }
        if (!mountedRef.current) return;
        setRecentPhotos(prev => [...prev, {
          id: savedPhoto.id,
          objectPath: uploadedObjectPath,
          notes: nextItem.notes,
          aisle: nextItem.aisle,
          section: nextItem.section,
          isDetailShot: isDetail,
        }]);
        URL.revokeObjectURL(nextItem.blobUrl);
        blobUrlsRef.current.delete(nextItem.blobUrl);
        setUploadQueue(prev => prev.filter(q => q.queueId !== nextItem.queueId));
        queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "photos"] });
      } catch (err) {
        if (err instanceof UploadWaitError) {
          if (abortController.signal.aborted || !mountedRef.current) {
            await clearPhotoInFlight(nextItem.queueId, uploadIdentity).catch(() => {});
            return;
          }
          const requestedWaitUntil = Date.now() + err.waitMs;
          const persisted = (await getQueuedPhotos(sessionId, uploadIdentity).catch(() => []))
            .find(item => item.id === nextItem.queueId);
          let waitUntil = requestedWaitUntil;
          try {
            waitUntil = await deferPhotoUpload(
              nextItem.queueId,
              requestedWaitUntil,
              (persisted?.uploadWaitCount ?? 0) + 1,
              uploadIdentity,
            );
          } catch {
            await clearPhotoInFlight(nextItem.queueId, uploadIdentity).catch(() => {});
          }
          if (
            mountedRef.current
            && !discardingIdsRef.current.has(nextItem.queueId)
            && !discardedIdsRef.current.has(nextItem.queueId)
          ) {
            scheduleWaitingRetry(nextItem.queueId, waitUntil);
          }
          return;
        }
        if (claimed) {
          await clearPhotoInFlight(nextItem.queueId, uploadIdentity).catch(() => {});
        }
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        if (!mountedRef.current) return;
        const nextRetries = nextItem.retries + 1;
        setUploadQueue(prev => prev.map(q => q.queueId === nextItem.queueId ? { ...q, status: "failed" as const, retries: nextRetries } : q));
        if (nextRetries < MAX_AUTO_RETRIES) {
          const backoffMs = Math.pow(4, nextRetries) * 500;
          toast({ title: `Upload failed — retrying automatically (attempt ${nextRetries + 1} of ${MAX_AUTO_RETRIES})...`, variant: "destructive" });
          const timer = setTimeout(() => {
            if (!mountedRef.current) return;
            retryTimersRef.current.delete(nextItem.queueId);
            setUploadQueue(prev => prev.map(q =>
              q.queueId === nextItem.queueId && q.status === "failed"
                ? { ...q, status: "pending" as const }
                : q
            ));
          }, backoffMs);
          retryTimersRef.current.set(nextItem.queueId, timer);
        } else {
          toast({ title: `Photo upload failed after ${MAX_AUTO_RETRIES} attempts — tap to retry`, variant: "destructive" });
        }
      } finally {
        if (activeUploadAbortRef.current === abortController) {
          activeUploadAbortRef.current = null;
        }
        if (activeUploadQueueIdRef.current === nextItem.queueId) {
          activeUploadQueueIdRef.current = null;
        }
        processingRef.current = false;
      }
    })();
    activeUploadPromiseRef.current = uploadTask;
    const clearActivePromise = () => {
      if (activeUploadPromiseRef.current === uploadTask) {
        activeUploadPromiseRef.current = null;
      }
    };
    void uploadTask.then(clearActivePromise, clearActivePromise);
  }, [uploadQueue, sessionId, identityId, toast, isOnline, scheduleWaitingRetry, detailFlagContext]);

  const retryUpload = useCallback((queueId: string) => {
    setUploadQueue(prev => prev.map(q => q.queueId === queueId ? { ...q, status: "pending" as const, retries: 0 } : q));
  }, []);

  const dismissFailedUpload = useCallback(async (queueId: string) => {
    try {
      await removeFromQueue(queueId);
    } catch {
      toast({ title: "Could not clear the offline photo. Please try again.", variant: "destructive" });
      return;
    }
    const timer = retryTimersRef.current.get(queueId);
    if (timer !== undefined) {
      clearTimeout(timer);
      retryTimersRef.current.delete(queueId);
    }
    setUploadQueue(prev => {
      const item = prev.find(q => q.queueId === queueId);
      if (item) {
        URL.revokeObjectURL(item.blobUrl);
        blobUrlsRef.current.delete(item.blobUrl);
      }
      return prev.filter(q => q.queueId !== queueId);
    });
  }, [toast]);

  const openDiscardDialog = useCallback(() => {
    const ids = Array.from(new Set(uploadQueue.map(item => item.queueId)));
    if (ids.length === 0 || !identityId) return;
    setDiscardSnapshot({ ids, sessionId, identityId });
    setDiscardError(null);
    setShowDiscardDialog(true);
  }, [identityId, sessionId, uploadQueue]);

  const handleDiscardAll = useCallback(async () => {
    const snapshot = discardSnapshot;
    if (!snapshot || snapshot.ids.length === 0) return;
    if (snapshot.sessionId !== sessionId || snapshot.identityId !== identityId) {
      setDiscardError("Your session or account changed. Close this dialog and reopen it before discarding photos.");
      return;
    }

    setIsDiscarding(true);
    setDiscardError(null);
    beginQueuedPhotoDiscard(snapshot.ids);
    for (const id of snapshot.ids) discardingIdsRef.current.add(id);
    if (activeUploadQueueIdRef.current && snapshot.ids.includes(activeUploadQueueIdRef.current)) {
      activeUploadAbortRef.current?.abort();
      await activeUploadPromiseRef.current?.catch(() => {});
    }

    try {
      await clearQueuedPhotos(snapshot.ids, snapshot.sessionId, snapshot.identityId);
      completeQueuedPhotoDiscard(snapshot.ids);
      for (const id of snapshot.ids) {
        discardingIdsRef.current.delete(id);
        discardedIdsRef.current.add(id);
      }
      for (const id of snapshot.ids) {
        const timer = retryTimersRef.current.get(id);
        if (timer !== undefined) {
          clearTimeout(timer);
          retryTimersRef.current.delete(id);
        }
      }
      setUploadQueue(prev => {
        for (const item of prev) {
          if (!snapshot.ids.includes(item.queueId)) continue;
          URL.revokeObjectURL(item.blobUrl);
          blobUrlsRef.current.delete(item.blobUrl);
        }
        return prev.filter(item => !snapshot.ids.includes(item.queueId));
      });
      void queryClient.invalidateQueries({
        queryKey: ["/api/sessions", snapshot.sessionId.toString(), "photos"],
      });
      setShowDiscardDialog(false);
      setDiscardSnapshot(null);
      toast({ title: `Discarded ${snapshot.ids.length} queued photo${snapshot.ids.length === 1 ? "" : "s"}` });
    } catch {
      cancelQueuedPhotoDiscard(snapshot.ids);
      for (const id of snapshot.ids) discardingIdsRef.current.delete(id);
      setUploadQueue(prev => prev.map(item =>
        snapshot.ids.includes(item.queueId) && item.status === "uploading"
          ? { ...item, status: "pending" as const }
          : item,
      ));
      const message = "Could not discard these photos. They are still queued; try again or cancel to keep them.";
      setDiscardError(message);
      toast({ title: "Could not discard queued photos", variant: "destructive" });
    } finally {
      setIsDiscarding(false);
    }
  }, [discardSnapshot, identityId, sessionId, toast]);

  const getNextAutoSectionForAisle = useCallback((
    targetAisle: string,
    additionalQueuedPhotos: readonly AutoSectionRecord[] = [],
  ) => {
    const recentOnlyPhotos = recentPhotos.filter(p => !photos.some(pp => pp.id === p.id));
    const pendingPhotos = uploadQueue.filter(q => q.status !== "failed");
    const step = captureSettings?.sectionAdvanceStep ?? 1;
    return getNextAutoSection(
      targetAisle,
      [
        ...photos,
        ...recentOnlyPhotos,
        ...pendingPhotos,
        ...(sessionEntries || []),
        ...quickEntrySections,
        ...additionalQueuedPhotos,
      ],
      step,
    );
  }, [photos, recentPhotos, uploadQueue, sessionEntries, quickEntrySections, captureSettings?.sectionAdvanceStep]);

  const getNextReceivingSection = useCallback(
    () => getNextAutoSectionForAisle("Receiving"),
    [getNextAutoSectionForAisle],
  );
  const handleQuickEntrySaved = useCallback((record: AutoSectionRecord) => {
    setQuickEntrySections(previous => [...previous, record]);
  }, []);

  const handleCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const selectedFiles = Array.from(files);
    const notesAtStart = captureNotesRef.current;
    const floorNote = onFloorChecked && !floorNoteManuallyEditedRef.current
      ? prevOnFloorTextRef.current
      : "";
    const oneShotNotes = floorNote
      ? removeLastOccurrenceWithSeparator(notesAtStart, floorNote).trim()
      : notesAtStart.trim();
    const captureAisle = aisle;
    const captureSection = section;
    const autoNumberedAisle = isAutoNumberedAisle(captureAisle);
    const captureOnFloor = onFloorChecked;
    const captureDamagesArea = damagesAreaChecked;
    const captureAlternateViewpoint = alternateViewpointChecked;
    const photoQuality = captureSettings?.photoQuality ?? 95;
    const notesForPhoto = (index: number) => [
      index === 0 ? oneShotNotes : "",
      floorNote,
      captureDamagesArea ? "Damages Area" : "",
    ].map(note => note.trim()).filter(Boolean).join("\n");
    // Snapshot before image preparation yields or navigation changes context.
    const parentPhotoId = activeDetailRef.current;
    const detailMetadata = parentPhotoId != null ? {
      isDetailShot: true,
      parentPhotoId,
      linkedPinLabel: detailFlagContext?.pinLabel,
    } : {};
    let durableQueuedPhotos: Array<{ aisle: string; section: string }> = [];
    if (autoNumberedAisle && !captureSection.trim() && identityId) {
      try {
        await initializeOfflineQueueIdentity(identityId, identityAliases);
        durableQueuedPhotos = await getQueuedPhotos(sessionId, identityId);
      } catch (error) {
        console.error("Failed to read queued photos for section numbering:", error);
        toast({
          title: "Could not check pending photo sections",
          description: error instanceof Error && error.message.includes("another open tab")
            ? "Close other app tabs and try capturing again."
            : "No photos were captured. Check your connection or device storage and try again.",
          variant: "destructive",
        });
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (cameraInputRef.current) cameraInputRef.current.value = "";
        return;
      }
    }
    const sectionAdvanceStep = captureSettings?.sectionAdvanceStep ?? 1;
    let automaticSections: string[] = [];
    if (autoNumberedAisle && !captureSection.trim()) {
      try {
        automaticSections = await reserveAutoSections(
          sessionId,
          identityId ?? "",
          captureAisle,
          Number.parseInt(getNextAutoSectionForAisle(captureAisle, durableQueuedPhotos), 10),
          selectedFiles.length,
          sectionAdvanceStep,
        );
      } catch (error) {
        console.error("Failed to reserve automatic photo sections:", error);
        toast({
          title: "Could not check pending photo sections",
          description: error instanceof Error && error.message.includes("another open tab")
            ? "Close other app tabs and try capturing again."
            : "No photos were captured. Check your connection or device storage and try again.",
          variant: "destructive",
        });
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (cameraInputRef.current) cameraInputRef.current.value = "";
        return;
      }
    }
    writeCaptureNotes("");
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    let queuedCount = 0;
    for (const [index, sourceFile] of selectedFiles.entries()) {
      let sectionValue = captureSection;
      if (autoNumberedAisle && !captureSection.trim()) {
        sectionValue = automaticSections[index];
      }
      const queueId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        const prepared = await prepareMobileImage(sourceFile, photoQuality);
        const blobUrl = URL.createObjectURL(prepared.file);
        blobUrlsRef.current.add(blobUrl);
        const item: UploadQueueItem = {
          queueId,
          registrationKey: queueId,
          file: prepared.file,
          originalFilename: sourceFile.name,
          uploadFilename: prepared.file.name,
          width: prepared.width,
          height: prepared.height,
          photoQuality: prepared.quality,
          blobUrl,
          aisle: captureAisle,
          section: sectionValue,
          autoSection: autoNumberedAisle && !captureSection.trim(),
          autoSectionStep: sectionAdvanceStep,
          notes: notesForPhoto(index),
          isOnFloor: captureOnFloor,
          isAlternateViewpoint: captureAlternateViewpoint,
          status: "pending",
          retries: 0,
        };
        await saveToQueue({
          id: item.queueId,
          registrationKey: item.registrationKey,
          sessionId,
          userId: identityId,
          blob: item.file,
          originalFilename: item.originalFilename,
          uploadFilename: item.uploadFilename,
          width: item.width,
          height: item.height,
          photoQuality: item.photoQuality,
          aisle: item.aisle,
          section: item.section,
          notes: item.notes,
          isReceiving: item.aisle.toLowerCase() === "receiving",
          isOnFloor: item.isOnFloor,
          isAlternateViewpoint: item.isAlternateViewpoint,
          autoSection: item.autoSection,
          autoSectionStep: item.autoSectionStep,
          ...detailMetadata,
          createdAt: Date.now(),
        });
        queuedCount++;
        setUploadQueue(prev =>
          prev.some(existing => existing.queueId === item.queueId) ? prev : [...prev, item],
        );
      } catch (error) {
        const blobUrl = URL.createObjectURL(sourceFile);
        blobUrlsRef.current.add(blobUrl);
        const terminalItem: UploadQueueItem = {
          queueId,
          registrationKey: queueId,
          file: sourceFile,
          originalFilename: sourceFile.name,
          uploadFilename: sourceFile.name,
          photoQuality,
          blobUrl,
          aisle: captureAisle,
          section: sectionValue,
          autoSection: autoNumberedAisle && !captureSection.trim(),
          autoSectionStep: sectionAdvanceStep,
          notes: notesForPhoto(index),
          isOnFloor: captureOnFloor,
          isAlternateViewpoint: captureAlternateViewpoint,
          status: "terminal",
          retries: MAX_AUTO_RETRIES,
          errorMessage: error instanceof MobileImageFormatError
            ? error.message
            : "This photo could not be saved to the offline queue. Free device storage and try again.",
        };
        setUploadQueue(prev => [...prev, terminalItem]);
      }
    }
    if (queuedCount > 0) {
      toast({ title: `${queuedCount} photo${queuedCount > 1 ? "s" : ""} queued` });
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeUploadAbortRef.current?.abort();
      activeUploadAbortRef.current = null;
      blobUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
      blobUrlsRef.current.clear();
      for (const timer of retryTimersRef.current.values()) clearTimeout(timer);
      retryTimersRef.current.clear();
    };
  }, []);

  const freshPendingCount = uploadQueue.filter(q => (q.status === "pending" || q.status === "uploading") && q.retries === 0).length;
  const retryingItems = uploadQueue.filter(q =>
    ((q.status === "pending" || q.status === "uploading") && q.retries > 0) ||
    (q.status === "failed" && q.retries < MAX_AUTO_RETRIES)
  );
  const permanentlyFailedItems = uploadQueue.filter(q => q.status === "terminal" || (q.status === "failed" && q.retries >= MAX_AUTO_RETRIES));
  const waitingItems = uploadQueue.filter(q => q.status === "waiting");
  useEffect(() => {
    if (waitingItems.length === 0) return;
    const timer = setInterval(() => setClockNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waitingItems.length]);
  const waitingSeconds = waitingItems.length > 0
    ? Math.max(0, Math.ceil((Math.min(...waitingItems.map(item => item.waitUntil ?? clockNow)) - clockNow) / 1_000))
    : 0;

  const handleOnFloorToggle = useCallback((checked: boolean) => {
    setOnFloorChecked(checked);
    if (checked) {
      if (prevOnFloorTextRef.current) return;
      floorNoteManuallyEditedRef.current = false;
      const text = aisle.trim() || section.trim()
        ? `This reel is on the floor in front of aisle ${aisle.trim() || "##"}, section ${section.trim() || "##"}.`
        : "This reel is on the floor in front of the recorded aisle and section.";
      const currentNotes = captureNotesRef.current;
      writeCaptureNotes(currentNotes ? `${currentNotes}\n${text}` : text);
      prevOnFloorTextRef.current = text;
    } else {
      const old = prevOnFloorTextRef.current;
      if (old && !floorNoteManuallyEditedRef.current) {
        writeCaptureNotes(removeLastOccurrenceWithSeparator(captureNotesRef.current, old));
      }
      prevOnFloorTextRef.current = "";
      floorNoteManuallyEditedRef.current = false;
    }
  }, [aisle, section, writeCaptureNotes]);

  return (
    <div className="space-y-4 bg-red-600/80 dark:bg-red-800/80 rounded-xl -mx-1 px-1 pt-2 pb-2">
      <div className="flex items-center justify-center gap-2 px-1" data-testid="header-mobile-flow">
        <Smartphone className="h-5 w-5 text-primary" />
        <h2 className="text-lg font-semibold underline">Mobile Flow</h2>
      </div>
      {!isOnline && (
        <div className="rounded-md border border-yellow-500/50 bg-yellow-500/10 px-3 py-2 text-sm flex items-center gap-2" data-testid="text-offline-banner">
          <AlertTriangle className="h-4 w-4 text-yellow-500 shrink-0" />
          <span>You're offline. Photos will be saved and uploaded when you reconnect.</span>
        </div>
      )}
      {activeDetailParentId != null && detailReviewPhoto && (
        <Card>
          <CardContent className="p-4 space-y-4">
            <div className="rounded-md border border-green-500/50 bg-green-500/10 px-3 py-2 text-sm flex items-center gap-2" data-testid="text-detail-review-banner">
              <Check className="h-4 w-4 text-green-500 shrink-0" />
              <span>Flagged shot captured — review your photo and add notes before saving.</span>
            </div>
            <div className="rounded-lg overflow-hidden border border-border">
              <img
                src={detailReviewPhoto.blobUrl || (detailReviewPhoto.objectPath.startsWith("/uploads/") ? detailReviewPhoto.objectPath : `/uploads/${detailReviewPhoto.objectPath}`)}
                alt="Detail shot preview"
                className="w-full max-h-64 object-contain bg-black/20"
                data-testid="img-detail-review"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Notes:</Label>
              <Textarea
                value={detailNotes}
                onChange={(e) => {
                  setDetailNotes(e.target.value);
                  setDetailReviewError(null);
                }}
                rows={3}
                className="text-sm"
                data-testid="input-detail-review-notes"
              />
            </div>
            {detailReviewError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                data-testid="text-detail-review-error"
              >
                {detailReviewError}
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                className="h-auto min-h-12 w-full min-w-0 whitespace-normal px-3 text-center leading-tight sm:flex-1"
                size="lg"
                disabled={detailSaving}
                onClick={() => completeDetailReview(false)}
                data-testid="button-detail-save-all"
              >
                {detailSaving ? <Loader2 className="h-5 w-5 mr-2 shrink-0 animate-spin" /> : <Check className="h-5 w-5 mr-2 shrink-0" />}
                <span>Save All</span>
              </Button>
              <Button
                variant="outline"
                size="lg"
                className="h-auto min-h-12 w-full min-w-0 whitespace-normal px-3 text-center leading-tight sm:flex-1"
                disabled={detailSaving}
                onClick={() => completeDetailReview(true)}
                data-testid="button-detail-save-unflag"
              >
                {detailSaving ? <Loader2 className="h-5 w-5 mr-2 shrink-0 animate-spin" /> : <Check className="h-5 w-5 mr-2 shrink-0" />}
                <span>Save &amp; Un-Flag</span>
              </Button>
              <Button
                variant="outline"
                size="lg"
                className="h-auto min-h-12 w-full min-w-0 whitespace-normal px-3 text-center leading-tight sm:flex-1"
                disabled={detailSaving}
                onClick={cancelDetailReview}
                data-testid="button-detail-cancel"
              >
                {detailSaving ? <Loader2 className="h-5 w-5 mr-2 shrink-0 animate-spin" /> : <X className="h-5 w-5 mr-2 shrink-0" />}
                <span>Cancel</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {activeDetailParentId != null && !detailReviewPhoto && (
        <div className="rounded-md border border-[hsl(200_70%_50%/0.5)] bg-[hsl(200_70%_50%/0.1)] px-3 py-2 text-sm space-y-2" data-testid="text-detail-shot-banner">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-[hsl(200_70%_50%)] shrink-0" />
            <span className="flex-1">Flagged shot mode — take a close-up photo of the flagged reel.</span>
          </div>
          {onBackToFlagged && (
            <Button
              size="sm"
              variant="outline"
              className="w-full border-[hsl(200_70%_50%/0.5)] text-[hsl(200_70%_50%)] hover:bg-[hsl(200_70%_50%/0.15)]"
              onClick={onBackToFlagged}
              data-testid="button-back-to-flagged"
            >
              <ChevronLeft className="h-4 w-4 mr-1" />
              Back to Flagged Reels
            </Button>
          )}
        </div>
      )}
      {!detailReviewPhoto && (
      <Card className="!border-[hsl(215_40%_35%)]">
        <CardContent className="p-4 space-y-3">
          {!aisle.trim() && (
            <div className="px-3 py-2 text-sm text-muted-foreground text-center" data-testid="text-aisle-required">
              <span className="text-red-500 font-bold">✱</span>{" "}<span className="underline text-red-500">Enter an aisle below to start capturing photos</span>{" "}<span className="text-red-500 font-bold">✱</span>
            </div>
          )}
          <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleCapture} data-testid="input-mobile-file" />
          <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleCapture} data-testid="input-mobile-camera" />

          <form onSubmit={(e) => e.preventDefault()} className={`grid grid-cols-3 gap-2 max-[359px]:-mx-2 max-[359px]:gap-x-4 items-start justify-items-center transition-opacity${showQuickEntry ? " opacity-40 pointer-events-none select-none" : ""}`}>
            <div className="flex flex-col items-center gap-1 w-full">
              <Label htmlFor="mobile-capture-aisle" className={`text-[22px] self-start${!aisle.trim() ? " !text-[hsl(18,85%,40%)]" : ""}`}><span className="underline">Aisle:</span> <span aria-hidden="true" className="text-red-500 font-bold">✱</span></Label>
              <Input
                id="mobile-capture-aisle"
                ref={aisleInputRef}
                value={aisle}
                onChange={(e) => {
                  const value = e.target.value;
                  dispatchLocation({
                    type: "aisle-changed",
                    value,
                    userEditVersion: nextLocationEditVersion(),
                  });
                }}
                className="mobile-flow-large-input border-red-500 text-center text-[55px] font-bold w-full h-[4.5rem] !py-0 px-0"
                disabled={isReceiving}
                enterKeyHint="next"
                data-testid="input-mobile-aisle"
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); sectionInputRef.current?.focus(); } }}
              />
              <div className="flex gap-1 w-full">
                <Button
                  variant="outline"
                  className="rounded-lg !border-orange-500 dark:!border-orange-400 !p-0 !h-20 flex-1"
                  data-testid="button-aisle-decrement"
                  disabled={isReceiving}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    dispatchLocation({ type: "step-aisle", direction: -1, userEditVersion: nextLocationEditVersion() });
                  }}
                >
                  <Minus className="h-20 w-20" strokeWidth={3} />
                </Button>
                <Button
                  variant="outline"
                  className="rounded-lg !border-orange-500 dark:!border-orange-400 !p-0 !h-20 flex-1"
                  data-testid="button-aisle-increment"
                  disabled={isReceiving}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    dispatchLocation({ type: "step-aisle", direction: 1, userEditVersion: nextLocationEditVersion() });
                  }}
                >
                  <Plus className="h-20 w-20" strokeWidth={3} />
                </Button>
              </div>
              <div className="flex flex-col gap-1 pt-1 w-max self-start">
                <label className="flex items-center gap-2 cursor-pointer" data-testid="checkbox-receiving">
                  <Checkbox
                    checked={isReceiving}
                    onCheckedChange={(checked) => {
                      const enabled = checked === true;
                      dispatchLocation({
                        type: "set-receiving",
                        enabled,
                        defaultAisle: captureSettings?.defaultAislePrefix ?? null,
                        userEditVersion: nextLocationEditVersion(),
                      });
                    }}
                    className="h-8 w-8 [&_svg]:h-5 [&_svg]:w-5"
                  />
                  <span className="text-sm text-muted-foreground">Receiving</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer" data-testid="checkbox-on-floor">
                  <Checkbox
                    checked={onFloorChecked}
                    onCheckedChange={(checked) => handleOnFloorToggle(!!checked)}
                    className="h-8 w-8 [&_svg]:h-5 [&_svg]:w-5"
                  />
                  <span className="text-sm text-muted-foreground whitespace-nowrap">On Floor, In Front Of</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer" data-testid="checkbox-damages-area">
                  <Checkbox
                    checked={damagesAreaChecked}
                    onCheckedChange={(checked) => setDamagesAreaChecked(checked === true)}
                    className="h-8 w-8 [&_svg]:h-5 [&_svg]:w-5"
                  />
                  <span className="text-sm text-muted-foreground whitespace-nowrap">Damages Area</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer" data-testid="checkbox-alternate-viewpoint">
                  <Checkbox
                    checked={alternateViewpointChecked}
                    onCheckedChange={(checked) => setAlternateViewpointChecked(checked === true)}
                    className="h-8 w-8 [&_svg]:h-5 [&_svg]:w-5"
                  />
                  <span className="text-sm text-muted-foreground whitespace-nowrap">Alternate Viewpoint</span>
                </label>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center gap-2 pt-5">
              <Button
                variant="destructive"
                className={`flex flex-col gap-1.5 h-28 w-20 text-sm${captureSettings?.largerTouchTargets ? " text-base" : ""}`}
                onClick={() => cameraInputRef.current?.click()}
                disabled={!aisle.trim()}
                data-testid="button-mobile-camera"
              >
                <Camera className="h-7 w-7" />
                <span>Take<br/>Photo</span>
              </Button>
              <div className="flex gap-1">
                <Button
                  variant="destructive"
                  className="h-12 w-12 !p-0"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!aisle.trim()}
                  data-testid="button-mobile-upload"
                >
                  <ImagePlus className="h-5 w-5" />
                </Button>
                <Button
                  variant="outline"
                  className="!border-orange-500 dark:!border-orange-400 text-orange-500 dark:text-orange-400 hover:text-orange-600 dark:hover:text-orange-300 h-12 w-12 !p-0"
                  onClick={() => setShowQuickEntry(prev => !prev)}
                  aria-label="Toggle Quick Entry panel"
                  aria-expanded={showQuickEntry}
                  data-testid="button-mobile-quick-entry-toggle"
                >
                  <ListPlus className="h-5 w-5" />
                </Button>
              </div>
            </div>

            <div className="flex flex-col items-center gap-1 w-full">
              <Label htmlFor="mobile-capture-section" className={`text-[22px] underline self-start${!isAutoNumbered && !section.trim() ? " !text-[hsl(18,85%,40%)]" : ""}`}>Section:</Label>
              <Input
                id="mobile-capture-section"
                ref={sectionInputRef}
                value={section}
                onChange={(e) => dispatchLocation({
                  type: "section-changed",
                  value: e.target.value,
                  userEditVersion: nextLocationEditVersion(),
                })}
                className={`mobile-flow-large-input text-center text-[55px] font-bold w-full h-[4.5rem] !py-0 px-0${isAutoNumbered ? "" : " border-red-500"}`}
                enterKeyHint="done"
                data-testid="input-mobile-section"
                onKeyDown={(e) => { if (e.key === "Enter") { sectionInputRef.current?.blur(); } }}
              />
              <div className="flex gap-1 w-full">
                <Button
                  variant="outline"
                  className="rounded-lg !border-orange-500 dark:!border-orange-400 !p-0 !h-20 flex-1"
                  data-testid="button-section-decrement"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    dispatchLocation({ type: "step-section", direction: -1, userEditVersion: nextLocationEditVersion() });
                  }}
                >
                  <Minus className="h-20 w-20" strokeWidth={3} />
                </Button>
                <Button
                  variant="outline"
                  className="rounded-lg !border-orange-500 dark:!border-orange-400 !p-0 !h-20 flex-1"
                  data-testid="button-section-increment"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    dispatchLocation({ type: "step-section", direction: 1, userEditVersion: nextLocationEditVersion() });
                  }}
                >
                  <Plus className="h-20 w-20" strokeWidth={3} />
                </Button>
              </div>
            </div>
          </form>
          {showQuickEntry && (
            <div className="p-3 rounded-md border border-red-500 bg-[hsl(25_10%_95%)] dark:bg-[hsl(25_10%_12%)]" data-testid="mobile-quick-entry-panel">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-[hsl(200_60%_35%)] dark:text-[hsl(200_60%_70%)] flex items-center gap-1.5">
                  <ListPlus className="h-4 w-4" />
                  Quick Entry (1 Reel)
                </h3>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-muted-foreground hover:text-foreground border border-black dark:border-white"
                  onClick={() => setShowQuickEntry(false)}
                  data-testid="button-mobile-quick-entry-close"
                >
                  ×
                </Button>
              </div>
              <SingleEntryMode
                sessionId={sessionId}
                editingEntry={null}
                onDoneEditing={() => {}}
                canEdit={true}
                defaultAisle={aisle || ""}
                defaultSection={section || ""}
                getNextReceivingSection={getNextReceivingSection}
                getNextAutoSection={getNextAutoSectionForAisle}
                onQuickEntrySaved={handleQuickEntrySaved}
              />
            </div>
          )}
          <div className={`space-y-1 transition-opacity${showQuickEntry ? " opacity-40 pointer-events-none select-none" : ""}`}>
            <Label className="text-xs underline">Notes:</Label>
            <div className="flex items-stretch gap-2">
              <Textarea
                value={captureNotes}
                onChange={(e) => {
                  if (onFloorChecked) floorNoteManuallyEditedRef.current = true;
                  writeCaptureNotes(e.target.value);
                }}
                rows={2}
                className="w-1/2"
                data-testid="input-mobile-capture-notes"
              />
              <Button
                variant="outline"
                size="lg"
                className="!border !border-black dark:!border-white self-stretch h-auto text-base"
                onClick={() => {
                  dispatchLocation({ type: "clear", userEditVersion: nextLocationEditVersion() });
                  writeCaptureNotes("");
                  setOnFloorChecked(false);
                  setDamagesAreaChecked(false);
                  prevOnFloorTextRef.current = "";
                  floorNoteManuallyEditedRef.current = false;
                }}
                data-testid="button-mobile-clear"
              >
                Clear
              </Button>
            </div>
          </div>
          {(freshPendingCount > 0 || waitingItems.length > 0 || retryingItems.length > 0 || permanentlyFailedItems.length > 0) && (
            <div className="space-y-2" data-testid="upload-queue-status">
              {freshPendingCount > 0 && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Uploading {freshPendingCount} photo{freshPendingCount > 1 ? "s" : ""} in background...</span>
                </div>
              )}
              {waitingItems.length > 0 && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="upload-waiting-status">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>
                    Server asked us to wait. {waitingItems.length} saved photo{waitingItems.length > 1 ? "s" : ""} will retry automatically
                    {waitingSeconds > 0 ? ` in ${waitingSeconds} second${waitingSeconds === 1 ? "" : "s"}` : " now"}.
                  </span>
                </div>
              )}
              {retryingItems.length > 0 && (
                <div className="space-y-1">
                  {retryingItems.map(item => (
                    <div key={item.queueId} className="flex items-center gap-2 rounded-md border border-yellow-500/50 bg-yellow-500/10 px-3 py-2" data-testid={`upload-retrying-${item.queueId}`}>
                      <Loader2 className="h-4 w-4 text-yellow-600 dark:text-yellow-400 shrink-0 animate-spin" />
                      <span className="text-xs flex-1 truncate">
                        {item.status === "failed"
                          ? `Retry scheduled for ${item.file.name} (attempt ${item.retries + 1} of ${MAX_AUTO_RETRIES})...`
                          : `Retrying ${item.file.name} (attempt ${item.retries + 1} of ${MAX_AUTO_RETRIES})...`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {permanentlyFailedItems.length > 0 && (
                <div className="space-y-1">
                  {permanentlyFailedItems.map(item => (
                    <div key={item.queueId} className="flex items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2" data-testid={`upload-failed-${item.queueId}`}>
                      <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
                      <span className="text-xs flex-1">{item.errorMessage || `${item.originalFilename} failed`}</span>
                      {item.status !== "terminal" && (
                        <Button size="sm" variant="outline" onClick={() => retryUpload(item.queueId)} data-testid={`button-retry-${item.queueId}`}>
                          <RotateCw className="h-3 w-3 mr-1" /> Retry
                        </Button>
                      )}
                      <Button size="icon" variant="ghost" onClick={() => dismissFailedUpload(item.queueId)} data-testid={`button-dismiss-${item.queueId}`}>
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      )}

      {uploadQueue.length > 0 && (
        <div
          className="fixed right-4 z-50"
          style={{ bottom: "calc(1rem + env(safe-area-inset-bottom, 0px))" }}
        >
          <Button
            variant="destructive"
            size="icon"
            className="h-11 w-11 min-h-11 min-w-11 rounded-full shadow-lg opacity-90 hover:opacity-100"
            onClick={openDiscardDialog}
            aria-label="Discard queued photos for this session"
            title="Discard queued photos for this session"
            data-testid="button-discard-all-queued"
          >
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>
      )}

      <AlertDialog
        open={showDiscardDialog}
        onOpenChange={open => {
          if (!open && isDiscarding) return;
          setShowDiscardDialog(open);
          if (!open) {
            setDiscardSnapshot(null);
            setDiscardError(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard queued photos from this session?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete {discardSnapshot?.ids.length ?? 0} queued photo{discardSnapshot?.ids.length === 1 ? "" : "s"} from this session, including any that are uploading, waiting to retry, or have failed. Captures still preparing and captures added after this confirmation opens are not included. Photos already registered are not deleted.
            </AlertDialogDescription>
            {discardError && (
              <p className="text-sm text-destructive" role="alert" data-testid="text-discard-error">
                {discardError}
              </p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-discard-cancel" disabled={isDiscarding}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={isDiscarding || !discardSnapshot?.ids.length}
              onClick={event => {
                event.preventDefault();
                void handleDiscardAll();
              }}
              data-testid="button-discard-confirm"
            >
              {isDiscarding ? "Discarding…" : "Discard selected"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}

export default MobileCaptureView;

import { useEffect, useMemo, useState } from "react";
import { Link2, Unlink, Loader2, Check, AlertTriangle, ArrowLeft } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { Entry, Photo, Pin } from "@shared/schema";
import { formatPinLabel } from "./utils";

export interface ParentPinPickerTarget {
  id: string;
  dbId: number;
  label: string;
  isCommitted: boolean;
  entryId?: number;
  parentPinId?: number | null;
  wireDetails?: string;
  vendorCode?: string;
  footage?: number;
  reelCount?: number;
}

export interface ParentPinLinkChange {
  pinId: number;
  previousParentPinId: number | null;
  parentPinId: number | null;
  deletedEntryId?: number | null;
}

function getPhotoSrc(photo: Photo): string {
  const key = photo.objectStorageKey;
  if (key.startsWith("/uploads/") || key.startsWith("/objects/")) return key;
  return `/uploads/${key}`;
}

function formatEntrySummary(
  entry: Entry | undefined,
  pinFallback?: { wireDetails?: string | null; vendorCode?: string | null; footage?: number | null; reelCount?: number | null },
) {
  const catalog = entry?.reelTag || pinFallback?.wireDetails || "—";
  const vendor = entry?.manufacturer || pinFallback?.vendorCode || "—";
  const reelCount = entry?.reelCount ?? pinFallback?.reelCount ?? 1;
  const footage = entry?.footage != null
    ? `${entry.footage} ft`
    : pinFallback?.footage != null
      ? `${Math.round(pinFallback.footage * reelCount)} ft`
      : "—";
  return { catalog, vendor, footage, reelCount, notes: entry?.notes || null };
}

export default function ParentPinPickerDialog({
  open,
  onOpenChange,
  childPin,
  parentPhoto,
  entries,
  sessionPins,
  onLinked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childPin: ParentPinPickerTarget | null;
  parentPhoto: Photo | null;
  entries: Entry[];
  sessionPins: Pin[];
  onLinked: (change?: ParentPinLinkChange) => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [parentPins, setParentPins] = useState<Pin[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedParentPinId, setSelectedParentPinId] = useState<number | null>(null);
  const [mergeStep, setMergeStep] = useState(false);
  const [keepEntry, setKeepEntry] = useState<"child" | "parent">("child");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !parentPhoto) {
      setMergeStep(false);
      setKeepEntry("child");
      setLoadError(null);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(null);
    setMergeStep(false);
    setKeepEntry("child");
    setSelectedParentPinId(childPin?.parentPinId ?? null);

    apiRequest("GET", `/api/photos/${parentPhoto.id}/pins`)
      .then(res => res.json())
      .then((rows: Pin[]) => {
        if (!active) return;
        const sorted = [...rows].sort((a, b) =>
          (a.label || "").localeCompare(b.label || "", undefined, { numeric: true }) || a.id - b.id,
        );
        setParentPins(sorted);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadError("Could not load pins for the parent photo.");
        setLoading(false);
      });

    return () => { active = false; };
  }, [open, parentPhoto?.id, childPin?.dbId, childPin?.parentPinId]);

  const entryById = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries]);

  const linkedChildCountByParentPinId = useMemo(() => {
    const counts = new Map<number, number>();
    for (const p of sessionPins) {
      if (p.parentPinId != null) {
        counts.set(p.parentPinId, (counts.get(p.parentPinId) || 0) + 1);
      }
    }
    return counts;
  }, [sessionPins]);

  const selectedParentPin = useMemo(
    () => parentPins.find(p => p.id === selectedParentPinId) ?? null,
    [parentPins, selectedParentPinId],
  );

  const needsDuplicateChoice = Boolean(
    childPin?.entryId &&
    selectedParentPin?.entryId &&
    childPin.entryId !== selectedParentPin.entryId,
  );

  const submitLink = async (choice?: "child" | "parent") => {
    if (!childPin || !selectedParentPin) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/pins/${childPin.dbId}/link-parent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          parentPinId: selectedParentPin.id,
          ...(choice ? { keepEntry: choice } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && body?.code === "DUPLICATE_ENTRY_CHOICE_REQUIRED") {
        setKeepEntry("child");
        setMergeStep(true);
        setSubmitting(false);
        return;
      }
      if (!res.ok) {
        throw new Error(body?.message || "Failed to link pins");
      }
      await onLinked({
        pinId: childPin.dbId,
        previousParentPinId: childPin.parentPinId ?? null,
        parentPinId: body?.childPin?.parentPinId ?? selectedParentPin.id,
        deletedEntryId: body?.deletedEntryId ?? null,
      });
      toast({
        title: body?.deletedEntryId
          ? `Linked pin ${formatPinLabel(childPin.label)} to parent pin ${formatPinLabel(selectedParentPin.label || "")} and merged entries`
          : `Linked pin ${formatPinLabel(childPin.label)} to parent pin ${formatPinLabel(selectedParentPin.label || "")}`,
      });
      onOpenChange(false);
    } catch (err) {
      toast({
        title: "Could not link pins",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrimaryLinkClick = () => {
    if (!childPin || !selectedParentPin) return;
    if (needsDuplicateChoice) {
      setKeepEntry("child");
      setMergeStep(true);
      return;
    }
    void submitLink();
  };

  const handleUnlink = async () => {
    if (!childPin) return;
    setSubmitting(true);
    try {
      await apiRequest("DELETE", `/api/pins/${childPin.dbId}/link-parent`);
      await onLinked({
        pinId: childPin.dbId,
        previousParentPinId: childPin.parentPinId ?? null,
        parentPinId: null,
      });
      toast({ title: `Unlinked pin ${formatPinLabel(childPin.label)} from parent pin` });
      onOpenChange(false);
    } catch (err) {
      toast({
        title: "Could not unlink pin",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const childSummary = childPin
    ? formatEntrySummary(childPin.entryId ? entryById.get(childPin.entryId) : undefined, childPin)
    : null;
  const parentSummary = selectedParentPin
    ? formatEntrySummary(selectedParentPin.entryId ? entryById.get(selectedParentPin.entryId) : undefined, selectedParentPin)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[calc(100vw-2rem)] max-w-4xl max-h-[90vh] overflow-y-auto"
        data-testid="dialog-parent-pin-picker"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-blue-600" />
            {mergeStep
              ? "Choose Entry to Keep"
              : `Link Pin ${childPin ? formatPinLabel(childPin.label) : ""} to Parent Pin`}
          </DialogTitle>
          <DialogDescription>
            {mergeStep
              ? "Both pins already have inventory entries. Pick which entry to keep so this reel is only counted once."
              : "Click a pin on the parent photo or choose one from the list below."}
          </DialogDescription>
        </DialogHeader>

        {mergeStep && childPin && selectedParentPin && childSummary && parentSummary ? (
          <div className="space-y-4" data-testid="parent-pin-merge-step">
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Linking these two committed pins will merge both markers onto one entry and remove the duplicate entry.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setKeepEntry("child")}
                className={`text-left rounded-lg border-2 p-3 transition-colors ${
                  keepEntry === "child"
                    ? "border-blue-600 bg-blue-50/70 dark:bg-blue-950/30"
                    : "border-border hover:border-muted-foreground/50"
                }`}
                data-testid="choice-keep-child-entry"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="font-semibold text-sm">Child close-up entry</span>
                  <Badge variant={keepEntry === "child" ? "default" : "secondary"} className="text-[10px]">
                    Default · Pin {formatPinLabel(childPin.label)}
                  </Badge>
                </div>
                <dl className="space-y-1 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Catalog</dt>
                    <dd className="font-mono font-medium">{childSummary.catalog}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Vendor</dt>
                    <dd>{childSummary.vendor}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Footage</dt>
                    <dd className="font-mono">{childSummary.footage}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Reels</dt>
                    <dd className="font-mono">{childSummary.reelCount}</dd>
                  </div>
                </dl>
              </button>

              <button
                type="button"
                onClick={() => setKeepEntry("parent")}
                className={`text-left rounded-lg border-2 p-3 transition-colors ${
                  keepEntry === "parent"
                    ? "border-blue-600 bg-blue-50/70 dark:bg-blue-950/30"
                    : "border-border hover:border-muted-foreground/50"
                }`}
                data-testid="choice-keep-parent-entry"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="font-semibold text-sm">Parent overview entry</span>
                  <Badge variant={keepEntry === "parent" ? "default" : "secondary"} className="text-[10px]">
                    Pin {formatPinLabel(selectedParentPin.label || "")}
                  </Badge>
                </div>
                <dl className="space-y-1 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Catalog</dt>
                    <dd className="font-mono font-medium">{parentSummary.catalog}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Vendor</dt>
                    <dd>{parentSummary.vendor}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Footage</dt>
                    <dd className="font-mono">{parentSummary.footage}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Reels</dt>
                    <dd className="font-mono">{parentSummary.reelCount}</dd>
                  </div>
                </dl>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setMergeStep(false)}
                disabled={submitting}
              >
                <ArrowLeft className="w-4 h-4 mr-1" />
                Back
              </Button>
              <Button
                type="button"
                onClick={() => void submitLink(keepEntry)}
                disabled={submitting}
                data-testid="button-confirm-merge-link"
              >
                {submitting && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
                Merge &amp; Link Pins
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {loading ? (
              <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Loading parent photo pins…</span>
              </div>
            ) : loadError ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
                {loadError}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                {/* Parent photo with clickable pin markers */}
                <div className="md:col-span-3 flex flex-col gap-2">
                  <div className="relative w-full overflow-hidden rounded-lg border bg-black/90 flex items-center justify-center min-h-[240px]">
                    {parentPhoto ? (
                      <div className="relative inline-block max-w-full">
                        <img
                          src={getPhotoSrc(parentPhoto)}
                          alt={parentPhoto.originalFilename || "Parent photo"}
                          className="block max-h-[380px] w-auto max-w-full select-none object-contain"
                          draggable={false}
                        />
                        {parentPins.map(p => {
                          const isSelected = selectedParentPinId === p.id;
                          const isCurrentLink = childPin?.parentPinId === p.id;
                          const isCommitted = p.entryId != null;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => setSelectedParentPinId(p.id)}
                              style={{ left: `${p.xPercent}%`, top: `${p.yPercent}%` }}
                              className={`absolute -translate-x-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded text-[11px] font-mono font-bold shadow-md transition-transform cursor-pointer border-2 ${
                                isSelected
                                  ? "bg-blue-600 text-white border-white scale-110 z-20 ring-2 ring-blue-400"
                                  : isCurrentLink
                                    ? "bg-blue-500 text-white border-blue-200 z-10"
                                    : isCommitted
                                      ? "bg-orange-600/90 text-white border-orange-200 hover:scale-105 z-10"
                                      : "bg-slate-800/90 text-white border-slate-300 hover:scale-105 z-10"
                              }`}
                              title={`Parent pin ${formatPinLabel(p.label || "")} (${isCommitted ? "Committed" : "Draft"})`}
                              data-testid={`picker-parent-pin-marker-${p.id}`}
                            >
                              {formatPinLabel(p.label || "")}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground p-6">Parent photo unavailable</p>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Parent photo: {parentPhoto?.aisle || "—"} / {parentPhoto?.section || "—"} · {parentPins.length} pin{parentPins.length === 1 ? "" : "s"}
                  </p>
                </div>

                {/* Parent pin list */}
                <div className="md:col-span-2 flex flex-col gap-2">
                  <div className="text-xs font-medium text-muted-foreground">Parent photo pins</div>
                  {parentPins.length === 0 ? (
                    <div className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
                      No pins have been placed on the parent photo yet. Place a pin on the parent photo first, then link it here.
                    </div>
                  ) : (
                    <div className="max-h-[360px] overflow-y-auto space-y-1.5 pr-1" data-testid="picker-parent-pin-list">
                      {parentPins.map(p => {
                        const isSelected = selectedParentPinId === p.id;
                        const isCurrentLink = childPin?.parentPinId === p.id;
                        const isCommitted = p.entryId != null;
                        const summary = formatEntrySummary(p.entryId ? entryById.get(p.entryId) : undefined, p);
                        const linkedCount = linkedChildCountByParentPinId.get(p.id) || 0;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setSelectedParentPinId(p.id)}
                            className={`w-full text-left rounded-md border px-2.5 py-2 transition-colors ${
                              isSelected
                                ? "border-blue-600 bg-blue-50 dark:bg-blue-950/40"
                                : "border-border hover:bg-muted/60"
                            }`}
                            data-testid={`picker-parent-pin-row-${p.id}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-semibold text-xs">
                                  {formatPinLabel(p.label || "")}
                                </span>
                                <Badge variant={isCommitted ? "default" : "secondary"} className="text-[10px] px-1.5 py-0">
                                  {isCommitted ? "Committed" : "Draft"}
                                </Badge>
                                {isCurrentLink && (
                                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-blue-500 text-blue-600">
                                    Current
                                  </Badge>
                                )}
                              </div>
                              {isSelected && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                            </div>
                            <div className="mt-1 text-[11px] text-muted-foreground flex items-center justify-between gap-2">
                              <span className="truncate font-mono">{summary.catalog}</span>
                              <span className="shrink-0">{summary.footage}</span>
                            </div>
                            {linkedCount > 0 && !isCurrentLink && (
                              <div className="mt-0.5 text-[10px] text-blue-600">
                                Linked to {linkedCount} child pin{linkedCount === 1 ? "" : "s"}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t">
              <div>
                {childPin?.parentPinId != null && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleUnlink()}
                    disabled={submitting}
                    className="text-destructive hover:text-destructive"
                    data-testid="button-unlink-parent-pin"
                  >
                    <Unlink className="w-3.5 h-3.5 mr-1.5" />
                    Unlink Parent Pin
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={handlePrimaryLinkClick}
                  disabled={
                    submitting ||
                    !selectedParentPin ||
                    selectedParentPin.id === childPin?.parentPinId
                  }
                  data-testid="button-confirm-link-parent-pin"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                  {needsDuplicateChoice
                    ? "Continue to Choose Entry"
                    : childPin?.parentPinId != null
                      ? "Change Link"
                      : "Link to Parent Pin"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

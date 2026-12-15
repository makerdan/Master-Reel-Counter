import { useCallback, useEffect, useMemo, useRef, useState, forwardRef } from "react";
import type { ComponentPropsWithoutRef } from "react";
import { ZoomIn, ZoomOut } from "lucide-react";
import type { Photo, Pin } from "@shared/schema";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { ZoomablePhoto } from "./ReviewPhotoViewer";
import type { ZoomablePhotoHandle } from "./ReviewPhotoViewer";

const LINKED_IMAGE_TIMEOUT_MS = 8_000;

function getPhotoUrl(photo: Photo): string {
  const key = photo.objectStorageKey;
  if (key.startsWith("/uploads/") || key.startsWith("/objects/")) return key;
  return `/uploads/${key}`;
}

function linkedPhotoLabel(photo: Photo): string {
  return photo.originalFilename || `Photo #${photo.id}`;
}

const LinkedPhotoThumb = forwardRef<HTMLButtonElement, Omit<ComponentPropsWithoutRef<"button">, "onSelect"> & {
  photo: Photo; pinLabel: string; onSelect: (button: HTMLButtonElement) => void;
}>(function LinkedPhotoThumb({ photo, pinLabel, onSelect, onClick, ...buttonProps }, ref) {
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  const timeoutRef = useRef<number | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const url = getPhotoUrl(photo);

  const settle = useCallback((nextStatus: "loaded" | "failed") => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    setStatus(nextStatus);
  }, []);

  useEffect(() => {
    const image = imageRef.current;
    if (image?.complete) {
      settle(image.naturalWidth > 0 ? "loaded" : "failed");
      return;
    }
    timeoutRef.current = window.setTimeout(() => {
      setStatus(current => current === "loading" ? "failed" : current);
    }, LINKED_IMAGE_TIMEOUT_MS);
    return () => {
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    };
  }, [settle, url]);

  const label = linkedPhotoLabel(photo);
  return (
    <button
      {...buttonProps}
      ref={ref}
      type="button"
      onClick={event => { onClick?.(event); onSelect(event.currentTarget); }}
      aria-label={`Open ${label}, linked to pin ${pinLabel}`}
      title={`${label} · Pin ${pinLabel}`}
      className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/50 p-0 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      data-testid={`button-review-linked-photo-${photo.id}`}
    >
      <img
        ref={imageRef}
        src={url}
        alt={label}
        draggable={false}
        className={`h-10 w-10 rounded object-cover ${status === "failed" ? "hidden" : ""}`}
        onLoad={() => settle("loaded")}
        onError={() => settle("failed")}
        data-testid={`img-review-linked-photo-${photo.id}`}
      />
      {status === "loading" && (
        <span aria-hidden="true" className="absolute inset-0 animate-pulse bg-muted" />
      )}
      {status === "failed" && (
        <span
          className="absolute inset-0 flex items-center justify-center bg-muted px-0.5 text-center text-[9px] leading-tight text-muted-foreground"
          data-testid={`review-linked-unavailable-${photo.id}`}
        >
          Unavailable
        </span>
      )}
    </button>
  );
});

function LinkedPhotoPreview({ photo, pinLabel }: { photo: Photo; pinLabel: string }) {
  const [scale, setScale] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  const viewerRef = useRef<ZoomablePhotoHandle>(null);
  const timeoutRef = useRef<number | null>(null);
  const url = getPhotoUrl(photo);

  const settle = useCallback((nextStatus: "loaded" | "failed") => {
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    setStatus(nextStatus);
  }, []);

  useEffect(() => {
    timeoutRef.current = window.setTimeout(() => {
      setStatus(current => current === "loading" ? "failed" : current);
    }, LINKED_IMAGE_TIMEOUT_MS);
    return () => {
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    };
  }, [url]);

  const setZoom = (nextScale: number) => {
    const boundedScale = Math.max(1, Math.min(12, nextScale));
    setScale(boundedScale);
    const clamped = viewerRef.current?.clamp(panX, panY, boundedScale) ?? { x: 0, y: 0 };
    setPanX(clamped.x);
    setPanY(clamped.y);
  };

  return (
    <div className="space-y-3">
      <div className="relative min-h-40 overflow-hidden rounded-md">
        <ZoomablePhoto
          ref={viewerRef}
          photoUrl={url}
          scale={scale}
          panX={panX}
          panY={panY}
          rotation={0}
          panMode={false}
          onScale={setScale}
          onPan={(x, y) => { setPanX(x); setPanY(y); }}
          onReady={() => settle("loaded")}
          onError={() => settle("failed")}
          imgTestId="img-review-linked-preview"
          altText={`${linkedPhotoLabel(photo)} linked to pin ${pinLabel}`}
          fitPreview
        />
        {status === "loading" && (
          <div className="absolute inset-0 animate-pulse bg-muted" aria-label="Loading photo" />
        )}
        {status === "failed" && (
          <div className="absolute inset-0 flex items-center justify-center bg-muted text-sm text-muted-foreground">
            Photo unavailable
          </div>
        )}
      </div>
      <div className="flex items-center justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Zoom in"
          onClick={() => setZoom(scale + 0.5)}
          data-testid="button-review-linked-zoom-in"
        >
          <ZoomIn className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Zoom out"
          onClick={() => setZoom(scale - 0.5)}
          data-testid="button-review-linked-zoom-out"
        >
          <ZoomOut className="h-4 w-4" />
        </Button>
        <DialogClose asChild>
          <Button type="button" variant="secondary">Close</Button>
        </DialogClose>
      </div>
    </div>
  );
}

export function ReviewLinkedPhotos({ sessionId, entryId, pin, photos, sessionPins = [] }: {
  sessionId: number; entryId: number; pin: Pin; photos: Photo[]; sessionPins?: Pin[];
}) {
  const [selectedPhotoIdentity, setSelectedPhotoIdentity] = useState<{ id: number; url: string } | null>(null);
  const selectedTriggerRef = useRef<HTMLButtonElement | null>(null);
  const linkedPhotos = useMemo(() => {
    const byId = new Map<number, Photo>();
    const photoById = new Map<number, Photo>();
    for (const photo of photos) {
      if (photo.sessionId === sessionId) {
        photoById.set(photo.id, photo);
      }
    }

    // 1. Direct pin-to-pin links and shared-entry pins
    if (sessionPins.length > 0) {
      const pinById = new Map(sessionPins.map(p => [p.id, p]));
      for (const candidate of sessionPins) {
        if (candidate.photoId === pin.photoId) continue;
        const isDirectChild = candidate.parentPinId === pin.id;
        const isDirectParent = pin.parentPinId != null && candidate.id === pin.parentPinId;
        const sharesEntry = candidate.entryId != null && candidate.entryId === entryId;
        if (isDirectChild || isDirectParent || sharesEntry) {
          const matchedPhoto = photoById.get(candidate.photoId);
          if (matchedPhoto) byId.set(matchedPhoto.id, matchedPhoto);
        }
      }
      if (pin.parentPinId != null) {
        const parentPin = pinById.get(pin.parentPinId);
        if (parentPin && parentPin.photoId !== pin.photoId) {
          const parentPhoto = photoById.get(parentPin.photoId);
          if (parentPhoto) byId.set(parentPhoto.id, parentPhoto);
        }
      }
    }

    // 2. Legacy photo-level linkedPinLabel links
    if (pin.photoId && typeof pin.label === "string" && pin.label.length > 0) {
      for (const photo of photos) {
        if (
          photo.sessionId === sessionId &&
          photo.isDetailShot &&
          photo.parentPhotoId === pin.photoId &&
          photo.linkedPinLabel === pin.label
        ) byId.set(photo.id, photo);
      }
    }

    return [...byId.values()].sort((a, b) => {
      const dateOrder = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return dateOrder || b.id - a.id;
    });
  }, [photos, sessionPins, entryId, pin.id, pin.parentPinId, pin.label, pin.photoId, sessionId]);
  const selectedPhoto = selectedPhotoIdentity
    ? linkedPhotos.find(photo => photo.id === selectedPhotoIdentity.id && getPhotoUrl(photo) === selectedPhotoIdentity.url) ?? null
    : null;

  useEffect(() => {
    if (
      selectedPhotoIdentity &&
      !linkedPhotos.some(photo =>
        photo.id === selectedPhotoIdentity.id && getPhotoUrl(photo) === selectedPhotoIdentity.url
      )
    ) {
      setSelectedPhotoIdentity(null);
    }
  }, [linkedPhotos, selectedPhotoIdentity]);

  if (linkedPhotos.length === 0) return null;

  return (
    <Dialog
      open={!!selectedPhoto}
      onOpenChange={open => { if (!open) setSelectedPhotoIdentity(null); }}
    >
      <section className="mx-auto w-full max-w-full space-y-1.5 sm:max-w-[360px]" data-testid="review-linked-photo-section">
        <p className="text-xs font-medium text-muted-foreground">Linked photos</p>
        <div
          className="flex max-w-full gap-1.5 overflow-x-auto overscroll-x-contain pb-1"
          aria-label="Linked supporting photos"
          data-testid="review-linked-photos"
        >
          {linkedPhotos.map(photo => {
            const photoUrl = getPhotoUrl(photo);
            return (
              <DialogTrigger key={`${photo.id}:${photoUrl}`} asChild>
                <LinkedPhotoThumb
                  photo={photo}
                  pinLabel={pin.label || ""}
                  onSelect={button => {
                    selectedTriggerRef.current = button;
                    setSelectedPhotoIdentity({ id: photo.id, url: photoUrl });
                  }}
                />
              </DialogTrigger>
            );
          })}
        </div>
      </section>
      {selectedPhoto && (
        <DialogContent
          className="w-[calc(100vw-2rem)] max-w-2xl p-4 sm:p-6"
          data-testid="dialog-review-linked-photo"
          onCloseAutoFocus={event => {
            event.preventDefault();
            const trigger = selectedTriggerRef.current;
            selectedTriggerRef.current = null;
            if (trigger?.isConnected) trigger.focus();
          }}
        >
          <div className="space-y-1 pr-8">
            <DialogTitle>{linkedPhotoLabel(selectedPhoto)}</DialogTitle>
            <DialogDescription>
              Supporting photo linked to pin {pin.label} · Entry {entryId}
            </DialogDescription>
          </div>
          <LinkedPhotoPreview
            key={`${sessionId}:${entryId}:${selectedPhoto.id}:${getPhotoUrl(selectedPhoto)}`}
            photo={selectedPhoto}
            pinLabel={pin.label || ""}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

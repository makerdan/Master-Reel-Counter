import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const BUTTON_ZOOM_STEP = 0.5;
const WHEEL_ZOOM_FACTOR = 1.2;
export const PIN_HIGHLIGHT_DURATION_MS = 5000;

export interface ZoomablePinPhotoViewerTestIds {
  viewport?: string;
  transform?: string;
  image?: string;
  pinHighlight?: string;
  zoomOut?: string;
  zoomLabel?: string;
  zoomIn?: string;
  zoomReset?: string;
}

export interface ZoomablePinPhotoViewerProps {
  resetKey: string | number;
  photoUrl: string;
  alt: string;
  pin?: { xPercent: number; yPercent: number } | null;
  highlightDurationMs?: number;
  wrapperClassName?: string;
  viewportClassName?: string;
  imageGroupClassName?: string;
  imageClassName?: string;
  testIds?: ZoomablePinPhotoViewerTestIds;
}

type TransformState = {
  scale: number;
  pan: { x: number; y: number };
};

const INITIAL_TRANSFORM: TransformState = { scale: MIN_ZOOM, pan: { x: 0, y: 0 } };

function clampScale(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
}

export default function ZoomablePinPhotoViewer({
  resetKey,
  photoUrl,
  alt,
  pin,
  highlightDurationMs = PIN_HIGHLIGHT_DURATION_MS,
  wrapperClassName = "w-full",
  viewportClassName = "min-h-[120px] max-h-[60vh] border-border/50 bg-black/90",
  imageGroupClassName = "max-h-[60vh]",
  imageClassName = "max-h-[60vh]",
  testIds,
}: ZoomablePinPhotoViewerProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageGroupRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  const [transform, setTransform] = useState<TransformState>(INITIAL_TRANSFORM);
  const transformRef = useRef<TransformState>(INITIAL_TRANSFORM);
  const [loaded, setLoaded] = useState(false);
  const [showPinHighlight, setShowPinHighlight] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);
  const pinchRef = useRef<{ dist: number } | null>(null);
  const touchPanRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);

  const applyTransform = useCallback((next: TransformState) => {
    transformRef.current = next;
    setTransform(next);
  }, []);

  const clampPan = useCallback((x: number, y: number, scale: number) => {
    if (scale <= MIN_ZOOM) return { x: 0, y: 0 };
    const viewport = viewportRef.current;
    const imageGroup = imageGroupRef.current;
    if (!viewport || !imageGroup) return { x: 0, y: 0 };
    const maxX = Math.max(0, (imageGroup.offsetWidth * scale - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (imageGroup.offsetHeight * scale - viewport.clientHeight) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const zoomAtPoint = useCallback((clientX: number, clientY: number, rawScale: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const current = transformRef.current;
    const nextScale = clampScale(rawScale);
    if (nextScale === current.scale) return;

    const bounds = viewport.getBoundingClientRect();
    const cursorX = clientX - (bounds.left + bounds.width / 2);
    const cursorY = clientY - (bounds.top + bounds.height / 2);
    const ratio = nextScale / current.scale;

    const pan = nextScale <= MIN_ZOOM
      ? { x: 0, y: 0 }
      : {
          x: cursorX - (cursorX - current.pan.x) * ratio,
          y: cursorY - (cursorY - current.pan.y) * ratio,
        };
    applyTransform({ scale: nextScale, pan });

    if (dragRef.current) {
      dragRef.current = {
        ...dragRef.current,
        x: clientX,
        y: clientY,
        panX: pan.x,
        panY: pan.y,
      };
    }
  }, [applyTransform]);

  const setZoomByButton = useCallback((rawScale: number) => {
    const nextScale = clampScale(rawScale);
    const current = transformRef.current;
    const pan = clampPan(current.pan.x, current.pan.y, nextScale);
    applyTransform({ scale: nextScale, pan });
  }, [applyTransform, clampPan]);

  const handleReset = useCallback(() => {
    dragRef.current = null;
    pinchRef.current = null;
    touchPanRef.current = null;
    setIsDragging(false);
    applyTransform(INITIAL_TRANSFORM);
  }, [applyTransform]);

  // Reset zoom/pan when switching target pin/entry or photo.
  useEffect(() => {
    handleReset();
  }, [resetKey, photoUrl, handleReset]);

  // Handle cached image loads reliably across switches and dialog reopens.
  useEffect(() => {
    const img = imageRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [resetKey, photoUrl]);

  const hasPin = Boolean(
    pin && Number.isFinite(pin.xPercent) && Number.isFinite(pin.yPercent),
  );

  // Show the reel highlight for the configured duration once the photo finishes loading,
  // resetting cleanly whenever the dialog reopens or switches targets/photos.
  useEffect(() => {
    if (!loaded || !hasPin) {
      setShowPinHighlight(false);
      return;
    }

    setShowPinHighlight(true);
    const timerId = window.setTimeout(() => {
      setShowPinHighlight(false);
    }, highlightDurationMs);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [resetKey, photoUrl, loaded, hasPin, highlightDurationMs]);

  // Re-clamp pan if the viewport or image dimensions change while zoomed.
  useEffect(() => {
    const viewport = viewportRef.current;
    const imageGroup = imageGroupRef.current;
    if (!viewport || !imageGroup || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const current = transformRef.current;
      if (current.scale <= MIN_ZOOM) return;
      const clamped = clampPan(current.pan.x, current.pan.y, current.scale);
      if (clamped.x !== current.pan.x || clamped.y !== current.pan.y) {
        applyTransform({ scale: current.scale, pan: clamped });
      }
    });
    observer.observe(viewport);
    observer.observe(imageGroup);
    return () => observer.disconnect();
  }, [applyTransform, clampPan]);

  // Cursor-centered mouse wheel zoom.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const current = transformRef.current;
      const factor = e.deltaY < 0 ? WHEEL_ZOOM_FACTOR : 1 / WHEEL_ZOOM_FACTOR;
      zoomAtPoint(e.clientX, e.clientY, current.scale * factor);
    };
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [zoomAtPoint]);

  // Pinch-to-zoom and single-touch pan.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        touchPanRef.current = null;
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        pinchRef.current = { dist: Math.hypot(dx, dy) };
      } else if (e.touches.length === 1 && transformRef.current.scale > MIN_ZOOM) {
        e.preventDefault();
        touchPanRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          panX: transformRef.current.pan.x,
          panY: transformRef.current.pan.y,
        };
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const newDist = Math.hypot(dx, dy);
        if (pinchRef.current.dist > 0 && newDist > 0) {
          const nextScale = clampScale(transformRef.current.scale * (newDist / pinchRef.current.dist));
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          zoomAtPoint(midX, midY, nextScale);
        }
        pinchRef.current.dist = newDist;
      } else if (e.touches.length === 1 && touchPanRef.current) {
        e.preventDefault();
        const dx = e.touches[0].clientX - touchPanRef.current.x;
        const dy = e.touches[0].clientY - touchPanRef.current.y;
        const currentScale = transformRef.current.scale;
        const pan = clampPan(touchPanRef.current.panX + dx, touchPanRef.current.panY + dy, currentScale);
        applyTransform({ scale: currentScale, pan });
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchRef.current = null;
      }
      if (e.touches.length === 1 && transformRef.current.scale > MIN_ZOOM) {
        touchPanRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          panX: transformRef.current.pan.x,
          panY: transformRef.current.pan.y,
        };
      } else if (e.touches.length === 0) {
        touchPanRef.current = null;
      }
    };

    viewport.addEventListener("touchstart", handleTouchStart, { passive: false });
    viewport.addEventListener("touchmove", handleTouchMove, { passive: false });
    viewport.addEventListener("touchend", handleTouchEnd);
    viewport.addEventListener("touchcancel", handleTouchEnd);
    return () => {
      viewport.removeEventListener("touchstart", handleTouchStart);
      viewport.removeEventListener("touchmove", handleTouchMove);
      viewport.removeEventListener("touchend", handleTouchEnd);
      viewport.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [applyTransform, clampPan, zoomAtPoint]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const current = transformRef.current;
    if (current.scale <= MIN_ZOOM || e.pointerType !== "mouse" || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      panX: current.pan.x,
      panY: current.pan.y,
    };
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events may not have an active pointer to capture.
    }
  }, []);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const currentScale = transformRef.current.scale;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const pan = clampPan(drag.panX + dx, drag.panY + dy, currentScale);
    applyTransform({ scale: currentScale, pan });
  }, [applyTransform, clampPan]);

  const handlePointerEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      setIsDragging(false);
    }
  }, []);

  const { scale, pan } = transform;
  const zoomPercent = Math.round(scale * 100);
  const canReset = scale > MIN_ZOOM || pan.x !== 0 || pan.y !== 0;

  return (
    <div className={wrapperClassName}>
      <div
        ref={viewportRef}
        className={`relative flex w-full items-center justify-center overflow-hidden rounded-md border touch-none select-none ${viewportClassName}`}
        style={{
          overscrollBehavior: "contain",
          cursor: scale > MIN_ZOOM ? (isDragging ? "grabbing" : "grab") : "default",
        }}
        data-pull-to-refresh-ignore
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        data-testid={testIds?.viewport}
      >
        <div
          ref={imageGroupRef}
          className={`relative inline-flex max-w-full items-center justify-center ${imageGroupClassName}`}
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: "center center",
          }}
          data-testid={testIds?.transform}
          data-zoom-scale={scale}
          data-pan-x={pan.x}
          data-pan-y={pan.y}
        >
          <img
            ref={imageRef}
            src={photoUrl}
            alt={alt}
            draggable={false}
            className={`block max-w-full w-auto h-auto select-none ${imageClassName}`}
            data-testid={testIds?.image}
            onLoad={() => setLoaded(true)}
            onError={() => setLoaded(false)}
          />
          {loaded && hasPin && pin && showPinHighlight && (
            <div
              className="absolute pointer-events-none"
              style={{
                left: `${pin.xPercent}%`,
                top: `${pin.yPercent}%`,
                transform: "translate(-50%, -50%)",
              }}
              data-testid={testIds?.pinHighlight}
            >
              <div className="w-24 h-24 rounded-full animate-pulse opacity-100" style={{ border: "12px solid #f97316" }} />
              <div className="absolute inset-0 w-24 h-24 rounded-full border-2 border-white opacity-100" />
            </div>
          )}
        </div>

        <div
          className="absolute bottom-2 right-2 z-10 flex items-center gap-1 rounded-full bg-black/70 px-1.5 py-1 text-white shadow-md backdrop-blur-sm"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="rounded-full p-1 text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
            onClick={() => setZoomByButton(transformRef.current.scale - BUTTON_ZOOM_STEP)}
            disabled={scale <= MIN_ZOOM}
            aria-label="Zoom out"
            title="Zoom out"
            data-testid={testIds?.zoomOut}
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span
            className="min-w-10 text-center text-xs font-medium tabular-nums text-white"
            aria-label={`Zoom ${zoomPercent} percent`}
            data-testid={testIds?.zoomLabel}
          >
            {zoomPercent}%
          </span>
          <button
            type="button"
            className="rounded-full p-1 text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
            onClick={() => setZoomByButton(transformRef.current.scale + BUTTON_ZOOM_STEP)}
            disabled={scale >= MAX_ZOOM}
            aria-label="Zoom in"
            title="Zoom in"
            data-testid={testIds?.zoomIn}
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="rounded-full p-1 text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
            onClick={handleReset}
            disabled={!canReset}
            aria-label="Reset zoom"
            title="Reset zoom"
            data-testid={testIds?.zoomReset}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

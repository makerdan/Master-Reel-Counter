import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type { MouseEvent } from "react";

export type ZoomablePhotoHandle = {
  clamp: (px: number, py: number, s: number) => { x: number; y: number };
};

export const ZoomablePhoto = forwardRef<ZoomablePhotoHandle, {
  photoUrl: string; scale: number; panX: number; panY: number;
  rotation: number; panMode: boolean;
  onScale: (s: number) => void; onPan: (x: number, y: number) => void;
  onReady?: () => void;
  onError?: () => void; imgTestId?: string; altText?: string; fitPreview?: boolean;
}>(function ZoomablePhoto({
  photoUrl, scale, panX, panY, rotation, panMode,
  onScale, onPan, onReady, onError, imgTestId, altText, fitPreview = false,
}, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const panStart = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const isPanningRef = useRef(false);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const panXRef = useRef(panX);
  panXRef.current = panX;
  const panYRef = useRef(panY);
  panYRef.current = panY;
  const panModeRef = useRef(panMode);
  panModeRef.current = panMode;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const clamp = useCallback((px: number, py: number, s: number) => {
    const el = containerRef.current;
    if (!el || s <= 1) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const maxX = (rect.width * (s - 1)) / (2 * s);
    const maxY = (rect.height * (s - 1)) / (2 * s);
    return { x: Math.max(-maxX, Math.min(maxX, px)), y: Math.max(-maxY, Math.min(maxY, py)) };
  }, []);

  useImperativeHandle(ref, () => ({ clamp }), [clamp]);

  useEffect(() => {
    const image = imageRef.current;
    if (!image?.complete) return;
    if (image.naturalWidth > 0) onReadyRef.current?.();
    else onErrorRef.current?.();
  }, [photoUrl]);

  const zoomAtPoint = useCallback((clientX: number, clientY: number, newScale: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cursorX = clientX - rect.left - rect.width / 2;
    const cursorY = clientY - rect.top - rect.height / 2;
    const oldScale = scaleRef.current;
    const adjX = panXRef.current + cursorX * (1 / newScale - 1 / oldScale) * newScale;
    const adjY = panYRef.current + cursorY * (1 / newScale - 1 / oldScale) * newScale;
    const clamped = clamp(adjX / newScale, adjY / newScale, newScale);
    onScale(newScale);
    onPan(clamped.x, clamped.y);
  }, [clamp, onScale, onPan]);

  const zoomAtPointRef = useRef(zoomAtPoint);
  zoomAtPointRef.current = zoomAtPoint;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.2 : -0.2;
      const newScale = Math.max(1, Math.min(12, scaleRef.current + delta));
      zoomAtPointRef.current(e.clientX, e.clientY, newScale);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const touchPanRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        touchPanRef.current = null;
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        pinchRef.current = { dist: Math.hypot(dx, dy), midX: (e.touches[0].clientX + e.touches[1].clientX) / 2, midY: (e.touches[0].clientY + e.touches[1].clientY) / 2 };
      } else if (e.touches.length === 1 && (panModeRef.current || scaleRef.current > 1)) {
        e.preventDefault();
        touchPanRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, panX: panXRef.current, panY: panYRef.current };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current) {
        e.preventDefault();
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const newDist = Math.hypot(dx, dy);
        const newScale = Math.max(1, Math.min(12, scaleRef.current * (newDist / pinchRef.current.dist)));
        pinchRef.current.dist = newDist;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        zoomAtPointRef.current(midX, midY, newScale);
      } else if (e.touches.length === 1 && touchPanRef.current) {
        e.preventDefault();
        const dx = e.touches[0].clientX - touchPanRef.current.x;
        const dy = e.touches[0].clientY - touchPanRef.current.y;
        const rect = containerRef.current?.getBoundingClientRect();
        const s = scaleRef.current;
        const maxX = rect ? (rect.width * (s - 1)) / (2 * s) : 0;
        const maxY = rect ? (rect.height * (s - 1)) / (2 * s) : 0;
        onPan(Math.max(-maxX, Math.min(maxX, touchPanRef.current.panX + dx / s)), Math.max(-maxY, Math.min(maxY, touchPanRef.current.panY + dy / s)));
      }
    };
    const onTouchEnd = () => { pinchRef.current = null; touchPanRef.current = null; };
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
    };
  }, [onPan]);

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!panMode && scale <= 1) return;
    e.preventDefault();
    isPanningRef.current = true;
    panStart.current = { x: e.clientX, y: e.clientY, panX, panY };
  };
  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!isPanningRef.current) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    const clamped = clamp(panStart.current.panX + dx / scale, panStart.current.panY + dy / scale, scale);
    onPan(clamped.x, clamped.y);
  };
  const handleMouseUp = () => { isPanningRef.current = false; };

  return (
    <div
      ref={containerRef}
      className="relative w-full overflow-hidden rounded border border-border bg-black"
      style={{ cursor: panMode || scale > 1 ? "grab" : "default", maxHeight: fitPreview ? "min(55dvh, 480px)" : "360px" }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      data-pull-to-refresh-ignore
      data-testid="review-photo-viewer"
    >
      <div
        style={{
          transform: `scale(${scale}) translate(${panX}px, ${panY}px) rotate(${rotation}deg)`,
          transformOrigin: "center center",
          transition: "transform 0.05s",
        }}
        data-zoom={scale}
        data-pan-x={panX}
        data-pan-y={panY}
      >
        <img
          ref={imageRef}
          src={photoUrl}
          alt={altText || "Section photo"}
          draggable={false}
          className="w-full select-none block"
          style={fitPreview ? { maxHeight: "min(55dvh, 480px)", objectFit: "contain" } : undefined}
          data-testid={imgTestId || "img-review-photo"}
          onLoad={() => onReadyRef.current?.()}
          onError={() => onErrorRef.current?.()}
        />
      </div>
    </div>
  );
});

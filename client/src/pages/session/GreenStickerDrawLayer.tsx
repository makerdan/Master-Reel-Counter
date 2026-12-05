import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { StickerRect } from "@shared/greenStickerGeometry";
import { screenToSvgPoint } from "@/lib/screenToSvgPoint";

interface GreenStickerDrawLayerProps {
  sourceWidth: number;
  sourceHeight: number;
  onDraw: (rect: StickerRect) => void;
  onCancel: () => void;
}

type Point = { x: number; y: number };

export default function GreenStickerDrawLayer({
  sourceWidth,
  sourceHeight,
  onDraw,
  onCancel,
}: GreenStickerDrawLayerProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const startRef = useRef<{ pointerId: number; point: Point } | null>(null);
  const [current, setCurrent] = useState<Point | null>(null);

  const getPoint = (event: { clientX: number; clientY: number }): Point | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const local = screenToSvgPoint(svg, event.clientX, event.clientY);
    if (!local) return null;
    return {
      x: Math.max(0, Math.min(sourceWidth, local.x)),
      y: Math.max(0, Math.min(sourceHeight, local.y)),
    };
  };

  const start = (event: ReactPointerEvent<SVGRectElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const point = getPoint(event);
    if (!point) return;
    startRef.current = { pointerId: event.pointerId, point };
    setCurrent(point);
    svgRef.current?.setPointerCapture(event.pointerId);
  };

  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (startRef.current?.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const point = getPoint(event);
    if (point) setCurrent(point);
  };

  const finish = (event: ReactPointerEvent<SVGSVGElement>) => {
    const start = startRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const end = getPoint(event);
    if (!end) return;
    const rect = {
      left: Math.min(start.point.x, end.x),
      top: Math.min(start.point.y, end.y),
      width: Math.abs(end.x - start.point.x),
      height: Math.abs(end.y - start.point.y),
    };
    startRef.current = null;
    setCurrent(null);
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
    if (rect.width >= 2 && rect.height >= 2) onDraw(rect);
  };

  const active = startRef.current;
  const rect = active && current
    ? {
        left: Math.min(active.point.x, current.x),
        top: Math.min(active.point.y, current.y),
        width: Math.abs(current.x - active.point.x),
        height: Math.abs(current.y - active.point.y),
      }
    : null;

  return (
    <div className="absolute inset-0 z-30">
      <svg
        ref={svgRef}
        className="absolute inset-0 h-full w-full touch-none"
        viewBox={`0 0 ${sourceWidth} ${sourceHeight}`}
        preserveAspectRatio="none"
        aria-label="Draw a missed green sticker box"
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        <rect
          x="0"
          y="0"
          width={sourceWidth}
          height={sourceHeight}
          fill="rgba(20, 56, 35, 0.12)"
          className="cursor-crosshair"
          onPointerDown={start}
        />
        {rect && (
          <rect
            x={rect.left}
            y={rect.top}
            width={rect.width}
            height={rect.height}
            fill="rgba(88, 196, 126, 0.2)"
            stroke="#72e49a"
            strokeWidth={Math.max(4, sourceWidth * 0.003)}
            strokeDasharray="12 8"
            pointerEvents="none"
          />
        )}
      </svg>
      <div className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-md border border-emerald-200/50 bg-[#172c22]/95 px-3 py-2 text-xs font-medium text-emerald-50 shadow-lg">
        <span>Drag around the missed sticker, then release.</span>
        <button
          type="button"
          className="rounded px-1 font-semibold hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onCancel(); }}
          aria-label="Cancel drawing"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

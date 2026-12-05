import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  createGreenStickerGeometry,
  type GreenStickerGeometry,
  type StickerRect,
} from "@shared/greenStickerGeometry";
import { screenToSvgPoint } from "@/lib/screenToSvgPoint";
import { AlertTriangle, Crosshair, X } from "lucide-react";

interface GreenStickerOverlayProps {
  geometry: GreenStickerGeometry;
  editing: boolean;
  onChange: (geometry: GreenStickerGeometry) => void;
  onRemove: () => void;
}

type Handle = "nw" | "ne" | "sw" | "se";
type Gesture =
  | { kind: "move"; pointerId: number; start: Point; original: StickerRect }
  | { kind: "resize"; pointerId: number; start: Point; original: StickerRect; handle: Handle }
  | { kind: "draw"; pointerId: number; start: Point; current: Point };
type Point = { x: number; y: number };

const MIN_STICKER_EDGE = 1;

/**
 * An image-coordinate overlay. Place it over an image whose rendered bounds
 * match this element's bounds; geometry remains in the photo's oriented pixels.
 */
export default function GreenStickerOverlay({
  geometry,
  editing,
  onChange,
  onRemove,
}: GreenStickerOverlayProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<StickerRect | null>(null);
  const sticker = draft ?? geometry.sticker;
  const { sourceWidth, sourceHeight } = geometry;
  const handleRadius = Math.max(20, Math.min(44, Math.min(sourceWidth, sourceHeight) * 0.018));

  const eventPoint = (event: { clientX: number; clientY: number }): Point | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const local = screenToSvgPoint(svg, event.clientX, event.clientY);
    if (!local) return null;
    return {
      x: Math.max(0, Math.min(sourceWidth, local.x)),
      y: Math.max(0, Math.min(sourceHeight, local.y)),
    };
  };

  const emitRect = (rect: StickerRect) => {
    try {
      onChange(createGreenStickerGeometry(
        rect,
        sourceWidth,
        sourceHeight,
        geometry.regionId,
        geometry.revision,
        geometry.rotationDegrees,
      ));
    } catch {
      // Ignore transient/invalid pointer geometry; the last controlled value remains visible.
    }
  };

  const startDraw = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!editing || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const point = eventPoint(event);
    if (!point) return;
    gestureRef.current = { kind: "draw", pointerId: event.pointerId, start: point, current: point };
    svgRef.current?.setPointerCapture(event.pointerId);
    setDraft({ left: point.x, top: point.y, width: 0, height: 0 });
  };

  const startMove = (event: ReactPointerEvent<SVGRectElement>) => {
    if (!editing || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const point = eventPoint(event);
    if (!point) return;
    gestureRef.current = {
      kind: "move",
      pointerId: event.pointerId,
      start: point,
      original: geometry.sticker,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  };

  const startResize = (event: ReactPointerEvent<SVGElement>, handle: Handle) => {
    if (!editing || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const point = eventPoint(event);
    if (!point) return;
    gestureRef.current = {
      kind: "resize",
      pointerId: event.pointerId,
      start: point,
      original: geometry.sticker,
      handle,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  };

  const updateGesture = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const point = eventPoint(event);
    if (!point) return;

    if (gesture.kind === "draw") {
      gesture.current = point;
      const left = Math.min(gesture.start.x, point.x);
      const top = Math.min(gesture.start.y, point.y);
      const rect = {
        left,
        top,
        width: Math.abs(point.x - gesture.start.x),
        height: Math.abs(point.y - gesture.start.y),
      };
      setDraft(rect);
      return;
    }

    const dx = point.x - gesture.start.x;
    const dy = point.y - gesture.start.y;
    const original = gesture.original;
    let rect: StickerRect;
    if (gesture.kind === "move") {
      rect = {
        ...original,
        left: Math.max(0, Math.min(sourceWidth - original.width, original.left + dx)),
        top: Math.max(0, Math.min(sourceHeight - original.height, original.top + dy)),
      };
    } else {
      let left = original.left;
      let top = original.top;
      let right = original.left + original.width;
      let bottom = original.top + original.height;
      if (gesture.handle.includes("w")) left = Math.max(0, Math.min(right - MIN_STICKER_EDGE, left + dx));
      if (gesture.handle.includes("e")) right = Math.min(sourceWidth, Math.max(left + MIN_STICKER_EDGE, right + dx));
      if (gesture.handle.includes("n")) top = Math.max(0, Math.min(bottom - MIN_STICKER_EDGE, top + dy));
      if (gesture.handle.includes("s")) bottom = Math.min(sourceHeight, Math.max(top + MIN_STICKER_EDGE, bottom + dy));
      rect = { left, top, width: right - left, height: bottom - top };
    }
    emitRect(rect);
  };

  const finishGesture = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (gesture.kind === "draw") {
      const point = gesture.current;
      const left = Math.min(gesture.start.x, point.x);
      const top = Math.min(gesture.start.y, point.y);
      const rect = {
        left,
        top,
        width: Math.max(MIN_STICKER_EDGE, Math.abs(point.x - gesture.start.x)),
        height: Math.max(MIN_STICKER_EDGE, Math.abs(point.y - gesture.start.y)),
      };
      emitRect({
        ...rect,
        left: Math.min(rect.left, sourceWidth - rect.width),
        top: Math.min(rect.top, sourceHeight - rect.height),
      });
    }
    gestureRef.current = null;
    setDraft(null);
    if (svgRef.current?.hasPointerCapture(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
  };

  const corners: Array<{ handle: Handle; x: number; y: number; cursor: string }> = [
    { handle: "nw", x: sticker.left, y: sticker.top, cursor: "nwse-resize" },
    { handle: "ne", x: sticker.left + sticker.width, y: sticker.top, cursor: "nesw-resize" },
    { handle: "sw", x: sticker.left, y: sticker.top + sticker.height, cursor: "nesw-resize" },
    { handle: "se", x: sticker.left + sticker.width, y: sticker.top + sticker.height, cursor: "nwse-resize" },
  ];
  const edgeNames = [
    geometry.clippedEdges.top && "top",
    geometry.clippedEdges.right && "right",
    geometry.clippedEdges.bottom && "bottom",
    geometry.clippedEdges.left && "left",
  ].filter(Boolean);
  const scaleLabel = geometry.scalePixelsPerInch > 0
    ? `${(geometry.scalePixelsPerInch * 30).toFixed(0)} px ≈ 30 in`
    : "Scale unavailable";

  return (
    <div
      className="green-sticker-overlay pointer-events-none absolute inset-0 z-20 select-none"
      data-testid={`green-sticker-region-${geometry.regionId}`}
      data-geometry-revision={geometry.revision}
    >
      <svg
        ref={svgRef}
        className={`absolute inset-0 h-full w-full overflow-visible ${editing ? "touch-none" : ""}`}
        viewBox={`0 0 ${sourceWidth} ${sourceHeight}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Green sticker bounds and approximate reading region"
        onPointerMove={updateGesture}
        onPointerUp={finishGesture}
        onPointerCancel={finishGesture}
      >
        <rect
          x="0"
          y="0"
          width={sourceWidth}
          height={sourceHeight}
          fill="transparent"
          className={editing ? "pointer-events-auto cursor-crosshair" : "pointer-events-none"}
          onPointerDown={startDraw}
        />

        <rect
          x={geometry.reading.left}
          y={geometry.reading.top}
          width={geometry.reading.width}
          height={geometry.reading.height}
          fill="rgba(226, 176, 87, 0.10)"
          stroke="#e2b057"
          strokeWidth={Math.max(3, sourceWidth * 0.002)}
          strokeDasharray={`${Math.max(14, sourceWidth * 0.012)} ${Math.max(10, sourceWidth * 0.008)}`}
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
        <text
          x={Math.max(12, geometry.reading.left + 12)}
          y={Math.max(28, geometry.reading.top + 34)}
          fill="#ffe7b4"
          fontSize={Math.max(20, sourceWidth * 0.018)}
          fontFamily="ui-monospace, monospace"
          paintOrder="stroke"
          stroke="#493b26"
          strokeWidth={Math.max(4, sourceWidth * 0.004)}
          strokeLinejoin="round"
          pointerEvents="none"
        >
          APPROX. 30 × 30 IN READING AREA
        </text>

        <rect
          x={sticker.left}
          y={sticker.top}
          width={sticker.width}
          height={sticker.height}
          fill="rgba(88, 196, 126, 0.18)"
          stroke="#72e49a"
          strokeWidth={Math.max(4, sourceWidth * 0.003)}
          vectorEffect="non-scaling-stroke"
          className={editing ? "pointer-events-auto cursor-move" : "pointer-events-none"}
          onPointerDown={startMove}
        />
        <text
          x={sticker.left + sticker.width / 2}
          y={sticker.top + sticker.height / 2}
          textAnchor="middle"
          dominantBaseline="middle"
          fill="#e4ffe9"
          fontSize={Math.max(18, sourceWidth * 0.014)}
          fontFamily="ui-monospace, monospace"
          paintOrder="stroke"
          stroke="#153c27"
          strokeWidth={Math.max(5, sourceWidth * 0.004)}
          strokeLinejoin="round"
          pointerEvents="none"
        >
          3 × 5 IN STICKER
        </text>

        {editing && corners.map(({ handle, x, y, cursor }) => (
          <g key={handle} className="pointer-events-auto" onPointerDown={(event) => startResize(event, handle)}>
            <circle cx={x} cy={y} r={handleRadius} fill="rgba(17, 33, 25, 0.9)" stroke="#b5f5c8" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <circle cx={x} cy={y} r={handleRadius * 0.25} fill="#b5f5c8" pointerEvents="none" />
            <circle cx={x} cy={y} r={handleRadius} fill="transparent" style={{ cursor }} />
          </g>
        ))}
      </svg>

      <div className="pointer-events-none absolute left-3 top-3 flex max-w-[min(25rem,calc(100%-5.5rem))] flex-col gap-2 sm:left-4 sm:top-4">
        <div className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold shadow-lg backdrop-blur-md ${
          geometry.calibrationConfidence === "uncertain"
            ? "border-amber-300/60 bg-[#332719]/90 text-amber-100"
            : "border-emerald-200/50 bg-[#172c22]/90 text-emerald-50"
        }`}>
          {geometry.calibrationConfidence === "uncertain"
            ? <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            : <Crosshair className="h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>{geometry.calibrationConfidence === "uncertain" ? "Calibration uncertain" : "Approximate scale"}</span>
          <span className="font-mono font-medium opacity-80">{scaleLabel}</span>
        </div>
        <div className="rounded-md border border-[#f1d7a6]/35 bg-[#2d291f]/85 px-3 py-2 text-[11px] leading-relaxed text-[#f8e9ca] shadow-lg backdrop-blur-md">
          Sticker size estimates scale only. Perspective and depth can change the real reading area.
          {edgeNames.length > 0 && (
            <span className="ml-1 font-semibold text-amber-200">Reading area clipped: {edgeNames.join(", ")} edge{edgeNames.length > 1 ? "s" : ""}.</span>
          )}
        </div>
        {editing && (
          <div className="rounded bg-[#15251c]/85 px-2.5 py-1.5 text-[10px] font-medium tracking-wide text-emerald-50/85">
            Drag sticker to move · drag a corner to resize · drag elsewhere to redraw bounds
          </div>
        )}
      </div>

      {editing && (
        <button
          type="button"
          aria-label="Remove green sticker bounds"
          title="Remove sticker bounds"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onRemove(); }}
          className="pointer-events-auto absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-md border border-white/30 bg-[#17231d]/90 text-white shadow-lg backdrop-blur transition-colors hover:bg-[#593b30] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200 sm:right-4 sm:top-4"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

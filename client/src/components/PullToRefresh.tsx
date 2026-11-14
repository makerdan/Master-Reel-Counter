import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PullToRefreshProps {
  children: React.ReactNode;
  onRefresh: () => Promise<void>;
  disabled?: boolean;
  testId?: string;
}

const REFRESH_DISTANCE = 72;

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    "input, textarea, select, button, a, [contenteditable='true'], [role='button'], [role='tab']",
  ));
}

function isAtTop(target: EventTarget | null, area: HTMLElement): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== area) {
    const { overflowY } = window.getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node.scrollTop <= 0;
    }
    node = node.parentElement;
  }
  return window.scrollY <= 0;
}

export function PullToRefresh({
  children,
  onRefresh,
  disabled = false,
  testId = "button-refresh-data",
}: PullToRefreshProps) {
  const areaRef = useRef<HTMLDivElement>(null);
  const touchRef = useRef<{ startX: number; startY: number; eligible: boolean; vertical: boolean } | null>(null);
  const busyRef = useRef(false);
  const disabledRef = useRef(disabled);
  const refreshRef = useRef(onRefresh);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hasError, setHasError] = useState(false);

  disabledRef.current = disabled;
  refreshRef.current = onRefresh;

  const refresh = async () => {
    if (busyRef.current || disabledRef.current) return;
    busyRef.current = true;
    setIsRefreshing(true);
    setHasError(false);
    try {
      await refreshRef.current();
    } catch {
      setHasError(true);
    } finally {
      busyRef.current = false;
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || disabledRef.current || busyRef.current || isInteractiveTarget(event.target)) {
        touchRef.current = null;
        return;
      }
      touchRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        eligible: isAtTop(event.target, area),
        vertical: false,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const start = touchRef.current;
      const touch = event.touches[0];
      if (!start || !touch || !start.eligible || disabledRef.current || busyRef.current) return;

      const dx = touch.clientX - start.startX;
      const dy = touch.clientY - start.startY;
      if (Math.abs(dx) > Math.abs(dy) * 0.8) {
        touchRef.current = null;
        return;
      }
      if (dy <= 0) return;
      start.vertical = true;
      if (dy >= REFRESH_DISTANCE) event.preventDefault();
    };

    const onTouchEnd = (event: TouchEvent) => {
      const start = touchRef.current;
      const touch = event.changedTouches[0];
      touchRef.current = null;
      if (!start || !touch || !start.eligible || !start.vertical || disabledRef.current || busyRef.current) return;
      const dx = touch.clientX - start.startX;
      const dy = touch.clientY - start.startY;
      if (dy >= REFRESH_DISTANCE && dy > Math.abs(dx) * 1.2) void refresh();
    };

    const onTouchCancel = () => { touchRef.current = null; };
    area.addEventListener("touchstart", onTouchStart, { passive: true });
    area.addEventListener("touchmove", onTouchMove, { passive: false });
    area.addEventListener("touchend", onTouchEnd, { passive: true });
    area.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      area.removeEventListener("touchstart", onTouchStart);
      area.removeEventListener("touchmove", onTouchMove);
      area.removeEventListener("touchend", onTouchEnd);
      area.removeEventListener("touchcancel", onTouchCancel);
    };
  }, []);

  return (
    <div ref={areaRef} data-testid="pull-to-refresh-area">
      <div className="flex min-h-9 items-center justify-end gap-2 pb-2">
        {isRefreshing && (
          <span role="status" aria-live="polite" className="text-xs text-muted-foreground">
            Refreshing…
          </span>
        )}
        {hasError && (
          <span role="alert" className="text-xs text-destructive" data-testid="text-refresh-error">
            Refresh failed. Please try again.
          </span>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refresh()}
          disabled={disabled || isRefreshing}
          aria-label={isRefreshing ? "Refreshing data" : "Refresh data"}
          data-testid={testId}
        >
          <RefreshCw className={`h-4 w-4 sm:mr-1 ${isRefreshing ? "animate-spin" : ""}`} />
          <span className="hidden sm:inline">{isRefreshing ? "Refreshing…" : "Refresh"}</span>
        </Button>
      </div>
      {children}
    </div>
  );
}

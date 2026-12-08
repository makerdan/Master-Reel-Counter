import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PullToRefreshProps {
  children: React.ReactNode;
  onRefresh: () => Promise<void>;
  disabled?: boolean;
  testId?: string;
}

const PULL_START_THRESHOLD = 10;
const REFRESH_DISTANCE = 72;
const MAX_PULL_DISTANCE = 120;

const IGNORED_TARGET_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  "a",
  "[contenteditable='true']",
  "[role='button']",
  "[role='tab']",
  "[role='slider']",
  "[data-pull-to-refresh-ignore]",
].join(", ");

const OPEN_OVERLAY_SELECTOR = [
  "[role='dialog']",
  "[role='alertdialog']",
  "[aria-modal='true']",
  "[data-radix-menu-content][data-state='open']",
  "[data-radix-select-content][data-state='open']",
  "[data-radix-popover-content][data-state='open']",
].join(", ");

function isStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  try {
    return window.matchMedia?.("(display-mode: standalone)").matches === true;
  } catch {
    return false;
  }
}

function isIgnoredTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(IGNORED_TARGET_SELECTOR));
}

function hasOpenOverlay(): boolean {
  if (typeof document === "undefined") return false;
  const overlays = document.querySelectorAll(OPEN_OVERLAY_SELECTOR);
  for (const el of overlays) {
    if (el.getAttribute("data-state") === "closed") continue;
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.getAttribute("data-testid") === "dialog-help-onboarding") continue;
    if (el instanceof HTMLElement) {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
    }
    return true;
  }
  return false;
}

function getWindowScrollTop(): number {
  if (typeof window === "undefined") return 0;
  return Math.max(
    window.scrollY || 0,
    document.documentElement?.scrollTop || 0,
    document.body?.scrollTop || 0,
  );
}

function isAtTop(target: EventTarget | null, area: HTMLElement): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== area) {
    const { overflowY } = window.getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      if (node.scrollTop > 0) return false;
    }
    node = node.parentElement;
  }
  return getWindowScrollTop() <= 0;
}

function findTouchById(touches: TouchList, identifier: number): Touch | null {
  for (let i = 0; i < touches.length; i++) {
    if (touches[i].identifier === identifier) return touches[i];
  }
  return touches[0] ?? null;
}

export function PullToRefresh({
  children,
  onRefresh,
  disabled = false,
  testId = "button-refresh-data",
}: PullToRefreshProps) {
  const areaRef = useRef<HTMLDivElement>(null);
  const touchRef = useRef<{
    identifier: number;
    startX: number;
    startY: number;
    eligible: boolean;
    vertical: boolean;
  } | null>(null);
  const busyRef = useRef(false);
  const disabledRef = useRef(disabled);
  const refreshRef = useRef(onRefresh);
  const [isStandalone, setIsStandalone] = useState(isStandaloneDisplayMode);
  const isStandaloneRef = useRef(isStandalone);
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [hasError, setHasError] = useState(false);

  disabledRef.current = disabled;
  refreshRef.current = onRefresh;
  isStandaloneRef.current = isStandalone;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(display-mode: standalone)");
    const update = () => setIsStandalone(isStandaloneDisplayMode());
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (disabled) {
      touchRef.current = null;
      setPullDistance(0);
    }
  }, [disabled]);

  const refresh = async () => {
    if (busyRef.current || disabledRef.current) return;
    busyRef.current = true;
    setPullDistance(0);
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

    const resetPull = () => {
      touchRef.current = null;
      setPullDistance(0);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        resetPull();
        return;
      }
      const touch = event.touches[0];
      if (
        !touch ||
        disabledRef.current ||
        busyRef.current ||
        hasOpenOverlay() ||
        isIgnoredTarget(event.target)
      ) {
        resetPull();
        return;
      }
      touchRef.current = {
        identifier: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        eligible: isAtTop(event.target, area),
        vertical: false,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        resetPull();
        return;
      }
      const start = touchRef.current;
      if (!start || !start.eligible) return;
      if (disabledRef.current || busyRef.current || hasOpenOverlay() || getWindowScrollTop() > 0) {
        resetPull();
        return;
      }
      const touch = findTouchById(event.touches, start.identifier);
      if (!touch) {
        resetPull();
        return;
      }

      const dx = touch.clientX - start.startX;
      const dy = touch.clientY - start.startY;
      if (Math.abs(dx) > Math.abs(dy) * 0.8) {
        resetPull();
        return;
      }
      if (dy <= 0) {
        if (start.vertical) setPullDistance(0);
        return;
      }
      if (dy < PULL_START_THRESHOLD) return;

      start.vertical = true;
      setPullDistance(Math.min(MAX_PULL_DISTANCE, dy));
      if ((isStandaloneRef.current || dy >= REFRESH_DISTANCE) && event.cancelable) {
        event.preventDefault();
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const start = touchRef.current;
      if (event.touches.length > 0) {
        resetPull();
        return;
      }
      const touch = start ? findTouchById(event.changedTouches, start.identifier) : null;
      resetPull();
      if (
        !start ||
        !touch ||
        !start.eligible ||
        !start.vertical ||
        disabledRef.current ||
        busyRef.current ||
        hasOpenOverlay() ||
        getWindowScrollTop() > 0
      ) {
        return;
      }
      const dx = touch.clientX - start.startX;
      const dy = touch.clientY - start.startY;
      if (dy >= REFRESH_DISTANCE && dy > Math.abs(dx) * 1.2) void refresh();
    };

    const onTouchCancel = () => { resetPull(); };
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

  const showPullIndicator = pullDistance >= PULL_START_THRESHOLD && !isRefreshing;
  const readyToRelease = pullDistance >= REFRESH_DISTANCE;
  const pullProgress = Math.min(1, pullDistance / REFRESH_DISTANCE);

  return (
    <div
      ref={areaRef}
      data-testid="pull-to-refresh-area"
      data-standalone={isStandalone ? "true" : "false"}
    >
      {showPullIndicator && (
        <div
          className="flex items-center justify-center gap-2 overflow-hidden text-xs font-medium text-muted-foreground transition-[height,opacity] duration-75"
          style={{
            height: `${Math.max(28, Math.min(52, Math.round(pullDistance * 0.55)))}px`,
            opacity: Math.max(0.35, pullProgress),
          }}
          data-testid="pull-to-refresh-indicator"
          data-pull-state={readyToRelease ? "ready" : "pulling"}
          aria-live="polite"
        >
          <RefreshCw
            className={`h-4 w-4 transition-transform duration-100 ${readyToRelease ? "text-primary" : ""}`}
            style={{ transform: `rotate(${Math.round(pullProgress * 180)}deg)` }}
          />
          <span>{readyToRelease ? "Release to refresh" : "Pull to refresh"}</span>
        </div>
      )}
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

import type { Server } from "node:http";

type CleanupTimer = ReturnType<typeof setInterval>;

type CleanupTimerScheduler = Pick<
  typeof globalThis,
  "setInterval" | "clearInterval" | "setTimeout" | "clearTimeout"
>;

type RouteCleanupTimerOptions = {
  runPdfCleanup: () => void;
  runTrashCleanup: () => void;
  pdfIntervalMs: number;
  trashIntervalMs: number;
  initialTrashDelayMs: number;
  timers?: CleanupTimerScheduler;
};

export function registerRouteCleanupTimers(
  httpServer: Pick<Server, "once">,
  {
    runPdfCleanup,
    runTrashCleanup,
    pdfIntervalMs,
    trashIntervalMs,
    initialTrashDelayMs,
    timers = globalThis,
  }: RouteCleanupTimerOptions,
): () => void {
  const pdfCleanupTimer = timers.setInterval(runPdfCleanup, pdfIntervalMs);
  const trashCleanupTimer = timers.setInterval(runTrashCleanup, trashIntervalMs);
  const initialTrashCleanupTimer = timers.setTimeout(runTrashCleanup, initialTrashDelayMs);

  pdfCleanupTimer.unref?.();
  trashCleanupTimer.unref?.();
  initialTrashCleanupTimer.unref?.();

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    timers.clearInterval(pdfCleanupTimer as CleanupTimer);
    timers.clearInterval(trashCleanupTimer as CleanupTimer);
    timers.clearTimeout(initialTrashCleanupTimer);
  };

  httpServer.once("close", dispose);
  return dispose;
}

import { useCallback, useEffect, useRef } from "react";

export type PdfExportAttempt = {
  started?: boolean;
  controller: AbortController;
  jobs: Map<string, number>;
};

// Start requests are deliberately allowed to settle so their IDs can be
// cancelled even when the user closes the dialog before the response arrives.
export function usePdfExportLifecycle(identity: string | undefined, scope?: string) {
  const current = useRef<PdfExportAttempt | null>(null);
  const cancelJob = useCallback((sessionId: number, jobId: string) => {
    void fetch(`/api/sessions/${sessionId}/export/pdf/${encodeURIComponent(jobId)}`, {
      method: "DELETE", credentials: "include", keepalive: true,
    }).catch(() => {});
  }, []);
  const cancel = useCallback(() => {
    const attempt = current.current;
    current.current = null;
    if (!attempt) return;
    attempt.controller.abort();
    for (const [jobId, sessionId] of attempt.jobs) cancelJob(sessionId, jobId);
    attempt.jobs.clear();
  }, [cancelJob]);
  const begin = () => {
    cancel();
    return current.current = { controller: new AbortController(), jobs: new Map() };
  };
  const isCurrent = (attempt: PdfExportAttempt | null): attempt is PdfExportAttempt =>
    !!attempt && current.current === attempt && !attempt.controller.signal.aborted;
  const track = (attempt: PdfExportAttempt, sessionId: number, jobId: string) => {
    if (!isCurrent(attempt)) {
      cancelJob(sessionId, jobId);
      return false;
    }
    attempt.jobs.set(jobId, sessionId);
    return true;
  };
  useEffect(() => {
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, [identity, scope, cancel]);
  const handoff = (attempt: PdfExportAttempt, jobId: string) => {
    if (isCurrent(attempt)) attempt.jobs.delete(jobId);
  };
  return { current, begin, cancel, isCurrent, track, handoff };
}

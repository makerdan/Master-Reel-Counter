import { useEffect, useRef, useState } from "react";
import { PDF_EXPORT_QUALITY_KEY } from "@/lib/storageKeys";
import { useToast } from "@/hooks/use-toast";
import { getPdfExportFailure } from "@shared/pdf-export-errors";
import { buildExportFilename } from "@/pages/session/utils";
import type { SessionWithStats } from "../types";
import { createDashboardExportRetryAction } from "../components/DashboardExportRetryAction";
import { useAuth } from "@/hooks/use-auth";
import { usePdfExportLifecycle, type PdfExportAttempt } from "@/hooks/use-pdf-export-lifecycle";
import { getPdfDownloadGrant, startNativePdfDownload, type PdfDownloadReady } from "@/lib/pdf-native-download";

type ExportSettings = {
  companyName?: string | null;
  exportFooterText?: string | null;
};

type PdfProgress = { done: number; total: number };
type PdfExportLayout = "standard" | "exploded";
type PdfPollFailure = { kind: "failed"; code: unknown; photoId?: unknown };
type PdfPollResult = PdfDownloadReady | null | "job_missing" | PdfPollFailure;

export function useDashboardExports(userSettings?: ExportSettings) {
  const { toast } = useToast();
  const { identityId } = useAuth();
  const pdfLifecycle = usePdfExportLifecycle(identityId);
  const [pdfQualityOpen, setPdfQualityOpen] = useState(false);
  const [pdfQualityChoice, setPdfQualityChoice] = useState<"full" | "standard">(
    () => (localStorage.getItem(PDF_EXPORT_QUALITY_KEY) as "full" | "standard") ?? "full",
  );
  const [pdfDialogWaiting, setPdfDialogWaiting] = useState(false);
  const [pdfProgress, setPdfProgress] = useState<PdfProgress | null>(null);
  const [exportSessionTarget, setExportSessionTarget] = useState<SessionWithStats | null>(null);
  const [pdfExportLayout, setPdfExportLayout] = useState<PdfExportLayout>("standard");
  const fullJobRef = useRef<string | null>(null);
  const stdJobRef = useRef<string | null>(null);
  const pdfPollAbortRef = useRef<AbortController | null>(null);
  const pdfStartErrorsRef = useRef<Partial<Record<"full" | "standard", unknown>>>({});
  const pdfStartEpochRef = useRef(0);

  const abortPdfFetches = () => {
    pdfLifecycle.cancel();
    pdfStartEpochRef.current++;
    pdfStartErrorsRef.current = {};
    fullJobRef.current = null;
    stdJobRef.current = null;
    pdfPollAbortRef.current?.abort();
    pdfPollAbortRef.current = null;
    setPdfProgress(null);
    setPdfDialogWaiting(false);
  };

  useEffect(() => {
    setPdfQualityOpen(false);
    setExportSessionTarget(null);
    return () => { abortPdfFetches(); };
  }, [identityId]);

  const handleExportExcel = async (session: SessionWithStats) => {
    toast({ title: "Exporting Excel…", description: session.name });
    try {
      const params = new URLSearchParams();
      if (userSettings?.companyName) params.set("companyName", userSettings.companyName);
      const url = `/api/sessions/${session.id}/export/excel?${params}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = buildExportFilename(session, "xlsx");
      a.click();
      URL.revokeObjectURL(blobUrl);
      toast({ title: "Excel export complete" });
    } catch {
      toast({ title: "Failed to export Excel", variant: "destructive" });
    }
  };

  const buildPdfStartUrl = (session: SessionWithStats, quality: "full" | "standard", layout: PdfExportLayout) => {
    const sessionId = session.id;
    const params = new URLSearchParams();
    params.set("filename", buildExportFilename(session, "pdf").replace(/\.pdf$/, `${layout === "exploded" ? " (Exploded)" : ""}${quality === "standard" ? " (Standard Quality)" : ""}.pdf`));
    if (userSettings?.companyName) params.set("companyName", userSettings.companyName);
    if (userSettings?.exportFooterText) params.set("footerText", userSettings.exportFooterText);
    params.set("quality", quality);
    const path = layout === "exploded" ? "pdf/exploded/start" : "pdf/start";
    return `/api/sessions/${sessionId}/export/${path}?${params}`;
  };

  const triggerPdfGeneration = (sessionId: number, quality: "full" | "standard", jobId: string, layout: PdfExportLayout, signal: AbortSignal) => {
    const params = new URLSearchParams();
    if (userSettings?.companyName) params.set("companyName", userSettings.companyName);
    if (userSettings?.exportFooterText) params.set("footerText", userSettings.exportFooterText);
    params.set("quality", quality);
    params.set("jobId", jobId);
    const path = layout === "exploded" ? "pdf/exploded" : "pdf";
    return fetch(`/api/sessions/${sessionId}/export/${path}?${params}`, { credentials: "include", signal }).catch(() => null);
  };

  const pollPdfJob = async (
    sessionId: number,
    jobId: string,
    signal: AbortSignal,
    onProgress: (progress: PdfProgress) => void,
  ): Promise<PdfPollResult> => {
    while (!signal.aborted) {
      await new Promise<void>((resolve) => setTimeout(resolve, 800));
      if (signal.aborted) return null;
      try {
        const res = await fetch(`/api/sessions/${sessionId}/export/pdf/progress/${jobId}`, {
          credentials: "include", signal,
        });
        if (res.status === 404) return "job_missing";
        if (!res.ok) return null;
        const progress = await res.json();
        if (signal.aborted) return null;
        if (progress.failure) return {
          kind: "failed",
          code: progress.failure.code,
          photoId: progress.failure.photoId,
        };
        if (progress.total > 0) onProgress({ done: progress.done, total: progress.total });
        if (progress.complete) {
          return getPdfDownloadGrant(sessionId, jobId, signal);
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const startPdfJob = (session: SessionWithStats, quality: "full" | "standard", layout: PdfExportLayout, attempt: PdfExportAttempt) => {
    const sessionId = session.id;
    const epoch = pdfStartEpochRef.current;
    return fetch(buildPdfStartUrl(session, quality, layout), { method: "POST", credentials: "include" })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (epoch !== pdfStartEpochRef.current) return res.ok ? data : null;
        if (!res.ok) {
          pdfStartErrorsRef.current[quality] = getPdfExportFailure(data?.failure?.code).code;
          return null;
        }
        return data;
      })
      .then(async (data) => {
        if (!data?.jobId) return;
        const jobId = data.jobId;
        if (!pdfLifecycle.track(attempt, sessionId, jobId)) return;
        if (epoch === pdfStartEpochRef.current) {
          if (quality === "full") fullJobRef.current = jobId;
          else stdJobRef.current = jobId;
        }
        const triggered = await triggerPdfGeneration(sessionId, quality, jobId, layout, attempt.controller.signal);
        return triggered?.ok ? jobId as string : null;
      })
      .catch(() => null);
  };

  const handleExportPdf = (session: SessionWithStats) => {
    setExportSessionTarget(session);
    setPdfExportLayout("standard");
    abortPdfFetches();
    setPdfQualityOpen(true);
    pdfLifecycle.begin();
  };

  const handleExportExplodedPdf = (session: SessionWithStats) => {
    setExportSessionTarget(session);
    setPdfExportLayout("exploded");
    abortPdfFetches();
    setPdfQualityOpen(true);
    pdfLifecycle.begin();
  };

  const confirmPdfQualityExport = async () => {
    if (!exportSessionTarget) return;
    const attempt = pdfLifecycle.current.current;
    if (!pdfLifecycle.isCurrent(attempt)) return;
    const layout = pdfExportLayout;
    const session = exportSessionTarget;
    localStorage.setItem(PDF_EXPORT_QUALITY_KEY, pdfQualityChoice);
    if (attempt.started) return;
    attempt.started = true;
    setPdfDialogWaiting(true);
    const startedJobId = await startPdfJob(session, pdfQualityChoice, layout, attempt);
    if (!pdfLifecycle.isCurrent(attempt)) return;
    if (!startedJobId) {
      const code = pdfStartErrorsRef.current[pdfQualityChoice];
      abortPdfFetches();
      setPdfQualityOpen(false);
      toast({ title: "PDF Export Failed", description: getPdfExportFailure(code).message, variant: "destructive",
        action: createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)) });
      return;
    }
    const jobId = pdfQualityChoice === "full" ? fullJobRef.current : stdJobRef.current;
    if (!jobId) {
      setPdfDialogWaiting(true);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (!pdfLifecycle.isCurrent(attempt)) return;
      const retryJobId = pdfQualityChoice === "full" ? fullJobRef.current : stdJobRef.current;
      if (!retryJobId) {
        setPdfDialogWaiting(false);
        setPdfQualityOpen(false);
        toast({
          title: "PDF Export Failed",
          description: getPdfExportFailure(pdfStartErrorsRef.current[pdfQualityChoice]).message,
          variant: "destructive",
          action: createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)),
        });
        return;
      }
    }
    const finalJobId = pdfQualityChoice === "full" ? fullJobRef.current : stdJobRef.current;
    if (!finalJobId) return;
    setPdfDialogWaiting(true);
    setPdfProgress(null);
    const controller = attempt.controller;
    pdfPollAbortRef.current = controller;
    const blob = await pollPdfJob(session.id, finalJobId, controller.signal, setPdfProgress);
    if (!pdfLifecycle.isCurrent(attempt)) return;
    setPdfDialogWaiting(false);
    setPdfQualityOpen(false);
    setExportSessionTarget(null);
    if (blob && blob !== "job_missing" && blob.kind === "ready") pdfLifecycle.handoff(attempt, finalJobId);
    abortPdfFetches();
    if (blob === "job_missing") {
      toast({
        title: "PDF Export Interrupted",
        description: "PDF generation was interrupted — the server may have restarted. Please try again.",
        variant: "destructive",
        action: session
          ? createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session))
          : undefined,
      });
      return;
    }
    if (blob && blob.kind === "failed") {
      toast({
        title: "PDF Export Failed",
        description: getPdfExportFailure(blob.code, blob.photoId).message,
        variant: "destructive",
        action: session ? createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)) : undefined,
      });
      return;
    }
    if (!blob) {
      toast({
        title: "PDF Export Failed",
        description: getPdfExportFailure(undefined).message,
        variant: "destructive",
        action: session ? createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)) : undefined,
      });
      return;
    }
    const baseName = buildExportFilename(session, "pdf").replace(
      /\.pdf$/,
      layout === "exploded" ? " (Exploded).pdf" : ".pdf",
    );
    const filename = pdfQualityChoice === "standard"
      ? baseName.replace(/\.pdf$/, " (Standard Quality).pdf")
      : baseName;
    startNativePdfDownload(blob.url, filename);
    toast({ title: "PDF download started" });
  };

  const cancelPdfQualityDialog = () => {
    abortPdfFetches();
    setPdfQualityOpen(false);
    setExportSessionTarget(null);
  };

  return {
    pdfQualityOpen, setPdfQualityOpen,
    pdfQualityChoice, setPdfQualityChoice,
    pdfDialogWaiting, pdfProgress,
    handleExportExcel, handleExportPdf, handleExportExplodedPdf,
    pdfExportLayout,
    confirmPdfQualityExport, cancelPdfQualityDialog,
  };
}

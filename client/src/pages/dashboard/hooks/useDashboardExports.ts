import { useEffect, useRef, useState } from "react";
import { PDF_EXPORT_QUALITY_KEY } from "@/lib/storageKeys";
import { useToast } from "@/hooks/use-toast";
import { getPdfExportFailure } from "@shared/pdf-export-errors";
import { buildExportFilename } from "@/pages/session/utils";
import type { SessionWithStats } from "../types";
import { createDashboardExportRetryAction } from "../components/DashboardExportRetryAction";

type ExportSettings = {
  companyName?: string | null;
  exportFooterText?: string | null;
};

type PdfProgress = { done: number; total: number };
type PdfExportLayout = "standard" | "exploded";
type PdfPollFailure = { kind: "failed"; code: unknown; photoId?: unknown };
type PdfPollResult = Blob | null | "job_missing" | PdfPollFailure;

export function useDashboardExports(userSettings?: ExportSettings) {
  const { toast } = useToast();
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

  const abortPdfFetches = () => {
    fullJobRef.current = null;
    stdJobRef.current = null;
    pdfPollAbortRef.current?.abort();
    pdfPollAbortRef.current = null;
    setPdfProgress(null);
  };

  useEffect(() => {
    return () => { abortPdfFetches(); };
  }, []);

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

  const buildPdfStartUrl = (sessionId: number, quality: "full" | "standard", layout: PdfExportLayout) => {
    const params = new URLSearchParams();
    if (userSettings?.companyName) params.set("companyName", userSettings.companyName);
    if (userSettings?.exportFooterText) params.set("footerText", userSettings.exportFooterText);
    params.set("quality", quality);
    const path = layout === "exploded" ? "pdf/exploded/start" : "pdf/start";
    return `/api/sessions/${sessionId}/export/${path}?${params}`;
  };

  const triggerPdfGeneration = (sessionId: number, quality: "full" | "standard", jobId: string, layout: PdfExportLayout) => {
    const params = new URLSearchParams();
    if (userSettings?.companyName) params.set("companyName", userSettings.companyName);
    if (userSettings?.exportFooterText) params.set("footerText", userSettings.exportFooterText);
    params.set("quality", quality);
    params.set("jobId", jobId);
    const path = layout === "exploded" ? "pdf/exploded" : "pdf";
    fetch(`/api/sessions/${sessionId}/export/${path}?${params}`, { credentials: "include" }).catch(() => null);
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
        if (progress.failure) return {
          kind: "failed",
          code: progress.failure.code,
          photoId: progress.failure.photoId,
        };
        if (progress.total > 0) onProgress({ done: progress.done, total: progress.total });
        if (progress.complete) {
          const download = await fetch(`/api/sessions/${sessionId}/export/pdf/download/${jobId}`, {
            credentials: "include", signal,
          });
          if (!download.ok) {
            const payload = await download.json().catch(() => null);
            return {
              kind: "failed",
              code: payload?.failure?.code,
              photoId: payload?.failure?.photoId,
            };
          }
          return await download.blob();
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const startPdfJob = (sessionId: number, quality: "full" | "standard", layout: PdfExportLayout) => {
    fetch(buildPdfStartUrl(sessionId, quality, layout), { method: "POST", credentials: "include" })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!data?.jobId) return;
        const jobId = data.jobId;
        if (quality === "full") fullJobRef.current = jobId;
        else stdJobRef.current = jobId;
        triggerPdfGeneration(sessionId, quality, jobId, layout);
      })
      .catch(() => null);
  };

  const handleExportPdf = (session: SessionWithStats) => {
    setExportSessionTarget(session);
    setPdfExportLayout("standard");
    abortPdfFetches();
    setPdfQualityOpen(true);
    startPdfJob(session.id, "full", "standard");
    startPdfJob(session.id, "standard", "standard");
  };

  const handleExportExplodedPdf = (session: SessionWithStats) => {
    setExportSessionTarget(session);
    setPdfExportLayout("exploded");
    abortPdfFetches();
    setPdfQualityOpen(true);
    startPdfJob(session.id, "full", "exploded");
    startPdfJob(session.id, "standard", "exploded");
  };

  const confirmPdfQualityExport = async () => {
    if (!exportSessionTarget) return;
    const layout = pdfExportLayout;
    const session = exportSessionTarget;
    localStorage.setItem(PDF_EXPORT_QUALITY_KEY, pdfQualityChoice);
    const jobId = pdfQualityChoice === "full" ? fullJobRef.current : stdJobRef.current;
    if (!jobId) {
      setPdfDialogWaiting(true);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const retryJobId = pdfQualityChoice === "full" ? fullJobRef.current : stdJobRef.current;
      if (!retryJobId) {
        setPdfDialogWaiting(false);
        toast({
          title: "PDF Export Failed",
          description: getPdfExportFailure(undefined).message,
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
    const controller = new AbortController();
    pdfPollAbortRef.current = controller;
    const blob = await pollPdfJob(session.id, finalJobId, controller.signal, setPdfProgress);
    setPdfDialogWaiting(false);
    setPdfQualityOpen(false);
    setExportSessionTarget(null);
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
    if (blob && !(blob instanceof Blob)) {
      toast({
        title: "PDF Export Failed",
        description: getPdfExportFailure(blob.code, blob.photoId).message,
        variant: "destructive",
        action: session ? createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)) : undefined,
      });
      return;
    }
    if (!blob || blob.size < 500) {
      toast({
        title: "PDF Export Failed",
        description: getPdfExportFailure(undefined).message,
        variant: "destructive",
        action: session ? createDashboardExportRetryAction(() => layout === "exploded" ? handleExportExplodedPdf(session) : handleExportPdf(session)) : undefined,
      });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const baseName = buildExportFilename(session, "pdf").replace(
      /\.pdf$/,
      layout === "exploded" ? " (Exploded).pdf" : ".pdf",
    );
    a.download = pdfQualityChoice === "standard"
      ? baseName.replace(/\.pdf$/, " (Standard Quality).pdf")
      : baseName;
    a.click();
    URL.revokeObjectURL(url);
    toast({ title: "PDF export complete" });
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

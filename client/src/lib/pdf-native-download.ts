export type PdfDownloadReady = { kind: "ready"; url: string };

/** Fetch only a tiny authorized grant, never the PDF response body. */
export async function getPdfDownloadGrant(sessionId: number | string, jobId: string, signal: AbortSignal) {
  const response = await fetch(`/api/sessions/${sessionId}/export/pdf/download/${encodeURIComponent(jobId)}?access=1`, {
    credentials: "include", signal, cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) return { kind: "failed" as const, code: data?.failure?.code, photoId: data?.failure?.photoId };
  if (typeof data?.url !== "string") return { kind: "failed" as const, code: undefined };
  const target = new URL(data.url, window.location.origin);
  if (target.protocol !== "https:" && !(target.protocol === "http:" && target.origin === window.location.origin)) {
    return { kind: "failed" as const, code: undefined };
  }
  return { kind: "ready" as const, url: data.url };
}

export function startNativePdfDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener noreferrer";
  anchor.referrerPolicy = "no-referrer";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

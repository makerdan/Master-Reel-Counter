import { readFileSync, readlinkSync } from "node:fs";

function startTicks(pid: number): string {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
}

export type PdfWorkerIdentity = { boot: string; namespace: string; pid: number; start: string };

export function currentPdfWorker(): PdfWorkerIdentity | undefined {
  try {
    return { boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
      namespace: readlinkSync("/proc/self/ns/pid"), pid: process.pid, start: startTicks(process.pid) };
  } catch { return undefined; }
}

/** Only prove death in the SAME kernel and PID namespace. Remote is unknown. */
export function pdfWorkerProvenGone(worker: PdfWorkerIdentity | undefined): boolean {
  const current = currentPdfWorker();
  if (!worker || !current || worker.boot !== current.boot || worker.namespace !== current.namespace ||
    !Number.isSafeInteger(worker.pid) || worker.pid < 1) return false;
  try { return startTicks(worker.pid) !== worker.start; }
  catch (error: any) { return error.code === "ENOENT"; }
}

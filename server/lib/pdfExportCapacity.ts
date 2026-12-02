import { getPdfExportFailure, PDF_EXPORT_FAILURE_CODES } from "../../shared/pdf-export-errors";

// Process-local budgets shared by every PDF entry point. Two slots per account
// preserve the chooser's speculative Full + Standard pair.
export const PDF_EXPORT_LIMITS = Object.freeze({
  active: 4,
  accountActive: 2,
  jobs: 64,
  accountJobs: 16,
  outputBytes: 64 * 1024 * 1024,
  retainedBytes: 256 * 1024 * 1024,
  accountRetainedBytes: 128 * 1024 * 1024,
  pendingTtlMs: 15 * 60 * 1000,
  completedTtlMs: 2 * 60 * 1000,
});

export class PdfExportBusyError extends Error {
  constructor() {
    super(getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_BUSY).message);
  }
}

type CapacityJob = {
  userId: string;
  createdAt: number;
  completedAt?: number;
  buffer?: Buffer;
};
type Lease = { owner: string; running: boolean; active: boolean; bytes: number; detached: boolean };
type PdfExportLimits = { [K in keyof typeof PDF_EXPORT_LIMITS]: number };

/**
 * Admission reserves the maximum output before work starts. Detaching a running
 * job never frees its reservation early: only the generator's finally can do so.
 * Counts include detached generators, but no account history is retained.
 */
export class PdfExportJobStore<T extends CapacityJob> extends Map<string, T> {
  private leases = new Map<T, Lease>();

  constructor(private readonly limits: PdfExportLimits = PDF_EXPORT_LIMITS, private readonly now = Date.now) {
    super();
  }

  admit(id: string, job: T): boolean {
    this.expire();
    let active = 0, ownActive = 0, bytes = 0, ownBytes = 0, ownJobs = 0;
    for (const lease of this.leases.values()) {
      if (lease.active) active++;
      bytes += lease.bytes;
      if (lease.owner === job.userId) {
        ownJobs++;
        if (lease.active) ownActive++;
        ownBytes += lease.bytes;
      }
    }
    if (this.has(id) || this.leases.size >= this.limits.jobs || ownJobs >= this.limits.accountJobs ||
      active >= this.limits.active || ownActive >= this.limits.accountActive ||
      bytes + this.limits.outputBytes > this.limits.retainedBytes ||
      ownBytes + this.limits.outputBytes > this.limits.accountRetainedBytes) return false;
    this.leases.set(job, { owner: job.userId, active: true, running: false, bytes: this.limits.outputBytes, detached: false });
    super.set(id, job);
    return true;
  }

  override set(id: string, job: T): this {
    if (!this.admit(id, job)) throw new PdfExportBusyError();
    return this;
  }

  begin(job: T): boolean {
    const lease = this.leases.get(job);
    if (!lease || lease.detached || !lease.active || lease.running) return false;
    lease.running = true;
    return true;
  }

  assertOutput(job: T, totalBytes: number): void {
    const lease = this.leases.get(job);
    if (!lease || lease.detached || totalBytes > this.limits.outputBytes) throw new PdfExportBusyError();
  }

  retain(job: T, buffer: Buffer): void {
    this.assertOutput(job, buffer.length);
    job.buffer = buffer;
  }

  settle(job: T): void {
    const lease = this.leases.get(job);
    if (!lease) return;
    lease.running = false;
    lease.active = false;
    lease.bytes = job.buffer?.length ?? 0;
    if (lease.detached) {
      delete job.buffer;
      this.leases.delete(job);
    }
  }

  holdDownload(job: T): boolean {
    const lease = this.leases.get(job);
    if (!lease || lease.detached || lease.running || lease.active) return false;
    lease.running = true;
    return true;
  }

  override delete(id: string): boolean {
    const job = this.get(id);
    if (!job) return false;
    super.delete(id);
    const lease = this.leases.get(job);
    if (lease) {
      lease.detached = true;
      if (!lease.running) this.leases.delete(job);
    }
    delete job.buffer;
    return true;
  }

  override clear(): void {
    for (const id of this.keys()) this.delete(id);
  }

  expire(): void {
    const now = this.now();
    for (const [id, job] of this) {
      if (job.completedAt !== undefined
        ? now - job.completedAt >= this.limits.completedTtlMs
        : now - job.createdAt >= this.limits.pendingTtlMs) this.delete(id);
    }
  }
}

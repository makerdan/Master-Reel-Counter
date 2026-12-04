import { getPdfExportFailure, PDF_EXPORT_FAILURE_CODES } from "../../shared/pdf-export-errors";
import { checkPdfOutputBytes, PDF_MAX_OUTPUT_BYTES } from "./pdfOutput";

// Process-local budgets shared by every PDF entry point. Two slots per account
// bound working output buffers independently of the on-disk output ceiling.
export const PDF_EXPORT_LIMITS = Object.freeze({
  active: 4,
  accountActive: 2,
  jobs: 64,
  accountJobs: 16,
  outputBytes: PDF_MAX_OUTPUT_BYTES,
  bufferBytes: 64 * 1024 * 1024,
  retainedBytes: 256 * 1024 * 1024,
  accountRetainedBytes: 128 * 1024 * 1024,
  pendingTtlMs: 6 * 60 * 60 * 1000,
  queuedTtlMs: 15 * 60 * 1000,
  // Local metadata cache only. Durable ready files retain their separate 24h TTL.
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
type Lease = { owner: string; running: boolean; active: boolean; bytes: number; detached: boolean; startedAt?: number };
type PdfExportLimits = { [K in keyof typeof PDF_EXPORT_LIMITS]: number };

/**
 * Admission reserves a bounded output buffer, not the maximum file size. Detaching a running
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
      bytes + this.limits.bufferBytes > this.limits.retainedBytes ||
      ownBytes + this.limits.bufferBytes > this.limits.accountRetainedBytes) return false;
    this.leases.set(job, { owner: job.userId, active: true, running: false, bytes: this.limits.bufferBytes, detached: false });
    super.set(id, job);
    return true;
  }

  override set(id: string, job: T): this {
    if (!this.admit(id, job)) throw new PdfExportBusyError();
    return this;
  }

  begin(job: T): boolean {
    const lease = this.leases.get(job);
    if (!lease || lease.detached || lease.running || job.completedAt !== undefined ||
      (!lease.active && lease.startedAt !== undefined)) return false;
    // Hydration only caches durable metadata. Acquire a local buffer only after
    // the database has awarded this instance the generation claim.
    if (!lease.active) {
      let active = 0, ownActive = 0, bytes = 0, ownBytes = 0;
      for (const current of this.leases.values()) {
        if (current.active) active++;
        bytes += current.bytes;
        if (current.owner === lease.owner) {
          if (current.active) ownActive++;
          ownBytes += current.bytes;
        }
      }
      if (active >= this.limits.active || ownActive >= this.limits.accountActive ||
        bytes + this.limits.bufferBytes > this.limits.retainedBytes ||
        ownBytes + this.limits.bufferBytes > this.limits.accountRetainedBytes) return false;
      lease.active = true;
      lease.bytes = this.limits.bufferBytes;
    }
    lease.running = true;
    lease.startedAt = this.now();
    return true;
  }

  assertOutput(job: T, totalBytes: number): void {
    const lease = this.leases.get(job);
    if (!lease || lease.detached) throw new PdfExportBusyError();
    checkPdfOutputBytes(totalBytes);
    if (totalBytes > this.limits.outputBytes) throw new PdfExportBusyError();
  }

  /** Durable metadata hydration does not reserve a second generator slot. */
  restore(id: string, job: T): boolean {
    this.expire();
    if (this.has(id)) return this.get(id) === job;
    let ownJobs = [...this.leases.values()].filter(lease => lease.owner === job.userId).length;
    // Cached remote/queued metadata is replaceable: its authoritative copy is
    // durable. Never evict a local reservation or a running/detached generator.
    for (const [cachedId, cached] of this) {
      if (this.leases.size < this.limits.jobs && ownJobs < this.limits.accountJobs) break;
      const lease = this.leases.get(cached);
      if (!lease || lease.active || lease.running ||
        (ownJobs >= this.limits.accountJobs && lease.owner !== job.userId)) continue;
      if (lease.owner === job.userId) ownJobs--;
      this.delete(cachedId);
    }
    if (this.leases.size >= this.limits.jobs || ownJobs >= this.limits.accountJobs) return false;
    super.set(id, job);
    this.leases.set(job, { owner: job.userId, active: false, running: false,
      bytes: 0, detached: false });
    return true;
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
      const lease = this.leases.get(job);
      const age = now - (lease?.running ? lease.startedAt ?? job.createdAt : job.createdAt);
      if (job.completedAt !== undefined
        ? now - job.completedAt >= this.limits.completedTtlMs
        : age >= (lease?.running ? this.limits.pendingTtlMs : Math.min(this.limits.pendingTtlMs, this.limits.queuedTtlMs))) this.delete(id);
    }
  }
}

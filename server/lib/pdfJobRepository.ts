import { randomUUID } from "node:crypto";
import { pool } from "../db";
import type { Pool, PoolClient } from "pg";
import { checkPdfOutputBytes, PDF_MAX_OUTPUT_BYTES, PDF_WRITE_WINDOW_BYTES, PdfOutputError, pdfOutputStorage } from "./pdfOutput";
import { currentPdfWorker, pdfWorkerProvenGone } from "./pdfWorkerIdentity";

export const PDF_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
export const PDF_GENERATION_MS = 6 * 60 * 60 * 1000;
const PDF_QUEUE_MS = 15 * 60 * 1000;
const GLOBAL_STORAGE = 80_000_000_000;
const ACCOUNT_STORAGE = 40_000_000_000;
const LOCK = 1681741017;
export const pdfRunnerId = randomUUID();
const activeAttempts = new Set<string>();

export type PersistedPdfJob = {
  id: string; user_id: string; session_id: number; state: string;
  runner: string | null; object_path: string | null;
  stored_bytes: string; reserved_bytes: string; payload: Record<string, any>;
  created_at: Date; expires_at: Date; completed_at: Date | null;
  cleanup_pending: boolean;
};

/**
 * Database is authoritative across instances. Local maps only hold controllers
 * for this process. Never recover a running slot merely from a stale heartbeat.
 */
export class PdfJobRepository {
  constructor(private readonly database: Pool = pool) {}

  private async transaction<T>(action: (client: PoolClient) => Promise<T>): Promise<T> {
    let timedOut = false;
    const acquiring = this.database.connect();
    let timeout: NodeJS.Timeout | undefined;
    const client = await Promise.race([
      acquiring.then(client => { if (timedOut) { client.release(); throw new Error("PDF database unavailable"); } return client; }),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => { timedOut = true; reject(new Error("PDF database timeout")); }, 10_000); }),
    ]).finally(() => clearTimeout(timeout));
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK]);
      const result = await action(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async create(id: string, userId: string, sessionId: number, payload: Record<string, unknown>): Promise<boolean> {
    return this.transaction(async client => {
      const { rows: [counts] } = await client.query(`
        SELECT count(*)::int AS jobs,
          count(*) FILTER (WHERE user_id=$1)::int AS own_jobs,
          count(*) FILTER (WHERE state IN ('queued','running','cancelling'))::int AS active,
          count(*) FILTER (WHERE user_id=$1 AND state IN ('queued','running','cancelling'))::int AS own_active
        FROM pdf_export_jobs`, [userId]);
      if (counts.jobs >= 64 || counts.own_jobs >= 16 || counts.active >= 4 || counts.own_active >= 2) return false;
      await client.query(`INSERT INTO pdf_export_jobs
        (id,user_id,session_id,payload,expires_at) VALUES ($1,$2,$3,$4,$5)`,
      [id, userId, sessionId, payload, new Date(Date.now() + PDF_QUEUE_MS)]);
      return true;
    });
  }

  async get(id: string): Promise<PersistedPdfJob | undefined> {
    const result = await this.database.query<PersistedPdfJob>("SELECT * FROM pdf_export_jobs WHERE id=$1", [id]);
    const row = result.rows[0];
    return row && row.expires_at.getTime() > Date.now() && !["cancelled","expired","cancelling"].includes(row.state) ? row : undefined;
  }

  async begin(id: string, key: string): Promise<boolean> {
    if (activeAttempts.has(id)) return false;
    activeAttempts.add(id);
    try {
      const result = await this.database.query(`UPDATE pdf_export_jobs
        SET state='running', runner=$2, object_path=$3, expires_at=$5,
          payload=payload || jsonb_build_object('worker',$4::jsonb)
        WHERE id=$1 AND state='queued' AND expires_at>now() RETURNING id`,
      [id, pdfRunnerId, key, JSON.stringify(currentPdfWorker() ?? null), new Date(Date.now() + PDF_GENERATION_MS)]);
      if (result.rowCount !== 1) activeAttempts.delete(id);
      return result.rowCount === 1;
    } catch (error) { activeAttempts.delete(id); throw error; }
  }

  async progress(id: string, done: number, total: number): Promise<void> {
    const result = await this.database.query(`UPDATE pdf_export_jobs SET payload=payload ||
      jsonb_build_object('done',$3::int,'total',$4::int)
      WHERE id=$1 AND runner=$2 AND state='running' AND expires_at>now() RETURNING id`,
    [id, pdfRunnerId, done, total]);
    if (!result.rowCount) throw new PdfOutputError("PDF_EXPORT_INTERRUPTED");
  }

  async reserve(id: string, bytes: number): Promise<void> {
    checkPdfOutputBytes(bytes);
    await this.transaction(async client => {
      const { rows: [job] } = await client.query<PersistedPdfJob>(
        "SELECT * FROM pdf_export_jobs WHERE id=$1 AND runner=$2 AND state='running' AND expires_at>now()", [id, pdfRunnerId]);
      if (!job) throw new PdfOutputError("PDF_EXPORT_INTERRUPTED");
      const allowance = Math.min(PDF_MAX_OUTPUT_BYTES, Math.ceil(bytes / PDF_WRITE_WINDOW_BYTES) * PDF_WRITE_WINDOW_BYTES);
      if (Number(job.reserved_bytes) >= allowance) return;
      const { rows: [usage] } = await client.query(`SELECT
        coalesce(sum(stored_bytes+reserved_bytes),0)::text AS total,
        coalesce(sum(stored_bytes+reserved_bytes) FILTER (WHERE user_id=$1),0)::text AS own
        FROM pdf_export_jobs`, [job.user_id]);
      const delta = allowance - Number(job.reserved_bytes);
      if (Number(usage.total) + delta > GLOBAL_STORAGE || Number(usage.own) + delta > ACCOUNT_STORAGE) {
        throw new PdfOutputError("PDF_EXPORT_STORAGE");
      }
      await client.query("UPDATE pdf_export_jobs SET reserved_bytes=$2 WHERE id=$1", [id, allowance]);
    });
  }

  async ready(id: string, bytes: number, filename: string, done: number, total: number): Promise<void> {
    checkPdfOutputBytes(bytes);
    const result = await this.database.query(`UPDATE pdf_export_jobs SET state='ready',
      stored_bytes=$3,reserved_bytes=0,completed_at=now(),expires_at=$4,
      payload=payload || jsonb_build_object('filename',$5::text,'done',$6::int,'total',$7::int)
      WHERE id=$1 AND runner=$2 AND state='running' AND expires_at>now() RETURNING id`,
    [id, pdfRunnerId, bytes, new Date(Date.now() + PDF_JOB_RETENTION_MS), filename, done, total]);
    if (!result.rowCount) throw new PdfOutputError("PDF_EXPORT_INTERRUPTED");
    activeAttempts.delete(id);
  }

  /** Called only after this runner has stopped writing, including abort paths. */
  async stopped(id: string, failure: unknown, cancelled: boolean): Promise<void> {
    activeAttempts.delete(id);
    await this.database.query(`UPDATE pdf_export_jobs SET
      state=CASE WHEN state='cancelling' OR $4 THEN 'cancelled' ELSE 'failed' END,
      completed_at=now(),cleanup_pending=(object_path IS NOT NULL),
      payload=payload || jsonb_build_object('failure',$3::jsonb)
      WHERE id=$1 AND runner=$2 AND state IN ('running','cancelling')`,
    [id, pdfRunnerId, JSON.stringify(failure), cancelled]);
  }

  async cancel(id: string): Promise<boolean> {
    const result = await this.database.query(`UPDATE pdf_export_jobs SET
      state=CASE WHEN state IN ('running','cancelling') THEN 'cancelling' ELSE 'cancelled' END,
      cleanup_pending=CASE WHEN state IN ('running','cancelling') THEN false ELSE object_path IS NOT NULL END,
      completed_at=coalesce(completed_at,now()) WHERE id=$1 RETURNING id`, [id]);
    return result.rowCount === 1;
  }

  async metadataForAdmin() {
    const { rows } = await this.database.query(`SELECT id,state,created_at,completed_at
      FROM pdf_export_jobs ORDER BY created_at LIMIT 64`);
    return rows;
  }

  async invalidate(sessionId: number | undefined, userId?: string): Promise<void> {
    const { rows } = await this.database.query<{id:string}>(`SELECT id FROM pdf_export_jobs
      WHERE ($1::int IS NULL OR session_id=$1) AND ($2::text IS NULL OR user_id=$2)`, [sessionId ?? null, userId ?? null]);
    for (const row of rows) await this.cancel(row.id);
  }

  async cleanup(): Promise<void> {
    const { rows: interrupted } = await this.database.query<PersistedPdfJob>(`SELECT * FROM pdf_export_jobs
      WHERE state IN ('running','cancelling') ORDER BY created_at LIMIT 8`);
    for (const row of interrupted) {
      if ((row.runner === pdfRunnerId && !activeAttempts.has(row.id)) || pdfWorkerProvenGone(row.payload.worker)) {
        await this.database.query(`UPDATE pdf_export_jobs SET state='failed',completed_at=now(),
          cleanup_pending=(object_path IS NOT NULL),
          payload=payload || '{"failure":{"code":"PDF_EXPORT_INTERRUPTED"}}'::jsonb
          WHERE id=$1 AND runner=$2 AND state IN ('running','cancelling')`, [row.id, row.runner]);
      }
    }
    // Never release running capacity without this runner's acknowledgement.
    await this.database.query(`UPDATE pdf_export_jobs SET state='cancelling'
      WHERE state='running' AND expires_at<=now()`);
    await this.database.query(`UPDATE pdf_export_jobs SET state='expired',
      completed_at=coalesce(completed_at,now()),cleanup_pending=(object_path IS NOT NULL)
      WHERE state IN ('queued','ready') AND expires_at<=now()`);
    const { rows } = await this.database.query<PersistedPdfJob>(`SELECT * FROM pdf_export_jobs
      WHERE cleanup_pending=true AND state IN ('cancelled','expired','failed')
      AND cleanup_next_attempt_at<=now()
      ORDER BY cleanup_next_attempt_at,completed_at LIMIT 8`);
    for (const row of rows) {
      try {
        if (row.object_path) await pdfOutputStorage.remove(row.object_path);
        // Unique attempt keys are never reused. Concurrent deletion is idempotent.
        await this.database.query(`UPDATE pdf_export_jobs SET cleanup_pending=false,
          stored_bytes=0,reserved_bytes=0,object_path=NULL
          WHERE id=$1 AND object_path IS NOT DISTINCT FROM $2`, [row.id, row.object_path]);
      } catch {
        // Advance past failed attempts without losing their durable responsibility.
        await this.database.query(`UPDATE pdf_export_jobs SET
          cleanup_next_attempt_at=now()+LEAST(900,5*power(2,LEAST(cleanup_attempt_count,8)))*interval '1 second',
          cleanup_attempt_count=cleanup_attempt_count+1 WHERE id=$1`, [row.id]);
      }
    }
    await this.database.query(`DELETE FROM pdf_export_jobs WHERE state IN ('cancelled','expired','failed')
      AND cleanup_pending=false AND stored_bytes=0 AND reserved_bytes=0
      AND completed_at<now()-interval '2 minutes'`);
  }
}

export const pdfJobRepository = new PdfJobRepository();

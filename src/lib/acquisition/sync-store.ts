/**
 * Sync state and run history for every acquisition source.
 *
 * A run is recorded whether it worked or not: a failed attempt is evidence too,
 * and the screen has to be able to say what failed, when, and why rather than
 * showing a green dot over an error. Rows are per business, and no row holds
 * message content, file bytes or a credential.
 */
import "server-only";

import { all, newId, nowIso, one, run } from "../db";
import { insertAudit } from "../db/events";
import type { AcquisitionSourceType } from "./types";
import { classifySyncError, nextRetryAt, type SyncErrorClass, type SyncRunOutcome } from "./sync";

export interface SyncStateRow {
  business_id: string;
  source_type: AcquisitionSourceType;
  cursor: string | null;
  retry_count: number;
  next_retry_at: string | null;
  last_error_class: SyncErrorClass | null;
  last_error_detail: string | null;
  items_failed: number;
  updated_at: string;
}

export async function listSyncStates(businessId: string): Promise<SyncStateRow[]> {
  const rows = await all<SyncStateRow>(
    `SELECT business_id, source_type, cursor, retry_count, next_retry_at,
            last_error_class, last_error_detail, items_failed, updated_at
     FROM acquisition_sync_state WHERE business_id = ?`,
    [businessId],
  );
  return rows.map((row) => ({
    ...row,
    retry_count: Number(row.retry_count ?? 0),
    items_failed: Number(row.items_failed ?? 0),
  }));
}

export async function getSyncState(
  businessId: string,
  sourceType: AcquisitionSourceType,
): Promise<SyncStateRow | null> {
  const row = await one<SyncStateRow>(
    `SELECT business_id, source_type, cursor, retry_count, next_retry_at,
            last_error_class, last_error_detail, items_failed, updated_at
     FROM acquisition_sync_state WHERE business_id = ? AND source_type = ?`,
    [businessId, sourceType],
  );
  return row
    ? {
        ...row,
        retry_count: Number(row.retry_count ?? 0),
        items_failed: Number(row.items_failed ?? 0),
      }
    : null;
}

async function ensureRow(businessId: string, sourceType: AcquisitionSourceType): Promise<void> {
  await run(
    `INSERT INTO acquisition_sync_state
       (business_id, source_type, cursor, retry_count, next_retry_at,
        last_error_class, last_error_detail, items_failed, updated_at)
     VALUES (?, ?, NULL, 0, NULL, NULL, NULL, 0, ?)
     ON CONFLICT (business_id, source_type) DO NOTHING`,
    [businessId, sourceType, nowIso()],
  );
}

export async function noteSyncSuccess(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
  cursor?: string | null;
}): Promise<void> {
  await ensureRow(input.businessId, input.sourceType);
  await run(
    `UPDATE acquisition_sync_state
     SET cursor = COALESCE(?, cursor), retry_count = 0, next_retry_at = NULL,
         last_error_class = NULL, last_error_detail = NULL, updated_at = ?
     WHERE business_id = ? AND source_type = ?`,
    [input.cursor ?? null, nowIso(), input.businessId, input.sourceType],
  );
}

/**
 * Records a failure and schedules the next attempt.
 *
 * The class comes from the code, not from the message, so two sources failing
 * the same way are reported the same way and a retry decision is not made by
 * matching English text.
 */
export async function noteSyncFailure(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
  code: string | null;
  detail?: string | null;
  failedItems?: number;
}): Promise<{ errorClass: SyncErrorClass; retryCount: number; nextRetryAt: string }> {
  await ensureRow(input.businessId, input.sourceType);
  const current = await getSyncState(input.businessId, input.sourceType);
  const retryCount = (current?.retry_count ?? 0) + 1;
  const errorClass = classifySyncError(input.code);
  const at = nextRetryAt(retryCount, new Date());
  await run(
    `UPDATE acquisition_sync_state
     SET retry_count = ?, next_retry_at = ?, last_error_class = ?,
         last_error_detail = ?, items_failed = items_failed + ?, updated_at = ?
     WHERE business_id = ? AND source_type = ?`,
    [
      retryCount,
      at,
      errorClass,
      (input.detail ?? input.code ?? "").slice(0, 200),
      Math.max(0, input.failedItems ?? 0),
      nowIso(),
      input.businessId,
      input.sourceType,
    ],
  );
  return { errorClass, retryCount, nextRetryAt: at };
}

export interface SyncRunRow {
  id: string;
  source_type: AcquisitionSourceType;
  started_at: string;
  finished_at: string | null;
  outcome: SyncRunOutcome;
  found: number;
  added: number;
  changed: number;
  duplicates: number;
  failed: number;
  error_class: string | null;
  detail: string | null;
}

export async function beginRun(input: {
  businessId: string;
  sourceType: AcquisitionSourceType;
}): Promise<string> {
  const id = newId();
  await run(
    `INSERT INTO acquisition_sync_runs
       (id, business_id, source_type, started_at, finished_at, outcome,
        found, added, changed, duplicates, failed, error_class, detail)
     VALUES (?, ?, ?, ?, NULL, 'running', 0, 0, 0, 0, 0, NULL, NULL)`,
    [id, input.businessId, input.sourceType, nowIso()],
  );
  return id;
}

export async function finishRun(input: {
  businessId: string;
  runId: string;
  outcome: SyncRunOutcome;
  found: number;
  added: number;
  changed: number;
  duplicates: number;
  failed: number;
  errorClass?: string | null;
  detail?: string | null;
}): Promise<void> {
  await run(
    `UPDATE acquisition_sync_runs
     SET finished_at = ?, outcome = ?, found = ?, added = ?, changed = ?,
         duplicates = ?, failed = ?, error_class = ?, detail = ?
     WHERE business_id = ? AND id = ?`,
    [
      nowIso(),
      input.outcome,
      input.found,
      input.added,
      input.changed,
      input.duplicates,
      input.failed,
      input.errorClass ?? null,
      (input.detail ?? "").slice(0, 240) || null,
      input.businessId,
      input.runId,
    ],
  );
  if (input.outcome === "failed" || input.outcome === "partial") {
    void insertAudit(
      input.businessId,
      "acquisition_sync",
      input.runId,
      input.outcome,
      "system",
      `Sync finished ${input.outcome}: ${input.added} new, ${input.failed} failed`,
      input,
    );
  }
}

export async function recentRuns(
  businessId: string,
  limit = 20,
): Promise<SyncRunRow[]> {
  const rows = await all<SyncRunRow>(
    `SELECT id, source_type, started_at, finished_at, outcome, found, added,
            changed, duplicates, failed, error_class, detail
     FROM acquisition_sync_runs
     WHERE business_id = ?
     ORDER BY started_at DESC
     LIMIT ?`,
    [businessId, Math.max(1, Math.min(50, limit))],
  );
  return rows.map((row) => ({
    ...row,
    found: Number(row.found ?? 0),
    added: Number(row.added ?? 0),
    changed: Number(row.changed ?? 0),
    duplicates: Number(row.duplicates ?? 0),
    failed: Number(row.failed ?? 0),
  }));
}

/** The most recent finished run for one source, for its card. */
export async function lastRunFor(
  businessId: string,
  sourceType: AcquisitionSourceType,
): Promise<SyncRunRow | null> {
  const rows = await all<SyncRunRow>(
    `SELECT id, source_type, started_at, finished_at, outcome, found, added,
            changed, duplicates, failed, error_class, detail
     FROM acquisition_sync_runs
     WHERE business_id = ? AND source_type = ?
     ORDER BY started_at DESC LIMIT 1`,
    [businessId, sourceType],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    found: Number(row.found ?? 0),
    added: Number(row.added ?? 0),
    changed: Number(row.changed ?? 0),
    duplicates: Number(row.duplicates ?? 0),
    failed: Number(row.failed ?? 0),
  };
}

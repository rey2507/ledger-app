/**
 * The folder index: what Ledger has seen inside the folders a person opened.
 *
 * This is bookkeeping, not document storage. A row records the path, the size,
 * the modified time and a hash of the bytes, plus how reading it went. The file
 * itself stays where it is; the document registry keeps the evidence.
 *
 * The index is per business and is deleted when the folder permission is
 * revoked, so a revocation leaves no list of someone's file names behind.
 */
import "server-only";

import { all, newId, nowIso, one, run } from "../db";
import { insertAudit } from "../db/events";
import type { FolderEntryStatus, IndexedFile, ScannedFile } from "./folder";

export interface FolderEntryRow {
  id: string;
  business_id: string;
  folder_label: string;
  path: string;
  size: number;
  modified_at: number | null;
  content_hash: string | null;
  status: FolderEntryStatus;
  attempts: number;
  error_class: string | null;
  document_id: string | null;
  item_count: number;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

const COLUMNS = `id, business_id, folder_label, path, size, modified_at, content_hash,
  status, attempts, error_class, document_id, item_count,
  first_seen_at, last_seen_at, updated_at`;

function numeric(row: FolderEntryRow): FolderEntryRow {
  return {
    ...row,
    size: Number(row.size ?? 0),
    modified_at: row.modified_at === null ? null : Number(row.modified_at),
    attempts: Number(row.attempts ?? 0),
    item_count: Number(row.item_count ?? 0),
  };
}

export async function listFolderEntries(
  businessId: string,
  folderLabel: string,
): Promise<FolderEntryRow[]> {
  const rows = await all<FolderEntryRow>(
    `SELECT ${COLUMNS} FROM acquisition_folder_entries
     WHERE business_id = ? AND folder_label = ?
     ORDER BY path`,
    [businessId, folderLabel],
  );
  return rows.map(numeric);
}

/** Every folder this business has indexed, for cross-folder duplicate checks. */
export async function listAllFolderEntries(businessId: string): Promise<FolderEntryRow[]> {
  const rows = await all<FolderEntryRow>(
    `SELECT ${COLUMNS} FROM acquisition_folder_entries
     WHERE business_id = ?
     ORDER BY folder_label, path`,
    [businessId],
  );
  return rows.map(numeric);
}

export interface FolderSummary {
  folders: string[];
  pending: number;
  ready: number;
  failed: number;
  lastSeenAt: string | null;
}

export async function folderSummary(businessId: string): Promise<FolderSummary> {
  const rows = await all<{ status: FolderEntryStatus; n: number; last_seen_at: string | null }>(
    `SELECT status, COUNT(*) AS n, MAX(last_seen_at) AS last_seen_at
     FROM acquisition_folder_entries WHERE business_id = ? GROUP BY status`,
    [businessId],
  );
  const folders = await all<{ folder_label: string }>(
    `SELECT DISTINCT folder_label FROM acquisition_folder_entries
     WHERE business_id = ? ORDER BY folder_label`,
    [businessId],
  );
  let pending = 0;
  let ready = 0;
  let failed = 0;
  let lastSeenAt: string | null = null;
  for (const row of rows) {
    const n = Number(row.n ?? 0);
    if (row.status === "new" || row.status === "changed" || row.status === "reading") pending += n;
    if (row.status === "ready") ready += n;
    if (row.status === "failed") failed += n;
    if (row.last_seen_at && (!lastSeenAt || row.last_seen_at > lastSeenAt)) lastSeenAt = row.last_seen_at;
  }
  return { folders: folders.map((row) => row.folder_label), pending, ready, failed, lastSeenAt };
}

/**
 * Records a file seen in a listing.
 *
 * A newly seen file is `new` (or `changed` when the same path has different
 * bytes). An existing row keeps its readable status: re-indexing a folder must
 * not knock a document back into the queue.
 */
export async function upsertFolderEntry(input: {
  businessId: string;
  folderLabel: string;
  file: ScannedFile;
  status: FolderEntryStatus;
}): Promise<void> {
  const now = nowIso();
  await run(
    `INSERT INTO acquisition_folder_entries
       (id, business_id, folder_label, path, size, modified_at, content_hash,
        status, attempts, error_class, document_id, item_count,
        first_seen_at, last_seen_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, 0, ?, ?, ?)
     ON CONFLICT (business_id, folder_label, path) DO UPDATE SET
       size = excluded.size,
       modified_at = excluded.modified_at,
       content_hash = excluded.content_hash,
       -- A changed file is queued again; a re-listing must not knock a file
       -- that was already read (or failed) back into the queue.
       status = CASE
         WHEN excluded.status = 'changed' THEN 'changed'
         WHEN acquisition_folder_entries.status IN ('ready', 'failed') THEN acquisition_folder_entries.status
         ELSE excluded.status
       END,
       last_seen_at = excluded.last_seen_at,
       updated_at = excluded.updated_at`,
    [
      newId(),
      input.businessId,
      input.folderLabel,
      input.file.path,
      input.file.size,
      input.file.modifiedAt,
      input.file.hash,
      input.status,
      now,
      now,
      now,
    ],
  );
}

/** Removes rows for files that are gone from a fully listed folder. */
export async function removeFolderEntries(input: {
  businessId: string;
  folderLabel: string;
  paths: string[];
}): Promise<number> {
  let removed = 0;
  for (const path of input.paths) {
    const before = await one<{ id: string }>(
      `SELECT id FROM acquisition_folder_entries
       WHERE business_id = ? AND folder_label = ? AND path = ?`,
      [input.businessId, input.folderLabel, path],
    );
    if (!before) continue;
    await run(
      `DELETE FROM acquisition_folder_entries
       WHERE business_id = ? AND folder_label = ? AND path = ?`,
      [input.businessId, input.folderLabel, path],
    );
    removed += 1;
  }
  return removed;
}

/** The result of trying to read one file. */
export async function setFolderEntryResult(input: {
  businessId: string;
  folderLabel: string;
  path: string;
  status: FolderEntryStatus;
  documentId?: string | null;
  errorClass?: string | null;
  itemCount?: number;
}): Promise<void> {
  const now = nowIso();
  await run(
    `UPDATE acquisition_folder_entries
     SET status = ?,
         document_id = COALESCE(?, document_id),
         error_class = ?,
         item_count = COALESCE(?, item_count),
         attempts = attempts + 1,
         updated_at = ?
     WHERE business_id = ? AND folder_label = ? AND path = ?`,
    [
      input.status,
      input.documentId ?? null,
      input.errorClass ?? null,
      input.itemCount ?? null,
      now,
      input.businessId,
      input.folderLabel,
      input.path,
    ],
  );
}

/** Deletes the index. Called when the folder permission is revoked. */
export async function clearFolderIndex(
  businessId: string,
  actor: string,
  folderLabel?: string,
): Promise<number> {
  const where = folderLabel
    ? `business_id = ? AND folder_label = ?`
    : `business_id = ?`;
  const params = folderLabel ? [businessId, folderLabel] : [businessId];
  const counted = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM acquisition_folder_entries WHERE ${where}`,
    params,
  );
  await run(`DELETE FROM acquisition_folder_entries WHERE ${where}`, params);
  const removed = Number(counted?.n ?? 0);
  void insertAudit(
    businessId,
    "acquisition_folder",
    folderLabel ?? "all",
    "index_cleared",
    actor,
    folderLabel ? `Cleared the file index for ${folderLabel}` : "Cleared every folder index",
    { removed },
  );
  return removed;
}

/** The index in the shape the planner compares against. */
export function toIndexed(rows: FolderEntryRow[]): IndexedFile[] {
  return rows.map((row) => ({
    path: row.path,
    size: row.size,
    modifiedAt: row.modified_at,
    hash: row.content_hash,
    status: row.status,
  }));
}

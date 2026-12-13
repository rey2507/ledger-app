/**
 * Synchronisation memory: how a source behaves over time.
 *
 * A source is not "connected" or "broken"; it is somewhere between never asked,
 * healthy, backing off after a failure, and revoked. This module is the single
 * place that decides which of those it is, how long to wait before trying again,
 * and how a failure is classified. It is pure: it takes the stored state and a
 * clock, and returns an answer, so the same rules can be tested without a
 * database and shown on the screen without paraphrasing.
 *
 * Nothing here claims a source runs in the background. A source that needs the
 * person to open it is `on_request` in the registry; its "last sync" is the last
 * time they did.
 */

import "server-only";

export const SYNC_ERROR_CLASSES = [
  "permission",
  "network",
  "unsupported",
  "invalid",
  "too_large",
  "storage",
  "rate_limit",
  "unknown",
] as const;

export type SyncErrorClass = (typeof SYNC_ERROR_CLASSES)[number];

/**
 * Error codes the app already uses, mapped to a class.
 *
 * The class decides what the screen suggests: a permission problem asks the
 * person to allow something again, a network problem offers a retry, and an
 * invalid input asks for a different file. It never decides whether money moved.
 */
const CLASS_BY_CODE: Record<string, SyncErrorClass> = {
  forbidden: "permission",
  notConnected: "permission",
  permission_denied: "permission",
  denied: "permission",
  revoked: "permission",
  network: "network",
  offline: "network",
  timeout: "network",
  fetch_failed: "network",
  unsupported: "unsupported",
  unsupported_browser: "unsupported",
  no_picker: "unsupported",
  no_contacts: "unsupported",
  too_large: "too_large",
  empty: "invalid",
  invalid: "invalid",
  invalid_vpa: "invalid",
  invalid_amount: "invalid",
  image_needs_reading: "invalid",
  staleDocument: "invalid",
  not_upi: "invalid",
  no_text: "invalid",
  storage: "storage",
  quota: "storage",
  rate_limit: "rate_limit",
  too_many: "rate_limit",
};

export function classifySyncError(code: string | null | undefined): SyncErrorClass {
  if (!code) return "unknown";
  return CLASS_BY_CODE[code] ?? "unknown";
}

/** Whether the class is worth retrying without the person changing anything. */
export function isTransient(errorClass: SyncErrorClass): boolean {
  return errorClass === "network" || errorClass === "rate_limit" || errorClass === "storage";
}

/**
 * Backoff after the nth consecutive failure: 30 s, 2 min, 10 min, 1 h, then 6 h.
 * Short enough to recover from a dropped connection, long enough that a source
 * that will never work (a browser without a picker) is not hammered.
 */
const RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 3_600_000, 21_600_000] as const;

export function retryDelayMs(attempt: number): number {
  const index = Math.max(0, Math.min(RETRY_DELAYS_MS.length - 1, attempt - 1));
  return RETRY_DELAYS_MS[index];
}

export function nextRetryAt(attempt: number, now: Date): string {
  return new Date(now.getTime() + retryDelayMs(attempt)).toISOString();
}

export interface SyncStateSnapshot {
  status: "connected" | "disconnected" | null;
  permission: "granted" | "denied" | "revoked" | "not_requested" | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  lastErrorClass: SyncErrorClass | null;
  running?: boolean;
}

export type SyncHealth =
  | "never"
  | "healthy"
  | "retrying"
  | "failed"
  | "revoked"
  | "not_connected";

/**
 * The health shown on a source card.
 *
 * Order matters: a revoked source is revoked even if it once succeeded, and a
 * source waiting on a backoff is "retrying" rather than "failed" until the time
 * comes round.
 */
export function syncHealth(state: SyncStateSnapshot, now: Date): SyncHealth {
  if (state.permission === "revoked") return "revoked";
  if (state.status !== "connected" || state.permission !== "granted") return "not_connected";
  if (state.running) return "retrying";
  if (state.retryCount > 0) {
    if (state.nextRetryAt && Date.parse(state.nextRetryAt) > now.getTime()) return "retrying";
    return "failed";
  }
  if (state.lastSuccessAt) return "healthy";
  return "never";
}

/** True when a retry is allowed now: no backoff, or the backoff has elapsed. */
export function canAttemptNow(state: SyncStateSnapshot, now: Date): boolean {
  if (state.status !== "connected" || state.permission !== "granted") return false;
  if (!state.nextRetryAt) return true;
  return Date.parse(state.nextRetryAt) <= now.getTime();
}

export type SyncRunOutcome = "running" | "ok" | "partial" | "failed" | "blocked";

export interface SyncRunCounts {
  found: number;
  added: number;
  changed: number;
  duplicates: number;
  failed: number;
}

/**
 * The outcome of a run.
 *
 * "partial" is not a euphemism for success: it means some files were read and
 * some were not, and the failed count is carried into the screen and the audit.
 */
export function runOutcome(counts: SyncRunCounts): SyncRunOutcome {
  if (counts.found === 0 && counts.failed === 0) return "ok";
  if (counts.failed > 0 && counts.added + counts.changed === 0) return "failed";
  if (counts.failed > 0) return "partial";
  return "ok";
}

/** A one-line summary for the card, built from numbers rather than guesswork. */
export function describeRun(counts: SyncRunCounts): string {
  if (counts.found === 0) return "Nothing new";
  const parts = [`${counts.found} found`];
  if (counts.added) parts.push(`${counts.added} new`);
  if (counts.changed) parts.push(`${counts.changed} changed`);
  if (counts.duplicates) parts.push(`${counts.duplicates} already known`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  return parts.join(" · ");
}

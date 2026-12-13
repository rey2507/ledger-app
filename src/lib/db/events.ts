import "server-only";

import { newId, nowIso, run } from "./index";

/**
 * Small, dependency-free writers for the two append-only histories.
 *
 * They live here (rather than in the ledger) so the verification module can use
 * them without importing the posting engine back into itself.
 */
export async function insertAudit(
  businessId: string,
  entityType: string,
  entityId: string,
  action: string,
  actor: string,
  summary: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  await run(
    `INSERT INTO audit_events (id, business_id, entity_type, entity_id, action, actor, summary, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId(),
      businessId,
      entityType,
      entityId,
      action,
      actor,
      summary,
      detail ? JSON.stringify(detail) : null,
      nowIso(),
    ],
  );
}

export async function insertVerificationEvent(
  businessId: string,
  transactionId: string,
  from: string,
  to: string,
  source: string,
  note: string | null,
  actor: string,
): Promise<void> {
  await run(
    `INSERT INTO verification_events (id, business_id, transaction_id, from_status, to_status, source, note, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), businessId, transactionId, from, to, source, note, actor, nowIso()],
  );
}

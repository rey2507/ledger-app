/**
 * Server-side daily budget for optional remote AI.
 *
 * The parser and the ledger never depend on AI, so the cheapest safe behaviour
 * is to stop calling the provider once a ceiling is reached. The counter is
 * claimed *before* the request: an outage, a retry storm or a burst of ambiguous
 * messages cannot exceed the configured spend for the day.
 *
 * Two ceilings apply: one per business (the owner's bill) and one per device
 * (a lost phone cannot drain the business budget). A failed claim simply leaves
 * the message on the deterministic path.
 */

import "server-only";

import { newId, nowIso, one, run } from "../db";

export const DEFAULT_AI_BUSINESS_DAILY_LIMIT = 100;
export const DEFAULT_AI_DEVICE_DAILY_LIMIT = 20;
export const MAX_AI_CALLS_PER_BATCH = 5;

type Env = Record<string, string | undefined>;

function limitFromEnv(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.min(Math.floor(value), 10_000);
}

export function aiLimits(env: Env = process.env): {
  businessPerDay: number;
  devicePerDay: number;
  perBatch: number;
} {
  return {
    businessPerDay: limitFromEnv(env, "KHATA_SMS_AI_DAILY_LIMIT", DEFAULT_AI_BUSINESS_DAILY_LIMIT),
    devicePerDay: limitFromEnv(env, "KHATA_SMS_AI_DEVICE_DAILY_LIMIT", DEFAULT_AI_DEVICE_DAILY_LIMIT),
    perBatch: MAX_AI_CALLS_PER_BATCH,
  };
}

/**
 * Claims one call for `scope`. The INSERT creates today's row, and the guarded
 * UPDATE only succeeds while it is below the ceiling. `RETURNING` makes the
 * claim atomic on both SQLite and D1, so two concurrent messages cannot both
 * take the last slot.
 */
async function claim(input: {
  businessId: string;
  scope: "business" | "device";
  scopeId: string;
  day: string;
  limit: number;
}): Promise<boolean> {
  if (input.limit <= 0) return false;
  const at = nowIso();
  await run(
    `INSERT INTO sms_ai_usage (id, business_id, scope, scope_id, used_on, calls, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (business_id, scope, scope_id, used_on) DO NOTHING`,
    [newId(), input.businessId, input.scope, input.scopeId, input.day, at, at],
  );
  const row = await one<{ calls: number }>(
    `UPDATE sms_ai_usage
     SET calls = calls + 1, updated_at = ?
     WHERE business_id = ? AND scope = ? AND scope_id = ? AND used_on = ? AND calls < ?
     RETURNING calls`,
    [at, input.businessId, input.scope, input.scopeId, input.day, input.limit],
  );
  return !!row;
}

/**
 * Claims a business call and, when the upload came from a phone, a device call.
 * The device ceiling is checked first so a single misbehaving phone is stopped
 * even when the business still has budget.
 */
export async function reserveAiCall(input: {
  businessId: string;
  deviceId?: string | null;
  day: string;
  env?: Env;
}): Promise<{ ok: true } | { ok: false; reason: "business_limit" | "device_limit" }> {
  const limits = aiLimits(input.env);
  if (input.deviceId) {
    const deviceOk = await claim({
      businessId: input.businessId,
      scope: "device",
      scopeId: input.deviceId,
      day: input.day,
      limit: limits.devicePerDay,
    });
    if (!deviceOk) return { ok: false, reason: "device_limit" };
  }
  const businessOk = await claim({
    businessId: input.businessId,
    scope: "business",
    scopeId: input.businessId,
    day: input.day,
    limit: limits.businessPerDay,
  });
  if (!businessOk) return { ok: false, reason: "business_limit" };
  return { ok: true };
}

/** Read-only view for the dashboard/audit; never used to authorise a call. */
export async function aiUsageToday(input: {
  businessId: string;
  day: string;
}): Promise<{ businessCalls: number; deviceCalls: number }> {
  const row = await one<{ businessCalls: number; deviceCalls: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN scope = 'business' THEN calls ELSE 0 END), 0) AS businessCalls,
       COALESCE(SUM(CASE WHEN scope = 'device' THEN calls ELSE 0 END), 0) AS deviceCalls
     FROM sms_ai_usage WHERE business_id = ? AND used_on = ?`,
    [input.businessId, input.day],
  );
  return {
    businessCalls: Number(row?.businessCalls ?? 0),
    deviceCalls: Number(row?.deviceCalls ?? 0),
  };
}

/**
 * Daily spend guard for Ledger AI.
 *
 * Every optional provider call claims a slot before it is sent. Ledger AI uses
 * the same per-business counter as the SMS parser (`sms_ai_usage`, scope
 * `business`), because the trigger on that table requires the scope id to equal
 * the business id. One ceiling therefore covers every optional AI call a
 * business makes: `KHATA_SMS_AI_DAILY_LIMIT`, default 100 a day.
 *
 * This is deliberate. A household with one ledger should not be able to spend
 * twice the configured amount by using two screens, and no migration is needed
 * to add a second counter.
 *
 * When the claim fails, Ledger AI answers from the deterministic rules and
 * says so in its metadata. The person still gets a correct figure.
 */

import "server-only";

import { reserveAiCall } from "../sms/ai-budget";

export async function reserveLedgerAiCall(input: {
  businessId: string;
  day: string;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: true } | { ok: false; reason: "business_limit" }> {
  const result = await reserveAiCall({
    businessId: input.businessId,
    day: input.day,
    env: input.env,
  });
  return result.ok ? result : { ok: false, reason: "business_limit" };
}

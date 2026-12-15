/**
 * Read-only retrieval for Ledger AI.
 *
 * Every function here:
 *
 *   - takes `businessId` as its first condition;
 *   - is bounded by a limit and a date window;
 *   - returns plain rows, never narration, never a journal line;
 *   - imports no writer, so no AI path can post, edit, match or reverse.
 *
 * The AI chooses among these functions through a validated QueryPlan. It never
 * writes SQL, and it never sees a table name.
 */

import "server-only";

import { all, one } from "../db";
import { resolveParty, resolvePartyById, type Resolution } from "../parties/resolve";
import { MAX_PLAN_DAYS, MAX_PLAN_ROWS, planDateRange, type QueryPlan } from "./plan";

/** The most rows one question may read. */
export function clampLimit(value: number): number {
  if (!Number.isFinite(value)) return 20;
  return Math.min(Math.max(Math.floor(value), 1), MAX_PLAN_ROWS);
}

/**
 * The furthest back one question may look, in days.
 *
 * This matches the plan ceiling. A range that validation accepts is therefore
 * never cut to a later start date. Before this match, a valid range older than
 * 400 days became a start date after its own end date and returned no rows.
 */
export const RETRIEVAL_WINDOW_DAYS = MAX_PLAN_DAYS;

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function windowStart(from: string, today: string): string {
  const floor = shiftDate(today, -RETRIEVAL_WINDOW_DAYS);
  return from < floor ? floor : from;
}

/**
 * The first date a plan may read.
 *
 * A named "all" range has no real start. It is not cut to five years, because
 * the answer says "all recorded entries". A custom range has already passed the
 * five-year check, so its start is never moved later.
 */
function retrievalStart(plan: QueryPlan, from: string, today: string): string {
  if (plan.range.kind === "preset" && plan.range.preset === "all") return from;
  return windowStart(from, today);
}

export interface SearchRow {
  ref: string;
  date: string;
  type: string;
  amountMinor: number;
  partyName: string | null;
  verification: string;
}

/**
 * The SQL one plan becomes. Pure, so the QA suite can check every filter
 * without a database.
 *
 * Every condition is scoped by `business_id`, and a party, account or category
 * id is only a further condition on that same business's rows.
 */
export function buildSearchQuery(
  businessId: string,
  plan: QueryPlan,
  today: string,
): { sql: string; params: (string | number)[]; limit: number } {
  const limit = clampLimit(plan.filters.limit);
  const range = planDateRange(plan, today);
  const from = retrievalStart(plan, range.from, today);
  const to = range.to;

  const params: (string | number)[] = [businessId, from, to];
  let sql = `SELECT t.ref, t.business_date, t.type, t.amount_minor,
                    p.name AS party_name, t.verification_status
             FROM transactions t
             LEFT JOIN parties p ON p.id = t.party_id AND p.business_id = t.business_id
             WHERE t.business_id = ?
               AND t.business_date BETWEEN ? AND ?
               AND t.type <> 'reversal'`;

  if (plan.filters.status === "posted") {
    sql += ` AND t.status = 'posted'`;
  } else {
    // "Any status" still never reads a reversed entry as money.
    sql += ` AND t.status <> 'reversed'`;
  }
  if (plan.filters.type !== "any") {
    sql += ` AND t.type = ?`;
    params.push(plan.filters.type);
  }
  if (plan.party.partyId) {
    sql += ` AND t.party_id = ?`;
    params.push(plan.party.partyId);
  }
  if (plan.amount.relation === "exact" && plan.amount.minor !== null) {
    sql += ` AND t.amount_minor = ?`;
    params.push(plan.amount.minor);
  } else if (plan.amount.relation === "at_least" && plan.amount.minor !== null) {
    sql += ` AND t.amount_minor >= ?`;
    params.push(plan.amount.minor);
  } else if (plan.amount.relation === "at_most" && plan.amount.minor !== null) {
    sql += ` AND t.amount_minor <= ?`;
    params.push(plan.amount.minor);
  } else if (plan.amount.relation === "between" && plan.amount.minor !== null && plan.amount.toMinor !== null) {
    sql += ` AND t.amount_minor BETWEEN ? AND ?`;
    params.push(plan.amount.minor, plan.amount.toMinor);
  }
  if (plan.reference) {
    sql += ` AND t.reference_no = ?`;
    params.push(plan.reference);
  }
  if (plan.filters.verification === "authoritative") {
    sql += ` AND t.verification_authority = 'authoritative'`;
  } else if (plan.filters.verification === "unverified") {
    sql += ` AND t.verification_authority <> 'authoritative'`;
  }
  if (plan.filters.source === "statement") {
    sql += ` AND t.verification_source = 'bank_statement'`;
  } else if (plan.filters.source === "sms") {
    sql += ` AND t.verification_source = 'bank_sms'`;
  } else if (plan.filters.source === "manual") {
    sql += ` AND t.verification_source = 'manual_entry'`;
  }
  if (plan.filters.accountId) {
    sql += ` AND t.account_id = ?`;
    params.push(plan.filters.accountId);
  }
  if (plan.filters.categoryId) {
    sql += ` AND t.category_id = ?`;
    params.push(plan.filters.categoryId);
  }

  sql += ` ORDER BY t.business_date DESC, t.created_at DESC LIMIT ?`;
  params.push(limit + 1);
  return { sql, params, limit };
}

/**
 * Posted entries that match the plan. The narration is not selected, so a bank
 * narration can never reach a model through this path.
 */
export async function searchTransactions(
  businessId: string,
  plan: QueryPlan,
  today: string,
): Promise<{ rows: SearchRow[]; truncated: boolean }> {
  const { sql, params, limit } = buildSearchQuery(businessId, plan, today);

  const rows = await all<{
    ref: string;
    business_date: string;
    type: string;
    amount_minor: number;
    party_name: string | null;
    verification_status: string;
  }>(sql, params);

  return {
    rows: rows.slice(0, limit).map((row) => ({
      ref: row.ref,
      date: row.business_date,
      type: row.type,
      amountMinor: Number(row.amount_minor),
      partyName: row.party_name ? row.party_name.slice(0, 60) : null,
      verification: row.verification_status,
    })),
    truncated: rows.length > limit,
  };
}

export interface UnmatchedRow {
  id: string;
  date: string;
  amountMinor: number;
  direction: "credit" | "debit";
  counterparty: string | null;
}

/** Imported statement lines that no entry has claimed. */
export async function unmatchedStatementLines(
  businessId: string,
  plan: QueryPlan,
  today: string,
): Promise<{ rows: UnmatchedRow[]; truncated: boolean }> {
  const limit = clampLimit(plan.filters.limit);
  const range = planDateRange(plan, today);
  const from = retrievalStart(plan, range.from, today);
  const to = range.to;

  const rows = await all<{
    id: string;
    value_date: string;
    amount_minor: number;
    direction: "credit" | "debit";
    counterparty_name: string | null;
  }>(
    `SELECT id, value_date, amount_minor, direction, counterparty_name
     FROM statement_lines
     WHERE business_id = ? AND status = 'unmatched'
       AND value_date BETWEEN ? AND ?
     ORDER BY value_date DESC, line_no DESC
     LIMIT ?`,
    [businessId, from, to, limit + 1],
  );

  return {
    rows: rows.slice(0, limit).map((row) => ({
      id: row.id,
      date: row.value_date,
      amountMinor: Number(row.amount_minor),
      direction: row.direction,
      counterparty: row.counterparty_name ? row.counterparty_name.slice(0, 60) : null,
    })),
    truncated: rows.length > limit,
  };
}

export interface DuplicateGroup {
  amountMinor: number;
  date: string;
  type: string;
  count: number;
}

export interface ReusedReference {
  reference: string;
  count: number;
}

/**
 * Possible duplicates, grouped by the evidence that makes them possible.
 *
 * This is the same rule set the Add screen uses: the same amount, day and
 * direction is a hint, and a reused reference is a stronger hint. Neither is
 * proof, and nothing is merged or deleted here.
 */
export async function duplicateCandidates(
  businessId: string,
  today: string,
): Promise<{ groups: DuplicateGroup[]; references: ReusedReference[]; windowDays: number }> {
  const since = shiftDate(today, -180);
  const [groups, references] = await Promise.all([
    all<{ amount_minor: number; business_date: string; type: string; n: number }>(
      `SELECT amount_minor, business_date, type, COUNT(*) AS n
       FROM transactions
       WHERE business_id = ? AND status = 'posted' AND type <> 'reversal'
         AND business_date >= ?
       GROUP BY amount_minor, business_date, type
       HAVING COUNT(*) > 1
       ORDER BY business_date DESC
       LIMIT 20`,
      [businessId, since],
    ),
    all<{ reference_no: string; n: number }>(
      `SELECT reference_no, COUNT(*) AS n
       FROM transactions
       WHERE business_id = ? AND status = 'posted' AND type <> 'reversal'
         AND reference_no IS NOT NULL AND reference_no <> ''
       GROUP BY lower(reference_no)
       HAVING COUNT(*) > 1
       ORDER BY n DESC
       LIMIT 20`,
      [businessId],
    ),
  ]);

  return {
    groups: groups.map((row) => ({
      amountMinor: Number(row.amount_minor),
      date: row.business_date,
      type: row.type,
      count: Number(row.n),
    })),
    references: references.map((row) => ({
      reference: row.reference_no.slice(0, 40),
      count: Number(row.n),
    })),
    windowDays: 180,
  };
}

export interface ReconciliationFacts {
  unmatchedLines: number;
  unmatchedMinor: number;
  matchedLines: number;
  ignoredLines: number;
  authoritativeEntries: number;
  declaredEntries: number;
  unverifiedEntries: number;
}

/** What is not matched, and how much evidence exists. Counts only. */
export async function reconciliationFacts(businessId: string): Promise<ReconciliationFacts> {
  const lines =
    (await one<{
      unmatched: number;
      unmatched_minor: number;
      matched: number;
      ignored: number;
    }>(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'unmatched' THEN 1 ELSE 0 END), 0) AS unmatched,
         COALESCE(SUM(CASE WHEN status = 'unmatched' THEN amount_minor ELSE 0 END), 0) AS unmatched_minor,
         COALESCE(SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END), 0) AS matched,
         COALESCE(SUM(CASE WHEN status = 'ignored' THEN 1 ELSE 0 END), 0) AS ignored
       FROM statement_lines WHERE business_id = ?`,
      [businessId],
    )) ?? { unmatched: 0, unmatched_minor: 0, matched: 0, ignored: 0 };

  const entries =
    (await one<{ authoritative: number; declared: number; unverified: number }>(
      `SELECT
         COALESCE(SUM(CASE WHEN verification_authority = 'authoritative' THEN 1 ELSE 0 END), 0) AS authoritative,
         COALESCE(SUM(CASE WHEN verification_authority IN ('declared','documentary') THEN 1 ELSE 0 END), 0) AS declared,
         COALESCE(SUM(CASE WHEN verification_authority = 'none' THEN 1 ELSE 0 END), 0) AS unverified
       FROM transactions WHERE business_id = ? AND status = 'posted' AND type <> 'reversal'`,
      [businessId],
    )) ?? { authoritative: 0, declared: 0, unverified: 0 };

  return {
    unmatchedLines: Number(lines.unmatched),
    unmatchedMinor: Number(lines.unmatched_minor),
    matchedLines: Number(lines.matched),
    ignoredLines: Number(lines.ignored),
    authoritativeEntries: Number(entries.authoritative),
    declaredEntries: Number(entries.declared),
    unverifiedEntries: Number(entries.unverified),
  };
}

export interface ClassificationHint {
  category: string;
  count: number;
}

/** Past categories for one person, as a suggestion with a count. Never applied. */
export async function classificationHints(
  businessId: string,
  partyId: string | null,
  today: string,
): Promise<ClassificationHint[]> {
  const since = shiftDate(today, -180);
  const rows = await all<{ name: string | null; n: number }>(
    `SELECT c.name AS name, COUNT(*) AS n
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id AND c.business_id = t.business_id
     WHERE t.business_id = ? AND t.status = 'posted' AND t.type <> 'reversal'
       AND t.business_date >= ?
       ${partyId ? "AND t.party_id = ?" : ""}
     GROUP BY COALESCE(c.name, '')
     ORDER BY n DESC
     LIMIT 3`,
    partyId ? [businessId, since, partyId] : [businessId, since],
  );
  return rows
    .filter((row) => row.name)
    .map((row) => ({ category: String(row.name), count: Number(row.n) }));
}

export interface PartyFacts {
  resolution: Resolution;
  evidence: {
    total: number;
    authoritative: number;
    declared: number;
    unverified: number;
    verifiedValue: number;
  };
}

/** One person in this business, with the evidence behind their entries. */
export async function partyFacts(
  businessId: string,
  name: string,
  side?: "customer" | "supplier",
  /** A person the owner picked on screen. Checked against this business. */
  partyId?: string | null,
): Promise<PartyFacts> {
  const resolution = partyId
    ? await resolvePartyById(businessId, partyId)
    : await resolveParty(businessId, name, side);
  const empty = { total: 0, authoritative: 0, declared: 0, unverified: 0, verifiedValue: 0 };
  if (resolution.status !== "resolved") return { resolution, evidence: empty };

  const row = await one<{
    total: number;
    authoritative: number;
    declared: number;
    unverified: number;
    verified_value: number;
  }>(
    `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN verification_authority = 'authoritative'
          AND verification_status IN ('matched','successful') THEN 1 ELSE 0 END), 0) AS authoritative,
        COALESCE(SUM(CASE WHEN verification_status IN ('pending','needs_review','unmatched')
          OR verification_authority IN ('declared','documentary') THEN 1 ELSE 0 END), 0) AS declared,
        COALESCE(SUM(CASE WHEN verification_status = 'unverified'
          AND verification_authority = 'none' THEN 1 ELSE 0 END), 0) AS unverified,
        COALESCE(SUM(CASE WHEN verification_authority = 'authoritative'
          THEN amount_minor ELSE 0 END), 0) AS verified_value
       FROM transactions
       WHERE business_id = ? AND party_id = ? AND status <> 'draft'`,
    [businessId, resolution.party.id],
  );

  if (!row) return { resolution, evidence: empty };
  return {
    resolution,
    evidence: {
      total: Number(row.total),
      authoritative: Number(row.authoritative),
      declared: Number(row.declared),
      unverified: Number(row.unverified),
      verifiedValue: Number(row.verified_value),
    },
  };
}

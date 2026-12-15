/**
 * Short-lived conversation context for Ledger AI.
 *
 * This is the foundation only. It remembers what the last few questions were
 * about, so "and last month?" can reuse the intent. It does not add a new
 * capability, and it never changes an answer on its own.
 *
 * What is stored: the question, the intent, the range, and the party words.
 * What is never stored: a balance, an amount, a statement line, a narration, an
 * account number or a bank password.
 *
 * The state is sealed with HMAC-SHA256 and bound to three values: the session,
 * the user and the business. A state from another session, user or business is
 * refused, even if the signature is valid. Expiry is checked on every read, so
 * an abandoned conversation cannot come back.
 *
 * There is no schema change here. The `sessions` table holds authentication
 * records and has no column for this, so the sealed value travels in its own
 * HttpOnly cookie. Server-side storage needs its own approved migration.
 */

import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isPlanIdentifier, type PlanIntent, type PlanRange, type QueryPlan } from "./plan";

export const CONTEXT_COOKIE = "khata_ai_context";
/** A conversation is dropped after this long without a question. */
export const CONTEXT_IDLE_MS = 30 * 60 * 1000;
/** No conversation outlives this, however active it is. */
export const CONTEXT_HARD_MS = 2 * 60 * 60 * 1000;
/** Ten turns are enough for "and last month?" and are cheap to carry. */
export const CONTEXT_MAX_TURNS = 10;
/**
 * The sealed value must fit one browser cookie. Browsers keep about 4 KB per
 * cookie, including the name and attributes, so the value is capped below that.
 * A value over the cap is ignored on read, never half-read.
 */
export const CONTEXT_MAX_BYTES = 3_800;

export interface ContextBinding {
  sessionId: string;
  userId: string;
  businessId: string;
}

export interface ContextTurn {
  question: string;
  intent: PlanIntent;
  range: PlanRange;
  partyText: string | null;
  at: number;
  /**
   * The whole plan, so a follow-up keeps the amount, the filters and the side.
   * Optional for a turn sealed by an older build.
   */
  plan?: QueryPlan;
}

export interface ContextState {
  v: 1;
  sessionId: string;
  userId: string;
  businessId: string;
  openedAt: number;
  lastAt: number;
  turns: ContextTurn[];
}

let fallbackSecret: Buffer | null = null;

/**
 * The signing key.
 *
 * A configured secret is used when it exists. Without one, a per-process random
 * key is used: context then does not survive a restart or reach another Worker
 * instance. That is a loss of convenience, never a loss of safety, and it is
 * why no secret has to be invented for a developer machine.
 */
function secret(): Buffer {
  const configured =
    process.env.KHATA_AI_CONTEXT_SECRET?.trim() || process.env.KHATA_OTP_PEPPER?.trim();
  if (configured) {
    return createHash("sha256").update(`khata-ai-context:${configured}`).digest();
  }
  if (!fallbackSecret) fallbackSecret = randomBytes(32);
  return fallbackSecret;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/**
 * Seals one state into a cookie value. Pure.
 *
 * The oldest turns are dropped until the value fits the cookie cap. The newest
 * turn always survives, so a follow-up still works; only deep history is lost.
 */
export function sealContext(state: ContextState): string {
  let turns = state.turns.map(safeTurn);
  for (;;) {
    const payload = Buffer.from(JSON.stringify({ ...state, turns }), "utf8").toString("base64url");
    const value = `${payload}.${sign(payload)}`;
    if (Buffer.byteLength(value, "utf8") <= CONTEXT_MAX_BYTES || turns.length === 0) {
      return value;
    }
    turns = turns.slice(1);
  }
}

function sameBinding(state: ContextState, binding: ContextBinding): boolean {
  return (
    state.sessionId === binding.sessionId &&
    state.userId === binding.userId &&
    state.businessId === binding.businessId
  );
}

/**
 * Puts one stored plan inside the field limits.
 *
 * A huge or malformed account or category id is replaced with null. The turn
 * and every other field stay, so one bad id cannot cost the whole conversation.
 * A valid id is kept exactly as it was.
 */
function safePlan(plan: QueryPlan): QueryPlan {
  const filters = (plan as { filters?: unknown }).filters;
  if (!filters || typeof filters !== "object") return plan;
  const typed = filters as QueryPlan["filters"];
  const accountId = isPlanIdentifier(typed.accountId) ? typed.accountId : null;
  const categoryId = isPlanIdentifier(typed.categoryId) ? typed.categoryId : null;
  if (accountId === typed.accountId && categoryId === typed.categoryId) return plan;
  return { ...plan, filters: { ...typed, accountId, categoryId } };
}

function safeTurn(turn: ContextTurn): ContextTurn {
  if (!turn.plan) return turn;
  const plan = safePlan(turn.plan);
  return plan === turn.plan ? turn : { ...turn, plan };
}

function isRange(value: unknown): value is PlanRange {
  if (!value || typeof value !== "object") return false;
  const range = value as Record<string, unknown>;
  if (range.kind === "preset") return typeof range.preset === "string";
  if (range.kind === "last_days") return typeof range.days === "number" && Number.isInteger(range.days);
  if (range.kind === "custom") {
    return (
      typeof range.from === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(range.from) &&
      typeof range.to === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(range.to)
    );
  }
  return false;
}

/**
 * Opens one cookie value, or returns null.
 *
 * Every refusal is the same null. The caller cannot tell a tampered value from
 * an expired one, which is the correct amount of information to give a browser.
 */
export function openContext(
  raw: string | null | undefined,
  binding: ContextBinding,
  now: number = Date.now(),
): ContextState | null {
  if (!raw || raw.length > CONTEXT_MAX_BYTES) return null;
  const [payload, signature, extra] = raw.split(".");
  if (!payload || !signature || extra !== undefined) return null;

  const expected = sign(payload);
  const given = Buffer.from(signature, "utf8");
  const wanted = Buffer.from(expected, "utf8");
  if (given.length !== wanted.length) return null;
  if (!timingSafeEqual(given, wanted)) return null;

  let state: ContextState;
  try {
    state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as ContextState;
  } catch {
    return null;
  }

  if (!state || state.v !== 1) return null;
  if (typeof state.openedAt !== "number" || typeof state.lastAt !== "number") return null;
  if (!Array.isArray(state.turns)) return null;
  if (!sameBinding(state, binding)) return null;
  if (!Number.isFinite(now)) return null;
  if (state.lastAt > now + 60_000) return null;
  if (now - state.lastAt > CONTEXT_IDLE_MS) return null;
  if (now - state.openedAt > CONTEXT_HARD_MS) return null;

  const turns = state.turns
    .filter(
      (turn) =>
        turn &&
        typeof turn.question === "string" &&
        typeof turn.at === "number" &&
        isRange(turn.range) &&
        typeof turn.intent === "string",
    )
    .slice(-CONTEXT_MAX_TURNS)
    .map((turn) => {
      const stored = (turn as { plan?: unknown }).plan;
      const plan =
        stored &&
        typeof stored === "object" &&
        typeof (stored as QueryPlan).intent === "string" &&
        isRange((stored as QueryPlan).range)
          ? safePlan(stored as QueryPlan)
          : undefined;
      return {
        question: turn.question.slice(0, 240),
        intent: turn.intent,
        range: turn.range,
        partyText: typeof turn.partyText === "string" ? turn.partyText.slice(0, 80) : null,
        at: turn.at,
        ...(plan ? { plan } : {}),
      };
    });

  return {
    v: 1,
    sessionId: state.sessionId,
    userId: state.userId,
    businessId: state.businessId,
    openedAt: state.openedAt,
    lastAt: state.lastAt,
    turns,
  };
}

/** The plan of the last answered turn, if any. */
export function lastPlan(state: ContextState | null): QueryPlan | null {
  const turn = state?.turns[state.turns.length - 1];
  if (!turn) return null;
  // A stored plan keeps the amount, the filters and the side, so "and above
  // 5000?" still means what the previous question meant.
  if (turn.plan) {
    return {
      ...turn.plan,
      version: 1,
      range: turn.range,
      party: {
        ...turn.plan.party,
        text: turn.partyText ?? turn.plan.party.text,
      },
    };
  }
  // A turn from an older build keeps only the fields it stored.
  return {
    version: 1,
    intent: turn.intent,
    focus: "balance",
    range: turn.range,
    compareTo: null,
    party: { text: turn.partyText, partyId: null, side: "customer" },
    amount: { minor: null, toMinor: null, relation: "none" },
    reference: null,
    filters: {
      status: "posted",
      verification: "any",
      source: "any",
      type: "any",
      accountId: null,
      categoryId: null,
      limit: 20,
    },
    confidence: 0.8,
    source: "rules",
  };
}

/** Appends one turn and drops the oldest beyond the cap. Pure. */
export function appendTurn(
  previous: ContextState | null,
  binding: ContextBinding,
  turn: ContextTurn,
  now: number = Date.now(),
): ContextState {
  const base: ContextState = {
    v: 1,
    sessionId: binding.sessionId,
    userId: binding.userId,
    businessId: binding.businessId,
    openedAt: previous?.openedAt ?? now,
    lastAt: now,
    turns: previous ? previous.turns : [],
  };
  return {
    ...base,
    lastAt: now,
    turns: [...base.turns, turn].slice(-CONTEXT_MAX_TURNS),
  };
}

/** The turn a plan becomes when the answer is shown. */
export function turnFromPlan(question: string, plan: QueryPlan, now: number = Date.now()): ContextTurn {
  return {
    question: question.slice(0, 240),
    intent: plan.intent,
    range: plan.range,
    partyText: plan.party.text,
    at: now,
    plan,
  };
}

/** True when this plan is worth remembering for a follow-up. */
export function rememberable(plan: QueryPlan): boolean {
  return plan.intent !== "greeting" && plan.intent !== "record" && plan.intent !== "unknown";
}

/**
 * Ledger App AI service — suggestions only.
 *
 * The deterministic ledger is the authority. Nothing in this file can post,
 * edit, reverse or reconcile a transaction, and nothing in the financial path
 * imports it. It accepts short narration text and returns *hints* that a person
 * confirms in the review screen:
 *
 *   category   one of the business's own category names, or nothing
 *   party      a name that already exists in the business, or a name printed in
 *              the narration. A name the model invents is discarded.
 *   note       a short plain-language explanation
 *
 * A hint that does not pass validation is dropped. An AI outage returns
 * `unavailable` and the caller carries on with fixed rules.
 */

import "server-only";

import { callAi, parseJsonReply, type AiResult } from "./client";
import {
  aiConfigured,
  loadAiContext,
  resolveAiConfig,
  type AiBinding,
  type AiConfig,
} from "./config";

export const CONNECTIVITY_PROMPT = "Reply with exactly: LEDGER_AI_CONNECTED";
export const CONNECTIVITY_ANSWER = "LEDGER_AI_CONNECTED";

export interface ConnectivityOutcome {
  ok: boolean;
  mode: "binding" | "rest" | "unconfigured";
  model: string;
  gateway: string;
  text?: string;
  reason?: string;
  detail?: string;
  status?: number;
  requestId?: string;
  /** Field names of the reply, for operator diagnosis only. */
  shape?: Record<string, unknown>;
}

/**
 * The harmless test. It sends one short sentence and checks the exact reply.
 * It is never called automatically; only `qa/ai-connectivity.cjs --live` and a
 * future admin screen call it.
 */
export async function checkConnectivity(
  deps: {
    config?: AiConfig;
    binding?: AiBinding | null;
    fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
    /** Operator diagnostics only; see `callAi`. */
    includeProviderError?: boolean;
    includeShape?: boolean;
  } = {},
): Promise<ConnectivityOutcome> {
  let config = deps.config;
  let binding = deps.binding ?? null;
  if (!config) {
    const context = await loadAiContext();
    binding = binding ?? context.binding;
    config = resolveAiConfig({ env: context.env, binding });
  }

  if (config.mode === "unconfigured") {
    return {
      ok: false,
      mode: "unconfigured",
      model: config.model,
      gateway: config.gatewayId,
      reason: config.reason,
    };
  }

  const result = await callAi(
    config,
    {
      messages: [
        {
          role: "system",
          content: "You are a connection test. Follow the instruction exactly.",
        },
        { role: "user", content: CONNECTIVITY_PROMPT },
      ],
      // A reasoning model spends tokens before it answers, so a very small cap
      // can return an empty message. This is a cap, not a target.
      maxTokens: 200,
      temperature: 0,
    },
    {
      binding,
      fetchImpl: deps.fetchImpl,
      includeProviderError: deps.includeProviderError,
      includeShape: deps.includeShape,
    },
  );

  return {
    ...outcomeFrom(config, result),
    text: result.ok ? result.text : undefined,
    requestId: result.requestId,
    shape: result.shape,
  };
}

function outcomeFrom(config: AiConfig, result: AiResult): ConnectivityOutcome {
  const base = {
    mode: config.mode,
    model: config.model,
    gateway: config.gatewayId,
  };
  if (result.ok) return { ...base, ok: true, text: result.text };
  return {
    ...base,
    ok: false,
    reason: result.reason,
    detail: result.detail,
    status: result.status,
    requestId: result.requestId,
  };
}

export type SuggestionFailure =
  | "not_configured"
  | "invalid_input"
  | "timeout"
  | "http_error"
  | "network_error"
  | "bad_response"
  | "unavailable";

export interface LedgerSuggestion {
  category: string | null;
  party: string | null;
  note: string;
}

export type SuggestionResult =
  | { ok: true; suggestion: LedgerSuggestion; model: string }
  | { ok: false; reason: SuggestionFailure };

export interface SuggestionInput {
  /** One narration line, already reduced by the caller. Never a whole statement. */
  narration: string;
  /** The business's own category names. Anything else is discarded. */
  categories: string[];
  /** The business's own party names. */
  parties: string[];
  direction?: "credit" | "debit";
}

const MAX_NARRATION = 400;
const MAX_NOTE = 240;

function normalise(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Removes identifiers a model does not need: e-mail addresses, long digit runs
 * and UPI handles. The caller should pass a narration that already excludes an
 * amount; this is the second guard.
 */
export function minimiseNarration(narration: string): string {
  return narration
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/\b\d{9,}\b/g, "[number]")
    .replace(/\b[a-z0-9._-]{2,}@[a-z]{2,}\b/gi, "[upi]")
    .slice(0, MAX_NARRATION);
}

/**
 * Keeps only a category the business owns, a party that exists or is printed in
 * the narration, and a short note. Amounts and dates are not fields, so a model
 * reply cannot introduce one.
 */
export function sanitiseSuggestion(
  raw: Record<string, unknown> | null,
  input: SuggestionInput,
): LedgerSuggestion | null {
  if (!raw) return null;

  let category: string | null = null;
  if (typeof raw.category === "string") {
    const wanted = normalise(raw.category);
    category = input.categories.find((name) => normalise(name) === wanted) ?? null;
  }

  let party: string | null = null;
  if (typeof raw.party === "string") {
    const candidate = raw.party.trim().slice(0, 80);
    if (candidate.length >= 2) {
      const wanted = normalise(candidate);
      const existing = input.parties.find((name) => normalise(name) === wanted);
      if (existing) party = existing;
      else if (normalise(minimiseNarration(input.narration)).includes(wanted)) {
        // A new name is allowed only when it is printed in the narration.
        party = candidate;
      }
    }
  }

  const note = typeof raw.note === "string" ? raw.note.trim().slice(0, MAX_NOTE) : "";
  if (!category && !party && !note) return null;
  return { category, party, note };
}

/**
 * Asks for one suggestion. Callers must treat `ok: false` as "use fixed rules".
 * `deps` exists for the QA harness; production passes nothing.
 */
export async function suggestForNarration(
  input: SuggestionInput,
  deps: {
    config?: AiConfig;
    binding?: AiBinding | null;
    fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
): Promise<SuggestionResult> {
  const narration = minimiseNarration(input.narration);
  if (!narration.trim()) return { ok: false, reason: "invalid_input" };

  let resolved: AiConfig | undefined = deps.config;
  let binding: AiBinding | null = deps.binding ?? null;
  if (!resolved) {
    const context = await loadAiContext();
    binding = binding ?? context.binding;
    resolved = resolveAiConfig({ env: context.env, binding });
  }
  if (!aiConfigured(resolved)) return { ok: false, reason: "not_configured" };

  const categories = input.categories.slice(0, 60).map((name) => name.slice(0, 60));
  const parties = input.parties.slice(0, 60).map((name) => name.slice(0, 60));

  const result = await callAi(
    resolved,
    {
      messages: [
        {
          role: "system",
          content:
            "You help a small Indian business label one bank narration. " +
            "You never state an amount, a date, a balance or a debit/credit direction. " +
            "Reply with JSON only: " +
            '{"category":string|null,"party":string|null,"note":string}. ' +
            "category must be exactly one of the provided category names, else null. " +
            "party must be one of the provided party names, or a name that appears word for word " +
            "in the narration, else null. Never guess. Keep note under 25 words.",
        },
        {
          role: "user",
          content: JSON.stringify({
            direction: input.direction ?? "unknown",
            narration,
            categories,
            parties,
          }),
        },
      ],
      maxTokens: 160,
      temperature: 0,
    },
    { binding, fetchImpl: deps.fetchImpl },
  );

  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason === "not_configured" ? "not_configured" : "unavailable",
    };
  }

  const suggestion = sanitiseSuggestion(parseJsonReply(result.text), {
    narration,
    categories,
    parties,
    direction: input.direction,
  });
  if (!suggestion) return { ok: false, reason: "bad_response" };
  return { ok: true, suggestion, model: result.model };
}

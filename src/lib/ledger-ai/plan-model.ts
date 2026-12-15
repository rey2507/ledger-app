/**
 * The model fallback for a Ledger AI question.
 *
 * The model is asked for one thing: a JSON QueryPlan. It is not asked for an
 * answer, a figure, a query or a name from the ledger. Its reply goes through
 * `validateQueryPlan`, and anything unexpected is thrown away.
 *
 * This runs only when the rules could not read the question. It never runs for
 * a greeting, a write request or a question the rules already answered. When it
 * fails, the caller shows the fixed sentence, so an AI outage costs nothing.
 */

import "server-only";

import { callAi, parseJsonReply } from "../ai/client";
import {
  aiConfigured,
  loadAiContext,
  resolveAiConfig,
  type AiBinding,
  type AiConfig,
  type AiEnv,
} from "../ai/config";
import { validateQueryPlan, type PlanResult } from "./plan";

export type PlanModelDeps = {
  config?: AiConfig;
  binding?: AiBinding | null;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  env?: AiEnv;
  /** Claims a provider slot. Called only when a call is about to be sent. */
  beforeCall?: () => Promise<boolean>;
};

const SCHEMA_HINT = `{
  "version": 1,
  "intent": one of "received","spent","profit","receivable","payable","balances","biggest_expenses","compare","pending","summary","verification","party","record","greeting","search_transactions","unmatched_payments","duplicate_candidates","suggest_classification","explain_reconciliation",
  "focus": "balance" or "verification",
  "range": {"kind":"preset","preset":"today|yesterday|week|last_week|month|last_month|year|all|default"} or {"kind":"custom","from":"YYYY-MM-DD","to":"YYYY-MM-DD"} or {"kind":"last_days","days":1-366},
  "compareTo": null,
  "party": {"text": string or null, "partyId": null, "side": "customer|supplier|either"},
  "amount": {"minor": integer paise or null, "toMinor": null, "relation": "exact|at_least|at_most|between|none"},
  "reference": string or null,
  "filters": {"status":"posted|any","verification":"any|authoritative|unverified","source":"any|statement|sms|manual","type":"any|money_in|money_out|income|expense|credit_sale|credit_purchase|transfer","accountId":null,"categoryId":null,"limit":1-50},
  "confidence": 0 to 1,
  "source": "model"
}`;

const SYSTEM_PROMPT =
  `You turn one question about an Indian small-business ledger into one JSON object. ` +
  `Reply with the JSON object only. No markdown, no explanation. ` +
  `Use only this shape: ${SCHEMA_HINT}. ` +
  `Never invent a person, an amount, a date, an account or a category. ` +
  `If the question does not name a period, use {"kind":"preset","preset":"default"}. ` +
  `If the question names a person, put the name in party.text and leave party.partyId null. ` +
  `You cannot read the ledger. You cannot record, edit, match or delete anything. ` +
  `A question that asks to record something has intent "record".`;

/**
 * One model call, one validated plan.
 *
 * `deps` exists so the offline suite can prove the request shape and every
 * failure path without a network call.
 */
export async function planFromModel(
  input: { question: string; today: string; language: string },
  deps: PlanModelDeps = {},
): Promise<PlanResult> {
  let config = deps.config;
  if (!config) {
    const context = await loadAiContext();
    config = resolveAiConfig({ env: { ...context.env, ...(deps.env ?? {}) }, binding: deps.binding ?? context.binding });
  }
  if (!aiConfigured(config)) {
    return { ok: false, reason: "unknown", detail: "model_unconfigured" };
  }
  if (deps.beforeCall && !(await deps.beforeCall())) {
    return { ok: false, reason: "unknown", detail: "budget" };
  }

  const result = await callAi(
    config,
    {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: JSON.stringify({
            question: input.question.slice(0, 400),
            today: input.today,
            language: input.language.slice(0, 16),
          }),
        },
      ],
      maxTokens: 600,
      temperature: 0,
    },
    { binding: deps.binding ?? null, fetchImpl: deps.fetchImpl },
  );
  if (!result.ok) return { ok: false, reason: "unknown", detail: result.reason };

  const parsed = parseJsonReply(result.text);
  if (!parsed) return { ok: false, reason: "invalid", detail: "not_json" };

  // Two fields are not the model's to choose. The version is fixed, and a party
  // id must come from this business's resolver, never from a model.
  const candidate: Record<string, unknown> = {
    ...parsed,
    version: 1,
    source: "model",
  };
  const party = parsed.party;
  if (party && typeof party === "object" && !Array.isArray(party)) {
    candidate.party = { ...(party as Record<string, unknown>), partyId: null };
  }

  return validateQueryPlan(candidate, input.today);
}

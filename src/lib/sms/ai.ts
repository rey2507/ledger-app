/**
 * Optional AI interpretation for ambiguous bank messages.
 *
 * The deterministic parser is always the source of the amount, direction, date
 * and references. This module may add only a *suggestion* for the parts a parser
 * cannot know: whether a payment looks business or personal, and a tidier
 * counterparty name. It cannot change a number, and its output is rejected
 * unless it is consistent with the message.
 *
 * It is off unless all of the following are true:
 *   - KHATA_SMS_AI_ENABLED=1 on the server,
 *   - an API key is configured for the endpoint,
 *   - the device's owner has given explicit remote-AI consent.
 *
 * The request contains only derived fields and a minimised narration; it never
 * contains the sender's full inbox, a device token, or the business's ledger.
 */

import "server-only";

import type { ParsedSms } from "./parse";
import { normaliseMerchantName } from "./parse";

export const AI_PROVIDER = "Freebuff AI (OpenAI-compatible)";
const DEFAULT_ENDPOINT = "https://freebuff.com/api/v1/paid/chat/completions";
/**
 * Verified against https://freebuff.com/api/v1/paid/models on 2026-12-04.
 * Model ids are retired regularly, so this is overridable with
 * KHATA_SMS_AI_MODEL and the audit must re-check the catalogue before enabling.
 */
const DEFAULT_MODEL = "deepseek-v4-flash";
const MAX_OUTPUT_TOKENS = 200;

export interface AiSuggestion {
  businessClassification: "business" | "personal" | "unknown";
  counterpartyName: string | null;
  note: string;
}

export interface AiInput {
  parsed: ParsedSms;
  businessName: string;
  consent: boolean;
}

type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function aiEndpoint(env: Env = process.env): string {
  return env.KHATA_SMS_AI_ENDPOINT?.trim() || DEFAULT_ENDPOINT;
}

export function aiConfigured(env: Env = process.env): boolean {
  const endpoint = aiEndpoint(env);
  // Plain HTTP is refused: the key and the message fields must not travel in
  // clear text. The Freebuff-compatible endpoint is the default; an operator may
  // point KHATA_SMS_AI_ENDPOINT at another OpenAI-compatible HTTPS endpoint.
  return (
    env.KHATA_SMS_AI_ENABLED === "1" &&
    !!env.OPENAI_API_KEY?.trim() &&
    endpoint.startsWith("https://") &&
    !endpoint.includes("@")
  );
}

/**
 * Removes identifiers before a remote request: long digit runs (account/UTR),
 * e-mail-like strings, and the last four digits of an account hint.
 */
export function minimiseNarration(parsed: ParsedSms): string {
  let text = parsed.narration
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/\b\d{9,}\b/g, "[number]");
  if (parsed.accountHint) {
    // Bank messages print the hint as "XX1234" without a word boundary inside it.
    text = text.split(parsed.accountHint).join("[account]");
  }
  return text.slice(0, 400);
}

/** Validates a model response. Anything not provable from the message is dropped. */
export function sanitiseAiSuggestion(raw: unknown, parsed: ParsedSms): AiSuggestion | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  // Only these three fields are ever read. An amount, date, direction or
  // reference in the response is ignored; there is no code path that could
  // apply one to the parse, the event or the ledger.

  const classification = value.businessClassification;
  const businessClassification =
    classification === "business" || classification === "personal" || classification === "unknown"
      ? classification
      : "unknown";

  let counterpartyName: string | null = null;
  if (typeof value.counterpartyName === "string") {
    const candidate = value.counterpartyName.trim().slice(0, 60);
    // A name the message does not contain is a hallucination, not a match.
    if (candidate.length >= 2) {
      const haystack = normaliseMerchantName(parsed.narration);
      const needle = normaliseMerchantName(candidate);
      if (needle && haystack.includes(needle)) counterpartyName = candidate;
    }
  }

  const note = typeof value.note === "string" ? value.note.trim().slice(0, 240) : "";
  if (businessClassification === "unknown" && !counterpartyName && !note) return null;
  return { businessClassification, counterpartyName, note };
}

export async function interpretAmbiguity(
  input: AiInput,
  deps: { env?: Env; fetchImpl?: FetchLike } = {},
): Promise<AiSuggestion | null> {
  const env = deps.env ?? process.env;
  if (!input.consent || !aiConfigured(env)) return null;

  const endpoint = aiEndpoint(env);
  const model = env.KHATA_SMS_AI_MODEL?.trim() || DEFAULT_MODEL;
  const doFetch = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);

  try {
    const response = await doFetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.OPENAI_API_KEY!.trim()}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You classify Indian bank transaction SMS for a small-business ledger. " +
              "You never calculate amounts or dates. Reply with JSON only: " +
              '{"businessClassification":"business|personal|unknown","counterpartyName":string|null,"note":string}. ' +
              "Use the counterparty name only if it appears verbatim in the message. " +
              "Never guess a customer or supplier. Never treat a bank notification as proof of payment.",
          },
          {
            role: "user",
            content: JSON.stringify({
              businessName: input.businessName.slice(0, 80),
              direction: input.parsed.direction,
              bank: input.parsed.bankCode,
              counterpartyVpa: input.parsed.counterpartyVpa,
              counterpartyName: input.parsed.counterpartyName,
              narration: minimiseNarration(input.parsed),
            }),
          },
        ],
      }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content) as unknown;
    return sanitiseAiSuggestion(parsed, input.parsed);
  } catch {
    // An AI outage must never block ingesting a message. The deterministic
    // result is already stored; the event simply stays for review.
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

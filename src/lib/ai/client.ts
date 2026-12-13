/**
 * The one place the Ledger App talks to Cloudflare AI.
 *
 * Rules this module keeps:
 *   - a request must be small, plain text messages; no file, no PDF, no ledger;
 *   - a timeout always applies, so an AI outage cannot hold a request open;
 *   - a failure is a typed value, never a thrown exception in normal use;
 *   - a failure detail carries a short code and an HTTP status only. The prompt,
 *     the reply and the token are never logged or echoed;
 *   - the reply is text. This module cannot write to the ledger and no caller in
 *     the financial path imports it.
 */

import "server-only";

import {
  MAX_INPUT_CHARS,
  MAX_OUTPUT_TOKENS,
  type AiBinding,
  type AiConfig,
} from "./config";

export const AI_API_BASE = "https://api.cloudflare.com/client/v4";

export type AiRole = "system" | "user" | "assistant";

export interface AiMessage {
  role: AiRole;
  content: string;
}

export interface AiRequest {
  messages: AiMessage[];
  maxTokens?: number;
  temperature?: number;
}

export type AiFailureReason =
  | "not_configured"
  | "invalid_input"
  | "timeout"
  | "http_error"
  | "network_error"
  | "bad_response";

export type AiResult =
  | {
      ok: true;
      text: string;
      model: string;
      gateway: string;
      mode: "binding" | "rest";
      /** Gateway request id or Cloudflare ray id, when the provider sends one. */
      requestId?: string;
      /** Field names and lengths of the reply. Operator diagnostics only. */
      shape?: Record<string, unknown>;
    }
  | {
      ok: false;
      reason: AiFailureReason;
      /** A short code such as `http_401`, never a provider body. */
      detail?: string;
      status?: number;
      requestId?: string;
      /** Field names of the reply. Operator diagnostics only. */
      shape?: Record<string, unknown>;
    };

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const ROLES: AiRole[] = ["system", "user", "assistant"];

/** True when the messages are small, well formed and free of control bytes. */
export function validAiRequest(request: AiRequest): boolean {
  if (!Array.isArray(request.messages) || request.messages.length === 0) return false;
  if (request.messages.length > 8) return false;
  let total = 0;
  for (const message of request.messages) {
    if (!message || !ROLES.includes(message.role)) return false;
    if (typeof message.content !== "string") return false;
    if (!message.content.trim()) return false;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message.content)) return false;
    total += message.content.length;
  }
  return total <= MAX_INPUT_CHARS;
}

/** Reads the text out of the two shapes Workers AI returns. */
export function extractAiText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const outer = payload as Record<string, unknown>;
  const body =
    outer.result && typeof outer.result === "object"
      ? (outer.result as Record<string, unknown>)
      : outer;

  if (typeof body.response === "string" && body.response.trim()) return body.response;
  if (typeof body.text === "string" && body.text.trim()) return body.text;

  const choices = body.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const message = first?.message as Record<string, unknown> | undefined;
    if (typeof message?.content === "string" && message.content.trim()) return message.content;
    if (typeof first?.text === "string" && first.text.trim()) return first.text;
  }
  return null;
}

function restUrl(config: Extract<AiConfig, { mode: "rest" }>): string {
  return `${AI_API_BASE}/accounts/${config.accountId}/ai/run/${config.model}`;
}

/**
 * Sends one request and returns a typed result.
 *
 * `deps.fetchImpl` and `deps.binding` exist so the QA harness can prove the
 * request shape and the timeout without a network call.
 */
export async function callAi(
  config: AiConfig,
  request: AiRequest,
  deps: {
    fetchImpl?: FetchLike;
    binding?: AiBinding | null;
          /**
     * Operator diagnostics only. Adds the provider's error code and message to
     * `detail`, so a gateway-auth requirement can be told apart from a bad key.
     * Never used on a normal call and never written to a log.
     */
    includeProviderError?: boolean;
    /** Operator diagnostics only: the field names of the reply, never its text. */
    includeShape?: boolean;
  } = {},
): Promise<AiResult> {
  if (config.mode === "unconfigured") return { ok: false, reason: "not_configured" };
  if (!validAiRequest(request)) return { ok: false, reason: "invalid_input" };

  const maxTokens = Math.min(
    Math.max(Math.floor(request.maxTokens ?? MAX_OUTPUT_TOKENS), 1),
    MAX_OUTPUT_TOKENS,
  );
  const body = {
    messages: request.messages,
    max_tokens: maxTokens,
    temperature: request.temperature ?? 0,
    stream: false,
  };
  const gateway = { id: config.gatewayId, skipCache: true };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    let payload: unknown;
    if (config.mode === "binding") {
      const binding = deps.binding ?? null;
      if (!binding) return { ok: false, reason: "not_configured" };
      payload = await binding.run(config.model, body, { gateway });
    } else {
      const doFetch = deps.fetchImpl ?? fetch;
      const response = await doFetch(restUrl(config), {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.token}`,
          "cf-aig-gateway-id": config.gatewayId,
        },
        body: JSON.stringify(body),
      });
      const requestId =
        response.headers.get("cf-aig-request-id") ?? response.headers.get("cf-ray") ?? undefined;
      if (!response.ok) {
        const detail = deps.includeProviderError
          ? await providerError(response, config)
          : `http_${response.status}`;
        return {
          ok: false,
          reason: "http_error",
          status: response.status,
          detail,
          requestId,
        };
      }
      payload = (await response.json()) as unknown;
      const shape = deps.includeShape ? replyShape(payload) : undefined;
      const text = extractAiText(payload);
      if (!text) {
        return { ok: false, reason: "bad_response", detail: "no_content", requestId, shape };
      }
      return {
        ok: true,
        text: text.trim(),
        model: config.model,
        gateway: config.gatewayId,
        mode: config.mode,
        requestId,
        shape,
      };
    }

    const text = extractAiText(payload);
    if (!text) return { ok: false, reason: "bad_response", detail: "no_content" };
    return {
      ok: true,
      text: text.trim(),
      model: config.model,
      gateway: config.gatewayId,
      mode: config.mode,
    };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, reason: "timeout", detail: "aborted" };
    }
    // The error message can contain a URL. It is reduced to a category here.
    const name = error instanceof Error ? error.name : "unknown";
    return { ok: false, reason: "network_error", detail: name.slice(0, 40) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads a provider error without echoing the request.
 *
 * Cloudflare answers `{success:false, errors:[{code,message}]}`. The numeric code
 * and a bounded message are what separate "token lacks Workers AI permission"
 * from "gateway requires its own token". Neither can contain the API token, and
 * the result is cut short so a body cannot become a log sink.
 */
async function providerError(
  response: Response,
  config: Extract<AiConfig, { mode: "rest" }>,
): Promise<string> {
  const base = `http_${response.status}`;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return base;
  }
  const errors = (body as { errors?: unknown })?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return base;
  const first = errors[0] as { code?: unknown; message?: unknown };
  const code = typeof first?.code === "number" ? ` code=${first.code}` : "";
  const message =
    typeof first?.message === "string" ? ` ${first.message.replace(/\s+/g, " ").slice(0, 120)}` : "";
  // The token never reaches the body, but a mistaken inclusion would still be
  // stripped here rather than trusted.
  const safe = `${base}${code}${message}`.split(config.token).join("[redacted]");
  return safe.slice(0, 160);
}

/**
 * Describes the reply without copying it.
 *
 * A `bad_response` is otherwise undiagnosable from outside: an empty `content`
 * with a populated reasoning field is a different problem from a reply in an
 * unknown shape. Names and lengths are enough, and carry no model output.
 */
function replyShape(payload: unknown): Record<string, unknown> {
  const outer = (payload ?? {}) as Record<string, unknown>;
  const inner = (
    outer.result && typeof outer.result === "object" ? outer.result : outer
  ) as Record<string, unknown>;
  const choices = Array.isArray(inner.choices) ? inner.choices : null;
  const first = (choices?.[0] ?? {}) as Record<string, unknown>;
  const message = (first.message ?? {}) as Record<string, unknown>;
  const length = (value: unknown) => (typeof value === "string" ? value.length : null);
  return {
    top: Object.keys(outer).slice(0, 12),
    result: Object.keys(inner).slice(0, 12),
    choices: choices ? choices.length : 0,
    messageKeys: Object.keys(message).slice(0, 12),
    response: length(inner.response),
    text: length(inner.text),
    content: length(message.content),
    reasoning: length(message.reasoning_content ?? message.reasoning),
    finish: typeof first.finish_reason === "string" ? first.finish_reason : null,
    usage: inner.usage ?? null,
  };
}

/** The text of a model reply that is expected to be one JSON object. */
export function parseJsonReply(text: string): Record<string, unknown> | null {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    const value = JSON.parse(cleaned) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

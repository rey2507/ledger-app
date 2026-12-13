/**
 * Configuration for the optional Cloudflare AI connection.
 *
 * Two ways to reach Workers AI exist, and this module picks between them:
 *
 *   binding  the Worker has an `AI` binding (`env.AI`). No runtime API token is
 *            needed; Cloudflare authenticates the Worker itself.
 *   rest     no binding is available, so the server calls
 *            `api.cloudflare.com/client/v4/accounts/{id}/ai/run/{model}` with a
 *            scoped API token and routes through AI Gateway with the
 *            `cf-aig-gateway-id` header.
 *
 * The published Ledger App runs on Workers through Freebuff Sites, whose
 * deployment pipeline attaches only D1 and R2 bindings. There is therefore no
 * `AI` binding to use today, and the REST path is the one that works. If an
 * `AI` binding is added later, this module prefers it automatically and the
 * token variables become unnecessary.
 *
 * Nothing here is imported by browser code: the file is marked `server-only`.
 */

import "server-only";

/** The gateway the owner created in the Cloudflare dashboard. */
export const DEFAULT_GATEWAY_ID = "ledger-app";

/**
 * Fast, multilingual, JSON-capable, with zero data retention.
 * Verified against the Workers AI catalogue: "@cf/zai-org/glm-4.7-flash" on
 * 2026-12-13. Model ids are retired, so `KHATA_AI_MODEL` overrides this.
 */
export const DEFAULT_MODEL = "@cf/zai-org/glm-4.7-flash";

export const DEFAULT_TIMEOUT_MS = 12_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 30_000;

/** One request may carry this much text in total. Statements are never sent whole. */
export const MAX_INPUT_CHARS = 2_000;
export const MAX_OUTPUT_TOKENS = 1_500;

export type AiEnv = Record<string, string | undefined>;

/** The shape of the Workers AI binding. Only `run` is used. */
export interface AiBinding {
  run(
    model: string,
    inputs: unknown,
    options?: { gateway?: { id: string; skipCache?: boolean } },
  ): Promise<unknown>;
}

export type AiUnconfiguredReason =
  | "invalid_gateway_id"
  | "invalid_model"
  | "missing_credentials"
  | "invalid_account_id";

export type AiConfig =
  | { mode: "binding"; gatewayId: string; model: string; timeoutMs: number }
  | {
      mode: "rest";
      gatewayId: string;
      model: string;
      timeoutMs: number;
      accountId: string;
      token: string;
    }
  | {
      mode: "unconfigured";
      reason: AiUnconfiguredReason;
      gatewayId: string;
      model: string;
      timeoutMs: number;
    };

/** `ledger-app` is valid; spaces, slashes, `_` and an empty value are not. */
export function validGatewayId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
}

/**
 * Accepts a Workers AI id (`@cf/author/model`) or an AI Gateway catalogue id
 * (`author/model`). Rejects anything else, so a typo cannot become a URL.
 */
export function validModelId(value: string): boolean {
  return (
    /^@cf\/[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,63}$/.test(value) ||
    /^[a-z0-9][a-z0-9-]{0,31}\/[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
  );
}

/** A Cloudflare account id is 32 lowercase hex characters. */
export function validAccountId(value: string): boolean {
  return /^[0-9a-f]{32}$/.test(value);
}

function trimmed(env: AiEnv, name: string): string {
  return env[name]?.trim() ?? "";
}

function timeoutFrom(env: AiEnv): number {
  const raw = trimmed(env, "KHATA_AI_TIMEOUT_MS");
  if (!raw) return DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.floor(value), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

/**
 * Resolves the connection without doing any I/O.
 *
 * `binding` is passed in rather than looked up, so this function stays pure and
 * testable. The caller uses `loadAiContext()` in the application.
 */
export function resolveAiConfig(input: { env: AiEnv; binding?: AiBinding | null }): AiConfig {
  const env = input.env;
  const gatewayId = trimmed(env, "CLOUDFLARE_AI_GATEWAY_ID") || DEFAULT_GATEWAY_ID;
  const model = trimmed(env, "KHATA_AI_MODEL") || DEFAULT_MODEL;
  const timeoutMs = timeoutFrom(env);

  if (!validGatewayId(gatewayId)) {
    return { mode: "unconfigured", reason: "invalid_gateway_id", gatewayId, model, timeoutMs };
  }
  if (!validModelId(model)) {
    return { mode: "unconfigured", reason: "invalid_model", gatewayId, model, timeoutMs };
  }
  if (input.binding) return { mode: "binding", gatewayId, model, timeoutMs };

  const accountId = trimmed(env, "CLOUDFLARE_ACCOUNT_ID");
  const token = trimmed(env, "CLOUDFLARE_API_TOKEN");
  if (!accountId && !token) {
    return {
      mode: "unconfigured",
      reason: "missing_credentials",
      gatewayId,
      model,
      timeoutMs,
    };
  }
  if (!validAccountId(accountId)) {
    return { mode: "unconfigured", reason: "invalid_account_id", gatewayId, model, timeoutMs };
  }
  // The token is the only secret. It is never logged, returned to a browser or
  // written into an error.
  return { mode: "rest", gatewayId, model, timeoutMs, accountId, token };
}

function stringEnv(value: unknown): AiEnv {
  const result: AiEnv = {};
  if (!value || typeof value !== "object") return result;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

/**
 * Reads the Worker environment once per call.
 *
 * `getCloudflareContext()` throws outside a Worker request, which is the signal
 * to use `process.env` (local `next dev`, Node hosting and the QA harness).
 * Values from the Worker context win because a secret set on the deployment is
 * the one the deployment should use.
 */
export async function loadAiContext(): Promise<{ env: AiEnv; binding: AiBinding | null }> {
  let contextEnv: AiEnv = {};
  let binding: AiBinding | null = null;
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const context = await getCloudflareContext({ async: true });
    const env = context?.env as Record<string, unknown> | undefined;
    contextEnv = stringEnv(env);
    const candidate = env?.AI as AiBinding | undefined;
    if (candidate && typeof candidate.run === "function") binding = candidate;
  } catch {
    // Not running inside a Worker request.
  }
  return { env: { ...process.env, ...contextEnv }, binding };
}

/** True when a call can be attempted. Used by callers to skip work. */
export function aiConfigured(config: AiConfig): boolean {
  return config.mode !== "unconfigured";
}

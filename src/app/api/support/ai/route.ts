import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { loadAiContext, resolveAiConfig } from "@/lib/ai/config";
import { checkConnectivity } from "@/lib/ai/service";

/**
 * Operator diagnostic for the Cloudflare AI connection.
 *
 * Why it exists: the deployment holds `CLOUDFLARE_ACCOUNT_ID` and
 * `CLOUDFLARE_API_TOKEN` as Worker secrets, and a secret can never be read back.
 * The only way to prove that the running Worker sees both values — and that the
 * model answers through the `ledger-app` gateway — is to ask from inside the
 * Worker.
 *
 * It fails closed. Without `KHATA_AI_DIAG_TOKEN` (or `KHATA_DIAG_TOKEN`) in the
 * environment this route is a 404, so an unconfigured deployment has no such
 * surface. A wrong or missing bearer token is the same 404.
 *
 * It never returns a secret. The reply reports only:
 *   - whether each credential is present, as a boolean;
 *   - the mode, model id and gateway id, which are configuration, not keys;
 *   - with `?live=1`, exactly one short inference and its outcome.
 *
 * The live call is manual and explicit: nothing else in the application calls
 * it, and no financial data is ever sent. It costs one small request.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function notFound(): Response {
  return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
}

function tokenMatches(header: string | null, expected: string): boolean {
  const presented = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!presented) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request): Promise<Response> {
  const expected =
    process.env.KHATA_AI_DIAG_TOKEN?.trim() || process.env.KHATA_DIAG_TOKEN?.trim() || "";
  if (!expected) return notFound();
  if (!tokenMatches(request.headers.get("authorization"), expected)) return notFound();

  const context = await loadAiContext();
  const resolved = resolveAiConfig({ env: context.env, binding: context.binding });
  const env = context.env;

  // A cold model can need more than the 12 s default. The operator may raise it
  // for one connection test, but never past the module's own 30 s ceiling, and
  // the change is not persisted anywhere.
  const requested = Number(new URL(request.url).searchParams.get("timeout") ?? "");
  const config =
    Number.isFinite(requested) && requested > 0
      ? { ...resolved, timeoutMs: Math.min(Math.max(Math.floor(requested), 1_000), 30_000) }
      : resolved;

  // Presence only. A length would narrow a guess, so it is not reported.
  const credentials = {
    accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() ? "present" : "missing",
    apiToken: env.CLOUDFLARE_API_TOKEN?.trim() ? "present" : "missing",
    gatewayId: config.gatewayId,
    model: config.model,
    mode: config.mode,
    ...(config.mode === "unconfigured" ? { reason: config.reason } : {}),
  };

  const wantsLive = new URL(request.url).searchParams.get("live") === "1";
  if (!wantsLive) {
    return NextResponse.json({ ai: credentials }, { headers: NO_STORE });
  }

  if (config.mode === "unconfigured") {
    return NextResponse.json(
      { ai: credentials, live: { ok: false, reason: "not_configured" } },
      { status: 409, headers: NO_STORE },
    );
  }

  const debug = new URL(request.url).searchParams.get("debug") === "1";
  const outcome = await checkConnectivity({
    config,
    binding: context.binding,
    includeProviderError: true,
    includeShape: debug,
  });
  return NextResponse.json(
    {
      ai: credentials,
      live: {
        ok: outcome.ok,
        mode: outcome.mode,
        model: outcome.model,
        gateway: outcome.gateway,
        ...(outcome.reason ? { reason: outcome.reason } : {}),
        ...(outcome.detail ? { detail: outcome.detail } : {}),
        ...(outcome.status ? { status: outcome.status } : {}),
        ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
        ...(outcome.shape ? { shape: outcome.shape } : {}),
        ...(outcome.ok ? { reply: outcome.text, exact: outcome.text === "LEDGER_AI_CONNECTED" } : {}),
      },
    },
    { headers: NO_STORE },
  );
}

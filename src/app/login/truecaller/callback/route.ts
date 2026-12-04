import { NextResponse } from "next/server";
import { recordTruecallerCallback } from "@/lib/auth/verification/truecaller";

export const dynamic = "force-dynamic";

/** The documented payload is a few hundred bytes; 64 KiB is already generous. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Reads the body with a hard byte cap.
 *
 * Checking `content-length` alone is not a limit: a chunked request has no such
 * header, and a client is free to lie about it. This endpoint is public, so the
 * cap is enforced while reading, and the stream is dropped the moment it is
 * exceeded rather than buffered first.
 *
 * Returns null when the body is too large, which the caller treats as "nothing
 * to record" — never as an error, because Truecaller must not retry.
 */
async function readBounded(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released by cancel()
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function accepted(): Response {
  return NextResponse.json(
    { received: true },
    { headers: { "cache-control": "no-store" } },
  );
}

/** The canonical Cloudflare Workers detection, and the only thing that opts
 * into background work. `next start` runs without it, so the local harness
 * still observes every state transition before it asserts. */
function isWorkersRuntime(): boolean {
  return (
    typeof navigator !== "undefined" &&
    (navigator as { userAgent?: string }).userAgent === "Cloudflare-Workers"
  );
}

/**
 * Keeps the work alive after the response without making Truecaller wait.
 *
 * On Workers the request is handed to the isolate's `waitUntil`; everywhere else
 * the work is awaited inline. Either way the profile exchange no longer sits
 * between Truecaller and our 2xx.
 */
async function runAfterResponse(work: Promise<unknown>): Promise<void> {
  if (isWorkersRuntime()) {
    try {
      const { getCloudflareContext } = await import("@opennextjs/cloudflare");
      const context = await getCloudflareContext({ async: true });
      const ctx = context?.ctx as { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
      if (ctx?.waitUntil) {
        ctx.waitUntil(work);
        return;
      }
    } catch {
      // No execution context: fall through and await, which is still correct.
    }
  }
  await work;
}

/**
 * The callback URL registered against the Truecaller partner key.
 *
 * Truecaller's documentation: "All access token requests will be submitted as
 * POST request … Make sure your service is async, since we only expect that the
 * message is accepted from your side. The service should respond within maximum
 * 3 seconds upon receiving the request."
 *
 * That is exactly what happens now: the payload is parsed, the state machine is
 * started, and the 2xx is returned without waiting for the profile API call.
 * Previously the profile fetch (up to 2.5 s, plus a D1 read and write) sat
 * inline, so a slow or cold upstream could push the response past the three
 * seconds Truecaller allows — and Truecaller then redelivers a callback the
 * replay guard is designed to drop. The browser is unaffected: it already polls
 * for the result.
 *
 * The POST comes from Truecaller's servers, not from the browser. No session is
 * issued here; the completed state is picked up by the browser's own poll.
 */
export async function POST(request: Request): Promise<Response> {
  const raw = await readBounded(request).catch(() => null);
  if (raw === null) {
    return accepted();
  }

  let payload: unknown = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Some gateways post form-encoded bodies; the documented shape is JSON, but
    // accepting both costs nothing and avoids a silent failure.
    const form = new URLSearchParams(raw);
    if (form.has("requestId")) {
      payload = Object.fromEntries(form.entries());
    }
  }

  // Never make Truecaller retry a callback we cannot use; the browser falls
  // back to OTP when the request does not reach "verified".
  const work = recordTruecallerCallback(payload).catch(() => undefined);
  await runAfterResponse(work);

  return accepted();
}

/** A GET here is a misconfigured callback URL, not a verification. */
export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method" }, { status: 405 });
}

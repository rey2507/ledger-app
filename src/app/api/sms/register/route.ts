import { NextResponse } from "next/server";
import { consume } from "@/lib/auth/throttle";
import { registerDevice } from "@/lib/sms/devices";

/**
 * One-time pairing exchange for the Android companion.
 *
 * Unauthenticated by design: the caller proves possession of a short-lived code
 * that a signed-in owner/admin generated inside one business. The response is the
 * only time the device token is ever returned; the server keeps a hash.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 4096;

/**
 * Pairing is unauthenticated by design, so the only thing standing between a
 * caller and the code space is the code itself (8 characters, ~2^40). Without a
 * budget, that space can be walked at network speed. Twenty attempts per ten
 * minutes per address is far above a person retyping a code and far below what
 * guessing needs; the counter lives in the database, so it is shared by every
 * instance rather than reset by a new isolate.
 */
const ATTEMPTS_PER_IP_PER_10_MIN = 20;

function clientAddress(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function fail(reason: string, status: number) {
  return NextResponse.json({ ok: false, error: reason }, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Reads the body with a hard byte cap.
 *
 * `content-length` is a declaration, not a limit: a chunked request has none and
 * a client may lie about it. This endpoint is public, so the cap is enforced
 * while reading and the stream is dropped the moment it is exceeded, rather than
 * buffering an arbitrary body into memory and parsing it afterwards.
 */
async function readBoundedJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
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
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(merged));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return fail("tooLarge", 413);

  const ip = clientAddress(request);
  const gate = await consume(`sms:register:${ip}`, ATTEMPTS_PER_IP_PER_10_MIN, 600);
  if (!gate.allowed) {
    return NextResponse.json(
      { ok: false, error: "throttled" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(gate.retryAfterSeconds),
        },
      },
    );
  }

  // A JSON body is required. A cross-site HTML form cannot produce this media
  // type without a preflight, so this is one more gate in front of a public
  // endpoint that returns a device token.
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("application/json")) return fail("invalidRequest", 400);

  const body = await readBoundedJson(request);
  if (!body) return fail("invalidRequest", 400);

  const code = typeof body.code === "string" ? body.code : "";
  if (!code) return fail("invalidCode", 400);

  const result = await registerDevice({
    code,
    label: typeof body.label === "string" ? body.label : undefined,
    platform: typeof body.platform === "string" ? body.platform : "android",
    appVersion: typeof body.appVersion === "string" ? body.appVersion : undefined,
    ip,
  });
  if (!result.ok) {
    return fail(result.reason === "expired" ? "expired" : "invalidCode", result.reason === "expired" ? 410 : 401);
  }

  return NextResponse.json(
    {
      ok: true,
      deviceId: result.deviceId,
      token: result.token,
      businessName: result.businessName,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

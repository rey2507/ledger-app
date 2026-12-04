import { NextResponse } from "next/server";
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

function fail(reason: string, status: number) {
  return NextResponse.json({ ok: false, error: reason }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return fail("tooLarge", 413);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail("invalidRequest", 400);
  }

  const code = typeof body.code === "string" ? body.code : "";
  if (!code) return fail("invalidCode", 400);

  const result = await registerDevice({
    code,
    label: typeof body.label === "string" ? body.label : undefined,
    platform: typeof body.platform === "string" ? body.platform : "android",
    appVersion: typeof body.appVersion === "string" ? body.appVersion : undefined,
    ip: request.headers.get("cf-connecting-ip") ?? undefined,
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

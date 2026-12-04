import { NextResponse } from "next/server";
import { authenticateDevice, heartbeat } from "@/lib/sms/devices";

/**
 * Device liveness and permission state.
 *
 * The app reports whether Android still grants SMS access. The web dashboard can
 * therefore show "permission revoked on the phone" without the server ever
 * touching the phone. The response tells the app whether tracking is paused or
 * the device was revoked, so it stops uploading immediately.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateDevice(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.reason },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const state = await heartbeat({
    businessId: auth.value.businessId,
    deviceId: auth.value.device.id,
    permissionState: typeof body.permissionState === "string" ? body.permissionState : undefined,
    appVersion: typeof body.appVersion === "string" ? body.appVersion : undefined,
    pending: typeof body.pending === "number" ? body.pending : undefined,
  });

  return NextResponse.json(
    {
      ok: true,
      status: state.status,
      paused: state.status === "paused",
      remoteAiConsent: state.remoteAiConsent,
      serverTime: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

import { NextResponse } from "next/server";
import { authenticateDevice, touchSync } from "@/lib/sms/devices";
import { MAX_EVENTS_PER_BATCH, ingestSmsBatch, type IncomingSms } from "@/lib/sms/service";

/**
 * Idempotent upload endpoint for the Android companion.
 *
 * The device is authenticated by its bearer token and re-checked against its
 * business membership on every call. It can only submit candidate messages; it
 * cannot mark a payment verified, choose a ledger entry, or write a balance.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 400_000;

function fail(reason: string, status: number) {
  return NextResponse.json({ ok: false, error: reason }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateDevice(request);
  if (!auth.ok) return fail(auth.reason, auth.status);

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return fail("tooLarge", 413);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail("invalidRequest", 400);
  }

  if (auth.value.device.status === "paused") return fail("paused", 409);

  const batchKey = typeof body.batchKey === "string" ? body.batchKey : "";
  if (!batchKey || batchKey.length > 120) return fail("invalidRequest", 400);

  const rawEvents = Array.isArray(body.events) ? body.events : [];
  if (rawEvents.length === 0) return fail("noEvents", 400);
  if (rawEvents.length > MAX_EVENTS_PER_BATCH) return fail("batchTooLarge", 413);

  const events: IncomingSms[] = [];
  for (const item of rawEvents) {
    if (!item || typeof item !== "object") return fail("invalidRequest", 400);
    const value = item as Record<string, unknown>;
    if (
      typeof value.sender !== "string" ||
      typeof value.receivedAt !== "string" ||
      typeof value.body !== "string"
    ) {
      return fail("invalidRequest", 400);
    }
    events.push({
      messageId: typeof value.messageId === "string" ? value.messageId : undefined,
      sender: value.sender,
      receivedAt: value.receivedAt,
      body: value.body,
    });
  }

  const result = await ingestSmsBatch({
    businessId: auth.value.businessId,
    deviceId: auth.value.device.id,
    source: "android",
    batchKey,
    actor: auth.value.userId,
    events,
    businessName: auth.value.businessName,
    // Consent is authoritative on the server, not in the upload body. Turning
    // it off in the dashboard stops the very next provider call.
    aiConsent: Number(auth.value.device.remote_ai_consent) === 1,
  });
  if (!result.ok) {
    await touchSync({ deviceId: auth.value.device.id, businessId: auth.value.businessId, error: result.reason });
    return fail(result.reason, 409);
  }

  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

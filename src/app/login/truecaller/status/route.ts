import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  TRUECALLER_BINDING_COOKIE,
  readTruecallerRequest,
} from "@/lib/auth/verification/truecaller";
import { completeTruecallerRequest } from "@/lib/auth/verification/service";
import { sessionCookieSettings, shortLivedCookieSettings } from "@/lib/auth/cookie";
import { SESSION_COOKIE } from "@/lib/auth/session-store";
import { consume } from "@/lib/auth/throttle";

export const dynamic = "force-dynamic";

/**
 * One flow is at most ten polls over thirty seconds, so this budget only stops
 * a script. It is per address, shared across tabs, and deliberately generous
 * because several people behind one office NAT look like one client.
 */
const POLLS_PER_IP_PER_5_MIN = 240;

/**
 * The browser's reconciliation poll.
 *
 * Truecaller posts the token to the server, so the tab cannot be redirected by
 * the callback. It polls here instead (the documented options are polling or a
 * WebSocket; five cycles at three seconds is Truecaller's recommendation).
 *
 * A session is issued only when:
 *   - the request exists and has not expired,
 *   - the `khata_tc` cookie proves this is the browser that started it, and
 *   - the verification is still unclaimed (atomic, single use).
 *
 * The response also carries two diagnostics that cannot be used to sign anyone
 * in: `flowInvoked` (Truecaller's documented handshake, which proves the
 * consent sheet actually opened on the device) and `failure`, a coarse class
 * such as `cancelled` or `configuration`. Both go only to the browser holding
 * the binding cookie, which is the browser that already knows it started this
 * request. No phone number, token or partner key is ever included.
 */
export async function GET(request: Request): Promise<Response> {
  const nonce = new URL(request.url).searchParams.get("nonce") ?? "";

  // Unauthenticated and cheap, but still a database read per call, so it gets
  // the same persisted limiter as every other auth entry point.
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const gate = await consume(`truecaller:poll:${ip}`, POLLS_PER_IP_PER_5_MIN, 300);
  if (!gate.allowed) {
    return NextResponse.json(
      { status: "throttled" },
      {
        status: 429,
        headers: { "cache-control": "no-store", "retry-after": String(gate.retryAfterSeconds) },
      },
    );
  }

  const binding = (await cookies()).get(TRUECALLER_BINDING_COOKIE)?.value ?? "";

  const snapshot = await readTruecallerRequest(nonce, binding);
  if (!snapshot) {
    // A wrong binding is indistinguishable from an unknown request on purpose.
    return NextResponse.json(
      { status: "invalid" },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  if (snapshot.status !== "verified") {
    // A claimed request whose session was never delivered cannot be reused.
    const status = snapshot.status === "claimed" ? "failed" : snapshot.status;
    return NextResponse.json(
      {
        status,
        flowInvoked: snapshot.flowInvoked,
        failure: snapshot.failure,
        ref: snapshot.ref,
        // Only while choosing: an index and a mask per verified number, never
        // the number itself. The answer goes back through /login/truecaller/choose.
        choices: snapshot.choices,
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  const result = await completeTruecallerRequest({
    nonce,
    binding,
    meta: {
      userAgent: request.headers.get("user-agent"),
      ip: ip === "unknown" ? null : ip,
    },
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        status: result.reason === "expired" ? "expired" : "failed",
        flowInvoked: snapshot.flowInvoked,
        failure: result.reason === "expired" ? "expired" : "replayed",
        ref: snapshot.ref,
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  const redirect =
    result.signIn.isNewAccount || result.nextPath === "/" ? "/welcome" : result.nextPath;

  const response = NextResponse.json(
    { status: "verified", redirect, ref: snapshot.ref },
    { headers: { "cache-control": "no-store" } },
  );
  response.cookies.set(
    SESSION_COOKIE,
    result.signIn.token,
    sessionCookieSettings(new Date(result.signIn.expiresAt)),
  );
  // The binding has done its job; it must not outlive the flow.
  response.cookies.set(TRUECALLER_BINDING_COOKIE, "", shortLivedCookieSettings(0, "/login"));
  return response;
}

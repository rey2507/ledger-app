import { NextResponse } from "next/server";
import {
  TRUECALLER_BINDING_COOKIE,
  beginTruecallerRequest,
  truecallerStatus,
} from "@/lib/auth/verification/truecaller";
import { shortLivedCookieSettings } from "@/lib/auth/cookie";
import { isSameOrigin } from "@/lib/auth/same-origin";

export const dynamic = "force-dynamic";

/**
 * Starts a Truecaller one-tap request.
 *
 * Returns the deep link the browser must open. The partner key is embedded in
 * that link by Truecaller's own design, so it is not a server secret; every
 * other secret stays here.
 */
export async function POST(request: Request): Promise<Response> {
  // Only our own page may start a flow: this endpoint sets a cookie.
  if (!isSameOrigin(request, new URL(request.url))) {
    return NextResponse.json({ error: "origin" }, { status: 403 });
  }

  if (!truecallerStatus().available) {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const nextPath = typeof body?.next === "string" ? body.next : "/";
  const lang = typeof body?.lang === "string" ? body.lang : "en";

  const result = await beginTruecallerRequest({
    nextPath,
    lang,
    ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
  });

  if (!result.ok) {
    if (result.reason === "throttled") {
      return NextResponse.json(
        { error: "throttled", retryAfterSeconds: result.retryAfterSeconds },
        { status: 429 },
      );
    }
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }

  const response = NextResponse.json(
    {
      nonce: result.nonce,
      deepLink: result.deepLink,
      expiresAt: result.expiresAt,
      // Correlation handle for support: a truncated hash of the nonce, never
      // the nonce, the partner key or anything about the person.
      ref: result.ref,
    },
    { headers: { "cache-control": "no-store" } },
  );
  response.cookies.set(
    TRUECALLER_BINDING_COOKIE,
    result.binding,
    shortLivedCookieSettings(600, "/login"),
  );
  return response;
}

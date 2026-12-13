import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  TRUECALLER_BINDING_COOKIE,
  chooseTruecallerCandidate,
} from "@/lib/auth/verification/truecaller";
import { isSameOrigin } from "@/lib/auth/same-origin";

export const dynamic = "force-dynamic";

/** A choice is a few numbers of JSON; anything larger is not a browser. */
const MAX_BODY_BYTES = 2048;

function noStore(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

/**
 * Confirms which of several verified numbers belongs to the person.
 *
 * Truecaller occasionally returns more than one Indian mobile. Choosing for the
 * person is how a wrong-account sign-in happens, so the browser asks. This route
 * only records the answer: the session still comes from the normal poll, through
 * the same single-use claim as any other verification.
 *
 * What is required to answer: the `khata_tc` cookie (the browser that started
 * the flow), the request's own nonce, an index from the list the server showed,
 * and the number typed by the person, which must match the digest kept for that
 * index. A number that does not match changes nothing; after three attempts the
 * choice ends and OTP remains available.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request, new URL(request.url))) {
    return noStore({ error: "origin" }, 403);
  }

  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return noStore({ error: "invalid" }, 400);
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const nonce = typeof body?.nonce === "string" ? body.nonce : "";
  const index = typeof body?.index === "number" ? body.index : -1;
  const phone = typeof body?.phone === "string" ? body.phone : "";

  const binding = (await cookies()).get(TRUECALLER_BINDING_COOKIE)?.value ?? "";

  const outcome = await chooseTruecallerCandidate({ nonce, binding, index, phone });

  if (outcome.ok) return noStore({ ok: true });

  switch (outcome.reason) {
    case "expired":
      return noStore({ error: "expired" }, 410);
    case "throttled":
      return noStore({ error: "throttled" }, 429, {
        "retry-after": String(outcome.retryAfterSeconds ?? 60),
      });
    case "mismatch":
      return noStore({ error: "mismatch" }, 400);
    case "not_choosing":
      return noStore({ error: "not_choosing" }, 409);
    default:
      // A wrong cookie and an unknown request are deliberately identical.
      return noStore({ error: "invalid" }, 403);
  }
}

/** A GET here is a misconfigured client, not a choice. */
export async function GET(): Promise<Response> {
  return NextResponse.json({ error: "method" }, { status: 405 });
}

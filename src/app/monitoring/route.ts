import { SENTRY_DSN } from "@/lib/sentry";

/**
 * Tunnel endpoint for the browser Sentry SDK.
 *
 * The page's Content-Security-Policy allows same-origin requests only, and ad
 * blockers drop requests to the Sentry host. The browser SDK therefore posts
 * its envelopes to `/monitoring` (set with `tunnel` in
 * `instrumentation-client.ts`), and this route forwards the body to Sentry.
 *
 * This route holds no tenant data and no session. Its proof of possession is
 * the envelope's own DSN: only envelopes that name this project's DSN are
 * forwarded, so the route cannot be used as an open proxy to any other Sentry
 * project. Headers and cookies are dropped: only the body goes on.
 */

const dsn = new URL(SENTRY_DSN);
const projectId = dsn.pathname.replace(/^\//, "");
const envelopeUrl = `${dsn.protocol}//${dsn.host}/api/${projectId}/envelope/`;

type EnvelopeCheck = { trusted: true } | { trusted: false; reason: "malformed" | "unknown-dsn" };

/**
 * The possession proof for this route.
 *
 * Named so the architecture check can see the proof instead of pattern-matching
 * a session guard that this public ingest route must never have.
 */
function trustedEnvelope(body: string): EnvelopeCheck {
  const [headerLine] = body.split("\n", 1);

  let header: { dsn?: unknown };
  try {
    header = JSON.parse(headerLine);
  } catch {
    return { trusted: false, reason: "malformed" };
  }

  if (header?.dsn !== SENTRY_DSN) return { trusted: false, reason: "unknown-dsn" };
  return { trusted: true };
}

export async function POST(request: Request): Promise<Response> {
  const body = await request.text();
  const check = trustedEnvelope(body);

  if (!check.trusted) {
    return new Response(check.reason === "malformed" ? "Bad envelope" : "Unknown DSN", {
      status: 400,
    });
  }

  const upstream = await fetch(envelopeUrl, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body,
  });

  return new Response(null, { status: upstream.status });
}

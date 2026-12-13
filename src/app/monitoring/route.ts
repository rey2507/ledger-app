import { SENTRY_DSN } from "@/lib/sentry";

/**
 * Tunnel endpoint for the browser Sentry SDK.
 *
 * The page's Content-Security-Policy allows same-origin requests only, and ad
 * blockers drop requests to the Sentry host. The browser SDK therefore posts
 * its envelopes to `/monitoring` (set with `tunnel` in
 * `instrumentation-client.ts`), and this route forwards the body to Sentry.
 *
 * Only envelopes for this project's DSN are forwarded, so the route cannot be
 * used as an open proxy. Headers and cookies are dropped: only the body goes on.
 */

const dsn = new URL(SENTRY_DSN);
const projectId = dsn.pathname.replace(/^\//, "");
const envelopeUrl = `${dsn.protocol}//${dsn.host}/api/${projectId}/envelope/`;

export async function POST(request: Request): Promise<Response> {
  const body = await request.text();
  const [headerLine] = body.split("\n", 1);

  let header: { dsn?: unknown };
  try {
    header = JSON.parse(headerLine);
  } catch {
    return new Response("Bad envelope", { status: 400 });
  }

  if (header?.dsn !== SENTRY_DSN) {
    return new Response("Unknown DSN", { status: 400 });
  }

  const upstream = await fetch(envelopeUrl, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body,
  });

  return new Response(null, { status: upstream.status });
}

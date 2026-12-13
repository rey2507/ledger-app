/**
 * Same-origin check on host rather than scheme.
 *
 * Next reports `request.url` against the server's local host, which is not the
 * public host behind a proxy or preview tunnel. The browser's Origin header is
 * compared with the Host / forwarded host actually used for this request.
 *
 * Shared by the Truecaller start and choose routes: both are browser POSTs that
 * change flow state for the request in the caller's cookie.
 */
export function isSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  // Non-browser clients do not send Origin; these responses only act on the
  // flow behind an HttpOnly cookie and no account state, so this is not a CSRF
  // surface for them.
  if (!origin) return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const candidates = [
    url.host,
    request.headers.get("host"),
    request.headers.get("x-forwarded-host"),
    request.headers.get("x-forwarded-server"),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.split(",")[0].trim().toLowerCase());
  return candidates.includes(originHost);
}

/**
 * Validation for a `next`/`back` parameter, in one place.
 *
 * `next` arrives from the URL or a form, so it is attacker controlled and is
 * later used for `redirect()` or `window.location.assign()`. The rule is: only
 * a path on this origin, or nothing.
 *
 * The control-character check is not cosmetic. A URL parser removes ASCII tab,
 * newline and carriage return *before* parsing, so `"/\t/evil.com"` parses as
 * `"//evil.com"` — a protocol-relative URL pointing at another site. A naive
 * `startsWith("/") && !startsWith("//")` check lets that through and turns the
 * login screen into an open redirect.
 */
export function safeNextPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || !value) return fallback;
  if (value.length > 512) return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  // Backslashes are treated as slashes by some browsers: `/\evil.com`.
  if (value.includes("\\")) return fallback;
  // Anything the URL parser would strip or that could split a header.
  if (/[\u0000-\u001f\u007f]/.test(value)) return fallback;
  return value;
}

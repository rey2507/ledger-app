/**
 * Security response headers.
 *
 * Written as data, not as a string buried in configuration, so `next.config.ts`
 * and `qa/security-headers-tests.cjs` apply the same policy and a change to it is
 * reviewable in one place.
 *
 * The policy is shaped by what this application actually loads:
 *
 *   - Next.js App Router renders its bootstrap and flight data as inline
 *     `<script>` elements. Without a per-request nonce (which needs middleware
 *     and forces every page to render dynamically) a CSP that omits
 *     `'unsafe-inline'` breaks hydration completely. It is therefore present in
 *     both environments, and the remaining gap is documented in
 *     docs/security-hardening.md rather than papered over.
 *   - Styles are Tailwind plus React `style` attributes, both inline.
 *   - The OCR engine is served from this origin (`/ocr/*`), including a worker
 *     and WASM, which is why `worker-src` allows `blob:` — tesseract boots its
 *     worker from a blob URL.
 *   - Scanned PDF pages and QR codes are handed to the page as `data:` URLs and
 *     the OCR client `fetch`es them, so `img-src` and `connect-src` allow `data:`.
 *   - Fonts come from `next/font`, self-hosted at build time.
 *
 * Framing: production refuses it. Development allows it, because the Freebuff
 * preview panel embeds the app in an iframe whose parent origin is minted per
 * session (a tunnel hostname, or the desktop shell). That relaxation exists only
 * outside production and is never inherited by a production build.
 */

export interface SecurityHeaderEnv {
  nodeEnv?: string | null;
}

export interface SecurityHeader {
  key: string;
  value: string;
}

/** Two years, subdomains included. No `preload`: that is a commitment to a list. */
export const HSTS_VALUE = "max-age=63072000; includeSubDomains";

/**
 * Development framing ancestors.
 *
 * `https:` covers any preview tunnel hostname and the web shell; the loopback
 * forms cover local browsers; `file:` covers a desktop shell that loads the
 * panel from disk. Production uses `PRODUCTION_FRAME_ANCESTORS` instead.
 */
export const PREVIEW_FRAME_ANCESTORS =
  "'self' https: http://localhost:* http://127.0.0.1:* file:";

/** A ledger is never meant to be framed by anything. */
export const PRODUCTION_FRAME_ANCESTORS = "'none'";

/**
 * Evidence bytes — a receipt photo, a PDF invoice — are untrusted input.
 *
 * They are served `inline` so a person can look at what they attached, which
 * means the response must never be able to act as a document in this origin:
 * no scripts, no plugins, no subresources, and the whole document sandboxed.
 * This is deliberately stricter than the application policy and is used by the
 * attachment route and by the per-path override in `next.config.ts`.
 */
export const EVIDENCE_CONTENT_SECURITY_POLICY = "default-src 'none'; sandbox";

/**
 * Camera and microphone stay available to this origin only.
 *
 * The sources screen reads a UPI QR code with `getUserMedia`, and Ledger AI
 * uses the browser's speech recognition. Both are limited to `self`; no other
 * site may embed the app and ask for them. `on-device-speech-recognition` is
 * the separate permission Chrome uses for local recognition, so it is granted
 * to this origin as well. Everything the app does not use is denied.
 */
export const PERMISSIONS_POLICY =
  "camera=(self), microphone=(self), on-device-speech-recognition=(self), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()";

export function isProduction(nodeEnv: string | null | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv === "production";
}

/**
 * The policy for one environment.
 *
 * `'unsafe-eval'` and cross-scheme `connect-src` exist only for the development
 * server's React Refresh/HMR client; a production policy that carries them would
 * be a finding, and the test asserts it does not.
 */
export function contentSecurityPolicy(
  nodeEnv: string | null | undefined = process.env.NODE_ENV,
): string {
  const production = isProduction(nodeEnv);

  const scriptSrc = production
    ? "'self' 'unsafe-inline'"
    : "'self' 'unsafe-inline' 'unsafe-eval'";

  const connectSrc = production ? "'self' data: blob:" : "'self' data: blob: ws: wss:";

  const frameAncestors = production ? PRODUCTION_FRAME_ANCESTORS : PREVIEW_FRAME_ANCESTORS;

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

/**
 * Every header this application sets, in `{ key, value }` form so Next.js can
 * use them directly.
 *
 * HSTS is production-only: sending it from a development server would pin a
 * throwaway preview hostname to HTTPS in the operator's browser.
 */
export function securityHeaders(env: SecurityHeaderEnv = {}): SecurityHeader[] {
  const production = isProduction(env.nodeEnv ?? process.env.NODE_ENV);

  const headers: SecurityHeader[] = [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env.nodeEnv) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
    // The app loads nothing cross-origin, so no other site may embed its
    // responses as a subresource either.
    { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ];

  if (production) headers.push({ key: "Strict-Transport-Security", value: HSTS_VALUE });

  return headers;
}

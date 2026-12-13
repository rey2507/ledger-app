import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { resolveOriginPolicy } from "./src/lib/security/origins";
import {
  EVIDENCE_CONTENT_SECURITY_POLICY,
  securityHeaders,
} from "./src/lib/security/headers";

/**
 * Server actions are authenticated with a SameSite=Lax session cookie, and every
 * action re-checks the session and the caller's membership. The origin allowlist
 * is still kept explicit: a `*.freebuff.site` / `*.agent37.app` wildcard lets any
 * preview subdomain post actions to this app.
 *
 * Wildcards are honoured only outside production; in a production build they are
 * dropped here and src/instrumentation.ts refuses to start if one is configured.
 * Preview support for local development lives in .env.development.local.
 */
const policy = resolveOriginPolicy(
  process.env.KHATA_ALLOWED_ORIGINS,
  process.env.NODE_ENV ?? "development",
);

const nextConfig: NextConfig = {
  // Two runtimes must never share a build directory.
  //
  // The Sites/OpenNext pipeline builds into `.next`; a Node.js production server
  // builds into `.next-node`. Without this, publishing rebuilt `.next` under a
  // running server and every page 500'd on missing chunks (the incident that
  // started this work). Set KHATA_DIST_DIR for the Node build and start command.
  distDir: process.env.KHATA_DIST_DIR?.trim() || ".next",
  allowedDevOrigins: policy.allowed,
  // Keep the Next.js development indicator out of every build; production
  // never injects it, and development screenshots should be clean too.
  devIndicators: false,
  experimental: {
    serverActions: {
      allowedOrigins: policy.allowed,
      bodySizeLimit: "6mb",
    },
  },
  // Response-header policy for every route, API included. The policy itself
  // lives in src/lib/security/headers.ts so it is unit-tested; production locks
  // framing down, development keeps the preview panel's iframe working.
  async headers() {
    const application = securityHeaders({ nodeEnv: process.env.NODE_ENV });
    // Next applies configured headers after the route has produced its response,
    // and a later rule replaces an earlier one for the same name. The evidence
    // endpoint therefore needs its own, stricter rule — listed last — or the
    // application policy would overwrite the sandbox on an inline PDF.
    const evidence = application.map((header) =>
      header.key === "Content-Security-Policy"
        ? { ...header, value: EVIDENCE_CONTENT_SECURITY_POLICY }
        : header,
    );
    return [
      { source: "/:path*", headers: application },
      { source: "/api/attachments/:path*", headers: evidence },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  org: "reyyan-shuja",
  project: "ledger-app",

  // Uploads source maps only when a build has SENTRY_AUTH_TOKEN. Without one
  // the build must still pass, so a missing token is a warning, not a failure.
  silent: !process.env.CI,
  widenClientFileUpload: true,
  errorHandler: (error) => {
    console.warn("[sentry] build step skipped:", error.message);
  },

  // Browser events go through `/monitoring` (see `tunnel` in
  // src/instrumentation-client.ts and src/app/monitoring/route.ts) because the
  // Content-Security-Policy allows same-origin requests only.
});

import type { NextConfig } from "next";
import { resolveOriginPolicy } from "./src/lib/security/origins";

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
};

export default nextConfig;

import * as Sentry from "@sentry/nextjs";
import { sentrySharedOptions } from "./lib/sentry";

Sentry.init({
  ...sentrySharedOptions,

  // Post envelopes to this app's own origin: the Content-Security-Policy allows
  // same-origin requests only, and ad blockers drop requests to Sentry.
  // `src/app/monitoring/route.ts` forwards them.
  tunnel: "/monitoring",
});

// Instruments client-side navigations.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

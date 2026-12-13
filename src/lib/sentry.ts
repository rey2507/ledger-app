/**
 * Options shared by every Sentry initialiser.
 *
 * Only errors and tracing are on. Data collection is cut down on purpose: this
 * app handles phone numbers, parties, amounts and ledger rows, so error and
 * performance reports must not carry personal or financial data. Sentry's
 * defaults would otherwise collect user identity, cookies, headers, bodies,
 * URL query values, database query data and AI prompt text.
 *
 * A DSN is a public write key, not a secret, so it lives in code as the Sentry
 * Next.js guide does.
 */

export const SENTRY_DSN =
  "https://47294118f64f97c8818ae7ab50bcd4a6@o4512592689954816.ingest.de.sentry.io/4512592796385360";

export const sentrySharedOptions = {
  dsn: SENTRY_DSN,

  // Capture every trace while the project is new. Lower this for production
  // traffic, for example 0.1 for 10% of requests.
  tracesSampleRate: 1.0,

  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    stackFrameVariables: false,
  },
};

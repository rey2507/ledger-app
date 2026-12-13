/**
 * Values a problem report may carry, shared by the service and the form.
 *
 * This module has no server imports so the browser can use the same lists the
 * API validates against. A value that is not here is rejected by the server,
 * whatever a client sends.
 */

/** Screen labels a report may name. A raw URL is never accepted. */
export const REPORT_SCREENS = [
  "home",
  "transactions",
  "customers",
  "suppliers",
  "accounts",
  "reports",
  "upi",
  "intake",
  "share",
  "sources",
  "sms",
  "settings",
  "other",
] as const;

export type ReportScreen = (typeof REPORT_SCREENS)[number];

/**
 * Categories are fixed so later grouping and routing do not have to guess at
 * whatever an older client spelled.
 */
export const REPORT_CATEGORIES = [
  "bug",
  "wrong_data",
  "login",
  "payment",
  "performance",
  "other",
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

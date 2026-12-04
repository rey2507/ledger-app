/**
 * Boot-time security checks.
 *
 * Next.js calls `register()` once per server process. This is the only place a
 * misconfiguration can stop a deployment before it serves a request, so the
 * production origin policy is enforced here rather than at request time.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { assertProductionOriginPolicy, wildcardViolations } = await import("./lib/security/origins");

  try {
    assertProductionOriginPolicy(process.env.KHATA_ALLOWED_ORIGINS, process.env.NODE_ENV);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    // Rethrowing stops `next start`/`next dev` with a non-zero exit.
    throw error;
  }

  if (wildcardViolations(process.env.KHATA_ALLOWED_ORIGINS, process.env.NODE_ENV).length === 0) {
    const configured = (process.env.KHATA_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    console.log(
      `[khata] trusted server-action origins: ${configured.length ? configured.join(", ") : "(none configured)"}`,
    );
  }

  if (process.env.NODE_ENV === "production" && process.env.KHATA_COOKIE_SECURE === "0") {
    console.warn(
      "[khata] WARNING: KHATA_COOKIE_SECURE=0 disables the Secure flag on the session cookie. " +
        "This is only appropriate for local HTTP tests; never set it on a public deployment.",
    );
  }
}

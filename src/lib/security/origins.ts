/**
 * Trusted origins for server actions.
 *
 * Next.js compares the `Origin` header of every server-action POST against this
 * list. Anything not listed is refused before the action runs, which is the
 * second line of defence behind the SameSite session cookie.
 *
 * Preview proxies hand out a new hostname per session, so development may use
 * wildcard entries. Production must not: a wildcard such as `*.example.test`
 * lets any subdomain — including one an attacker can register on a shared
 * preview domain — post to this application. In production wildcards are both
 * stripped from the runtime allowlist and treated as a fatal misconfiguration,
 * so a deployment cannot boot with one by accident.
 *
 * Kept free of Next.js imports so the test harness can exercise it directly.
 */
export const LOOPBACK_ORIGINS = [
  "localhost:3000",
  "127.0.0.1:3000",
  "localhost:3100",
  "127.0.0.1:3100",
] as const;

/** Accepts `https://host:port/` and returns the host Next compares against. */
export function normaliseOrigin(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/+$/, "");
}

export function parseOriginList(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map(normaliseOrigin)
    .filter(Boolean);
}

export function isWildcardOrigin(origin: string): boolean {
  return origin.includes("*");
}

export interface OriginPolicy {
  /** The allowlist actually handed to Next.js. */
  allowed: string[];
  /** Wildcards that were configured. */
  wildcards: string[];
  /** Wildcards discarded because this is a production run. */
  stripped: string[];
}

export function resolveOriginPolicy(
  raw: string | null | undefined,
  nodeEnv: string | null | undefined,
  loopback: readonly string[] = LOOPBACK_ORIGINS,
): OriginPolicy {
  const production = nodeEnv === "production";
  const configured = parseOriginList(raw);
  const wildcards = configured.filter(isWildcardOrigin);
  const concrete = configured.filter((origin) => !isWildcardOrigin(origin));
  const base = production ? [] : [...loopback];
  const allowed = Array.from(new Set([...base, ...(production ? [] : wildcards), ...concrete]));
  return { allowed, wildcards, stripped: production ? wildcards : [] };
}

/** Wildcard entries that make a production configuration invalid. */
export function wildcardViolations(
  raw: string | null | undefined,
  nodeEnv: string | null | undefined,
): string[] {
  if (nodeEnv !== "production") return [];
  return parseOriginList(raw).filter(isWildcardOrigin);
}

/**
 * Called once when the server boots. A production process with a wildcard in
 * KHATA_ALLOWED_ORIGINS refuses to start rather than silently trusting every
 * preview subdomain.
 */
export function assertProductionOriginPolicy(
  raw: string | null | undefined,
  nodeEnv: string | null | undefined,
): void {
  const violations = wildcardViolations(raw, nodeEnv);
  if (violations.length === 0) return;
  throw new Error(
    `[khata] refusing to start: KHATA_ALLOWED_ORIGINS contains wildcard entries in production ` +
      `(${violations.join(", ")}). List exact hostnames instead, for example ` +
      `KHATA_ALLOWED_ORIGINS=khata.example.com. Wildcards are for development only.`,
  );
}

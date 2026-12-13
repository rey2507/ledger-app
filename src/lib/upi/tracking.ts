/**
 * Which saved UPI IDs the ledger may use, and what it may read to suggest one.
 *
 * Two separate promises live here:
 *
 * 1. **Tracking scope.** A merchant can save several UPI IDs but ask the ledger
 *    to follow only the default one. When that setting is on, every other saved
 *    ID is excluded from payment requests and from tracking. The rule is a pure
 *    function so the UI, the server action and the tests cannot disagree.
 *
 * 2. **Discovery honesty.** The only thing this app may read to suggest a UPI ID
 *    is data the merchant already gave it: their own imported statement lines,
 *    or text they paste. It cannot enumerate VPAs saved inside another app,
 *    because Android exposes no such API, and it does not ask for SMS,
 *    notification or accessibility access to find out.
 */
import { normaliseVpa } from "./upi";

export interface TrackableProfile {
  id: string;
  upi_id: string;
  is_default: number;
  is_active: number;
}

export function isProfileTracked(profile: TrackableProfile, defaultOnly: boolean): boolean {
  if (Number(profile.is_active) !== 1) return false;
  return defaultOnly ? Number(profile.is_default) === 1 : true;
}

/** The profiles a feature may offer, default first, filtered by the setting. */
export function trackedProfiles<T extends TrackableProfile>(
  profiles: T[],
  defaultOnly: boolean,
): T[] {
  return profiles
    .filter((profile) => isProfileTracked(profile, defaultOnly))
    .sort((a, b) => Number(b.is_default) - Number(a.is_default));
}

/**
 * UPI IDs a person pasted, or that appear in a shared payment link.
 *
 * Accepts a full `upi://pay?pa=...` URI, an `intent://` URI, a play-store style
 * query string, or plain text containing handles. Every candidate is validated
 * by the same `normaliseVpa` the server uses; nothing is invented from a bare
 * name or a number.
 */
export function parseVpaCandidates(text: string): string[] {
  const source = String(text ?? "");
  if (!source.trim()) return [];

  const found: string[] = [];
  const add = (value: string) => {
    const checked = normaliseVpa(decodeURIComponentSafe(value));
    if (checked.ok && !found.includes(checked.vpa)) found.push(checked.vpa);
  };

  // Explicit parameters first, so a link with several handles is read correctly.
  for (const match of source.matchAll(/[?&]pa=([^&\s#]+)/gi)) add(match[1]);

  // Then any bare handle in the text. The pattern is deliberately narrower than
  // an email address: local part, @, PSP name. A boundary check follows, so a
  // substring of a longer token can never be reported as a whole handle.
  for (const match of source.matchAll(/([a-z0-9][a-z0-9._-]{0,58}@[a-z][a-z0-9]{1,30})/gi)) {
    const before = source[match.index - 1] ?? "";
    const after = source[match.index + match[0].length] ?? "";
    if (/[a-z0-9._@-]/i.test(before) || /[a-z0-9._@-]/i.test(after)) continue;
    add(match[1]);
  }

  return found.slice(0, 20);
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The sources the setup screen is allowed to describe, in plain words. */
export const DISCOVERY_SOURCES = [
  {
    id: "statement",
    reads: "statement_imports",
    requiresConsent: true,
  },
  {
    id: "paste",
    reads: "user_text",
    requiresConsent: false,
  },
  {
    id: "manual",
    reads: "nothing",
    requiresConsent: false,
  },
] as const;

/**
 * The ambiguous-profile choice, without keeping anybody's number.
 *
 * Truecaller sometimes returns more than one Indian mobile for a profile. Picking
 * one automatically is how a person ends up signed into an account that is not
 * theirs, so the choice belongs to the user (see `chooseTruecallerCandidate` in
 * `./truecaller`). Offering it means the server must remember which numbers were
 * verified — but a verified number is exactly what this flow is not allowed to
 * store beyond the final `phone_e164`.
 *
 * So the request keeps a salted SHA-256 of each candidate plus the mask that is
 * shown on screen, and the user confirms the one they picked by typing it. The
 * digest match is the proof; no plaintext number is written anywhere. A mask
 * (`+91 ••••• 43210`) is what makes a number recognisable to its owner and hides
 * everything else.
 *
 * The comparison is constant-time, and the caller rate-limits attempts, so the
 * digest cannot be used as an oracle to enumerate the five masked digits.
 */
import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { maskPhone } from "../phone";

/** A profile that lists more numbers than this is not a real profile. */
export const MAX_CANDIDATES = 5;

export interface StoredCandidate {
  /** Hex SHA-256 of `<salt>:<E.164>`; the number itself is never stored. */
  h: string;
  /** `+91 ••••• 43210` — the last five digits and nothing else. */
  mask: string;
}

export interface SealedCandidates {
  salt: string;
  candidates: StoredCandidate[];
}

function digest(salt: string, phoneE164: string): string {
  return createHash("sha256").update(`${salt}:${phoneE164}`).digest("hex");
}

/** Turns the verified numbers into the digests and masks the request keeps. */
export function sealCandidates(numbers: string[]): SealedCandidates {
  const salt = randomBytes(16).toString("hex");
  return {
    salt,
    candidates: numbers
      .slice(0, MAX_CANDIDATES)
      .map((phoneE164) => ({ h: digest(salt, phoneE164), mask: maskPhone(phoneE164) })),
  };
}

/**
 * Reads the stored JSON defensively. Anything that is not a well-formed
 * candidate list is treated as "no choice on offer", never as an error the
 * browser can trigger.
 */
export function parseCandidates(raw: string | null | undefined): StoredCandidate[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const valid: StoredCandidate[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const { h, mask } = entry as Record<string, unknown>;
    if (typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) continue;
    if (typeof mask !== "string" || !mask) continue;
    valid.push({ h, mask });
  }
  return valid;
}

/** What the browser is allowed to see: an index and a mask. */
export function maskedChoices(candidates: StoredCandidate[]): { index: number; mask: string }[] {
  return candidates.map((candidate, index) => ({ index, mask: candidate.mask }));
}

/** Constant-time check that a typed number is the candidate at `index`. */
export function candidateMatches(
  salt: string,
  candidate: StoredCandidate | undefined,
  phoneE164: string,
): boolean {
  if (!candidate) return false;
  const actual = Buffer.from(digest(salt, phoneE164), "hex");
  const expected = Buffer.from(candidate.h, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

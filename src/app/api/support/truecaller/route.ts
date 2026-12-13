import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { one } from "@/lib/db";
import { classifyTruecallerFailure } from "@/lib/auth/verification/truecaller-parse";

/**
 * Read-only support lookup for a quoted Truecaller reference.
 *
 * Why this exists: the browser is told a 12-character reference when a
 * verification fails, and until now the only way to turn that reference into a
 * cause was to open the database by hand. That is exactly the situation that
 * left the first three real-device failures undiagnosable. `request_ref` is
 * indexed, so this is one read.
 *
 * What it will never return: a phone number, the nonce, the cookie hash, the
 * access-token hash, the candidate salt or digests, a profile body, a partner
 * key, or an environment value. Only our own state-machine vocabulary and
 * timestamps, which is what a failure report needs.
 *
 * It fails closed. Without `KHATA_DIAG_TOKEN` in the environment the route is
 * a 404, so an unconfigured deployment (production included) has no such
 * surface at all. With it, a wrong or missing bearer token is the same 404: the
 * caller learns nothing about whether the route is armed.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The reference is exactly what `truecallerRequestRef` produces. */
const REF_PATTERN = /^[0-9a-f]{12}$/;

/**
 * Codes we are willing to echo. They are our own closed vocabulary and carry no
 * personal data; anything unexpected in the column is reported as `other`
 * rather than copied into a response.
 */
const KNOWN_CODE_PATTERN =
  /^(callback\.(payload_invalid|unknown_request|expired|missing_token|endpoint_untrusted|token_replayed|not_pending)|profile\.(unreachable|malformed|phones_missing|phones_not_strings|phones_non_indian|phones_ambiguous|no_usable_phone)|profile\.http_[0-9]{3})$/;

interface Row {
  status: string;
  failure_reason: string | null;
  created_at: string;
  expires_at: string;
  completed_at: string | null;
  claimed_at: string | null;
  flow_invoked_at: string | null;
  token_claimed: number;
  has_candidates: number;
  detail_json: string | null;
}

/**
 * The shape of a refused phone list, re-checked before it is returned.
 *
 * The row was written by this codebase, but a response is still built from
 * primitives: three non-negative integers, types that are plain JSON type names,
 * and field identifiers. Anything else in the stored JSON is dropped rather
 * than echoed.
 */
function sanitizeShape(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const detail = parsed as Record<string, unknown>;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
  const names = (value: unknown, pattern: RegExp) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && pattern.test(item)).slice(0, 8)
      : [];
  return {
    entries: count(detail.entries),
    strings: count(detail.strings),
    indian: count(detail.indian),
    types: names(detail.types, /^[a-z]{1,10}$/),
    keys: names(detail.keys, /^[A-Za-z0-9_]{1,24}$/),
  };
}

function notFound(): Response {
  // Same answer for "route not configured", "wrong token" and "unknown
  // reference": a caller who is not the operator cannot tell them apart.
  return NextResponse.json(
    { error: "not_found" },
    { status: 404, headers: { "cache-control": "no-store" } },
  );
}

function tokenMatches(header: string | null, expected: string): boolean {
  const presented = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!presented) return false;
  const a = createHash("sha256").update(presented).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request): Promise<Response> {
  const expected = process.env.KHATA_DIAG_TOKEN?.trim();
  if (!expected) return notFound();
  if (!tokenMatches(request.headers.get("authorization"), expected)) return notFound();

  const ref = new URL(request.url).searchParams.get("ref")?.trim().toLowerCase() ?? "";
  if (!REF_PATTERN.test(ref)) {
    return NextResponse.json(
      { error: "ref_format" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const row = await one<Row>(
    `SELECT r.status, r.failure_reason, r.created_at, r.expires_at,
            r.completed_at, r.claimed_at, r.flow_invoked_at,
            CASE WHEN r.access_token_hash IS NULL THEN 0 ELSE 1 END AS token_claimed,
            CASE
              WHEN s.candidate_hashes IS NULL OR s.candidate_hashes = '' OR s.candidate_hashes = '[]'
              THEN 0 ELSE 1
            END AS has_candidates,
            d.detail_json
       FROM truecaller_request_state s
       JOIN truecaller_requests r ON r.nonce = s.nonce
       LEFT JOIN truecaller_diagnostics d ON d.nonce = s.nonce
      WHERE s.request_ref = ?`,
    [ref],
  );

  if (!row) {
    // A reference this deployment never issued, or one from a schema version
    // that did not store references yet. Both are "no row", not an error.
    return NextResponse.json(
      { ref, found: false },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  const code = row.failure_reason && KNOWN_CODE_PATTERN.test(row.failure_reason)
    ? row.failure_reason
    : row.failure_reason
      ? "other"
      : null;

  const callbackReceived =
    row.flow_invoked_at !== null ||
    row.token_claimed === 1 ||
    row.status !== "pending";

  return NextResponse.json(
    {
      ref,
      found: true,
      status: row.status,
      failureCode: code,
      failureClass: row.failure_reason ? classifyTruecallerFailure(code) : null,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      completedAt: row.completed_at,
      // Timestamps only. Never the nonce, a digest, a number or a token.
      flowInvoked: row.flow_invoked_at !== null,
      callbackReceived,
      profileRequested: row.token_claimed === 1,
      choiceDigestsPresent: row.has_candidates === 1,
      // Absent unless the profile was refused because of its phone list: then
      // the JSON types and field names of that list, and nothing from it.
      profileShape: sanitizeShape(row.detail_json),
      sessionIssued: row.status === "claimed",
    },
    { status: 200, headers: { "cache-control": "no-store" } },
  );
}

export async function POST(): Promise<Response> {
  return NextResponse.json(
    { error: "method" },
    { status: 405, headers: { "cache-control": "no-store" } },
  );
}

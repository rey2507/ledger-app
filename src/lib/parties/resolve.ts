import { all, newId, nowIso, one, run, transaction, type SqlParam } from "../db";
import { insertAudit } from "../db/events";
import { advanceOf, outstandingOf, type PartyRow } from "../queries/parties";

/**
 * Party resolution.
 *
 * The rule is simple and deliberately unforgiving: a name either matches a
 * record in this business or it does not. There is no "closest" person, no
 * surname guess and no cross-tenant search. If more than one person matches,
 * the answer is a question, never a choice made on the owner's behalf.
 *
 * Aliases are equalities a person explicitly established in this business, not
 * fuzzy spellings. A name that is merely similar is not an alias.
 */

export type MatchBasis = "exact" | "alias" | "partial";

export interface PartyCandidate {
  id: string;
  name: string;
  kind: "customer" | "supplier";
  outstanding: number;
  advance: number;
}

export type Resolution =
  | { status: "none"; query: string }
  | { status: "resolved"; query: string; basis: MatchBasis; party: PartyCandidate }
  | { status: "ambiguous"; query: string; candidates: PartyCandidate[] };

const TOKENS = /[^a-z0-9]+/g;
const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "shri", "sri", "smt", "dr"]);
const LEGAL_SUFFIXES = new Set(["pvt", "ltd", "limited", "llp", "inc", "co", "company"]);

/** Case, punctuation, honorifics and legal suffixes are not part of an identity. */
export function normalizePartyName(value: string): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(TOKENS, " ")
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token && !HONORIFICS.has(token) && !LEGAL_SUFFIXES.has(token))
    .join(" ");
}

function tokensOf(value: string): string[] {
  const normalized = normalizePartyName(value);
  return normalized ? normalized.split(" ") : [];
}

function toCandidate(party: PartyRow): PartyCandidate {
  return {
    id: party.id,
    name: party.name,
    kind: party.kind,
    outstanding: outstandingOf(party),
    advance: advanceOf(party),
  };
}

async function activeParties(businessId: string, kind?: "customer" | "supplier"): Promise<PartyRow[]> {
  const kindClause = kind ? "AND p.kind = ?" : "";
  const params: SqlParam[] = kind ? [businessId, kind] : [businessId];
  return all<PartyRow>(
    `SELECT p.id, p.kind, p.name, p.contact_person, p.phone, p.email, p.gstin, p.address,
            p.notes, p.is_archived, p.created_at,
            COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor)
                      FROM journal_lines jl WHERE jl.ledger_account_id = p.ledger_account_id), 0) AS ledger_net,
            0 AS entries, NULL AS last_activity
     FROM parties p
     WHERE p.business_id = ? AND p.is_archived = 0 ${kindClause}
     ORDER BY p.name`,
    params,
  );
}

async function aliasesFor(businessId: string, kind?: "customer" | "supplier") {
  const kindClause = kind ? "AND p.kind = ?" : "";
  const params: SqlParam[] = kind ? [businessId, kind] : [businessId];
  return all<{ party_id: string; normalized_alias: string; alias: string }>(
    `SELECT a.party_id, a.normalized_alias, a.alias
     FROM party_aliases a JOIN parties p ON p.id = a.party_id
     WHERE a.business_id = ? AND p.is_archived = 0 ${kindClause}`,
    params,
  );
}

export async function resolveParty(
  businessId: string,
  rawQuery: string,
  kind?: "customer" | "supplier",
): Promise<Resolution> {
  const query = (rawQuery ?? "").trim().replace(/[?!.,]+$/g, "");
  const normalized = normalizePartyName(query);
  if (!normalized) return { status: "none", query };

  const parties = await activeParties(businessId, kind);
  if (parties.length === 0) return { status: "none", query };

  const exact = parties.filter((party) => normalizePartyName(party.name) === normalized);
  if (exact.length === 1) {
    return { status: "resolved", query, basis: "exact", party: toCandidate(exact[0]) };
  }
  if (exact.length > 1) {
    return { status: "ambiguous", query, candidates: exact.map(toCandidate) };
  }

  // An alias is only usable if exactly one party owns it. The schema enforces
  // uniqueness per business, so this can only be broader than one when a kind
  // filter was omitted and two different people share an alias.
  const aliasMatches = new Set(
    (await aliasesFor(businessId, kind))
      .filter((row) => row.normalized_alias === normalized)
      .map((row) => row.party_id),
  );
  if (aliasMatches.size === 1) {
    const party = parties.find((row) => row.id === [...aliasMatches][0]);
    if (party) return { status: "resolved", query, basis: "alias", party: toCandidate(party) };
  }
  if (aliasMatches.size > 1) {
    return {
      status: "ambiguous",
      query,
      candidates: parties.filter((row) => aliasMatches.has(row.id)).map(toCandidate),
    };
  }

  // Whole-word containment only: "Suresh" matches Suresh Kumar, "Rahul" matches
  // nobody. Partial spellings are not treated as the same person.
  const queryTokens = tokensOf(query);
  const matches = parties.filter((party) => {
    const nameTokens = tokensOf(party.name);
    if (queryTokens.length === 0) return false;
    return queryTokens.every((token) => nameTokens.includes(token));
  });

  if (matches.length === 1) {
    return { status: "resolved", query, basis: "partial", party: toCandidate(matches[0]) };
  }
  if (matches.length > 1) {
    return { status: "ambiguous", query, candidates: matches.map(toCandidate) };
  }
  return { status: "none", query };
}

export interface AliasRow {
  id: string;
  party_id: string;
  alias: string;
  normalized_alias: string;
  created_at: string;
}

export async function listPartyAliases(businessId: string, partyId: string): Promise<AliasRow[]> {
  return all<AliasRow>(
    `SELECT id, party_id, alias, normalized_alias, created_at
     FROM party_aliases WHERE business_id = ? AND party_id = ? ORDER BY alias`,
    [businessId, partyId],
  );
}

/**
 * Explicitly link a second name to one person. Rejected if the alias is not
 * unique, if it equals another party's name, or if the party belongs to a
 * different business.
 */
export async function addPartyAlias(input: {
  businessId: string;
  partyId: string;
  alias: string;
  actor: string;
}): Promise<{ ok: true; id: string } | { ok: false; reason: "empty" | "not_found" | "conflict" }> {
  const alias = input.alias.trim();
  const normalized = normalizePartyName(alias);
  if (!normalized) return { ok: false, reason: "empty" };

  const party = await one<{ id: string; name: string }>(
    `SELECT id, name FROM parties WHERE id = ? AND business_id = ? AND is_archived = 0`,
    [input.partyId, input.businessId],
  );
  if (!party) return { ok: false, reason: "not_found" };
  if (normalizePartyName(party.name) === normalized) return { ok: true, id: "" };

  // An alias that is already another person's full name would make every
  // question about that name ambiguous, so it is refused instead.
  const nameCollision = (await activeParties(input.businessId)).some(
    (row) => row.id !== input.partyId && normalizePartyName(row.name) === normalized,
  );
  if (nameCollision) return { ok: false, reason: "conflict" };

  const existing = await one<{ party_id: string }>(
    `SELECT party_id FROM party_aliases WHERE business_id = ? AND normalized_alias = ?`,
    [input.businessId, normalized],
  );
  if (existing) return { ok: false, reason: "conflict" };

  return transaction(() => {
    const id = newId();
    run(
      `INSERT INTO party_aliases (id, business_id, party_id, alias, normalized_alias, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, input.businessId, input.partyId, alias, normalized, nowIso(), input.actor],
    );
    void insertAudit(
      input.businessId,
      "party",
      input.partyId,
      "alias_added",
      input.actor,
      `Alias "${alias}" linked to ${party.name}`,
      { alias },
    );
    return { ok: true as const, id };
  });
}

export async function removePartyAlias(input: {
  businessId: string;
  aliasId: string;
  actor: string;
}): Promise<{ ok: boolean }> {
  const existing = await one<{ id: string; party_id: string; alias: string }>(
    `SELECT id, party_id, alias FROM party_aliases WHERE id = ? AND business_id = ?`,
    [input.aliasId, input.businessId],
  );
  if (!existing) return { ok: false };
  transaction(() => {
    run(`DELETE FROM party_aliases WHERE id = ? AND business_id = ?`, [
      input.aliasId,
      input.businessId,
    ]);
    void insertAudit(
      input.businessId,
      "party",
      existing.party_id,
      "alias_removed",
      input.actor,
      `Alias "${existing.alias}" removed`,
      { alias: existing.alias },
    );
  });
  return { ok: true };
}

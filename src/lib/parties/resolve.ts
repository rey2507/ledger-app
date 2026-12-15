import "server-only";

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

// Unicode letters and digits are part of a name. A name in Tamil, Bengali,
// Devanagari, Urdu or any other Indian script must match as itself, not
// collapse to an empty string.
const TOKENS = /[^\p{L}\p{M}\p{N}]+/gu;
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
            COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor)
                      FROM journal_lines jl
                      WHERE jl.ledger_account_id IN (
                        SELECT pa.ledger_account_id FROM party_accounts pa
                        WHERE pa.party_id = p.id AND pa.side = 'customer'
                        UNION SELECT p.ledger_account_id WHERE p.kind = 'customer'
                      )), 0) AS receivable_net,
            COALESCE((SELECT SUM(jl.debit_minor - jl.credit_minor)
                      FROM journal_lines jl
                      WHERE jl.ledger_account_id IN (
                        SELECT pa.ledger_account_id FROM party_accounts pa
                        WHERE pa.party_id = p.id AND pa.side = 'supplier'
                        UNION SELECT p.ledger_account_id WHERE p.kind = 'supplier'
                      )), 0) AS payable_net,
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

/** The least a party needs to be matched. A light query can supply these. */
export interface MatchableParty {
  id: string;
  name: string;
  kind: "customer" | "supplier";
}

export interface AliasEntry {
  party_id: string;
  normalized_alias: string;
}

export type PartyMatch<P extends MatchableParty> =
  | { status: "resolved"; basis: MatchBasis; party: P }
  | { status: "ambiguous"; parties: P[] }
  | { status: "none" };

/**
 * The matching rules, as one pure function.
 *
 * `resolveParty` reads the rows and calls this. The discovery context keeps the
 * same rows in memory for one request and calls the same function for every
 * candidate. Two callers, one rule set: a name cannot mean one person on the Add
 * screen and another in a form.
 */
export function matchParty<P extends MatchableParty>(
  parties: P[],
  aliases: AliasEntry[],
  rawQuery: string,
): PartyMatch<P> {
  const query = (rawQuery ?? "").trim().replace(/[?!.,]+$/g, "");
  const normalized = normalizePartyName(query);
  if (!normalized || parties.length === 0) return { status: "none" };

  const exact = parties.filter((party) => normalizePartyName(party.name) === normalized);
  if (exact.length === 1) return { status: "resolved", basis: "exact", party: exact[0] };
  if (exact.length > 1) return { status: "ambiguous", parties: exact };

  // An alias is only usable if exactly one party owns it. Restricting the rows
  // to the parties in hand also applies a kind filter, if the caller passed one.
  const ids = new Set(parties.map((party) => party.id));
  const aliasMatches = new Set(
    aliases
      .filter((row) => row.normalized_alias === normalized && ids.has(row.party_id))
      .map((row) => row.party_id),
  );
  if (aliasMatches.size === 1) {
    const party = parties.find((row) => row.id === [...aliasMatches][0]);
    if (party) return { status: "resolved", basis: "alias", party };
  }
  if (aliasMatches.size > 1) {
    return { status: "ambiguous", parties: parties.filter((row) => aliasMatches.has(row.id)) };
  }

  // Whole-word containment only: "Suresh" matches Suresh Kumar, "Rahul" matches
  // nobody. Partial spellings are not treated as the same person.
  const queryTokens = tokensOf(query);
  if (queryTokens.length === 0) return { status: "none" };
  const matches = parties.filter((party) => {
    const nameTokens = tokensOf(party.name);
    return queryTokens.every((token) => nameTokens.includes(token));
  });

  if (matches.length === 1) return { status: "resolved", basis: "partial", party: matches[0] };
  if (matches.length > 1) return { status: "ambiguous", parties: matches };
  return { status: "none" };
}

/**
 * One contact the owner picked in the assistant's clarification list.
 *
 * The id is checked against this business's active contacts. An id from
 * another business is `none`, exactly like an unknown name.
 */
export async function resolvePartyById(businessId: string, partyId: string): Promise<Resolution> {
  if (!partyId || typeof partyId !== "string") return { status: "none", query: "" };
  const parties = await activeParties(businessId);
  const party = parties.find((row) => row.id === partyId);
  if (!party) return { status: "none", query: partyId };
  return { status: "resolved", query: party.name, basis: "exact", party: toCandidate(party) };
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

  const aliases = await aliasesFor(businessId, kind);
  const match = matchParty(parties, aliases, query);
  if (match.status === "resolved") {
    return { status: "resolved", query, basis: match.basis, party: toCandidate(match.party) };
  }
  if (match.status === "ambiguous") {
    return { status: "ambiguous", query, candidates: match.parties.map(toCandidate) };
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

import "server-only";

import { newId, nowIso, one, run } from "../db";

/**
 * The two financial sides of a contact.
 *
 * A person can be both a buyer and a supplier. Each side has its own ledger
 * account, and the two balances are never added together or netted.
 * `parties.ledger_account_id` still exists as the first side, so old code keeps
 * reading the same account it always did.
 */
export type PartySide = "customer" | "supplier";

export const PARTY_ROLES = ["customer", "supplier", "distributor", "stockist", "other"] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

export function isPartyRole(value: string): value is PartyRole {
  return (PARTY_ROLES as readonly string[]).includes(value);
}

/** Only these two decide which balance a contact can have. */
export function isFinancialRole(value: PartyRole): value is PartySide {
  return value === "customer" || value === "supplier";
}

export function ledgerKindForSide(side: PartySide): "receivable" | "payable" {
  return side === "customer" ? "receivable" : "payable";
}

export function accountCodeForSide(side: PartySide, partyId: string): string {
  return `${side === "customer" ? "AR" : "AP"}-${partyId.slice(0, 8).toUpperCase()}`;
}

/** Financial roles in a stable order, with the primary side first. */
export function financialSides(roles: readonly PartyRole[], primary: PartySide): PartySide[] {
  const sides = roles.filter(isFinancialRole);
  if (!sides.includes(primary)) sides.unshift(primary);
  return [primary, ...sides.filter((side) => side !== primary)];
}

/**
 * The account a posting on one side must use.
 *
 * Order: the explicit `party_accounts` row, then the legacy
 * `parties.ledger_account_id` when its kind matches the side. When neither
 * works the answer is null and the caller refuses the posting. It never falls
 * back to the other side.
 */
export async function resolvePartyAccount(
  businessId: string,
  partyId: string,
  side: PartySide,
): Promise<string | null> {
  const kind = ledgerKindForSide(side);
  const explicit = await one<{ ledger_account_id: string }>(
    `SELECT pa.ledger_account_id
     FROM party_accounts pa
     JOIN ledger_accounts la ON la.id = pa.ledger_account_id
     WHERE pa.business_id = ? AND pa.party_id = ? AND pa.side = ? AND la.kind = ?
     LIMIT 1`,
    [businessId, partyId, side, kind],
  );
  if (explicit) return explicit.ledger_account_id;

  const legacy = await one<{ ledger_account_id: string }>(
    `SELECT p.ledger_account_id
     FROM parties p
     JOIN ledger_accounts la ON la.id = p.ledger_account_id
     WHERE p.id = ? AND p.business_id = ? AND p.kind = ? AND la.kind = ?`,
    [partyId, businessId, side, kind],
  );
  return legacy?.ledger_account_id ?? null;
}

/** Creates one side's ledger account and links it to the contact. */
export async function createPartyAccount(input: {
  businessId: string;
  partyId: string;
  side: PartySide;
  name: string;
}): Promise<string> {
  const existing = await resolvePartyAccount(input.businessId, input.partyId, input.side);
  if (existing) return existing;

  const ledgerId = newId();
  const at = nowIso();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [
      ledgerId,
      input.businessId,
      accountCodeForSide(input.side, input.partyId),
      input.name,
      ledgerKindForSide(input.side),
      at,
    ],
  );
  await run(
    `INSERT INTO party_accounts (id, business_id, party_id, side, ledger_account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId(), input.businessId, input.partyId, input.side, ledgerId, at],
  );
  return ledgerId;
}

export async function listPartyRoles(businessId: string, partyId: string): Promise<PartyRole[]> {
  const rows = await one<{ roles: string | null }>(
    `SELECT group_concat(role, ',') AS roles
     FROM party_roles WHERE business_id = ? AND party_id = ?`,
    [businessId, partyId],
  );
  return (rows?.roles ?? "")
    .split(",")
    .filter(isPartyRole)
    .sort((a, b) => PARTY_ROLES.indexOf(a) - PARTY_ROLES.indexOf(b));
}

export async function addPartyRole(
  businessId: string,
  partyId: string,
  role: PartyRole,
): Promise<void> {
  await run(
    `INSERT OR IGNORE INTO party_roles (id, business_id, party_id, role, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [newId(), businessId, partyId, role, nowIso()],
  );
}

export type RoleRemovalProblem = "last_financial_role" | "has_entries";

/**
 * Why a role cannot be removed, or null when it can.
 *
 * Checked before any write so a refusal never leaves half a change behind.
 * The last financial role is refused: without one the contact has no balance.
 * A side that already carries postings is refused too, because removing it
 * would hide real money from the contact page.
 */
export async function roleRemovalProblem(
  businessId: string,
  partyId: string,
  role: PartyRole,
  financialRolesLeft: number,
): Promise<RoleRemovalProblem | null> {
  if (!isFinancialRole(role)) return null;
  if (financialRolesLeft <= 0) return "last_financial_role";

  const account = await resolvePartyAccount(businessId, partyId, role);
  if (!account) return null;
  const used = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM journal_lines WHERE ledger_account_id = ?`,
    [account],
  );
  return Number(used?.n ?? 0) > 0 ? "has_entries" : null;
}

export async function removePartyRole(
  businessId: string,
  partyId: string,
  role: PartyRole,
): Promise<{ ok: true } | { ok: false; reason: RoleRemovalProblem }> {
  if (isFinancialRole(role)) {
    const remaining = await one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM party_roles
       WHERE business_id = ? AND party_id = ? AND role IN ('customer','supplier') AND role <> ?`,
      [businessId, partyId, role],
    );
    const problem = await roleRemovalProblem(
      businessId,
      partyId,
      role,
      Number(remaining?.n ?? 0),
    );
    if (problem) return { ok: false, reason: problem };
  }

  await run(`DELETE FROM party_roles WHERE business_id = ? AND party_id = ? AND role = ?`, [
    businessId,
    partyId,
    role,
  ]);
  return { ok: true };
}

export type CityStatus = "known" | "unknown" | "unreviewed";

export interface CityInput {
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  /** True when the owner said the city is not known. */
  cityUnknown?: boolean;
  /** True when the owner has looked and typed a city. */
  cityKnown?: boolean;
}

export interface CityFields {
  city: string | null;
  state: string | null;
  pincode: string | null;
  city_status: CityStatus;
}

export type CityParse = { ok: true; fields: CityFields } | { ok: false; reason: "pincode" | "city" };

/**
 * The one rule for a place field.
 *
 * - a typed city is `known`;
 * - "I do not know the city" is `unknown`;
 * - a blank field nobody looked at is `unreviewed`.
 *
 * `address` is never read here. A pincode must be six digits and never produces
 * a city.
 */
export function parseCityInput(input: CityInput): CityParse {
  const city = (input.city ?? "").trim().replace(/\s+/g, " ") || null;
  const state = (input.state ?? "").trim().replace(/\s+/g, " ") || null;
  const pincodeRaw = (input.pincode ?? "").trim();
  const pincode = pincodeRaw || null;

  if (pincode && !/^\d{6}$/.test(pincode)) return { ok: false, reason: "pincode" };
  if (city && input.cityUnknown) return { ok: false, reason: "city" };

  const city_status: CityStatus = city
    ? "known"
    : input.cityUnknown
      ? "unknown"
      : input.cityKnown
        ? "unreviewed"
        : "unreviewed";

  return { ok: true, fields: { city, state, pincode, city_status } };
}

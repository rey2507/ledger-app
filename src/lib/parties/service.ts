import "server-only";

import { newId, nowIso, run } from "../db";
import { logAudit } from "../ledger";
import {
  accountCodeForSide,
  addPartyRole,
  createPartyAccount,
  financialSides,
  ledgerKindForSide,
  parseCityInput,
  type CityInput,
  type PartyRole,
} from "./accounts";

/**
 * One place that creates a contact.
 *
 * Manual entry and automatic preparation both end here, so a person discovered
 * from a pasted invoice has exactly the same ledger accounts, roles, audit entry
 * and duplicate behaviour as one typed into the dialog.
 *
 * `kind` stays the primary financial side for old callers and old links. `roles`
 * may add the other financial side and any label. A contact is never duplicated
 * to hold a second relationship.
 */
export interface NewPartyInput extends CityInput {
  businessId: string;
  actor: string;
  kind: "customer" | "supplier";
  name: string;
  phone?: string;
  contactPerson?: string;
  email?: string;
  gstin?: string;
  address?: string;
  notes?: string;
  roles?: PartyRole[];
}

async function ledgerAccount(businessId: string, code: string, name: string, kind: string): Promise<string> {
  const id = newId();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [id, businessId, code, name, kind, nowIso()],
  );
  return id;
}

export async function createPartyRecord(input: NewPartyInput): Promise<{ id: string }> {
  const id = newId();
  const at = nowIso();
  const place = parseCityInput(input);
  if (!place.ok) throw new Error(`Invalid place fields: ${place.reason}`);

  const requested = (input.roles ?? []).filter((role) => role !== input.kind);
  const sides = financialSides([input.kind, ...requested], input.kind);
  const labelRoles = requested.filter(
    (role) => role !== "customer" && role !== "supplier",
  );

  const ledgerId = await ledgerAccount(
    input.businessId,
    accountCodeForSide(input.kind, id),
    input.name,
    ledgerKindForSide(input.kind),
  );

  await run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes,
       is_archived, created_at, updated_at, city, state, pincode, city_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.businessId,
      ledgerId,
      input.kind,
      input.name,
      input.contactPerson?.trim() || null,
      input.phone?.trim() || null,
      input.email?.trim() || null,
      input.gstin?.trim().toUpperCase() || null,
      input.address?.trim() || null,
      input.notes?.trim() || null,
      at,
      at,
      place.fields.city,
      place.fields.state,
      place.fields.pincode,
      place.fields.city_status,
    ],
  );

  // The primary side is the account already on `parties`. A second financial
  // side gets its own account; nothing is shared and nothing is merged.
  await run(
    `INSERT INTO party_accounts (id, business_id, party_id, side, ledger_account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId(), input.businessId, id, input.kind, ledgerId, at],
  );
  for (const side of sides) {
    if (side !== input.kind) {
      await createPartyAccount({ businessId: input.businessId, partyId: id, side, name: input.name });
    }
  }

  for (const role of [input.kind, ...sides.filter((side) => side !== input.kind), ...labelRoles]) {
    await addPartyRole(input.businessId, id, role);
  }

  await logAudit(input.businessId, "party", id, "created", input.actor, `Added ${input.kind} ${input.name}`, {
    kind: input.kind,
    roles: [input.kind, ...sides.filter((side) => side !== input.kind), ...labelRoles],
    cityStatus: place.fields.city_status,
    name: input.name,
    via: input.notes?.startsWith("From ") ? "intake" : "manual",
  });

  return { id };
}

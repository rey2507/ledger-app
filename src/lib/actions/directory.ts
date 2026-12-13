"use server";

import { revalidatePath } from "next/cache";
import { all, newId, nowIso, one, run } from "@/lib/db";
import { authorize } from "@/lib/auth/context";
import { validateEmail } from "@/lib/auth/credential-policy";
import { logAudit } from "@/lib/ledger";
import { createPartyRecord } from "@/lib/parties/service";
import {
  addPartyRole,
  createPartyAccount,
  isFinancialRole,
  isPartyRole,
  listPartyRoles,
  parseCityInput,
  removePartyRole,
  resolvePartyAccount,
  roleRemovalProblem,
  type PartyRole,
} from "@/lib/parties/accounts";
import { addPartyAlias, normalizePartyName } from "@/lib/parties/resolve";
import { parseAmount } from "@/lib/money";
import { ACCOUNT_KINDS, type AccountKind } from "@/lib/domain";

export interface FormState {
  status: "idle" | "ok" | "error";
  message?: string;
  field?: string;
}

const DENIED: FormState = { status: "error", message: "generic" };

async function ledgerAccount(
  businessId: string,
  code: string,
  name: string,
  kind: string,
): Promise<string> {
  const id = newId();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [id, businessId, code, name, kind, nowIso()],
  );
  return id;
}

function readRoles(formData: FormData): PartyRole[] {
  return formData.getAll("role").map(String).filter(isPartyRole);
}

function contactNameKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function contactPhoneKey(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

/**
 * A possible duplicate, for a warning only.
 *
 * The match is narrow on purpose: the same normalised name or the same last ten
 * digits of the phone. A near spelling is not a match, and nothing is merged or
 * refused because of this answer.
 */
export async function findDuplicateContact(
  name: string,
  phone: string,
  excludeId = "",
): Promise<{ id: string; name: string; kind: "customer" | "supplier" } | null> {
  const context = await authorize("financial:read");
  if (!context) return null;

  const nameKey = contactNameKey(name);
  const phoneKey = contactPhoneKey(phone);
  if (!nameKey && !phoneKey) return null;

  const rows = await all<{ id: string; name: string; phone: string | null; kind: "customer" | "supplier" }>(
    `SELECT id, name, phone, kind FROM parties WHERE business_id = ? AND is_archived = 0`,
    [context.business.id],
  );
  const match = rows.find(
    (row) =>
      row.id !== excludeId &&
      ((nameKey && contactNameKey(row.name) === nameKey) ||
        (phoneKey && contactPhoneKey(row.phone ?? "") === phoneKey)),
  );
  return match ? { id: match.id, name: match.name, kind: match.kind } : null;
}

export async function createPartyAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("party:write");
  if (!context) return DENIED;

  const kindRaw = String(formData.get("kind") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const contactPerson = String(formData.get("contactPerson") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const gstin = String(formData.get("gstin") ?? "").trim().toUpperCase();
  const address = String(formData.get("address") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();
  const alias = String(formData.get("alias") ?? "").trim();
  const city = String(formData.get("city") ?? "");
  const state = String(formData.get("state") ?? "");
  const pincode = String(formData.get("pincode") ?? "");
  const cityUnknown = formData.get("cityUnknown") === "1";

  // A caller that predates the role checkboxes still sends only `kind`.
  const submitted = readRoles(formData);
  const roles: PartyRole[] = submitted.length
    ? submitted
    : [kindRaw === "supplier" ? "supplier" : "customer"];
  const financial = roles.filter(isFinancialRole);
  const kind = financial.includes("customer")
    ? "customer"
    : financial.includes("supplier")
      ? "supplier"
      : kindRaw === "supplier"
        ? "supplier"
        : "customer";

  if (!name) return { status: "error", field: "name", message: "nameRequired" };
  if (name.length > 120) return { status: "error", field: "name", message: "nameTooLong" };
  if (financial.length === 0) {
    return { status: "error", field: "roles", message: "partyRoleRequired" };
  }

  const place = parseCityInput({ city, state, pincode, cityUnknown });
  if (!place.ok) {
    return place.reason === "pincode"
      ? { status: "error", field: "pincode", message: "pincodeInvalid" }
      : { status: "error", field: "city", message: "cityConflict" };
  }

  if (alias) {
    const clash = await one<{ party_id: string }>(
      `SELECT party_id FROM party_aliases WHERE business_id = ? AND normalized_alias = ?`,
      [context.business.id, normalizePartyName(alias)],
    );
    if (clash) return { status: "error", field: "alias", message: "aliasConflict" };
  }

  // The same service the automatic preparation path uses, so a person created
  // from a pasted invoice and one typed here are indistinguishable in the book.
  const { id } = await createPartyRecord({
    businessId: context.business.id,
    actor: context.user.id,
    kind,
    name,
    phone,
    contactPerson,
    email,
    gstin,
    address,
    notes,
    roles,
    city,
    state,
    pincode,
    cityUnknown,
  });

  if (alias) {
    await addPartyAlias({
      businessId: context.business.id,
      partyId: id,
      alias,
      actor: context.user.id,
    });
  }

  revalidatePath("/customers");
  revalidatePath("/suppliers");
  return { status: "ok", message: id };
}

export async function updatePartyAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("party:write");
  if (!context) return DENIED;

  const id = String(formData.get("id") ?? "");
  const businessId = context.business.id;
  const existing = await one<{
    name: string;
    kind: "customer" | "supplier";
    city: string | null;
    city_status: string;
  }>(`SELECT name, kind, city, city_status FROM parties WHERE id = ? AND business_id = ?`, [
    id,
    businessId,
  ]);
  if (!existing) return { status: "error", message: "notFound" };

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { status: "error", field: "name", message: "nameRequired" };
  if (name.length > 120) return { status: "error", field: "name", message: "nameTooLong" };

  const submitted = readRoles(formData);
  const current = await listPartyRoles(businessId, id);
  const desired: PartyRole[] = submitted.length ? submitted : current;
  const desiredFinancial = desired.filter(isFinancialRole);
  if (desiredFinancial.length === 0) {
    return { status: "error", field: "roles", message: "partyRoleRequired" };
  }

  const city = String(formData.get("city") ?? "");
  const place = parseCityInput({
    city,
    state: String(formData.get("state") ?? ""),
    pincode: String(formData.get("pincode") ?? ""),
    cityUnknown: formData.get("cityUnknown") === "1",
  });
  if (!place.ok) {
    return place.reason === "pincode"
      ? { status: "error", field: "pincode", message: "pincodeInvalid" }
      : { status: "error", field: "city", message: "cityConflict" };
  }

  const alias = String(formData.get("alias") ?? "").trim();
  if (alias) {
    const clash = await one<{ party_id: string }>(
      `SELECT party_id FROM party_aliases WHERE business_id = ? AND normalized_alias = ? AND party_id <> ?`,
      [businessId, normalizePartyName(alias), id],
    );
    if (clash) return { status: "error", field: "alias", message: "aliasConflict" };
  }

  // Every refusal is decided before the first write, so a rejected change
  // leaves the contact exactly as it was.
  for (const role of current) {
    if (desired.includes(role)) continue;
    const problem = await roleRemovalProblem(businessId, id, role, desiredFinancial.length);
    if (problem) {
      return {
        status: "error",
        field: "roles",
        message: problem === "has_entries" ? "roleHasEntries" : "partyRoleRequired",
      };
    }
  }

  // Add the new side first, so a contact is never left with no role at all.
  for (const side of desiredFinancial) {
    await createPartyAccount({ businessId, partyId: id, side, name });
    await addPartyRole(businessId, id, side);
  }
  for (const role of desired) {
    if (!current.includes(role)) await addPartyRole(businessId, id, role);
  }
  for (const role of current) {
    if (!desired.includes(role)) await removePartyRole(businessId, id, role);
  }

  // `parties.kind` stays a real financial side for old code. If the owner
  // removed that side, the remaining side becomes the primary one.
  let kind = existing.kind;
  let primaryLedger: string | null = null;
  if (!desiredFinancial.includes(existing.kind)) {
    kind = desiredFinancial[0];
    primaryLedger = await resolvePartyAccount(businessId, id, kind);
  }

  await run(
    `UPDATE parties SET name = ?, contact_person = ?, phone = ?, email = ?, gstin = ?, address = ?, notes = ?, updated_at = ?,
       city = ?, state = ?, pincode = ?, city_status = ?
       ${primaryLedger ? ", kind = ?, ledger_account_id = ?" : ""}
     WHERE id = ? AND business_id = ?`,
    [
      name,
      String(formData.get("contactPerson") ?? "").trim() || null,
      String(formData.get("phone") ?? "").trim() || null,
      String(formData.get("email") ?? "").trim() || null,
      String(formData.get("gstin") ?? "").trim().toUpperCase() || null,
      String(formData.get("address") ?? "").trim() || null,
      String(formData.get("notes") ?? "").trim() || null,
      nowIso(),
      place.fields.city,
      place.fields.state,
      place.fields.pincode,
      place.fields.city_status,
      ...(primaryLedger ? [kind, primaryLedger] : []),
      id,
      businessId,
    ],
  );

  if (alias) {
    await addPartyAlias({ businessId, partyId: id, alias, actor: context.user.id });
  }

  await logAudit(businessId, "party", id, "edited", context.user.id, `Edited ${name}`, {
    name,
    roles: desired,
    city: place.fields.city,
    cityStatus: place.fields.city_status,
    previousCity: existing.city,
    previousCityStatus: existing.city_status,
  });
  revalidatePath("/customers");
  revalidatePath("/suppliers");
  revalidatePath(`/customers/${id}`);
  revalidatePath(`/suppliers/${id}`);
  return { status: "ok" };
}

export async function createAccountAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("account:write");
  if (!context) return DENIED;

  const name = String(formData.get("name") ?? "").trim();
  const kind = String(formData.get("kind") ?? "");
  const institution = String(formData.get("institution") ?? "").trim();
  const masked = String(formData.get("masked") ?? "").trim();
  const openingRaw = String(formData.get("opening") ?? "").trim();
  const openingDate = String(formData.get("openingDate") ?? "");

  if (!name) return { status: "error", field: "name", message: "nameRequired" };
  if (!(ACCOUNT_KINDS as readonly string[]).includes(kind)) {
    return { status: "error", field: "kind", message: "kindRequired" };
  }

  let opening = 0;
  if (openingRaw) {
    const parsed = parseAmount(openingRaw);
    if (!parsed.ok) return { status: "error", field: "opening", message: "amountInvalid" };
    opening = parsed.minor;
  }

  const id = newId();
  const ledgerId = await ledgerAccount(
    context.business.id,
    `AST-${id.slice(0, 8).toUpperCase()}`,
    name,
    "asset",
  );
  const order = Number(
    (
      await one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM financial_accounts WHERE business_id = ?`,
        [context.business.id],
      )
    )?.n ?? 0,
  );

  await run(
    `INSERT INTO financial_accounts (id, business_id, ledger_account_id, name, kind, institution,
      masked_number, opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      id,
      context.business.id,
      ledgerId,
      name,
      kind as AccountKind,
      institution || null,
      masked || null,
      opening,
      openingDate || null,
      String(formData.get("notes") ?? "").trim() || null,
      order + 1,
      nowIso(),
      nowIso(),
    ],
  );

  await logAudit(
    context.business.id,
    "account",
    id,
    "created",
    context.user.id,
    `Added account ${name}`,
    { name, kind, opening },
  );

  revalidatePath("/accounts");
  revalidatePath("/");
  return { status: "ok", message: id };
}

export async function updateBusinessAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("business:write");
  if (!context) return DENIED;

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { status: "error", field: "name", message: "nameRequired" };
  if (name.length > 160) return { status: "error", field: "name", message: "nameTooLong" };

  // The business email is optional, but if one is given it must be a valid
  // address. Checked here, never only in the browser.
  const email = String(formData.get("email") ?? "").trim();
  if (email) {
    const check = validateEmail(email);
    if (!check.ok) {
      return {
        status: "error",
        field: "email",
        message: check.reason === "email_too_long" ? "emailTooLong" : "emailInvalid",
      };
    }
  }

  await run(
    `UPDATE business SET name = ?, legal_name = ?, address = ?, phone = ?, email = ?, gstin = ?, updated_at = ?
     WHERE id = ?`,
    [
      name,
      String(formData.get("legalName") ?? "").trim() || null,
      String(formData.get("address") ?? "").trim() || null,
      String(formData.get("phone") ?? "").trim() || null,
      email || null,
      String(formData.get("gstin") ?? "").trim().toUpperCase() || null,
      nowIso(),
      context.business.id,
    ],
  );

  await logAudit(
    context.business.id,
    "business",
    context.business.id,
    "edited",
    context.user.id,
    "Updated business profile",
    { name },
  );

  revalidatePath("/", "layout");
  return { status: "ok" };
}

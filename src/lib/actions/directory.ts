"use server";

import { revalidatePath } from "next/cache";
import { newId, nowIso, one, run } from "@/lib/db";
import { authorize } from "@/lib/auth/context";
import { logAudit } from "@/lib/ledger";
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

export async function createPartyAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("party:write");
  if (!context) return DENIED;

  const kind = String(formData.get("kind") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const contactPerson = String(formData.get("contactPerson") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const gstin = String(formData.get("gstin") ?? "").trim().toUpperCase();
  const address = String(formData.get("address") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (kind !== "customer" && kind !== "supplier") {
    return { status: "error", message: "generic" };
  }
  if (!name) return { status: "error", field: "name", message: "nameRequired" };
  if (name.length > 120) return { status: "error", field: "name", message: "nameTooLong" };

  const id = newId();
  const ledgerId = await ledgerAccount(
    context.business.id,
    `${kind === "customer" ? "AR" : "AP"}-${id.slice(0, 8).toUpperCase()}`,
    name,
    kind === "customer" ? "receivable" : "payable",
  );

  await run(
    `INSERT INTO parties (id, business_id, ledger_account_id, kind, name, contact_person, phone, email, gstin, address, notes, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      id,
      context.business.id,
      ledgerId,
      kind,
      name,
      contactPerson || null,
      phone || null,
      email || null,
      gstin || null,
      address || null,
      notes || null,
      nowIso(),
      nowIso(),
    ],
  );

  await logAudit(context.business.id, "party", id, "created", context.user.id, `Added ${kind} ${name}`, {
    kind,
    name,
  });

  revalidatePath(`/${kind === "customer" ? "customers" : "suppliers"}`);
  return { status: "ok", message: id };
}

export async function updatePartyAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await authorize("party:write");
  if (!context) return DENIED;

  const id = String(formData.get("id") ?? "");
  const existing = await one<{ name: string }>(
    `SELECT name FROM parties WHERE id = ? AND business_id = ?`,
    [id, context.business.id],
  );
  if (!existing) return { status: "error", message: "notFound" };

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { status: "error", field: "name", message: "nameRequired" };

  await run(
    `UPDATE parties SET name = ?, contact_person = ?, phone = ?, email = ?, gstin = ?, address = ?, notes = ?, updated_at = ?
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
      id,
      context.business.id,
    ],
  );

  await logAudit(context.business.id, "party", id, "edited", context.user.id, `Edited ${name}`, { name });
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

  await run(
    `UPDATE business SET name = ?, legal_name = ?, address = ?, phone = ?, email = ?, gstin = ?, updated_at = ?
     WHERE id = ?`,
    [
      name,
      String(formData.get("legalName") ?? "").trim() || null,
      String(formData.get("address") ?? "").trim() || null,
      String(formData.get("phone") ?? "").trim() || null,
      String(formData.get("email") ?? "").trim() || null,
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

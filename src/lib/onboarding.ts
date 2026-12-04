import { newId, nowIso, one, queueRun, run, transaction } from "./db";
import { logAudit } from "./ledger";
import { isLocale, type Locale } from "./i18n/config";

/**
 * The workspace a phone signup lands in.
 *
 * `sessions.active_business_id` is `NOT NULL`, and every page resolves a
 * membership, so a brand-new user needs a real tenant before they can hold a
 * session. This creates the minimum that makes the books work — a cash account,
 * one income category and two expense categories, each with the ledger account
 * the posting engine requires — and nothing else. Everything optional is filled
 * in later from Settings, exactly as the onboarding copy promises.
 *
 * It is one atomic batch: a half-provisioned tenant (a business with no cash
 * account) would post `balance: unknown` errors on the first entry.
 */
export interface StarterWorkspace {
  businessId: string;
  businessName: string;
}

const DEFAULT_BUSINESS_NAME = "My business";

export async function provisionStarterWorkspace(
  userId: string,
  options: { name?: string; locale?: Locale } = {},
): Promise<StarterWorkspace> {
  const at = nowIso();
  const businessId = newId();
  const businessName = (options.name ?? "").trim() || DEFAULT_BUSINESS_NAME;
  const locale = options.locale && isLocale(options.locale) ? options.locale : "en";

  const cash = { id: newId(), code: "AST-CASH" };
  const bank = { id: newId(), code: "AST-BANK" };
  const sales = { id: newId(), code: "INC-SALES" };
  const purchases = { id: newId(), code: "EXP-PURCHASES" };
  const rent = { id: newId(), code: "EXP-RENT" };
  const cashAccountId = newId();
  const bankAccountId = newId();
  const salesCategory = newId();
  const purchasesCategory = newId();
  const rentCategory = newId();

  await transaction(() => {
    queueRun(
      `INSERT INTO business (id, name, legal_name, currency, locale, timezone, address, phone, email, gstin, created_at, updated_at)
       VALUES (?, ?, NULL, 'INR', ?, 'Asia/Kolkata', NULL, NULL, NULL, NULL, ?, ?)`,
      [businessId, businessName, locale, at, at],
    );
    queueRun(
      `INSERT INTO business_members (id, business_id, user_id, role, created_at)
       VALUES (?, ?, ?, 'owner', ?)`,
      [newId(), businessId, userId, at],
    );

    for (const account of [
      { ...cash, name: "Cash", kind: "asset" },
      { ...bank, name: "Bank", kind: "asset" },
      { ...sales, name: "Sales", kind: "income" },
      { ...purchases, name: "Purchases", kind: "expense" },
      { ...rent, name: "Rent", kind: "expense" },
    ]) {
      queueRun(
        `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        [account.id, businessId, account.code, account.name, account.kind, at],
      );
    }

    queueRun(
      `INSERT INTO financial_accounts
         (id, business_id, ledger_account_id, name, kind, institution, masked_number,
          opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 'Cash counter', 'cash', NULL, NULL, 0, ?, NULL, 0, 1, ?, ?)`,
      [cashAccountId, businessId, cash.id, at.slice(0, 10), at, at],
    );
    queueRun(
      `INSERT INTO financial_accounts
         (id, business_id, ledger_account_id, name, kind, institution, masked_number,
          opening_balance_minor, opening_date, notes, is_archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 'Bank account', 'bank', NULL, NULL, 0, ?, NULL, 0, 2, ?, ?)`,
      [bankAccountId, businessId, bank.id, at.slice(0, 10), at, at],
    );

    for (const category of [
      { id: salesCategory, ledger: sales.id, kind: "income", name: "Sales" },
      { id: purchasesCategory, ledger: purchases.id, kind: "expense", name: "Purchases" },
      { id: rentCategory, ledger: rent.id, kind: "expense", name: "Shop rent" },
    ]) {
      queueRun(
        `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
        [category.id, businessId, category.ledger, category.kind, category.name, at],
      );
    }
  });

  await logAudit(businessId, "business", businessId, "created", userId, "Workspace created", {
    via: "phone_signup",
  });

  return { businessId, businessName };
}

/**
 * Fills in what the welcome screen collected. Every field is optional: the
 * business already exists and works with its defaults.
 */
export async function completeBusinessProfile(
  businessId: string,
  actor: string,
  input: { name?: string; locale?: Locale; gstin?: string; address?: string; businessType?: string },
): Promise<void> {
  const name = (input.name ?? "").trim().slice(0, 120);
  const gstin = (input.gstin ?? "").trim().toUpperCase().slice(0, 15) || null;
  const address = (input.address ?? "").trim().slice(0, 300) || null;
  const locale = input.locale && isLocale(input.locale) ? input.locale : null;
  const at = nowIso();

  await run(
    `UPDATE business
     SET name = COALESCE(NULLIF(?, ''), name),
         gstin = COALESCE(?, gstin),
         address = COALESCE(?, address),
         locale = COALESCE(?, locale),
         updated_at = ?
     WHERE id = ?`,
    [name, gstin, address, locale, at, businessId],
  );

  const businessType = (input.businessType ?? "").trim().slice(0, 40) || null;
  if (businessType) {
    await run(
      `INSERT INTO business_profile (business_id, business_type, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (business_id) DO UPDATE SET business_type = excluded.business_type, updated_at = excluded.updated_at`,
      [businessId, businessType, at],
    );
  }

  await logAudit(businessId, "business", businessId, "profile_updated", actor, "Business profile updated", {
    fields: [name && "name", gstin && "gstin", address && "address", locale && "locale"].filter(Boolean),
  });
}

/** The display name a new account starts with until the welcome screen asks. */
export async function setDisplayName(userId: string, name: string): Promise<void> {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 80);
  if (!clean) return;
  await run(`UPDATE users SET name = ? WHERE id = ?`, [clean, userId]);
}

/**
 * True only for phone-first accounts that have not seen the welcome screen.
 * An existing email/password account has no phone identity, so it is never
 * diverted here — the screen belongs to the phone sign-up journey.
 */
export async function needsWelcome(userId: string): Promise<boolean> {
  const phone = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM phone_identities WHERE user_id = ?`,
    [userId],
  );
  if (Number(phone?.n ?? 0) === 0) return false;
  const seen = await one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE actor = ? AND action IN ('onboarding_completed','onboarding_skipped')`,
    [userId],
  );
  return Number(seen?.n ?? 0) === 0;
}

/**
 * Shared fixtures for the bank-SMS harness. Synthetic banks, names and UPI IDs
 * only; no message in this file came from a real phone.
 */
const { newId, nowIso, run } = require("../../src/lib/db/index.ts");
const { createTransaction } = require("../../src/lib/ledger.ts");

async function ledgerAccount(businessId, code, name, kind) {
  const id = newId();
  await run(
    `INSERT INTO ledger_accounts (id, business_id, code, name, kind, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [id, businessId, code, name, kind, nowIso()],
  );
  return id;
}

async function seedBusiness(name, suffix) {
  const businessId = newId();
  const userId = newId();
  const at = nowIso();
  await run(
    `INSERT INTO business (id, name, legal_name, currency, locale, timezone, created_at, updated_at)
     VALUES (?, ?, NULL, 'INR', 'en', 'Asia/Kolkata', ?, ?)`,
    [businessId, name, at, at],
  );
  await run(`INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, NULL, 'owner', ?)`, [
    userId,
    `${name} owner`,
    at,
  ]);
  await run(
    `INSERT INTO business_members (id, business_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    [newId(), businessId, userId, at],
  );

  const ar = await ledgerAccount(businessId, `AR-${suffix}`, "Receivables", "receivable");
  const ap = await ledgerAccount(businessId, `AP-${suffix}`, "Payables", "payable");
  const bankLedger = await ledgerAccount(businessId, `AST-BANK-${suffix}`, "Bank", "asset");
  const upiLedger = await ledgerAccount(businessId, `AST-UPI-${suffix}`, "UPI", "asset");
  const income = await ledgerAccount(businessId, `INC-${suffix}`, "Sales", "income");

  const accountId = newId();
  await run(
    `INSERT INTO financial_accounts
       (id, business_id, ledger_account_id, name, kind, opening_balance_minor, is_archived,
        sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 'Current account', 'bank', 0, 0, 0, ?, ?)`,
    [accountId, businessId, bankLedger, at, at],
  );
  const upiAccountId = newId();
  await run(
    `INSERT INTO financial_accounts
       (id, business_id, ledger_account_id, name, kind, opening_balance_minor, is_archived,
        sort_order, created_at, updated_at)
     VALUES (?, ?, ?, 'UPI account', 'upi', 0, 0, 1, ?, ?)`,
    [upiAccountId, businessId, upiLedger, at, at],
  );

  const customerId = newId();
  await run(
    `INSERT INTO parties
       (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, 'customer', 'Ravi Kumar', '9876543210', 0, ?, ?)`,
    [customerId, businessId, ar, at, at],
  );
  const secondCustomerId = newId();
  await run(
    `INSERT INTO parties
       (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, 'customer', 'Aditya Interiors', NULL, 0, ?, ?)`,
    [secondCustomerId, businessId, await ledgerAccount(businessId, `AR2-${suffix}`, "Receivables 2", "receivable"), at, at],
  );
  const supplierId = newId();
  await run(
    `INSERT INTO parties
       (id, business_id, ledger_account_id, kind, name, phone, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, 'supplier', 'Supplier Co', NULL, 0, ?, ?)`,
    [supplierId, businessId, ap, at, at],
  );

  await run(
    `INSERT INTO party_upi_ids (id, business_id, party_id, upi_id, label, created_at, created_by)
     VALUES (?, ?, ?, 'customer@oktest', 'Primary', ?, ?)`,
    [newId(), businessId, customerId, at, userId],
  );
  await run(
    `INSERT INTO party_aliases
       (id, business_id, party_id, alias, normalized_alias, created_at, created_by)
     VALUES (?, ?, ?, 'Ravi K', 'ravi k', ?, ?)`,
    [newId(), businessId, customerId, at, userId],
  );

  const categoryId = newId();
  await run(
    `INSERT INTO categories (id, business_id, ledger_account_id, kind, name, is_archived, created_at)
     VALUES (?, ?, ?, 'income', 'Sales', 0, ?)`,
    [categoryId, businessId, income, at],
  );

  return {
    businessId,
    userId,
    accountId,
    upiAccountId,
    customerId,
    secondCustomerId,
    supplierId,
    categoryId,
    name,
    suffix,
  };
}

async function seedInvoice(fixture, amount = "5000.00") {
  const created = await createTransaction(
    {
      type: "credit_sale",
      amount,
      date: "2026-04-01",
      time: "12:00",
      description: "Invoice 42",
      notes: "",
      partyId: fixture.customerId,
      categoryId: fixture.categoryId,
      accountId: "",
      counterAccountId: "",
      method: "",
      referenceNo: "INV-42",
      dueDate: "2026-04-15",
      verificationStatus: "unverified",
      verificationSource: "manual_entry",
      evidenceRef: "",
    },
    { businessId: fixture.businessId, actor: fixture.userId, timeZone: "Asia/Kolkata" },
  );
  if (!created.ok) throw new Error(`invoice fixture failed: ${JSON.stringify(created.errors)}`);
  return created;
}

module.exports = { seedBusiness, seedInvoice };

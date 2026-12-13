import "server-only";

import { all, newId, nextRef, nowIso, one, queueRun, run, transaction, type SqlParam } from "./db";
import { insertAudit, insertVerificationEvent } from "./db/events";
import {
  TX_META,
  isEditableTxType,
  isPaymentMethod,
  isVerificationStatus,
  METHOD_FOR_ACCOUNT_KIND,
  type AccountKind,
  type EditableTxType,
  type EvidenceAuthority,
  type PaymentMethod,
  type TxType,
  type VerificationSource,
  type VerificationStatus,
} from "./domain";
import { applyVerificationClaim, authorityForSource } from "./verification";
import { resolvePartyAccount } from "./parties/accounts";
import { parseAmount } from "./money";
import {
  DEFAULT_TIMEZONE,
  businessDate,
  toBusinessDate,
  toBusinessTime,
  zonedToUtc,
} from "./timezone";

/**
 * Posting rules.
 *
 * Receipts and payments settle a person's balance; sales and expenses touch a
 * category; transfers only move money between the business's own accounts.
 * Internal transfers never touch income or expense accounts, so they can never
 * be counted as a sale or a cost.
 */

export interface TxFormInput {
  type: string;
  amount: string;
  date: string;
  time: string;
  description: string;
  notes: string;
  partyId: string;
  categoryId: string;
  accountId: string;
  counterAccountId: string;
  method: string;
  referenceNo: string;
  dueDate: string;
  verificationStatus: string;
  verificationSource: string;
  evidenceRef: string;
}

export type TxErrorField =
  | keyof TxFormInput
  | "form"
  | "party"
  | "category"
  | "account"
  | "counterAccount"
  | "reference";

export type FieldError = { field: TxErrorField; code: string };
export type TxErrors = FieldError[];

export interface PostingLine {
  ledgerAccountId: string;
  ledgerName: string;
  debit: number;
  credit: number;
  memo: string;
}

export interface PreparedTransaction {
  type: EditableTxType;
  occurredAt: string;
  businessDate: string;
  amountMinor: number;
  description: string;
  notes: string | null;
  partyId: string | null;
  categoryId: string | null;
  method: PaymentMethod | null;
  accountId: string | null;
  counterAccountId: string | null;
  referenceNo: string | null;
  dueDate: string | null;
  verificationStatus: VerificationStatus;
  verificationSource: VerificationSource;
  verificationAuthority: EvidenceAuthority;
  evidenceRef: string | null;
  lines: PostingLine[];
}

export type PrepareResult =
  | { ok: true; prepared: PreparedTransaction }
  | { ok: false; errors: TxErrors };

interface AccountRow {
  id: string;
  name: string;
  kind: AccountKind;
  ledger_account_id: string;
  is_archived: number;
}

interface PartyRow {
  id: string;
  name: string;
  kind: "customer" | "supplier";
  ledger_account_id: string;
}

interface CategoryRow {
  id: string;
  name: string;
  kind: "income" | "expense";
  ledger_account_id: string;
}

export function emptyForm(timeZone: string = DEFAULT_TIMEZONE): TxFormInput {
  const now = new Date();
  return {
    type: "income",
    amount: "",
    // A new entry defaults to "now" on the business's clock, not the server's.
    date: businessDate(now, timeZone),
    time: toBusinessTime(now.toISOString(), timeZone) || "12:00",
    description: "",
    notes: "",
    partyId: "",
    categoryId: "",
    accountId: "",
    counterAccountId: "",
    method: "",
    referenceNo: "",
    dueDate: "",
    verificationStatus: "unverified",
    verificationSource: "manual_entry",
    evidenceRef: "",
  };
}

export function formFromTransaction(
  raw: unknown,
  timeZone: string = DEFAULT_TIMEZONE,
): TxFormInput {
  const tx = raw as Record<string, unknown>;
  const occurred = String(tx.occurred_at ?? "");
  return {
    type: String(tx.type ?? "income"),
    amount: tx.amount_minor ? (Number(tx.amount_minor) / 100).toFixed(2) : "",
    date: toBusinessDate(occurred, timeZone),
    time: toBusinessTime(occurred, timeZone) || "12:00",
    description: String(tx.description ?? ""),
    notes: String(tx.notes ?? ""),
    partyId: String(tx.party_id ?? ""),
    categoryId: String(tx.category_id ?? ""),
    accountId: String(tx.account_id ?? ""),
    counterAccountId: String(tx.counter_account_id ?? ""),
    method: String(tx.method ?? ""),
    referenceNo: String(tx.reference_no ?? ""),
    dueDate: String(tx.due_date ?? ""),
    verificationStatus: String(tx.verification_status ?? "unverified"),
    verificationSource: String(tx.verification_source ?? "manual_entry"),
    evidenceRef: String(tx.evidence_ref ?? ""),
  };
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function prepareTransaction(
  input: TxFormInput,
  businessId: string,
  timeZone: string = DEFAULT_TIMEZONE,
): Promise<PrepareResult> {
  const errors: TxErrors = [];
  const push = (field: FieldError["field"], code: string) => errors.push({ field, code });

  const type = input.type;
  if (!isEditableTxType(type)) {
    return { ok: false, errors: [{ field: "type", code: "generic" }] };
  }
  const meta = TX_META[type];

  const amount = parseAmount(input.amount);
  if (!amount.ok) {
    const code =
      amount.error === "empty"
        ? "amountRequired"
        : amount.error === "too_many_decimals"
          ? "amountTooManyDecimals"
          : amount.error === "too_large"
            ? "amountTooLarge"
            : amount.error === "not_positive"
              ? "amountNotPositive"
              : "amountInvalid";
    push("amount", code);
  }

  const date = input.date?.trim();
  if (!date || !isValidDate(date)) push("date", "dateInvalid");
  const time = /^\d{2}:\d{2}$/.test(input.time ?? "") ? input.time : "12:00";

  const description = (input.description ?? "").trim();
  if (!description) push("description", "descriptionRequired");
  else if (description.length > 200) push("description", "descriptionTooLong");

  const notes = (input.notes ?? "").trim();
  if (notes.length > 1000) push("notes", "notesTooLong");

  const referenceNo = (input.referenceNo ?? "").trim();
  if (referenceNo.length > 80) push("reference", "referenceTooLong");

  // A due date only means something on a bill. On a cash entry it is ignored.
  const dueDateInput = (input.dueDate ?? "").trim();
  let dueDate: string | null = null;
  if (type === "credit_sale" || type === "credit_purchase") {
    if (dueDateInput) {
      if (!isValidDate(dueDateInput)) push("dueDate", "dateInvalid");
      else dueDate = dueDateInput;
    }
  }

  let account: AccountRow | null = null;
  let counterAccount: AccountRow | null = null;
  let party: PartyRow | null = null;
  let category: CategoryRow | null = null;

  if (meta.needsAccount) {
    account = input.accountId
      ? await one<AccountRow>(
          `SELECT fa.id, fa.name, fa.kind, fa.ledger_account_id, fa.is_archived
           FROM financial_accounts fa WHERE fa.id = ? AND fa.business_id = ?`,
          [input.accountId, businessId],
        )
      : null;
    if (!account) push("account", "accountRequired");
  }

  if (type === "transfer") {
    counterAccount = input.counterAccountId
      ? await one<AccountRow>(
          `SELECT fa.id, fa.name, fa.kind, fa.ledger_account_id, fa.is_archived
           FROM financial_accounts fa WHERE fa.id = ? AND fa.business_id = ?`,
          [input.counterAccountId, businessId],
        )
      : null;
    if (!counterAccount) push("counterAccount", "counterAccountRequired");
    else if (account && counterAccount.id === account.id) push("counterAccount", "sameAccount");
  }

  // The side is decided by what the entry does, never by `parties.kind` alone.
  // A contact with both roles may hold a credit sale and a supplier bill, and
  // each posts to its own account. A contact without the needed role is refused
  // exactly as before.
  let partyLedgerAccountId: string | null = null;
  if (meta.needsParty) {
    party = input.partyId
      ? await one<PartyRow>(
          `SELECT id, name, kind, ledger_account_id FROM parties
           WHERE id = ? AND business_id = ? AND is_archived = 0`,
          [input.partyId, businessId],
        )
      : null;
    const holdsRole = party
      ? await one<{ role: string }>(
          `SELECT role FROM party_roles WHERE business_id = ? AND party_id = ? AND role = ?`,
          [businessId, party.id, meta.needsParty],
        )
      : null;
    const side = party && (holdsRole || party.kind === meta.needsParty) ? meta.needsParty : null;
    if (!party || !side) {
      party = null;
      push("party", "partyRequired");
    } else {
      partyLedgerAccountId = await resolvePartyAccount(businessId, party.id, side);
      if (!partyLedgerAccountId) {
        party = null;
        push("party", "partyRequired");
      }
    }
  }

  if (meta.needsCategory) {
    category = input.categoryId
      ? await one<CategoryRow>(
          `SELECT id, name, kind, ledger_account_id FROM categories
           WHERE id = ? AND business_id = ? AND is_archived = 0`,
          [input.categoryId, businessId],
        )
      : null;
    const wanted = type === "expense" || type === "credit_purchase" ? "expense" : "income";
    if (!category || category.kind !== wanted) {
      category = null;
      push("category", "categoryRequired");
    }
  }

  const requestedStatus: VerificationStatus = isVerificationStatus(input.verificationStatus)
    ? input.verificationStatus
    : "unverified";
  const verificationSource = (input.verificationSource || "manual_entry") as VerificationSource;
  const evidenceRef = (input.evidenceRef ?? "").trim();
  // Recording an entry can only ever capture a claim. `matched` needs a
  // reconciliation record, which is written by the evidence module alone.
  const verificationStatus: VerificationStatus =
    (requestedStatus === "matched" || requestedStatus === "successful") &&
    !evidenceRef
      ? "needs_review"
      : requestedStatus;
  const verificationAuthority = authorityForSource(verificationSource, evidenceRef);

  if (errors.length || !amount.ok) return { ok: false, errors };

  let lines: PostingLine[] = [];
  const value = amount.ok ? amount.minor : 0;
  // Resolved above for the side this entry needs. Empty when no person is
  // involved; every branch below that uses it also requires `party`.
  const partyLedger = partyLedgerAccountId ?? "";

  if (type === "money_in" && account && party) {
    lines = [
      {
        ledgerAccountId: account.ledger_account_id,
        ledgerName: account.name,
        debit: value,
        credit: 0,
        memo: `Received into ${account.name}`,
      },
      {
        ledgerAccountId: partyLedger,
        ledgerName: party.name,
        debit: 0,
        credit: value,
        memo: `Payment from ${party.name}`,
      },
    ];
  } else if (type === "money_out" && account && party) {
    lines = [
      {
        ledgerAccountId: partyLedger,
        ledgerName: party.name,
        debit: value,
        credit: 0,
        memo: `Payment to ${party.name}`,
      },
      {
        ledgerAccountId: account.ledger_account_id,
        ledgerName: account.name,
        debit: 0,
        credit: value,
        memo: `Paid from ${account.name}`,
      },
    ];
  } else if (type === "income" && account && category) {
    lines = [
      {
        ledgerAccountId: account.ledger_account_id,
        ledgerName: account.name,
        debit: value,
        credit: 0,
        memo: `Received into ${account.name}`,
      },
      {
        ledgerAccountId: category.ledger_account_id,
        ledgerName: category.name,
        debit: 0,
        credit: value,
        memo: category.name,
      },
    ];
  } else if (type === "expense" && account && category) {
    lines = [
      {
        ledgerAccountId: category.ledger_account_id,
        ledgerName: category.name,
        debit: value,
        credit: 0,
        memo: category.name,
      },
      {
        ledgerAccountId: account.ledger_account_id,
        ledgerName: account.name,
        debit: 0,
        credit: value,
        memo: `Paid from ${account.name}`,
      },
    ];
  } else if (type === "credit_sale" && party && category) {
    lines = [
      {
        ledgerAccountId: partyLedger,
        ledgerName: party.name,
        debit: value,
        credit: 0,
        memo: `Credit sale to ${party.name}`,
      },
      {
        ledgerAccountId: category.ledger_account_id,
        ledgerName: category.name,
        debit: 0,
        credit: value,
        memo: category.name,
      },
    ];
  } else if (type === "credit_purchase" && party && category) {
    lines = [
      {
        ledgerAccountId: category.ledger_account_id,
        ledgerName: category.name,
        debit: value,
        credit: 0,
        memo: category.name,
      },
      {
        ledgerAccountId: partyLedger,
        ledgerName: party.name,
        debit: 0,
        credit: value,
        memo: `Bill from ${party.name}`,
      },
    ];
  } else if (type === "transfer" && account && counterAccount) {
    lines = [
      {
        ledgerAccountId: counterAccount.ledger_account_id,
        ledgerName: counterAccount.name,
        debit: value,
        credit: 0,
        memo: `From ${account.name}`,
      },
      {
        ledgerAccountId: account.ledger_account_id,
        ledgerName: account.name,
        debit: 0,
        credit: value,
        memo: `To ${counterAccount.name}`,
      },
    ];
  }

  if (lines.length < 2) return { ok: false, errors: [{ field: "form", code: "generic" }] };

  const debit = lines.reduce((sum, line) => sum + line.debit, 0);
  const credit = lines.reduce((sum, line) => sum + line.credit, 0);
  if (debit !== credit || debit !== value) {
    return { ok: false, errors: [{ field: "form", code: "generic" }] };
  }

  let method: PaymentMethod | null = null;
  if (type === "credit_sale" || type === "credit_purchase") {
    method = "credit";
  } else if (type !== "transfer") {
    method = isPaymentMethod(input.method)
      ? input.method
      : account
        ? METHOD_FOR_ACCOUNT_KIND[account.kind]
        : null;
    if (account && account.kind !== "bank" && method !== METHOD_FOR_ACCOUNT_KIND[account.kind]) {
      method = METHOD_FOR_ACCOUNT_KIND[account.kind];
    }
  }

  return {
    ok: true,
    prepared: {
      type,
      // Stored in UTC; the local date the books use is kept separately.
      occurredAt: zonedToUtc(date!, time, timeZone),
      businessDate: date!,
      amountMinor: value,
      description,
      notes: notes || null,
      partyId: party?.id ?? null,
      categoryId: category?.id ?? null,
      method,
      accountId: account?.id ?? null,
      counterAccountId: counterAccount?.id ?? null,
      referenceNo: referenceNo || null,
      dueDate,
      verificationStatus,
      verificationSource,
      verificationAuthority,
      evidenceRef: evidenceRef || null,
      lines,
    },
  };
}

/**
 * Queues the two or more journal lines of one posting.
 *
 * Synchronous on purpose: it is only ever called from inside a write batch, and
 * an `await` here would split the batch so the second line landed after the
 * atomic unit had already committed.
 */
function insertLines(transactionId: string, businessId: string, lines: PostingLine[], at: string) {
  for (const line of lines) {
    queueRun(
      `INSERT INTO journal_lines (id, business_id, transaction_id, ledger_account_id, debit_minor, credit_minor, memo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId(), businessId, transactionId, line.ledgerAccountId, line.debit, line.credit, line.memo, at],
    );
  }
}

export async function logAudit(
  businessId: string,
  entityType: string,
  entityId: string,
  action: string,
  actor: string,
  summary: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  await insertAudit(businessId, entityType, entityId, action, actor, summary, detail);
}

export async function logVerification(
  businessId: string,
  transactionId: string,
  from: string,
  to: string,
  source: string,
  note: string | null,
  actor: string,
): Promise<void> {
  await insertVerificationEvent(businessId, transactionId, from, to, source, note, actor);
}

export type CreateResult =
  | { ok: true; id: string; ref: string }
  | { ok: false; errors: TxErrors };

export async function createTransaction(
  input: TxFormInput,
  opts: { businessId: string; actor: string; timeZone?: string },
): Promise<CreateResult> {
  const prepared = await prepareTransaction(input, opts.businessId, opts.timeZone);
  if (!prepared.ok) return prepared;
  const tx = prepared.prepared;

  // Allocated before the write batch: an atomic batch cannot hand a value back
  // to the code that is still building it. Validation has already passed, so a
  // failed posting is rare; if one happens its number is skipped, never reused.
  const ref = await nextRef(opts.businessId, tx.businessDate.slice(0, 4));

  return transaction(() => {
    const id = newId();
    const at = nowIso();

    run(
      `INSERT INTO transactions (
        id, business_id, ref, type, occurred_at, business_date, amount_minor, currency,
        description, notes, party_id, category_id, method, account_id, counter_account_id,
        reference_no, due_date, status, verification_status, verification_source,
        verification_authority, evidence_ref, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        opts.businessId,
        ref,
        tx.type,
        tx.occurredAt,
        tx.businessDate,
        tx.amountMinor,
        tx.description,
        tx.notes,
        tx.partyId,
        tx.categoryId,
        tx.method,
        tx.accountId,
        tx.counterAccountId,
        tx.referenceNo,
        tx.dueDate,
        tx.verificationStatus,
        tx.verificationSource,
        tx.verificationAuthority,
        tx.evidenceRef,
        opts.actor,
        at,
        at,
      ],
    );

    insertLines(id, opts.businessId, tx.lines, at);

    void logAudit(opts.businessId, "transaction", id, "created", opts.actor, `Recorded ${tx.type}`, {
      ref,
      type: tx.type,
      amountMinor: tx.amountMinor,
      businessDate: tx.businessDate,
      description: tx.description,
    });

    return { ok: true as const, id, ref };
  });
}

export async function updateTransaction(
  id: string,
  input: TxFormInput,
  opts: { businessId: string; actor: string; timeZone?: string },
): Promise<CreateResult> {
  const existing = await one<Record<string, SqlParam>>(
    `SELECT * FROM transactions WHERE id = ? AND business_id = ?`,
    [id, opts.businessId],
  );
  if (!existing) return { ok: false, errors: [{ field: "form", code: "notFound" }] };
  if (existing.status !== "posted" || existing.type === "reversal") {
    return { ok: false, errors: [{ field: "form", code: "notFound" }] };
  }

  const prepared = await prepareTransaction(input, opts.businessId, opts.timeZone);
  if (!prepared.ok) return prepared;
  const tx = prepared.prepared;

  return transaction(() => {
    const at = nowIso();
    const before = {
      type: existing.type,
      amountMinor: existing.amount_minor,
      businessDate: existing.business_date,
      description: existing.description,
      partyId: existing.party_id,
      categoryId: existing.category_id,
      accountId: existing.account_id,
      counterAccountId: existing.counter_account_id,
      dueDate: existing.due_date,
      verificationStatus: existing.verification_status,
      verificationAuthority: existing.verification_authority,
    };
    const financialChange =
      before.type !== tx.type ||
      Number(before.amountMinor) !== tx.amountMinor ||
      before.businessDate !== tx.businessDate ||
      before.partyId !== tx.partyId ||
      before.accountId !== tx.accountId ||
      before.counterAccountId !== tx.counterAccountId;

    // Editing an amount, party, account or date invalidates any reconciliation:
    // the entry no longer matches the record it was matched against.
    const wasReconciled = String(existing.verification_authority) === "authoritative";
    const nextVerification = wasReconciled && financialChange ? "needs_review" : tx.verificationStatus;
    const nextAuthority = wasReconciled && financialChange ? "none" : tx.verificationAuthority;

    run(
      `UPDATE transactions SET
        type = ?, occurred_at = ?, business_date = ?, amount_minor = ?, description = ?, notes = ?,
        party_id = ?, category_id = ?, method = ?, account_id = ?, counter_account_id = ?,
        reference_no = ?, due_date = ?, verification_status = ?, verification_source = ?,
        verification_authority = ?, evidence_ref = ?, updated_at = ?
       WHERE id = ?`,
      [
        tx.type,
        tx.occurredAt,
        tx.businessDate,
        tx.amountMinor,
        tx.description,
        tx.notes,
        tx.partyId,
        tx.categoryId,
        tx.method,
        tx.accountId,
        tx.counterAccountId,
        tx.referenceNo,
        tx.dueDate,
        nextVerification,
        tx.verificationSource,
        nextAuthority,
        tx.evidenceRef,
        at,
        id,
      ],
    );

    run(`DELETE FROM journal_lines WHERE transaction_id = ?`, [id]);
    insertLines(id, opts.businessId, tx.lines, at);

    void logAudit(opts.businessId, "transaction", id, "edited", opts.actor, `Edited ${existing.ref}`, {
      before,
      after: {
        type: tx.type,
        amountMinor: tx.amountMinor,
        businessDate: tx.businessDate,
        description: tx.description,
        partyId: tx.partyId,
        categoryId: tx.categoryId,
        accountId: tx.accountId,
        counterAccountId: tx.counterAccountId,
        dueDate: tx.dueDate,
        verificationStatus: nextVerification,
        verificationAuthority: nextAuthority,
      },
    });

    if (wasReconciled && financialChange) {
      void logVerification(
        opts.businessId,
        id,
        String(existing.verification_status),
        "needs_review",
        "ledger",
        "Entry changed after it had been verified.",
        opts.actor,
      );
    }

    return { ok: true as const, id, ref: String(existing.ref) };
  });
}

export async function reverseTransaction(
  id: string,
  reason: string,
  opts: { businessId: string; actor: string; timeZone?: string },
): Promise<CreateResult> {
  const existing = await one<Record<string, SqlParam>>(
    `SELECT * FROM transactions WHERE id = ? AND business_id = ?`,
    [id, opts.businessId],
  );
  if (!existing) return { ok: false, errors: [{ field: "form", code: "notFound" }] };
  if (existing.status !== "posted" || existing.type === "reversal") {
    return { ok: false, errors: [{ field: "form", code: "notFound" }] };
  }

  const lines = await all<{
    ledger_account_id: string;
    debit_minor: number;
    credit_minor: number;
    memo: string | null;
  }>(`SELECT ledger_account_id, debit_minor, credit_minor, memo FROM journal_lines WHERE transaction_id = ?`, [
    id,
  ]);

  const allocatedAt = nowIso();
  const reversalDate = businessDate(new Date(allocatedAt), opts.timeZone ?? DEFAULT_TIMEZONE);
  const ref = await nextRef(opts.businessId, reversalDate.slice(0, 4));

  return transaction(() => {
    const at = allocatedAt;
    // A reversal is dated today on the business's clock, not the server's.
    const today = reversalDate;
    const reverseId = newId();
    const description = `Reversal of ${existing.ref}`;

    run(
      `INSERT INTO transactions (
        id, business_id, ref, type, occurred_at, business_date, amount_minor, currency,
        description, notes, party_id, category_id, method, account_id, counter_account_id,
        reference_no, status, verification_status, verification_source,
        verification_authority, evidence_ref, reverses_id, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, 'reversal', ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 'unverified', 'other', 'none', NULL, ?, ?, ?, ?)`,
      [
        reverseId,
        opts.businessId,
        ref,
        at,
        today,
        Number(existing.amount_minor),
        description,
        reason.trim() || null,
        existing.party_id,
        existing.category_id,
        existing.method,
        existing.account_id,
        existing.counter_account_id,
        existing.reference_no,
        id,
        opts.actor,
        at,
        at,
      ],
    );

    for (const line of lines) {
      run(
        `INSERT INTO journal_lines (id, business_id, transaction_id, ledger_account_id, debit_minor, credit_minor, memo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId(),
          opts.businessId,
          reverseId,
          line.ledger_account_id,
          line.credit_minor,
          line.debit_minor,
          `Reversal of ${existing.ref}`,
          at,
        ],
      );
    }

    run(
      `UPDATE transactions SET status = 'reversed', reversed_by_id = ?, verification_status = 'reversed', updated_at = ?
       WHERE id = ?`,
      [reverseId, at, id],
    );

    void logVerification(
      opts.businessId,
      id,
      String(existing.verification_status),
      "reversed",
      "ledger",
      reason.trim() || "Reversed by the owner.",
      opts.actor,
    );

    void logAudit(opts.businessId, "transaction", id, "reversed", opts.actor, `Reversed ${existing.ref}`, {
      reversalRef: ref,
      reason: reason.trim() || null,
    });

    return { ok: true as const, id: reverseId, ref };
  });
}

export async function setVerification(
  id: string,
  to: VerificationStatus,
  source: VerificationSource,
  evidenceRef: string,
  note: string,
  actor: string,
  businessId: string,
): Promise<{ ok: boolean; status?: VerificationStatus; downgraded?: boolean }> {
  const outcome = await applyVerificationClaim({
    businessId,
    transactionId: id,
    requestedStatus: to,
    source,
    evidenceRef,
    note,
    actor,
  });
  if (!outcome.ok) return { ok: false };
  return { ok: true, status: outcome.status, downgraded: outcome.downgraded };
}

/** Guards the detail page: the two sides of every entry must agree. */
export function entryBalances(lines: { debit_minor: number; credit_minor: number }[]): boolean {
  const debit = lines.reduce((sum, line) => sum + Number(line.debit_minor), 0);
  const credit = lines.reduce((sum, line) => sum + Number(line.credit_minor), 0);
  return debit === credit && debit > 0;
}

export async function transactionExists(businessId: string, id: string): Promise<boolean> {
  return !!(await one(`SELECT id FROM transactions WHERE id = ? AND business_id = ?`, [id, businessId]));
}

export type { TxType };

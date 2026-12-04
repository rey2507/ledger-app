# Ledger App — financial definitions

Every figure Ledger App displays is one of the concepts below. Each is computed from
posted journal lines and transaction facts, in integer paise. A reversed entry
and its reversal are both read, so the pair nets to zero; neither is hidden.

The canonical list also lives in `src/lib/finance/definitions.ts`, which the
product imports. The summary engine is `src/lib/finance/summary.ts`.

## Period and basis

- A **flow** is computed between two business-local dates (`business_date`), inclusive.
- A **position** is computed as of the period end date.
- **Cash basis** means money actually moved through a cash, bank or UPI account.
- **Accrual basis** means a sale or bill is counted when it is recorded, whether
  or not the money has moved. Profit uses accrual. It never uses cash movement.
- `transactions.status = 'draft'` is excluded. `posted` and `reversed` original
  entries are included, because a reversal is a separate posted entry that
  cancels its original.

## Concepts

| Concept | Formula (integer paise) | Ledger source | Kind |
| --- | --- | --- | --- |
| **Cash received** | Σ `amount_minor × sign` where `effective_type ∈ {money_in, income}` | `transactions`; a reversal uses `−1` and the reversed entry's type | flow, cash |
| **Cash paid** | Σ `amount_minor × sign` where `effective_type ∈ {money_out, expense}` | same | flow, cash |
| **Net cash movement** | `cashReceived − cashPaid` | derived | flow, cash |
| **Income earned** | Σ `amount_minor × sign` where `effective_type ∈ {income, credit_sale}` | same | flow, accrual |
| **Expenses incurred** | Σ `amount_minor × sign` where `effective_type ∈ {expense, credit_purchase}` | same | flow, accrual |
| **Profit** | `income − expenses` | derived | flow, accrual |
| **Customer receivables** | Σ over customers of `max(debit − credit, 0)` on their ledger account | `journal_lines` joined to `parties`, as of period end | position |
| **Supplier payables** | Σ over suppliers of `max(credit − debit, 0)` | same | position |
| **Customer advances** | Σ over customers of `max(credit − debit, 0)` | same; a customer in credit is a liability, never income | position |
| **Supplier advances** | Σ over suppliers of `max(debit − credit, 0)` | same; a supplier in debit is an asset, never an expense | position |
| **Internal transfers** | Σ `amount_minor` where `type = transfer` | `transactions`; postings touch only asset accounts | flow, neither income nor expense |
| **Owner contributions** | Σ credits on ledger accounts of kind `equity` | `journal_lines` + `ledger_accounts` | flow, equity |
| **Owner withdrawals** | Σ debits on ledger accounts of kind `equity` | same | flow, equity |

`effective_type` is the entry's own type, except for a reversal, which takes the
type of the entry it reverses. `sign` is `−1` for a reversal and `1` otherwise.

### Why person-by-person, not net totals

Receivables and advances are never combined into one net number before being
split. If two customers have +₹10,000 and −₹4,000, the answer is receivables
₹10,000 **and** advances ₹4,000 — not receivables ₹6,000. Netting one person's
advance against another person's debt would misstate both.

## Where each figure appears

| Surface | Figures |
| --- | --- |
| Overview stat strip | cash received, cash paid, net cash movement, profit (accrual), reconciliation share |
| Overview balances | recorded cash, recorded bank/UPI |
| Overview outstanding | receivables, customer advances, payables, supplier advances |
| Overview breakdown | income earned, expenses incurred, profit |
| Reports stat strip | cash received, cash paid, net cash movement, profit, transfers |
| Reports categories | income and expense by category, signed by reversals |
| Reports receivables/payables | person-level balances plus advances |
| Party page | ledger balance, credit given/received, bill-level settlements |
| Assistant | the same summary engine; profit always names its period and basis |

## Reconciliation of the original audit findings

### ₹1,06,450 omitted from financial totals

The amount is **customer advances**, i.e. money received before it was earned.
It is the sum of two credit balances on customer ledger accounts:

| Customer | Ledger net (paise) | Advance |
| --- | ---: | ---: |
| Aditya Interiors | −5,64,500 | ₹5,645.00 |
| Vinod Kumar | −50,00,000 | ₹50,000.00 |
| **Total** | **−1,06,45,000** | **₹1,06,450.00** |

Before this change, the dashboard's “customers owe you” summed only positive
balances (`outstandingOf`), so these two credit balances disappeared from every
totals view. They are now reported separately as **Advances held from
customers** on the overview, in reports, in the party list and party page, and in
assistant answers. They are not added to income, receivables or profit.

Supplier advances are the mirror image and total **₹63,900** (Anand Hardware
₹17,300; Kiran Packaging ₹4,400; Sri Ram Cables ₹42,200).

### Cash net movement reported as profit

`net` is now explicitly **Net cash movement** and is never labelled profit. The
dashboard and reports show a separate **Profit (accrual)** figure with the note
“income earned minus expenses incurred”. The assistant's profit answer names the
period, the basis and the cash movement, and says they are different figures.

### Verified statuses without evidence

37 entries carried `matched`/`successful` with no evidence row. They were
reclassified to `needs_review` (36) or `unverified` (one ledger reversal), with a
`verification_events` row and an `audit_events` row each. Original statuses are
preserved in the audit detail. Only `recordReconciledEvidence` can now write
`matched`, and it requires a statement id, a unique statement line and an exact
amount match.

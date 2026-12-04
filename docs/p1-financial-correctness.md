# Ledger App — P1 financial correctness and accounting semantics

Status: implemented and verified against a disposable copy of the ledger and
then migrated into the working database (schema v1 → v2, backup taken).

The ledger remains the single source of truth. No transaction, journal line,
amount or business date was rewritten by this work. The only data change is an
audited reclassification of verification claims that had no evidence.

---

## 1. Audit findings, re-verified against the current code and database

| # | Original finding | Current state before P1 | Verdict |
|---|---|---|---|
| 1 | Rahul substituted with Suresh in assistant answers | There was no party resolution at all. “Rahul owes me how much?” matched the receivable intent and answered with the total receivable plus the top customer (Suresh Kumar). That is a substitution by aggregate, not a lookup. | **Confirmed.** Fixed by strict, business-scoped resolution. |
| 2 | Cash net movement reported as profit | Dashboard/report `net` was `received − paid` (cash movement) and the breakdown footer labelled `incomeBooked − expenseBooked` as “Net”. The assistant's month answer used cash movement. | **Confirmed.** Cash is now labelled cash; profit is a separate accrual figure with its own formula. |
| 3 | ₹1,06,450 in advances omitted from financial totals | Receivable/payable totals summed `max(ledger net, 0)` per party. Two customers were in credit: Aditya Interiors −₹56,450 and Vinod Kumar −₹50,000. Both vanished from every totals view. `advanceOf` existed but only appeared on the party list. | **Confirmed exactly.** ₹1,06,450 is now a first-class figure. |
| 4 | Missing / incomplete outstanding modelling | Party-level net only. No due date, no bill-level paid amount, no partial settlement, no overdue state. | **Confirmed.** Added due date and a settlement (allocation) layer. |
| 5 | Verified statuses without evidence | 37 posted entries had `matched`/`successful` with `evidence_ref` NULL: 22 `upi_reference`, 10 `bank_statement`, 4 `manual_entry`, 1 reversal marked `successful`. The seed wrote those statuses without evidence. | **Confirmed: 37/37.** All reclassified with history retained. Seed no longer fabricates verification. |
| 6 | Partial payments / settlement calculations | Nothing linked a payment to a bill; “paid” was inferred from party net. | **Confirmed.** `payment_allocations` records explicit, partial, reversible matches. |
| 7 | Existing reversals and corrections | Reversals existed and mirrored lines correctly, but the reversal itself was created with `verification_status = 'successful'`, source `other`, i.e. a fabricated payment confirmation. | **Confirmed.** Reversals are now `unverified/none`, cannot be reconciled as payments, and cannot carry a payment claim. |
| 8 | Business-local dates after the timezone change | `business_date` is stored separately and used by reports; `occurred_at` is UTC. Legacy naive timestamps are read as already-local. Verified at a 00:30 IST boundary. | **Correct.** Regression tests added for midnight, report boundaries and legacy rows. |

### Reconciliation of ₹1,06,450

| Customer | Ledger net (paise) | Advance |
|---|---:|---:|
| Aditya Interiors | −56,45,000 | ₹56,450 |
| Vinod Kumar | −50,00,000 | ₹50,000 |
| **Total** | **−1,06,45,000** | **₹1,06,450** |

The amount now appears as **Advances held from customers** on the overview, in
reports, on both party pages and in assistant answers. It is not counted as
income, not netted into receivables, and not netted against another customer.

Supplier advances total ₹63,900 (Anand ₹17,300; Kiran ₹4,400; Sri Ram ₹42,200).
They are shown separately and are not expenses.

---

## 2. Financial definitions

The canonical definitions live in `src/lib/finance/definitions.ts`; the full
formula table is in [`docs/financial-definitions.md`](./financial-definitions.md).
Summary:

- **Cash received / paid** — money that moved through a cash/bank/UPI account,
  signed by reversal.
- **Income / expenses** — accrual: cash sales and credit sales, cash costs and
  supplier bills, signed by reversal.
- **Profit** — `income − expenses`. Never cash movement.
- **Receivables / payables** — per-person `max(net, 0)`, summed. Never netted
  across people.
- **Customer advances / supplier advances** — the opposite sign, kept separate.
- **Transfers** — a movement between the business's own accounts; no income or
  expense account is touched.
- **Owner contributions / withdrawals** — credits/debits on `equity` ledger
  accounts. Currently ₹0 because no equity account exists yet; the computation
  is implemented and documented.

All amounts are integer paise. Reversals are read as the negative of the entry
they reverse; both halves remain visible, and the pair nets to zero.

---

## 3. Database changes and migration strategy

Schema version **2**. Migration is additive and runs once, inside a transaction,
after `VACUUM INTO` writes a consistent backup
(`data/backups/ledger-pre-v2-<timestamp>.db`).

### Added columns

- `transactions.verification_authority` (`none|declared|documentary|authoritative`,
  default `none`)
- `transactions.due_date` (nullable business-local date)

### Added tables

- `party_aliases` — explicit alias, unique per business.
- `verification_evidence` — captured evidence with an authority level, statement
  id/line, exact amount, actor and time.
- `payment_allocations` — payment ↔ bill settlement amount, with reversal
  metadata.

Tenant triggers extend the existing guard rails to the new tables (alias must
belong to its party; evidence to its transaction; an allocation to both
transactions; `business_id` immutable).

### Data change (the only one)

Every posted entry with `matched`/`successful` and no authoritative evidence was
reclassified:

- ledger reversal → `unverified`, authority `none`
- everything else → `needs_review`; authority `declared` where a statement/UPI
  reference was present, otherwise `none`

For each of the 37 rows the migration also writes:

- a `verification_events` row (`source = system_reclassification`, from → to)
- an `audit_events` row (`verification_reclassified`, with the original status,
  source and new authority in `detail_json`)

Verified: transaction count, Σamount, Σdebit and Σcredit were identical before
and after; the journal still balances.

### Reversibility

The schema changes can be left in place with an older application (new columns
are nullable/defaulted, new tables unused). The reclassification is reversible
from the audit/verification events without touching any amount. The pre-migration
backup is the point-in-time restore.

---

## 4. Corrected query implementations

| Concern | Module |
|---|---|
| Financial read model (all concepts) | `src/lib/finance/summary.ts` |
| Definitions / formulas | `src/lib/finance/definitions.ts` |
| Dashboard | `src/lib/queries/dashboard.ts` |
| Reports (trend, categories, methods signed by reversals) | `src/lib/queries/reports.ts` |
| Party balances / advances | `src/lib/queries/parties.ts` (unchanged maths, now used correctly) |
| Bill-level outstanding and settlement | `src/lib/queries/outstanding.ts` |
| Verification and evidence | `src/lib/verification.ts` |
| Party resolution | `src/lib/parties/resolve.ts` |
| Assistant answers | `src/lib/assistant/answers.ts`, `src/app/api/assistant/ask/route.ts` |

The old dashboard fields (`received`, `paid`, `net`, `incomeBooked`,
`expenseBooked`) were kept so existing consumers and the P0 regression suite
continue to work; their meaning is now documented and their labels corrected.

---

## 5. Verification and evidence model

Five separate facts are stored and displayed separately:

1. **Recorded** — `transactions.status` (`posted`/`reversed`).
2. **Payment state** — `pending`, `failed`, `refunded`, etc.
3. **Claim** — `verification_status`, what a person asserts.
4. **Evidence** — `verification_evidence` rows: type, reference, statement
   id/line, amount, actor, time.
5. **Reconciliation** — `verification_authority = 'authoritative'` plus a
   `matched` status.

Rules enforced in `src/lib/verification.ts`:

- Selecting `successful` or `matched` in the UI records `needs_review`; it never
  produces a verified status. The UI disables those options unless the entry is
  already reconciled.
- A typed UPI/NEFT reference is **declared**; a screenshot or WhatsApp message is
  **documentary**; neither is authoritative.
- `recordReconciledEvidence` is the only writer of `matched`. It requires a
  statement id, a unique statement line, a posted non-reversal entry and an exact
  amount match. Duplicate statement lines are refused.
- Editing an amount, party, account or date clears `authority`, so a stale
  reconciliation cannot keep an entry “verified”.
- Reversals carry no payment verification and cannot be reconciled.

The 37 historical claims were not erased: their prior status remains in both
event histories and the audit detail.

---

## 6. Party resolution

`src/lib/parties/resolve.ts`:

- Scope is always the authorised business (`business_id = ?`, active parties only).
- Normalisation handles case, spacing, punctuation, honorifics and legal suffixes.
- Exact normalised name → resolved.
- **Explicit alias** → resolved, only if the alias was deliberately created in
  that business.
- Whole-word containment → resolved only when exactly one party matches.
- More than one match → `ambiguous` with the candidates; the caller must ask.
- No match → `none`; the assistant says it cannot find the person.
- No edit-distance, surname guess or cross-tenant fallback. A misspelling is not
  a match.

Verified: Rahul → none; Suresh → Suresh Kumar; Kumar → ambiguous (Suresh Kumar,
Vinod Kumar); Suresh Kumr → none; Amit → none; another business's Rahul Sharma is
invisible; an alias works only in its own business.

---

## 7. Assistant safety

- Answers are computed server-side per request, scoped to the session's business.
  The public `/api/assistant/summary` contract is unchanged.
- Names are resolved before any number is produced. Unknown → “I couldn't find X
  in your business records.” Ambiguous → a question naming the candidates.
- “What's my profit?” returns the period, income, expenses and accrual profit,
  and explicitly distinguishes cash movement.
- “Is Amit's payment verified?” answers from evidence authority, not from a
  dropdown. It reports reconciled / declared / unverified counts.
- No external AI provider, no new chat interface.

---

## 8. Test results and reconciliation figures

Run against a disposable copy of the working ledger:

| Suite | Result |
|---|---|
| `qa/financial-correctness-tests.cjs` (new) | **122 passed, 0 failed** |
| `qa/financial-tests.cjs` (P0 posting/reversal regression) | **107 passed, 0 failed** |
| `qa/security-closure-tests.cjs` (P0 security/tenant) | **161 passed, 0 failed** |
| `qa/security-tests.cjs` (P0 security) | **79 passed, 0 failed** |
| `qa/tenant-audit.cjs` (working DB after migration) | clean; schema v2; Σdebit = Σcredit = 368,610,000 |

Build: `npx tsc --noEmit` exit 0; `npm run build` exit 0.

### Figures for 2026-11-04 → 2026-12-03 (business-local, ₹)

| Figure | Amount |
|---|---:|
| Cash received | ₹3,69,750 |
| Cash paid | ₹2,14,200 |
| Net cash movement | ₹1,55,550 |
| Income earned | ₹7,26,850 |
| Expenses incurred | ₹1,26,850 |
| **Profit (accrual)** | **₹6,00,000** |
| Customer receivables | ₹6,24,850 |
| Supplier payables | ₹3,15,400 |
| Customer advances | ₹1,06,450 |
| Supplier advances | ₹63,900 |
| Internal transfers | ₹6,100 |
| Entries in period | 39 |

Evidence for the period: 0 authoritative, 12 declared claims (₹3,10,650), 27
unverified (₹7,81,400). The zero is the honest result of removing 37 unbacked
claims; reconciliation is now the only way to raise it.

New regression coverage includes: migration invariants; party resolution
(including ambiguity, aliases, archived parties, cross-tenant); profit vs cash;
transfers; reversal netting; advances and adjustment without double counting;
refund-by-reversal; partial settlement, over-allocation, wrong-party and
cross-tenant refusals; overdue/due dates; settlement reversal; claim downgrade;
reconciliation, amount mismatch and duplicate statement lines; assistant
answers; business-local midnight; ledger invariants after all writes.

---

## 9. Remaining limitations

- **No settlement UI yet.** `allocatePayment` / `reverseAllocation` and the bill
  panel exist and are tested, but there is no form for an owner to match a
  payment to a bill. Historical bills therefore show ₹0 matched until an
  allocation is recorded; unlinked payments are shown separately rather than
  guessed.
- **No statement importer.** `recordReconciledEvidence` is the authoritative
  path, but nothing in the UI can produce an authoritative record yet. This is
  deliberate: a manual dropdown must not claim it. Authoritative evidence awaits
  a bank/UPI import or verified integration.
- **Owner contributions/withdrawals** are computed from `equity` ledger accounts,
  but there is no transaction type or UI to record them. Current value is ₹0.
- **Aliases** are supported in the schema and resolver (explicit, business-scoped,
  audited) but have no management UI; they are established through
  `addPartyAlias`.
- **Refunds** are recorded by reversing the original movement. There is no
  dedicated refund transaction type (money-in is customer-only and money-out is
  supplier-only).
- **Ageing** stops at a single due date; there are no ageing buckets, late fees
  or interest.
- Party pages show bill-level settlement only where allocations exist; legacy
  transactions have no links, so the party ledger balance remains the
  authoritative fallback.
- Existing P0 limitations are unchanged: no RLS (reads rely on `WHERE
  business_id` plus triggers), in-process rate limiting, no CSP/HSTS middleware,
  unencrypted database/uploads at rest, no load or CVE testing.
- The assistant is deterministic and pattern-based (English/Hindi). It refuses
  unknown people rather than guessing, but it is not a general language model.
- The new dashboard/report labels and the bill panel were not visually reviewed
  in a browser this phase; only typecheck, build and server-rendered HTTP checks
  ran. The owner password remains the one set after P0; use
  `node qa/set-password.cjs meera@kaverielectricals.in` if it is not known.

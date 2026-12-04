# UPI utility and reconciliation workflow

A merchant-owned UPI workflow that needs **no** company registration, NPCI
licence, PSP onboarding, payment-gateway contract or bank integration. It is a
utility around the UPI URI scheme plus the merchant's own bank statement, not a
payment gateway.

## 1. What works today, without approvals

| # | Capability | How it works | External dependency |
|---|---|---|---|
| 1 | Merchant-owned UPI ID setup | The merchant types their own VPA (`shop@okhdfcbank`) and payee name. Stored in `upi_profiles`. | None. Not verified, not registered. |
| 2 | QR generation and display | Server-side SVG QR of the UPI URI (`qrcode-generator`), never an external image service. | None |
| 3 | Standard UPI payment URI | `upi://pay?pa=…&pn=…&tr=…&tn=…&am=…&cu=INR` with fixed parameter order. | None |
| 4 | Mobile app handoff | Android `intent://pay?…#Intent;scheme=upi;package=<allowlisted>;end` for Google Pay, PhonePe, Paytm and BHIM, with a Play Store fallback. A package not on the allowlist is refused. | The customer's app |
| 5 | Customer payment requests | Amount, description, customer, optional bill, optional note, fixed expiry. | None |
| 6 | Shareable links and QRs | Unauthenticated `/pay/<token>` page keyed by a 24-byte random token, plus the UPI QR. | None |
| 7 | Request history and expiry | Status lifecycle plus a sweep that expires old requests; every change is audited. | None |
| 8 | Bank CSV / Excel imports | CSV, TSV and XLSX (first worksheet) parsed in-process; header and column detection. | The merchant's own export |
| 9 | UPI extraction and normalisation | Value date, amount, direction, VPA, 12-digit UTR/RRN, method, counterparty hint, running balance. | None |
| 10 | Automatic matching | Scored suggestions against customer/supplier UPI IDs, party names, phone endings, open requests, open bills and unverified payments. | None |
| 11 | Duplicate detection | File-level SHA-256, per-line fingerprint with occurrence index, and a unique index as the backstop. | None |
| 12 | Partial allocation | Posting goes through `createTransaction`, then `allocatePayment` — the same engine a manual entry uses. | None |
| 13 | Awaiting / recorded-unverified / verified | Request lifecycle and evidence are separate; only an imported line can make a payment `matched` + `authoritative`. | None |
| 14 | Audit trail and tenant isolation | `audit_events` for every action; `business_id` on every row; SQLite triggers refuse cross-tenant inserts and moves. | None |

## 2. Intentionally deferred

These require approvals, credentials or entity status the developer does not
have, and are **not** implemented, stubbed as working, or claimed:

- Live payment status from a PSP or NPCI (no collect request, no webhook, no
  real-time confirmation).
- Payment aggregation, fund collection, settlement, refunds through a provider,
  wallet balances.
- RBI/NPCI registration, PSP onboarding, merchant accounts, gateway contracts.
- Direct bank feeds, account-aggregator access, SMS or notification scraping.
- Verifying that a UPI ID belongs to the merchant or a customer. The app stores
  what was entered; it does not assert ownership.

Nothing in this module marks a payment verified on the strength of a UPI ID, a
reference typed by hand, a screenshot or the customer's word.

## 3. Status vocabulary

A request has a lifecycle:

`awaiting → partially_paid → paid`, or `cancelled` / `expired`.

Evidence is a separate fact, derived from the posted entries:

| Evidence | Meaning |
|---|---|
| `awaiting` | Nothing recorded. |
| `recorded_unverified` | A ledger entry exists but no imported statement line backs it. |
| `mixed` | Part of the money is reconciled, part is only recorded. |
| `verified` | Every recorded rupee is attached to an imported statement line (`verification_authority = authoritative`). |

A customer paying through the QR does **not** change anything in this app. The
request stays `awaiting` until the merchant records the payment or imports the
statement, because that is the only evidence available without a provider.

## 4. Data model (schema v6, additive)

| Table | Purpose |
|---|---|
| `upi_profiles` | The merchant's own UPI IDs, payee names, optional MCC and receiving account. One default per business. |
| `party_upi_ids` | Customer UPI handles used only as match hints; learned when a line is recorded. |
| `payment_requests` | Ref (`PR-YYYY-NNNN`), random share token, amount, description, party/bill links, status, expiry. |
| `payment_request_payments` | Which posted entry settled which request, by how much, optionally tied to a statement line. |
| `statement_imports` | File hash, format, counts, period, account. A repeated file is refused. |
| `statement_lines` | Normalised rows with a stable hash, match state, matched transaction/party/request and reason. |

Every table carries `business_id`; triggers reject an insert whose business does
not match its parent (profile→account, request→profile/party/invoice, line→import,
request payment→request/transaction/line).

## 5. From statement to ledger

1. The merchant uploads a file they exported from their bank.
2. Rows are parsed and normalised. Rows without a date or an amount are skipped
   and counted, never silently dropped.
3. Each line is fingerprinted. A line already in the books is counted as a
   duplicate and not inserted; a genuinely repeated row in one file gets an
   occurrence index so both are kept.
4. Suggestions are scored in memory from the business's own data. A suggestion
   never posts anything.
5. Confirming a line:
   - posts `money_in` / `money_out` through `createTransaction`;
   - attaches the statement line via `recordReconciledEvidence`, which is the
     only path to `matched` + `authoritative`;
   - links the payment to the request, capped at the request's outstanding;
   - allocates part or all of it to a bill through `allocatePayment`;
   - marks the line matched and audits the whole action.
6. Alternatively, an entry already recorded by hand can be reconciled to the
   line. The amount and direction must agree, the entry must not already have
   authoritative evidence, and the same line cannot be used twice.

## 6. Statement formats

- CSV and TSV: quoted fields, embedded commas, CRLF, BOM.
- XLSX: first worksheet, shared strings, inline strings, cached formula values.
  Inflation uses `DecompressionStream` (workerd and Node) with `node:zlib` as a
  local fallback.
- Dates: `DD/MM/YYYY` (day-first when ambiguous), `YYYY-MM-DD`, `DD-MMM-YYYY`,
  `YYYYMMDD`, Excel serials.
- Amounts: `₹`, `Rs.`, commas, parentheses, `Dr`/`Cr` suffixes, separate
  debit/credit columns, or a signed amount plus a type column.

## 7. Security boundaries

- The only unauthenticated read is `/pay/<token>`; it returns payee, amount,
  reference, description and business name — never the customer, the ledger or
  another request.
- UPI IDs are normalised to lower case and restricted to `handle@psp`; a dotted
  PSP part is refused so a lookalike domain cannot be stored.
- Intent package names come from a fixed allowlist; a package from a request is
  never used.
- No secrets are involved: there is no PSP key, no gateway credential and no
  bank token to leak.
- Statement files are parsed inside the app; nothing is uploaded to a third
  party.

## 8. Adding a provider later

The ledger does not need to change:

- **Provider status** should arrive as imported evidence with its own
  `evidence_type`, written through `recordReconciledEvidence` (or a sibling that
  keeps the same authority rules). It becomes another authoritative source;
  requests, bills and reports already read from those tables.
- **A provider webhook** should enqueue a statement line (or evidence row) and
  then reuse the same matching and allocation functions in
  `src/lib/upi/service.ts`.
- **A bank feed** should produce the same `NormalisedStatementLine` shape that
  `src/lib/upi/statements.ts` produces, so parsing is the only thing replaced.

The invariant to preserve: a request is not a payment, and `matched` requires an
authoritative record. Any provider integration must enter the books through
that door.

## 9. Verification of this implementation

`qa/upi-tests.cjs` runs against a disposable SQLite database and covers 148
checks:

- VPA validation and URI/intent construction (including package allowlisting);
- CSV/TSV/XLSX parsing, dates, amounts, VPA/UTR extraction, fingerprints;
- profile creation, duplicate refusal, expiry, cancellation and the public view;
- import counts, file and line duplicate detection;
- suggestions (VPA, name, request, bill, already-recorded payment);
- posting from a line, authoritative evidence, partial allocation, debit lines;
- recording by hand, then reconciling the same payment to an imported line;
- tenant isolation at the query and trigger level;
- balanced debits and credits after the workflow.

All UPI IDs, names and references in the suite are synthetic (`@oktest`). No
network call is made and no real payment is claimed.

Not tested, because they need things this workspace does not have: a real UPI
app and phone scanning the QR, a real bank export from every bank's format, and
a provider integration that does not exist yet.

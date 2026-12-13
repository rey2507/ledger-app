# Ledger App — Phase 1: product identity and business requirements audit

**Status: planning only.** No source file, screen, schema, migration, dependency,
configuration, commit or deployment was changed to produce this document. The
only file added is this report.

Evidence was read from the working tree on 9 December 2026, from the demo
database `data/ledger.db` (read-only queries) and from the existing test suites.
Where a capability was not exercised, this document says so.

---

## 0. How this was inspected, and the skills read

### What was read

| Area | Files |
|---|---|
| Product identity | `src/app/(app)/(overview)/page.tsx`, `src/lib/i18n/en.ts` (home, nav, party strings), `src/components/chrome.tsx` |
| Contacts | `src/lib/db/schema.ts` (`parties`, `party_aliases`), `src/lib/queries/parties.ts`, `src/lib/parties/service.ts`, `src/lib/parties/resolve.ts`, `src/components/party-list.tsx`, `src/components/party-detail.tsx`, `src/components/party-dialog.tsx`, `src/lib/actions/directory.ts` |
| Posting rules | `src/lib/domain.ts`, `src/lib/ledger.ts`, `src/components/transaction-form.tsx` |
| Money owed | `src/lib/queries/outstanding.ts`, `src/lib/queries/dashboard.ts`, `src/app/(app)/reports/page.tsx`, `src/app/(app)/transactions/[id]/page.tsx` |
| History and accounts | `src/app/(app)/transactions/page.tsx`, `src/lib/queries/transactions.ts`, `src/app/(app)/accounts/page.tsx` |
| UPI and payments | `src/app/(app)/upi/page.tsx`, `src/lib/upi/*`, `docs/upi-workflow.md` |
| SMS and automation | `src/lib/sms/*`, `android/README.md`, `src/lib/acquisition/*`, `src/app/(app)/sources/page.tsx` |
| Assistant | `src/lib/assistant/answers.ts`, `src/app/api/assistant/ask/route.ts` |
| Security | `src/lib/auth/context.ts`, `src/lib/auth/permissions.ts`, `src/lib/auth/session-store.ts`, schema triggers |
| Prior audits | `docs/financial-definitions.md`, `docs/p1-financial-correctness.md`, `docs/product-upgrade.md`, `docs/intelligent-entry-audit.md` |
| Database | 146 entries for `biz-kaveri` (Kaveri Electricals, Asia/Kolkata), 8 customers, 5 suppliers |

### Skills

Three installed skills were read before the audit. Each one changed a judgement
below; none is claimed beyond what was actually read.

- **`frontend-design`** — *read in full.* Used as a read-only lens on the
  existing product copy and structure. Two of its rules drove findings: the
  subject ("a shopkeeper's ledger, not a fintech dashboard") must set the
  vocabulary, and structure must encode information rather than decorate. It is
  why §5 treats "Money available / Profit this month" as an identity problem and
  not a styling problem, and why the transaction-type list is judged by whether
  it names the owner's work or the accountant's.
- **`web-design-guidelines`** — *skill instructions read; the bundled rule file
  (`references/command.md`) was not opened.* A rule-by-rule interface compliance
  review was not run, so none is claimed. The instruction that a URL should
  reflect state, and that an error must name the next step, informed the
  observations about `/transactions/new` (type-first URL) and the entry form.
- **`accessibility`** — *instructions read; `references/A11Y-PATTERNS.md` and
  `references/WCAG.md` were not opened.* Applied at planning level only:
  consistent navigation (3.2.3), form labels (3.3.2), redundant entry (3.3.7)
  and plain-language understanding. No rendered accessibility tree, Lighthouse,
  axe or screen-reader pass was run, so no conformance claim is made. The skill
  is used here to set constraints for Phase 2, not to score the current UI.

### Limits of this phase

- The demo database is seeded sample data, not a real shop's books. Counts below
  describe this ledger; they are evidence of behaviour, not market research.
- No browser session was opened for this audit. Everything about a screen is
  read from its source, and is labelled as code-read.
- The 22 item checklist was assessed against the code as it exists, including
  features reachable only through an import or the assistant.

---

## 1. Executive summary

Ledger App **is** a correct double-entry ledger with an unusually honest
evidence model. It **is not yet** the product in the vision.

What exists today, measured:

- A ledger that keeps sales, collections, purchases, supplier payments,
  advances, transfers and profit as separate, tested concepts
  (`docs/financial-definitions.md`; `qa/financial-tests.cjs` 107 checks;
  `qa/financial-correctness-tests.cjs` 122 checks).
- Per-person records with a balance, a financial history, contact details and
  bill-level settlement **data**.
- A payments layer (UPI requests, QR, bank-statement import, SMS companion,
  matching, duplicate detection) that is built, tested and mostly idle: the demo
  business has **0** imported statements, **0** allocations and **0** due dates.

What is missing, and why the product reads as an expense tracker:

- **Only credit sales carry a buyer.** In this ledger, 48 sale/income entries and
  40 expense entries are recorded with no person attached. A regular buyer who
  pays cash cannot be linked to the sale, so "how much has this customer
  purchased" is understated by design, not by accident.
- **A contact has exactly one role.** `parties.kind` is constrained to
  `customer | supplier`, and the posting engine refuses a customer on a supplier
  payment and the reverse (`src/lib/ledger.ts:260–271`). A person who is both a
  buyer and a supplier must exist twice, and there is no role tag for
  distributor or stockist.
- **No city exists as data.** There is no city column anywhere in the schema.
  Thirteen of thirteen contacts have a free-text address, but four of them name
  a street or neighbourhood with no city ("Market Road, Whitefield", "Hoodi
  Industrial Area", "Kundalahalli Gate", "Nandini Residency, Varthur Road"), so
  a city report cannot be produced from what is stored.
- **Partial payment cannot be recorded by the owner.** `allocatePayment` exists
  and is tested, but its only callers are the statement importer and the SMS
  reconciler. There is no form anywhere to link a payment to a bill, and
  `reverseAllocation` has no caller at all. The demo ledger has 0 allocations.
- **The home screen speaks the language of a cash book**: "Money available",
  "Profit this month", and a 30-day window. Customers and suppliers are two
  tiles among four, and the primary navigation calls the relationship area
  "People".

The gap is therefore not a missing engine. It is a missing **model for
relationships** (roles, a buyer on a cash sale, a place) and a missing
**settlement workflow**, plus a home screen that leads with cash.

---

## 2. Original product vision

> "A business ledger that understands your business."
>
> "The business owner should spend time running their business, not maintaining
> records of running their business."

The intended product is described by what it is not: not a personal expense
tracker, not a basic income-and-expense tracker, not a wallet or payment app,
not a conventional accounting ERP, not a complicated financial dashboard.

Three consequences follow, and they are the yardstick for §5:

1. **The unit of the product is a relationship** (buyer, supplier), not a
   transaction. A ledger "understands" a business when it can say who owes what,
   since when, and how much has already come back.
2. **The work moves behind the scenes.** The owner describes what happened; the
   app does the classification, matching and posting.
3. **The surface stays small and plain.** Complexity is allowed inside, never on
   the home screen, and never as accounting vocabulary the owner must learn.

---

## 3. Arnab's feedback, consolidated

Every requirement is kept, with an id used throughout this report. Nothing is
merged away.

### A. Regular buyers and customers

| Id | Requirement |
|---|---|
| A1 | Maintain regular buyer details. |
| A2 | Identify customers who purchase regularly. |
| A3 | View an individual customer's transaction history. |
| A4 | Understand how much each customer has purchased. |
| A5 | Track how much money has been collected. |
| A6 | Identify outstanding customer balances. |
| A7 | Understand partial payments and settlements. |

### B. Suppliers, distributors and stockists

| Id | Requirement |
|---|---|
| B1 | Maintain supplier details. |
| B2 | Identify distributors and stockists. |
| B3 | Track money given to suppliers. |
| B4 | Track outstanding supplier payments. |
| B5 | View purchase-related history. |
| B6 | Understand how much has been paid to each supplier. |
| B7 | Understand how much remains payable. |
| B8 | Support more than one business role for the same organisation (do not assume one role per contact). |

### C. Clear contact identification and tags

| Id | Requirement |
|---|---|
| C1 | Tag contacts by role: buyer/customer, supplier, distributor, stockist, other business contact. |
| C2 | Avoid duplicate contacts when the business has several relationships with one person or organisation. |

### D. Supplier payments versus customer collections

| Id | Requirement |
|---|---|
| D1 | Clearly distinguish money paid to suppliers from money recovered from customers. |
| D2 | Sales are not the same as collections. |
| D3 | Purchases are not the same as supplier payments. |
| D4 | Customer dues are not cash received. |
| D5 | Supplier payables are not payments already made. |
| D6 | Never present the difference between collections and payments as profit. |

Arnab's worked example, which must be representable exactly:

- Customer buys ₹10,000 on credit, later pays ₹4,000 → sale ₹10,000,
  collection ₹4,000, outstanding ₹6,000.
- Supplier supplies ₹8,000, receives ₹3,000 → purchase ₹8,000, payment ₹3,000,
  outstanding ₹5,000.

### E. City-wise business performance

City means **business activity by city**, not road traffic.

| Id | Requirement |
|---|---|
| E1 | Sales by city. |
| E2 | Customer collections by city. |
| E3 | Outstanding customer amounts by city. |
| E4 | Number of buyers in each city. |
| E5 | Active buyers by city. |
| E6 | Supplier payments by city, where relevant. |
| E7 | Keep unknown locations separate and allow correction; never invent a city. |

### F. Independent business operation

| Id | Requirement |
|---|---|
| F1 | Understand daily collections. |
| F2 | See confirmed payments. |
| F3 | Identify customers where possible. |
| F4 | Recognise payment references. |
| F5 | Avoid duplicate payment records. |
| F6 | Reconcile payment information. |
| F7 | Access simple daily business summaries. |

Constraints Arnab's situation implies, and this audit keeps: no unlimited bank or
UPI access may be assumed, and not every payment can be detected automatically.

### G. Simple operation for business owners

| Id | Requirement |
|---|---|
| G1 | Understandable to owners who are not comfortable with complex software. |
| G2 | Operable independently, without a family member calculating or consolidating totals. |

---

## 4. Existing functionality audit

Classification uses the seven labels requested. "Verified" means the behaviour
was checked against a suite, the database or both; "code-read" means the source
was read and no runtime check was made in this phase.

| # | Capability | Classification | Evidence | How checked |
|---|---|---|---|---|
| 1 | Home screen | Fully implemented | `src/app/(app)/(overview)/page.tsx`: position panel (money available, cash, bank), customers-owe tile, suppliers-owe tile, profit, attention list, describe field, six recent entries. | code-read |
| 2 | Navigation | Fully implemented | `src/components/chrome.tsx`: five primary destinations (Home, People, Add, Activity, Insights) plus More tools (Sources, UPI, SMS, Accounts); same five on phone and desktop. | code-read |
| 3 | Buyer/customer management | Fully implemented | `src/lib/queries/parties.ts`, `src/components/party-list.tsx`, `src/components/party-dialog.tsx`; fields name, phone, contact person, email, GSTIN, address, notes. 8 customers in the demo. | code-read + DB |
| 4 | Supplier management | Fully implemented | Same modules with `kind = 'supplier'`; `/suppliers` route. 5 suppliers in the demo. | code-read + DB |
| 5 | Contact roles and tags | Missing | `parties.kind` is `CHECK (kind IN ('customer','supplier'))` (`src/lib/db/schema.ts:131`). No role tag column, no distributor or stockist value, no UI control. | code-read + DB |
| 6 | Transaction types | Fully implemented | `src/lib/domain.ts`: money_in, money_out, income, expense, credit_sale, credit_purchase, transfer, reversal, each with direction, cash-flow flag and required links. | code-read; `qa/financial-tests.cjs` |
| 7 | Credit sales | Fully implemented | `credit_sale` requires a customer and a category; posts to the customer's receivable account. 20 entries in the demo. | code-read + DB + suite |
| 8 | Credit purchases | Fully implemented | `credit_purchase` requires a supplier and a category. 6 entries in the demo. | code-read + DB + suite |
| 9 | Customer collections | Fully implemented | `money_in` requires a customer; appears in the party timeline and in `getPartyTotals.received`. 16 entries (one reversed). | code-read + DB + suite |
| 10 | Supplier payments | Fully implemented | `money_out` requires a supplier; counted as `paid`. 7 entries. | code-read + DB + suite |
| 11 | Partial payments and settlements | **Backend-only** | `allocatePayment` and `reverseAllocation` in `src/lib/queries/outstanding.ts`. Callers: statement import (`src/lib/upi/service.ts:1333`) and SMS reconcile (`src/lib/sms/service.ts:721`) only. `reverseAllocation` has **no caller**. No form links a payment to a bill. Detail page shows settlement read-only. Demo: **0 allocation rows**. | code-search + DB |
| 12 | Receivables and payables | Fully implemented | `src/lib/finance/summary.ts`; per-person `max(net, 0)`, advances kept separate; shown on home, reports, party list and party page. | code-read; `qa/financial-correctness-tests.cjs` |
| 13 | Transaction history | Fully implemented | `src/app/(app)/transactions/page.tsx` filters by text, date, type, method, account, party, category, verification, status, amount range, with paging (25). Party timeline in `party-detail.tsx`. | code-read |
| 14 | Cash and bank accounts | Fully implemented | `financial_accounts` with cash/bank/upi/other; `/accounts`; balances from opening balance plus postings. Demo business: 1 cash, 1 bank, 1 UPI. | code-read + DB |
| 15 | UPI acquisition and import | Fully implemented (unused here) | UPI profiles, QR, payment requests, `/pay/<token>`, CSV/TSV/XLSX import, matching, allocation, evidence (`src/lib/upi/*`, `docs/upi-workflow.md`). Demo: 0 UPI profiles, 0 requests, 0 imports. | code-read; `qa/upi-tests.cjs` 148 checks |
| 16 | Payment references | Fully implemented | `transactions.reference_no`, `verification_evidence.reference`, UTR/RRN extraction in `src/lib/upi/statements.ts`; shown on the detail page as "Source ref". | code-read + DB |
| 17 | Duplicate detection | Fully implemented | File SHA-256, per-line fingerprint with occurrence index and unique index (`docs/upi-workflow.md` §5); intake document/signature hashes (`src/lib/intake/documents.ts`); SMS duplicate rules (`src/lib/sms/match.ts`). | code-read + suite |
| 18 | City/address information | **Partially implemented** | Free-text `parties.address` only. No city, state or pincode column; no parsing. 13/13 contacts have an address; 4 name a street or neighbourhood with no city. | code-read + DB |
| 19 | Business reports | Fully implemented | `src/app/(app)/reports/page.tsx`: cash in/out, net cash, accrual profit, transfers, trend, categories, by account, by method, person-level receivables/payables with advances. No city or buyer-frequency report. | code-read |
| 20 | AI-assisted entry | Partially implemented | Deterministic extraction and drafting (`src/lib/intake/extract.ts`, `plan.ts`, `prepare.ts`) with on-device OCR and speech. The assistant (`src/lib/assistant/answers.ts`) is pattern-based, answers a fixed question set, and refuses unknown people. Neither is a general model, and the transaction form is still hand-written. | code-read; `docs/intelligent-entry-audit.md` |
| 21 | Existing automation | Partially implemented | Acquisition engine and registry (8 implemented sources, 4 explicitly not), folder sync, share target, Android SMS companion. The records-first suggestions are rendered on `/sources` only, not on Add. Demo: 0 acquisition items, 0 SMS events. | code-read; `qa/acquisition-engine-tests.cjs` |
| 22 | Authentication and tenant isolation | Fully implemented | Session cookie, phone/OTP, password, passkey-style recovery, Truecaller state machine; role matrix owner/admin/accountant/viewer (`src/lib/auth/permissions.ts`); every read scoped by `business_id`; SQLite triggers refuse cross-tenant writes (`trg_*_tenant_insert`). No RLS, and reads rely on the query discipline plus triggers. | code-read + suites + `docs/security-hardening.md` |

### 4.1 What the demo ledger actually contains

This is the clearest single piece of evidence about identity. Counts are for
`biz-kaveri`, 146 entries.

| Type | Entries | With a person attached |
|---|---:|---:|
| Sale / income (cash) | 48 | **0** |
| Expense (cash) | 40 | **0** |
| Credit sale | 20 | 20 |
| Payment received | 16 | 16 |
| Transfer | 8 | 0 (correct) |
| Payment made | 7 | 7 |
| Credit purchase | 6 | 6 |
| Reversal | 1 | 1 |

Consequences, stated plainly:

- **60% of entries (88 of 146) have no relationship attached**, and they are the
  cash sales and cash costs. The book therefore behaves like a cash book for most
  of its volume.
- Per-customer totals exist, but only over credit flows. Example: Suresh Kumar has
  ₹1,87,950 of credit sales and ₹44,050 collected; Vinod Kumar has ₹33,000 of
  credit sales but ₹83,000 collected (an advance). Those figures are correct for
  what is recorded; they are not the customer's whole business.
- Per-supplier totals: Om Sai Electricals has ₹2,22,700 of bills and ₹0 paid;
  Havells Distributors ₹1,04,650 billed and ₹11,950 paid. Payables are visible.
- Evidence: 107 entries `unverified`, 33 `needs_review` with no evidence,
  3 `needs_review` with a declared reference, 2 `pending`, 1 `reversed`,
  **0 authoritative**. Nothing in the demo is reconciled to a statement, because
  no statement was ever imported.
- No due date is set on any bill (0 rows), so the "overdue" attention item can
  never appear. The feature is real; the data path to it is unused.

### 4.2 Findings that are not on the checklist but change the verdict

1. **A party's `entries` count is not purchase frequency.** It counts distinct
   transactions touching the ledger account (bills *and* payments), so it cannot
   answer "does this customer buy regularly".
2. **The home figure labelled "Profit this month" is a 30-day window**
   (`from = today − 29`), not a calendar month. The label is wrong on the first
   and last days of a month.
3. **One branch shows two behaviours under one name.** `party.recordPayment` and
   `party.recordSupplierPayment` both read "Record payment" in English, in
   opposite directions.
4. **Aliases exist without a screen.** `party_aliases`, `addPartyAlias` and the
   resolver are implemented and tested, but nothing in the UI creates an alias.
5. **A bill cannot be paid down by the owner.** Because allocations are import
   only, every historical bill shows "₹0 matched" and the party balance is the
   only truth. That is honest, but it means the ₹10,000 / ₹4,000 / ₹6,000
   example in Arnab's feedback cannot be entered as a settlement.

---

## 5. Product identity mismatch

Answers to the ten questions in the brief, based on the code.

| # | Question | Answer |
|---|---|---|
| 1 | Does the app communicate that it is a business ledger? | Partly. The name, the subtitle ("Your shop's money in one place: what you have, who owes you, and what you need to pay") and the four figures do describe a ledger. The emphasis is on money, not relationships. |
| 2 | Why might a reviewer see an expense tracker? | The first screen leads with cash and profit; 60% of entries carry no person; the primary create action is a generic "Add entry" with eight accounting types. |
| 3 | Does the home screen over-focus on income, expenses and balances? | Yes. The position panel is the whole first viewport. No "today's collections", no "who to collect from", no regular buyers. |
| 4 | Are buyer and supplier relationships sufficiently visible? | No. Two tiles out of four, a nav label "People", and two separate lists with no role tags. |
| 5 | Can an owner understand customer dues and supplier payables? | Yes for the total and per person — this part is strong and honest. No for which bill, what was settled, and since when. |
| 6 | Are sales and collections clearly distinguished? | Yes. Separate types, separate figures, separate tiles, separate lines in the party timeline. |
| 7 | Are purchases and supplier payments distinguished? | Yes, the same way, and `money_out` cannot be posted against a customer. |
| 8 | Can a user understand one buyer's or supplier's financial history? | Yes — a chronological rail with type, due date, amount and evidence state. |
| 9 | Is city-wise activity supported? | No. There is no city field and no report dimension. |
| 10 | Does the app genuinely reduce manual work? | Some of it: plain-language entry, OCR, duplicate detection, statement import, UPI requests, deterministic answers. Not the specific dependency Arnab described — consolidating daily UPI receipts — because no statement is imported and no daily collection total exists. |

### The five biggest reasons for the mismatch, in order

1. **The home screen answers a cash question first.** "Money available" and
   "Profit this month" are the largest marks on the page, and the period is a
   rolling 30 days. The vision's first question is "who owes me, and who do I owe".
2. **Most entries have no relationship.** 88 of 146 entries are cash sales and
   cash costs with no customer or supplier. A ledger of unattributed cash flows
   *is* an income-and-expense tracker in its data, whatever the copy says.
3. **Role is a type, not a relationship.** A contact is either a customer or a
   supplier, permanently, by database constraint. That single decision removes
   distributor and stockist, forces a duplicate record for a person who is both,
   and makes city/role grouping impossible without a new model.
4. **Settlement stops at display.** The one concept that makes a ledger feel like
   a ledger — "this ₹4,000 paid off that ₹10,000 bill, ₹6,000 left" — is built
   but has no door. Every bill reads ₹0 matched.
5. **Creation starts from an accounting type.** `/transactions/new` asks for one
   of Payment received, Payment made, Sale/income, Expense, Credit sale, Credit
   purchase, Transfer, Reversal, and then the posting details. The owner's mental
   start is "Suresh bought something" or "I paid Havells".

Secondary, but worth fixing in Phase 2: the "Profit this month" label against a
30-day window; the two "Record payment" buttons that point in opposite
directions; the detail page's "Postings", "Debit", "Credit" and "Reconciliation"
labels, which are accountant vocabulary on the screen an owner opens most.

---

## 6. Financial capability gaps

The financial model is the strongest part of the product and must not be
weakened. The gaps are about expression and reach, not correctness.

| Concept | Status | Detail |
|---|---|---|
| Sale | Correct | `credit_sale` and cash `income`; accrual income includes both. |
| Collection | Correct | `money_in` against a customer, cash movement only. |
| Customer dues | Correct | Per-person `max(debit − credit, 0)`, never netted across people. |
| Customer advance | Correct | Opposite sign, reported separately (₹1,06,450 in the known case). |
| Purchase | Correct | `credit_purchase`. |
| Supplier payment | Correct | `money_out` against a supplier. |
| Supplier payable | Correct | Per-person `max(credit − debit, 0)`. |
| Supplier advance | Correct | Separate (₹63,900 in the known case). |
| Profit | Correct | Accrual `income − expenses`, explicitly not cash movement. |
| Transfers | Correct | Asset accounts only; never income or expense. |
| Partial settlement | **Not expressible by the owner** | The allocation layer exists; the only writers are imports. |
| Bill-level "paid" | **Read-only and empty** | 0 allocations, 0 due dates in the demo, so every bill reads ₹0 matched. |
| Cash sale to a known buyer | **Not recordable** | `income` has `needsParty: null`; the buyer is lost. |
| Refund | Reversal only | No refund type; a customer refund is a reversal of the collection. |
| Owner drawings | Computed, unreachable | Equity accounts are read, but no type or UI records them. Value ₹0. |

The danger to avoid: attributing cash sales to a customer must not change
profit, receivables or cash. If it is added, the buyer becomes a tag on an
existing movement, not a second posting.

---

## 7. Business relationship gaps

| Aspect | Today | Consequence |
|---|---|---|
| Roles | `kind` = customer or supplier, enforced by CHECK and by the posting engine | A distributor who also buys from you needs two records with one name |
| Tags | None | "Distributor", "stockist" and "other business contact" cannot be stored or filtered |
| Duplicates | No unique index on `parties(business_id, name)` | Two identical records are possible; nothing warns about them |
| Merge | No merge or link function | Two records cannot be combined without editing rows |
| Aliases | Table, resolver and `addPartyAlias` exist | No screen; aliases are effectively unused |
| One ledger account per party | `createPartyRecord` creates one account for the single kind | Any multi-role design must decide whether one organisation keeps one account or one per role |
| Contact display | Party page lists name, phone, email, GSTIN, address, notes | No role, no city, no "buys monthly" style summary |
| "Regular" | No frequency, recency or repeat logic | Cannot identify regular buyers; `entries` counts bills and payments together |

Arnab's instruction — "do not assume one contact can have only one role" — is a
direct contradiction of `src/lib/db/schema.ts:131`. This is the single largest
model change in the brief, and it is needed before C, E and B2 can be answered.

---

## 8. City-wise business capability

**Current support: none.** A word-boundary search for `city` in `src/` returns
two comments in the Truecaller phone parser and no field, column, query or view.

What is stored is one free-text `parties.address` (`schema.ts:137`), entered in a
collapsed "More details" section of the party dialog. In the demo:

| Address stored | City recoverable? |
|---|---|
| "3rd Floor, Brookefield, Bengaluru" | Yes |
| "Shop 4, Commercial Street, Bengaluru" | Yes |
| "Market Road, Whitefield" | No — Bengaluru is not written |
| "Hoodi Industrial Area" | No |
| "Kundalahalli Gate" | No |
| "Nandini Residency, Varthur Road" | No |
| "Hoskote" | Yes, but it is a town, not the metro city |

So 4 of 13 records cannot produce a city without guessing, and guessing is
excluded by E7. A city report built on parsing today's addresses would be wrong
on day one and would look authoritative.

The minimum that satisfies E1–E7:

- A structured place on the party: city (text, normalised), optional state and
  pincode, plus an explicit "not known" state that is **not** a blank string.
- A correction path, with an "unknown location" bucket shown as its own row.
- City on the sale/collection/bill only through the party, never copied onto the
  transaction, so a correction moves history with it.
- Supplier city only where it is captured; E6 is "where relevant" and must not
  force a supplier address.

Data already present elsewhere cannot fill this gap: statements carry a
counterparty name and VPA, not a city; the business profile has one address.

---

## 9. Automation and independent operation

What is already possible without new integrations:

| Arnab's need | Available today | Limit |
|---|---|---|
| See confirmed payments | Evidence authority model; only an imported statement line can make a payment authoritative | Demo: 0 authoritative, because no statement was imported |
| Identify customers | Matching by VPA, name, phone ending, open request and open bill | Suggestions only; a person must confirm |
| Recognise references | UTR/RRN extraction, `reference_no`, evidence reference | No validation that a reference is real |
| Avoid duplicates | File hash, line fingerprint, unique index, SMS rules, intake signature hash | Correct, and independent of any provider |
| Reconcile | Import → confirm line → `recordReconciledEvidence` → optional allocation | Needs the owner to upload a statement; no bank feed |
| Daily collections | Reports "day" period; the home attention list | No single "collected today" figure, no per-method split for the day, no message |
| Daily summary | Only by opening Reports and choosing a day | Nothing arrives on its own |

What genuinely needs an integration, and must not be claimed: live UPI payment
status, automatic bank feeds, account-aggregator access, SMS or notification
reads from other apps. `docs/upi-workflow.md` §2 already states these as
deferred and the `acquisition` registry marks four sources `implemented: false`.

The honest path to F1/F7 is an owner-driven one: **upload the statement you
already get, then read one daily line**. The Android companion can shorten that
for SMS alerts that already arrive on the owner's own phone, with explicit
consent. Neither requires a licence, and neither may mark a payment confirmed
without evidence.

The dependency Arnab described (asking a family member to add up UPI receipts)
is removed by three things together: an import that is one action, a daily total
that is already computed, and a settlement step that does not require
accounting knowledge. The first exists, the second is a screen, the third is
missing.

---

## 10. Prioritised requirement matrix

Priority: **Critical** = the product cannot credibly be a business ledger
without it. **High** = Arnab named it and the gap is visible in daily use.
**Medium** = needed, but it depends on a Critical decision or only affects a
minority of records. **Low** = refinement after the above.

| Requirement | Existing support | Evidence | Gap | Priority |
|---|---|---|---|---|
| A1 Maintain regular buyer details | Full | `parties` fields; `party-dialog.tsx`; 8 customers with address and phone | No role, no city, no "how often" | High |
| A2 Identify customers who purchase regularly | Missing | No frequency/recency logic; `party-list.tsx` `entries` counts bills and payments | No repeat-buyer signal anywhere | High |
| A3 View one customer's history | Full | `party-detail.tsx` timeline with type, due date, evidence | Long history has no filter by kind | Medium |
| A4 How much each customer purchased | Partial | `credit_sale` only; cash `income` has no party (48/48 unattributed) | A regular buyer's cash purchases are invisible | Critical |
| A5 Track money collected | Full per person | `money_in`; `getPartyTotals.received`; timeline | No "collected today" total; no per-method day view | High |
| A6 Outstanding customer balances | Full | Per-person `max(net,0)`; advances separate; reports list | Not broken down by bill or age | High |
| A7 Partial payments and settlements | Backend-only | `allocatePayment` called only by UPI and SMS; 0 allocations; no form | Owner cannot record a partial settlement | Critical |
| B1 Maintain supplier details | Full | Same party model, `/suppliers`; 5 suppliers | No role tags | High |
| B2 Identify distributors and stockists | Missing | Only `kind = supplier`; no tag values | Cannot distinguish a distributor from a local hardware shop | High |
| B3 Money given to suppliers | Full | `money_out`; 7 entries | None | — (met) |
| B4 Outstanding supplier payments | Full | Per-person payables; reports panel | Bill level empty until allocations exist | High |
| B5 Purchase history | Full | Party timeline includes `credit_purchase` | No purchase-only filter | Low |
| B6 Paid to each supplier | Full | `getPartyTotals.paid`; party header totals | Not reconciled to statements in the demo | Medium |
| B7 Remains payable | Full at person level | `outstandingOf`; payables total | Depends on A7 for bill level | High |
| B8 More than one role per contact | Missing | `CHECK (kind IN ('customer','supplier'))` `schema.ts:131`; `ledger.ts:268` refuses a mismatched kind | Must duplicate the organisation; two accounts, no shared history | Critical |
| C1 Role tags | Missing | No column, no UI, no i18n keys | Cannot label buyer/supplier/distributor/stockist/other | Critical |
| C2 No duplicate contacts | At risk | No unique index on `parties(business_id, name)`; kind forces one record per role | Same person twice, silently | High |
| D1 Supplier payments vs customer collections | Full | Separate types, directions and tiles; `ledger.ts` links each to its own kind | None in the model | — (met) |
| D2 Sales ≠ collections | Full | `income`/`credit_sale` vs `money_in`; separate report figures | None | — (met) |
| D3 Purchases ≠ supplier payments | Full | `credit_purchase` vs `money_out` | None | — (met) |
| D4 Customer dues ≠ cash received | Full | Receivables from journal lines, not from cash | None | — (met) |
| D5 Payables ≠ payments made | Full | Same, opposite side | None | — (met) |
| D6 Never treat the gap as profit | Full | Profit = accrual income − expenses; docs and labels state it | None | — (met) |
| E1 Sales by city | Missing | No city field; 3/13 addresses cannot yield a city | Needs structured place first | High |
| E2 Collections by city | Missing | Same | Same | High |
| E3 Outstanding by city | Missing | Same | Same | High |
| E4 Buyers per city | Missing | Same | Same | Medium |
| E5 Active buyers by city | Missing | No city, and no "active" definition | Two missing inputs | Medium |
| E6 Supplier payments by city | Missing | Same | Only where captured | Low |
| E7 Unknown locations separate, correctable | Missing | Free text only; blank means unknown | No unknown bucket, no correction path | High |
| F1 Daily collections | Partial | Reports `period=day`; home attention list | No single collection total for today | High |
| F2 See confirmed payments | Partial | Evidence model, `recordReconciledEvidence` | No authoritative row yet; import is manual | Medium |
| F3 Identify customers where possible | Partial | `upi/matching.ts` scores VPA, name, phone, bills, requests | Suggestions only; no learned mapping review | Medium |
| F4 Recognise references | Full | UTR/RRN extraction, `reference_no`, evidence ref | Nothing validates a typed reference | Low |
| F5 Avoid duplicate payments | Full | File hash, line fingerprint, unique index, SMS rules | None | — (met) |
| F6 Reconcile payment information | Backend-only | Import path + `recordReconciledEvidence` + allocation | No owner-facing allocation screen | High |
| F7 Simple daily summary | Partial | Reports day view | No summary that arrives without being assembled | High |
| G1 Understandable without accounting knowledge | Partial | Plain labels in most of the app; 8 entry types; "Postings/debit/credit/reconciliation" on the detail page | Accounting vocabulary and a type-first create flow | Critical |
| G2 Independent operation | Partial | Statements, matching, assistant, OCR all work; none wired into a daily habit | The specific family-member dependency remains | High |

### Why these priorities

- **Critical — B8, C1.** A relationship model with one fixed role cannot express
  a distributor who also buys, cannot tag, and blocks C2 and all of E. Every
  other contact requirement sits on top of it.
- **Critical — A4.** "How much has this customer purchased" is the core question
  of a business ledger. Today the answer excludes every cash sale, which in this
  ledger is 48 of 68 sale entries.
- **Critical — A7.** Partial payment is the concept in Arnab's own example. The
  engine exists; the missing piece is the step that lets an owner use it.
- **Critical — G1.** The product requirement says simplicity is not optional. The
  create flow and the detail page are where accounting vocabulary is heaviest.
- **High — A1, A2, A5, A6, B1, B2, B4, B7, C2.** These are the daily questions of
  a shopkeeper, and each one is either incomplete or hidden behind another gap.
- **High — E1–E3, E7.** City cannot be bolted on later without a data decision
  now, and wrong cities are worse than none.
- **High — F1, F6, F7, G2.** These remove the manual consolidation dependency
  Arnab described.
- **Medium — A3, B6, E4, E5, F2, F3.** Useful, dependent on an earlier decision,
  or already half working.
- **Low — B5, E6, F4.** Refinements; the underlying capability already exists.

---

## 11. Recommended product direction

**Ledger App should become a relationship ledger with a cash book inside it, not
a cash book with a contact list attached.** No screens are designed here.

Six shifts, in the order the dependencies require:

1. **A contact is a business relationship; roles are labels on it.** Keep one
   record per organisation, one ledger account, and give it one or more roles.
   Customer and supplier stay the two *financial* sides, because the posting
   engine depends on them; distributor, stockist and other are tags that narrow
   and describe. A contact who is both a buyer and a supplier must not need two
   records, and must not lose the separation of receivables and payables.
2. **A sale should be able to name a buyer, even when it is paid in cash.** The
   buyer becomes an attribute of the movement already recorded; it must not create
   a second posting, change profit, or turn a paid sale into a receivable.
3. **Settlement becomes a normal action.** "This payment settles that bill, partly"
   must be reachable from the place the owner already is, using the existing
   allocation engine and its strict rules. Undoing a settlement must be as easy as
   making one.
4. **Location becomes data, not prose.** One structured city per contact, an
   explicit unknown, and a correction path. City reports read the contact, never
   the transaction, so a correction applies to history.
5. **The home screen leads with relationships and today.** The first question is
   who owes what and what came in today; cash position and profit stay, but below
   or behind, and the 30-day window must be labelled honestly.
6. **The create flow starts from a person or a purpose, not a type.** The eight
   types remain the engine's vocabulary; they should not be the owner's first
   choice. The adaptive form renderer (`src/lib/forms/schema.ts`) already exists
   for this and is used on `/upi` only.

### Scope limits (honoured by this report)

- No inventory system, no item-level stock, no ERP modules.
- No external city-market research; city means the shop's own records.
- No assumption of unrestricted UPI or bank access; no provider integration is
  proposed as if it exists.
- No new accounting feature without a stated business need. Refunds, ageing
  buckets, interest and owner drawings stay out unless Arnab asks.
- No new architecture: every recommendation extends the existing SQLite schema,
  the existing ledger engine, the existing allocation layer and the existing
  component primitives.

### What must be preserved

- The ledger as the single source of truth; balanced postings; reversals netting
  to zero.
- Per-person `max(net, 0)`; advances kept separate; no netting across people.
- Profit = accrual income − expenses, never cash movement, never the gap between
  collections and payments.
- The evidence ladder: claim ≠ evidence ≠ reconciliation; only an imported record
  makes a payment authoritative.
- Tenant isolation by `business_id`, triggers, and the role permission matrix.
- The completed English and Hindi dictionaries, and the rule that a stored
  language must not overstate what is translated.
- The sound feedback once-per-save behaviour and its blocked-playback safety.
- The existing test suites as the regression floor: financial 107,
  financial-correctness 122, security 161 and 79, UPI 148, sound 38.

---

## 12. Unresolved decisions

These need a product-owner answer before Phase 2 can commit to a design. Each
one changes data or behaviour, so guessing would be worse than asking.

1. **Role model.** One record with several roles, or one record per role?
   Recommend: one record, several roles, one ledger account. Needs approval
   because it changes a CHECK constraint and the party page.
2. **Which roles carry money.** If a contact is both buyer and supplier, do
   receivables and payables stay separate on one account (they must), and does
   the party page show both balances at once? Recommend: yes, never netted.
3. **Do distributor and stockist change behaviour, or are they labels?** If they
   are labels, they are a filter. If they change a form or a report, they are a
   feature with its own rules.
4. **City source.** Structured field entered per contact, or parsed from the
   existing free text with a confirmation step? Recommend: structured, with an
   unknown value and a one-time review of the 13 stored addresses.
5. **Cash sale attribution.** Should a cash sale to a known buyer be recordable,
   and should it count toward "how much this customer purchased"? Recommend: yes
   to the tag, and yes to the purchase total, with no change to profit or dues.
6. **What "regular" means.** Number of purchases, days since last purchase, or
   amount? Recommend: purchases in the last 90 days, defined once and shown the
   same way everywhere.
7. **Settlement scope in Phase 2.** Is the owner-facing link between a payment and
   a bill part of the UI simplification phase, or its own phase? It is Critical
   for Arnab's example but it is a workflow, not a visual change.
8. **Daily summary delivery.** In-app only, or also a message? Any message
   channel is a new integration and is out of scope unless asked.
9. **Accounting vocabulary.** Should "Postings", "Debit", "Credit" and
   "Reconciliation" stay visible to an owner, or move behind a detail disclosure?
   Recommend: move behind a disclosure; keep the facts.
10. **Existing addresses.** Are the 13 demo addresses migrated, and how are the
    three neighbourhood-only records handled? Recommend: left as unknown until
    the owner corrects them.

---

## 13. Phase 2 readiness

Phase 2 is the UI simplification and UX architecture audit. It can start when the
following are settled:

**Inputs it needs**

1. Answers to decisions 1–5 in §12 (role model, money on roles, tag behaviour,
   city source, cash-sale attribution). Decisions 6–10 can follow during Phase 2.
2. Confirmation that the settlement workflow is in scope, and in which phase.
3. Confirmation that the current ledger rules are frozen: Phase 2 may change
   labels, order, grouping and entry paths, but not posting, balance or evidence
   rules.

**Assets Phase 2 already has**

- A complete surface inventory: five primary destinations, four tools, settings,
  onboarding, login, UPI, SMS, sources, intake, accounts, reports, detail, edit.
- Reusable primitives: `Panel`, `StatStrip`, `SummaryFigure`, `EmptyState`,
  `PageHeader`, `Notice`, `Badge`, `TypeTag`, `TransactionState`, `KeyValue`,
  `Modal`, `BottomSheet` (`src/components/ui.tsx`, `modal.tsx`, `bottom-sheet.tsx`).
- The adaptive form renderer for a person-first create flow.
- Language infrastructure for 22 languages, two of them complete.
- A measured performance baseline from the previous audit (home 16 queries,
  236 KB gzip app shell, no navigation loading boundaries), so simplification
  does not regress speed.

**Acceptance criteria for Phase 2**

1. A first-time owner can answer "who owes me", "what came in today" and "what do
   I owe" without leaving the home screen.
2. Adding a sale or a payment starts from a person or a purpose, and the type is
   derived or asked in plain words.
3. A partial payment can be recorded against a bill by the owner, and the bill
   shows what is left.
4. No screen shows accounting jargon to an owner unless it is opened deliberately.
5. Every existing suite still passes unchanged, and no financial figure changes
   meaning.
6. Nothing is claimed as working that was not run: any UI change is checked in a
   browser, and that check is reported, not assumed.

**What Phase 2 is not:** a visual restyle, a new architecture, a new provider
integration, or an inventory feature. It is the audit of how the existing,
correct engine is presented so that the product is unmistakably a business
ledger.

---

*End of Phase 1. No implementation, schema change, migration, dependency,
configuration change, commit or deployment was made. Waiting for approval before
Phase 2.*


# Ledger App — Phase 2 architecture and implementation proposal

**Status: planning only.** No source file, screen, schema, migration, dependency,
configuration or record was changed to produce this document. The only file added
is this proposal. No feature was implemented, committed or deployed.

This document answers the approved Phase 1 decisions and replaces the open
questions in `docs/product-identity-audit.md` §12. It keeps every finding of that
audit. Requirements keep their ids (A1–G2) from the audit, §3.

Evidence was read from the working tree on 9 December 2026 and from the demo
database `data/ledger.db` with read-only queries. The demo is at schema version
15 and holds 146 entries for `biz-kaveri`.

---

## 1. Scope, and what this proposal does not do

The approved decisions are:

1. One contact may have several roles, with no duplicate contact for each role.
2. City is a structured field with an explicit unknown value.
3. A cash sale may name a buyer, and the name is optional.
4. Partial settlement of a credit sale or a credit purchase must be an owner
   action.

This proposal covers the seven items the brief asked for: data model,
owner-facing workflows, migration and compatibility, UI simplification,
financial safeguards, phased sequence and open decisions.

It does not cover, and does not propose: stock or item records, purchase orders,
GST filing, payroll, a bank feed, a UPI provider integration, a message channel,
or a general-purpose AI model. It does not redesign the ledger engine.

The product rule stays: the ledger is the source of truth. A tag, a role, a city
or a settlement link may describe an entry. None of them may create money, move
money or change profit.

---

## 2. The approved decisions, and what each one changes

| Decision | What it changes | What it must not change |
|---|---|---|
| Several roles per contact | `parties.kind` stops being the only role. New `party_roles` and `party_accounts` tables. | One receivable balance and one payable balance stay separate. They are never netted. |
| Structured city | Four new columns on `parties`: `city`, `state`, `pincode`, `city_status`. | No city is copied onto a transaction. Reports read the contact. |
| Optional buyer on a cash sale | `transactions.party_id` is filled for type `income` when the owner names a buyer. | No journal line points at the buyer's account. Profit, cash and dues do not move. |
| Partial settlement | New owner screens that call the existing `allocatePayment` and `reverseAllocation`. | The ledger stays immutable. A settlement is a link, not a posting. |

Two consequences follow, and they shape the order of work:

- The role change is the base. Contact lists, city reports, duplicate checks and
  purchase history all read it.
- The settlement change is independent of the role change. It can ship before or
  after it, but the person page must know which side it is showing. So the role
  model comes first.

---

## 3. Recommended data model

### 3.1 What exists today, and what is kept

| Table | Today | Decision |
|---|---|---|
| `parties` | One row per person or organisation. `kind` is `customer` or `supplier`, by CHECK constraint (`src/lib/db/schema.ts:131`). One `ledger_account_id`. | Keep the row and the column. Add place fields. Stop using `kind` as the only role. |
| `ledger_accounts` | One receivable or payable account per party (`src/lib/parties/service.ts:31`). | Keep. A contact with two financial sides gets two accounts, one of each kind. |
| `transactions.party_id` | Set only for `credit_sale`, `credit_purchase`, `money_in`, `money_out` (`src/lib/domain.ts`, `TX_META`). | Allow it on `income` as a tag. No posting change. |
| `payment_allocations` | Link between a payment and a bill, with `amount_minor`, `reversed_at` and audit (`src/lib/db/schema.ts:279`). | Keep exactly. Add no money column. |
| `party_aliases` | Explicit second names, resolver and unique index. No screen. | Keep, and surface it in the contact form. |

`parties.kind` stays for one reason: old code, old links and the current posting
engine read it. It becomes the **primary financial side** during the transition,
not the definition of the relationship. A later phase may remove it after every
reader uses the new tables. This phase does not.

### 3.2 New table: `party_roles`

```
party_roles (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES business(id),
  party_id     TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN
                 ('customer','supplier','distributor','stockist','other')),
  created_at   TEXT NOT NULL,
  UNIQUE (party_id, role)
)
```

- `customer` and `supplier` are **financial roles**. They decide which balance a
  contact can have.
- `distributor`, `stockist` and `other` are **labels**. They filter and describe.
  They never create money. If the owner later wants distributor terms, credit
  periods or commission, that is a new feature with its own rules. It is not in
  this phase.
- A contact has at least one financial role. A pure address-book entry with no
  money is out of scope, and this rule keeps `parties.ledger_account_id` valid
  without rebuilding the table.

### 3.3 New table: `party_accounts`

```
party_accounts (
  id                TEXT PRIMARY KEY,
  business_id       TEXT NOT NULL REFERENCES business(id),
  party_id          TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  side              TEXT NOT NULL CHECK (side IN ('customer','supplier')),
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id),
  created_at        TEXT NOT NULL,
  UNIQUE (party_id, side)
)
```

This is the piece that makes one contact with two roles safe. The buyer side
posts to a receivable account. The supplier side posts to a payable account.
A person who is both a buyer and a supplier shows **two** balances on one page,
and they are never added together or netted.

`parties.ledger_account_id` is backfilled as the first side and kept as a
fallback while the code changes. A helper resolves the account:

```
resolvePartyAccount(businessId, partyId, side)
  → party_accounts row when present
  → parties.ledger_account_id when parties.kind = side
  → null (refuse the posting)
```

### 3.4 New columns on `parties`

| Column | Type | Meaning |
|---|---|---|
| `city` | TEXT NULL | Normalised city name, trimmed. NULL means no value was entered. |
| `state` | TEXT NULL | Optional. |
| `pincode` | TEXT NULL | Optional. Six digits when present. |
| `city_status` | TEXT NOT NULL DEFAULT `'unreviewed'` | `known`, `unknown` or `unreviewed`. |

`city_status` is the important one. It separates three different facts that a
blank string cannot:

- `known` — the owner confirmed a city. `city` is not null.
- `unknown` — the owner said the city is not known. Reports show this row as
  **Not known**. It is not silently left out.
- `unreviewed` — no one has looked yet. It is also shown as **Not known**, but it
  is counted separately in a follow-up list so the owner can correct it.

A city is never derived from `address`. No parser writes `city`. The existing
free text stays as entered.

### 3.5 Transaction tag for a cash sale

No new table and no new column are needed. `transactions.party_id` already exists
and is indexed (`idx_transactions_party`). The change is in the posting rules:

- For `income`, load `party_id` when the owner supplies it, and check that the
  contact has the `customer` role.
- Do **not** add a journal line to the buyer's account. `income` keeps its two
  lines: cash or bank, and the income category.
- Do **not** make the buyer mandatory. A walk-in sale stores `party_id = NULL`,
  as today.

This is safe because every balance is computed from journal lines, not from
`transactions.party_id`. The tag changes what the contact's history shows. It
does not change what the contact owes.

### 3.6 What a contact page can then show

| Figure | Source | Affected by a cash-sale tag? |
|---|---|---|
| Owes you | receivable account, `max(debit − credit, 0)` | No |
| You owe | payable account, `max(credit − debit, 0)` | No |
| Advance held / paid | opposite sign on the same side | No |
| Purchased (credit) | sum of `credit_sale` for this party | No |
| Purchased (cash) | sum of tagged `income` for this party | Yes, this is the new part |
| Total purchased | the two sums above | Yes |
| Collected | sum of `money_in` | No |
| Billed | sum of `credit_purchase` | No |
| Paid | sum of `money_out` | No |

Note the deliberate limit: an untagged cash sale stays unattributed. The product
does not invent a buyer for historical entries, and no report divides an
unattributed sale across contacts.

---

## 4. Why the owner-facing settlement workflow is missing

The engine is complete and tested. The door is missing. This is not a guess; it
is the call graph:

- `allocatePayment` (`src/lib/queries/outstanding.ts:263`) checks that both
  entries are posted, that they share a party, that the types are `money_in` +
  `credit_sale` or `money_out` + `credit_purchase`, and that the amount does not
  exceed the unapplied payment or the bill's remaining balance.
- Its only callers are the statement importer (`src/lib/upi/service.ts:1333`)
  and the SMS reconciler (`src/lib/sms/service.ts:721`). Both are automatic
  paths that need an imported statement or an SMS alert.
- `reverseAllocation` (`src/lib/queries/outstanding.ts:356`) has no caller.
- There is no server action for either function. The permission model has
  `transaction:write` (`src/lib/auth/permissions.ts`), and no action uses it for
  allocation.
- The party page shows allocated and remaining amounts as text
  (`src/components/party-detail.tsx`), and the bill panel links only to the
  transaction.
- The demo has **0** `payment_allocations` rows. Every bill therefore reads
  "₹0 matched", which is correct and useless to the owner.

So the task is not to build a settlement engine. It is to add one small, guarded
action layer and one clear screen, and to make the result visible where the owner
already looks.

---

## 5. Owner-facing workflows

Each workflow below names the screen, the words on it, and the rule behind it.
The words are proposals, not translations. English and Hindi keys must both be
added before a screen ships.

### 5.1 Add a contact with one or more roles

**Where:** Contacts → New contact. One form.

**Fields, in order:**

1. Name. Required.
2. Phone. Optional, with the existing contact picker.
3. What is this contact to you? Four checkboxes: **Buys from me**, **I buy from
   them**, **Distributor**, **Stockist**. Plus **Other** as a free label.
4. City. Optional, with a plain option: **I do not know the city**.
5. More details: contact person, email, GSTIN, address, notes.

**Rules:**

- At least one of "Buys from me" or "I buy from them" is required. This creates
  the account and keeps every balance well defined.
- Ticking both creates both accounts. Nothing is merged.
- A duplicate warning appears on blur when the name or phone matches another
  contact. It is a warning, not a block. See §7.
- A saved contact shows role chips: Buyer, Supplier, Distributor, Stockist.

### 5.2 Record a sale

**Where:** the Add button, or the contact page.

**Two paths, one form:**

- **Paid now (cash sale).** Amount, what was sold, account, and an optional
  **Buyer** field. The field offers recent buyers, search, **New contact**, and
  **Walk-in**. Walk-in is the default and stores no buyer.
- **On credit.** Amount, what was sold, buyer (required), optional due date. This
  is the existing `credit_sale`.

The owner does not choose "income" or "credit_sale". The form derives the type
from "Paid now" or "On credit". The existing `/transactions/new?type=...` links
keep working for deep links and the assistant.

**Rules:**

- A buyer on a paid sale is a tag. No receivable is created. The sale is not
  added to "owes you".
- A paid sale with no buyer is valid and common.
- The buyer's purchase history includes both kinds of sale, with a small label
  that separates **Paid now** from **On credit**.

### 5.3 Collect money from a buyer

**Where:** the contact page, **Received money**; or the bill row, **Settle**.

**Step 1 — the amount.** Prefilled with what the buyer owes, editable. Account
and method as today. This posts one `money_in`. It does not touch any bill yet.

**Step 2 — which bills?** The screen lists the buyer's open credit sales, oldest
first, with amount, date and remaining. It preselects the oldest bill for
`min(payment, remaining)`. The owner can change the amount or tick more bills.
A single button says **Save payment**. A second button says **Save without
matching a bill**.

**Step 3 — the result.** "₹4,000 received. ₹4,000 matched to the ₹10,000 bill of
2 December. ₹6,000 still to come." If money is left over: "₹1,000 is not matched
to a bill. It stays as an advance."

**Rules:**

- There is no automatic split across bills. The preselection is a proposal the
  owner confirms.
- A payment may settle several bills. Each link is one `payment_allocations` row.
- The party balance is unchanged by matching. Only the bill's remaining amount
  changes.
- A cash sale never appears as an open bill. It was paid when it was recorded.

### 5.4 Pay a supplier

This is the same workflow in the other direction. **Paid money** posts one
`money_out`. **Which bills?** lists open credit purchases. The words are "You
owe" and "Paid", not "payable" and "disbursement".

The separation stays visible: a supplier with a ₹8,000 bill and a ₹3,000 payment
shows a ₹8,000 purchase, a ₹3,000 payment and ₹5,000 still to pay. The payment
is not subtracted from the purchase total.

### 5.5 Undo a settlement

Each matched line on a bill or payment has **Undo**. It asks for an optional
reason, calls `reverseAllocation`, and leaves both ledger entries in place. The
bill's remaining amount goes back up. The audit log records who undid it.

A settlement is never removed by editing or deleting the payment. If the payment
itself was wrong, the existing reversal flow applies first, and the allocation is
reversed with it.

### 5.6 Correct a city

The contact page shows **City** as a normal field with **Change**. The form has
three choices: a city name, **Not known**, or **Not set**. Saving a correction
changes every report that reads the contact, including past periods. No
historical row is rewritten, because city lives in one place.

A one-time review list shows contacts whose `city_status` is `unreviewed`.
For the demo that is all 13 contacts. The owner may leave them unreviewed; they
show as **Not known**, never as a guessed city.

### 5.7 See today, and who to collect from

**Home screen, in this order:**

1. **Today** — received, paid out, and the cash / bank / UPI split. One line,
   from the existing day report.
2. **Who owes you** — total, then up to three buyers: name, amount, age.
3. **Who you owe** — the same for suppliers.
4. **Needs attention** — overdue bills, unmatched payments, unreviewed cities.
5. **Money position** — cash and bank, below the relationship figures.
6. **Recent activity** — six entries, as today.

"Profit this month" is renamed **Last 30 days** while it still uses a rolling
window, or the query changes to a calendar month. The label and the query must
agree. This proposal recommends the calendar month, because the owner reads
"this month" as the calendar month.

### 5.8 City report

**Where:** Reports → **By city**. One table for the chosen period:

| City | Buyers | Sales | Collected | Still to collect | Supplier payments |
|---|---:|---:|---:|---:|---:|

The last row is **Not known**. It is never hidden and never merged into a named
city. Tapping a row opens the contact list filtered to that city. A row with
`unreviewed` contacts shows a small **Review** link.

Supplier payments by city are shown only where the supplier has a city. The
column can be empty. That is honest, and requirement E6 says "where relevant".

---

## 6. Migration and backward compatibility

### 6.1 Shape of the change

The project already has a versioned, additive migration path: `SCHEMA_VERSION`,
`PRAGMA user_version`, a `VACUUM INTO` backup before a populated database
changes, one transaction for the whole step, and a documented rollback
(`src/lib/db/migrate.ts`). This proposal adds **v16**, and does not rewrite it.

### 6.2 v16 steps (additive only)

1. Create `party_roles`, `party_accounts`, their indexes, and tenant triggers, in
   both `SCHEMA_SQL` (fresh install) and the v16 step (existing database).
2. Add `parties.city`, `parties.state`, `parties.pincode`,
   `parties.city_status` with default `'unreviewed'`.
3. Backfill `party_roles` from `parties.kind`, one row per contact. This is a
   copy of a fact already stored, not a guess.
4. Backfill `party_accounts` from `parties.ledger_account_id` with side equal to
   `parties.kind`.
5. Leave every city value NULL and every `city_status` unreviewed. No city is
   parsed from an address.
6. Add no allocation row. Add no buyer to any cash sale.
7. Mirror the version in `src/lib/db/driver.ts` (`SCHEMA_VERSION = "15"` → `"16"`).
   That string is kept in step by hand, and the comment there says so.

No amount, journal line, business date, verification state or transaction row is
written by v16. The only writes are new tables and new nullable columns.

### 6.3 Why old code can still read the database

This is the rollback story, and it is a strong one:

- Old code filters contacts by `parties.kind`, which is unchanged.
- Old code posts to `parties.ledger_account_id`, which still exists and still
  points at a valid account.
- Old code ignores the new tables and columns.
- A contact created with two roles has a `kind` equal to its first financial
  role. Old code will see one side and miss the other. That is a graceful
  limitation, not a corrupted balance, because both accounts are real and the
  ledger is balanced.

So a code rollback needs no data rollback. The migration backup is still taken,
as the existing path requires, and its path is reported.

### 6.4 Historical data implications

| Existing data | Effect of v16 |
|---|---|
| 13 contacts, 8 buyer and 5 supplier | One role row each; one account row each. No merge. |
| 146 entries | Untouched. 88 cash entries keep `party_id = NULL`. |
| 19 credit sales and purchases | Untouched. They already have a party and can be settled at once. |
| 0 allocations | Stay 0 until the owner records a settlement. |
| 0 due dates | Stay empty. A bill with no due date is not overdue. |
| Addresses | Kept as text. City stays unreviewed. The four neighbourhood-only addresses are not guessed. |
| Possible duplicates | Detected on read, shown for review, never merged in v16. |

### 6.5 Compatibility with fresh installs and D1

- Fresh installs run `SCHEMA_SQL`, so the new tables must be added there as well
  as in the v16 step. Both paths must produce the same shape; a test compares
  them.
- The D1 driver reads `schema_meta.version` and must be bumped with the SQLite
  `SCHEMA_VERSION`. If it is not, a Worker isolate will replay DDL against an
  already migrated database.
- All new statements are `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT
  EXISTS`, `ALTER TABLE ... ADD COLUMN`. SQLite supports adding a column with a
  NOT NULL default on a populated table.

---

## 7. Duplicate contacts and identity safeguards

### 7.1 The problem

Today nothing prevents two contacts with the same name (`parties` has no unique
index on `business_id, name`). The old one-role rule made a duplicate *necessary*
for a person who was both buyer and supplier. The demo has 0 duplicate names and
0 duplicate phones, so there is no cleanup debt in the sample. Real books will
differ.

### 7.2 Rules

1. **Never merge automatically.** A name or phone match is evidence of a possible
   duplicate, not proof. Families share phones. Shops share names.
2. **Warn at entry.** On create and on a phone or name change, compare a
   normalised key and show: "This looks like Suresh Kumar, who already buys from
you." Two actions: **Open that contact** and **Add a role to it**. Saving a new
   contact is still allowed.
3. **Normalisation is narrow.** Lower case, trim, collapse spaces, strip
   punctuation from the name; digits only from the phone with the last 10 kept.
   No fuzzy distance, no sound-alike matching, no merge on a partial match.
4. **One contact, many roles.** The primary fix is prevention: the new form lets
   the owner tick both sides, so the duplicate is not needed.
5. **A review list, not a merge button, in Phase 2.** Contacts → **Possible
duplicates** shows pairs with the reason (same name, same phone, both). Each row
   offers **Not a duplicate** (remembered) or **Review**.

### 7.3 Controlled merge, deferred

A real merge moves transactions and ledger accounts between contacts. That
changes balances and history, so it needs its own approval and its own tests. The
safe design, for a later phase:

- Preview both balances and both entry counts.
- Require a typed confirmation and a reason.
- Move `transactions.party_id`, `party_aliases` and the surviving `party_accounts`
  rows in one transaction.
- Archive the losing contact. Do not delete it. Keep its name as an alias.
- Write one audit event with both ids and every moved count.
- Refuse the merge when both contacts have entries on the same side, until an
  explicit combined-balance preview is shown.

This proposal does **not** implement a merge. The review list is enough for the
approved scope, and the demo has no pair to merge.

---

## 8. City reporting data requirements

### 8.1 Source of truth

City lives on the contact only. A report joins `transactions` to `parties` on
`party_id`. It never reads a city from a transaction, a statement line or an
address string. This gives one behaviour: correcting a contact moves its whole
history into the right city, including closed periods.

### 8.2 What each requirement needs

| Id | Report need | Query need |
|---|---|---|
| E1 Sales by city | `credit_sale` plus tagged `income` in the period | party city, type, amount, date |
| E2 Collections by city | `money_in` in the period | party city, `money_in`, amount |
| E3 Outstanding by city | receivable balance as of the period end | party city, journal net per party |
| E4 Buyers in each city | count of contacts with the customer role | role row, city |
| E5 Active buyers | buyers with at least one sale in the period | distinct party with sale |
| E6 Supplier payments | `money_out` grouped by supplier city | party city, optional |
| E7 Unknown, correctable | separate **Not known** row and a review list | `city_status` |

### 8.3 The unknown bucket

- One row, always last, labelled **Not known**.
- It includes `unknown` and `unreviewed` contacts.
- A tooltip or hint says: "13 contacts have no city yet. Add a city to see them
  here." It does not say the city is missing from the sales.
- An untagged cash sale has no contact, so it has no city. It is not spread over
  cities. The report says so in one line: "Cash sales with no buyer are not in
  this table." This is the honest way to keep E1 from overstating coverage.

### 8.4 Data quality rules

- City is stored trimmed, with normal casing. A short list of known spellings may
  be suggested, but a typed city is accepted.
- A pincode, when entered, must be six digits. It does not derive a city.
- A blank city with `city_status = known` is invalid. The form refuses it.
- Changing a city writes an audit event with old and new values.
- No report may invent, infer or geocode a city. There is no external lookup in
  this phase.

---

## 9. UI architecture and simplification

### 9.1 The shape

Five destinations stay. No new module, no dashboard grid, no settings maze.

| Destination | Today | Proposed |
|---|---|---|
| Home | cash position first | today, who owes you, who you owe, attention, then cash |
| People | two lists, one role each | **Contacts**, one list with role chips and filters |
| Add | eight accounting types | purpose first, person when it matters, advanced types behind **More** |
| Activity | all entries | same, with **Bills**, **Payments** and **Unmatched** filters |
| Insights | reports | reports, plus **By city** |

"People" becomes **Contacts**. The word is plain, it covers buyers and suppliers,
and it does not suggest a social address book.

### 9.2 One contact list, two old routes

- `/contacts` lists every contact once. Chips filter: **All**, **Buyers**,
  **Suppliers**, **Distributors**, **Stockists**, **No city**.
- Each row shows name, city or **Not known**, the balance for the filter, and the
  last activity date. A buyer/supplier row shows both balances only on the detail
  page, never a net figure.
- `/customers` and `/suppliers` keep working as the same list with the filter
  preset. Bookmarks and the assistant do not break.
- `/contacts/[id]` is the new detail route. `/customers/[id]` and
  `/suppliers/[id]` render the same page with the matching side selected.

### 9.3 Contact page, top to bottom

1. Name, role chips, phone, city.
2. **Owes you** and **You owe**, side by side only when both apply. Each has its
   own figure. There is no combined number.
3. Three actions: **Received money** or **Paid money**, **Settle a bill** (when a
   bill is open), **Edit**.
4. **Open bills** — amount, date, paid, remaining, **Settle**.
5. **History** — one rail, newest first, with a label on each line: *Paid now*,
   *On credit*, *Payment*, *Bill*. Filter chips: All, Sales, Payments, Bills.
6. **Contact details**, including city and the **Not known** state.

### 9.4 Settlement screen

The settlement step is a `BottomSheet` on a phone and a `Modal` on a wide screen,
using the existing primitives. It has three states: amount, bills, result. It
never asks for a debit, a credit or a ledger account.

The same component serves both directions. The only difference is the words:
**Received** versus **Paid**, **owes you** versus **you owe**.

Two entry points call it:

- After a payment is saved: "Which bill does this settle?"
- From an open bill: "Settle this bill." When the payment is smaller than the
  bill, the sheet offers to record the rest later. It does not create a second
  payment.

### 9.5 Add flow

The first screen asks what happened, in the owner's words:

- **I sold something** → paid now or on credit; buyer optional on paid.
- **I received money** → buyer, amount, bills.
- **I bought something** → paid now or on credit; supplier.
- **I paid a supplier** → supplier, amount, bills.
- **I spent on the business** → expense.
- **I moved money between accounts** → transfer.

**More** keeps the eight types for accountants and deep links. The type is still
the engine's unit; it is no longer the owner's first question.

### 9.6 Language and vocabulary

| Remove from the default view | Keep, behind **How this was recorded** |
|---|---|
| Postings, Debit, Credit, Reconciliation | the two journal lines, the account names, the evidence state |
| Receivable, Payable | Owes you, You owe |
| Allocation | Matched, Settle |
| Accrual | not shown; profit is "Sales minus costs" |

Numbers keep their exact meaning. This is a label change, not a calculation
change. Both dictionaries (`src/lib/i18n/en.ts`, `hi.ts`) must be complete before
a screen is called done, and other languages must not claim translation they do
not have.

### 9.7 Mobile first

- One column, 44 px touch targets, the existing bottom navigation.
- The settlement sheet is reachable with the thumb; no horizontal table.
- The city report becomes stacked cards on a phone, a table on a wide screen.
- No new chart is required. A short list and a total answer the owner's question.

### 9.8 What is deliberately not built

- No inventory, item or stock screen.
- No customer portal, no statement PDF, no reminder messages.
- No credit limit, ageing buckets, interest or commission.
- No second dashboard and no new colour system.

---

## 10. Impact on reports, search, AI entry and history

| Area | Change | Risk control |
|---|---|---|
| Reports | New **By city** view. Existing totals unchanged. | Same period resolver and query builder. A test asserts existing report figures do not move. |
| Receivables and payables | Read per side from `party_accounts`, not from `kind`. | A contact with two sides shows two figures. A test asserts no netting. |
| Contact lists | Filter by role rows, add a city column. | Old `kind` filter kept as a fallback until all callers move. |
| Search | Contact search also matches city. Transaction search unchanged. | Additive filter only. |
| AI-assisted entry | Preparing a contact sets roles and leaves the city unreviewed. A pasted invoice never guesses a city. | Reuse `createPartyRecord`; no second creation path. |
| Assistant | Can answer "who owes me in Whitefield" and "how much has Suresh paid" after the role and city queries exist. | Pattern answers only. It must refuse an unknown contact, as today. |
| Transaction history | A tagged cash sale appears in the buyer's history. The global list is unchanged. | One new line label. No change to filters or totals. |
| UPI and SMS matching | A suggestion may choose among open bills across both sides correctly. | `allocatePayment` already refuses a party mismatch. Role lookup must return the right side. |
| Imports | A new contact from a statement gets roles only from evidence, never a guessed city. | Same creation service and audit event. |

One migration detail matters for history: an old `party_id` on a `money_in` may
belong to a contact whose `kind` is `customer`. The role backfill makes that
unchanged. No historical row is re-pointed.

---

## 11. Financial correctness safeguards

### 11.1 Invariants that must not change

1. Every posted transaction has journal lines whose debits equal credits, to the
   paise.
2. Party balances come only from journal lines. A role, a city, a tag and an
   allocation are not money.
3. Receivables and payables are computed per contact and per side, then summed.
   They are never netted against each other.
4. Profit is accrual income minus expenses. It is never cash movement, and never
   the gap between collections and payments.
5. Cash and bank balances come only from asset account lines.
6. A reversal is an equal and opposite posting. Nothing is deleted.
7. A payment is authoritative only with an imported record. A typed reference is
   a claim.
8. Amounts are integers in paise. No float touches money.

### 11.2 New rules and how each is enforced

| Rule | Enforced by |
|---|---|
| A settlement links one payment to one bill, same business, same party, correct direction | Existing `allocatePayment` checks; the new action adds no bypass |
| A settlement never exceeds the payment's unapplied amount | Existing check; re-read inside the write |
| A settlement never exceeds the bill's remaining amount | Existing check against `getInvoiceSettlement` |
| A settlement is never recorded against a cash sale | Type check: only `credit_sale` / `credit_purchase` |
| A settlement can be undone, never deleted | `reverseAllocation` sets `reversed_at`, writes audit |
| A cash-sale buyer tag does not create a receivable | `income` keeps its two lines; a test asserts the buyer's net is unchanged |
| A cash-sale tag does not change profit or cash | The tag is a column value only; a test compares reports before and after |
| A city never changes a financial figure | City is read by one report query only |
| A buyer is never invented for an old sale | v16 writes no `party_id` |
| Two roles do not merge balances | One account per side; `outstandingOf(party, side)` |

### 11.3 The worked example, as the product must show it

Customer buys ₹10,000 on credit, pays ₹4,000:

| Screen | Figure |
|---|---|
| Sale entry | ₹10,000 · credit sale · 2 Dec |
| Payment entry | ₹4,000 · received · 8 Dec |
| Bill | ₹10,000 total · ₹4,000 matched · ₹6,000 remaining |
| Contact | Owes you ₹6,000 |
| Reports | Sales ₹10,000 · Collections ₹4,000 |

Supplier bill ₹8,000, payment ₹3,000: purchase ₹8,000, payment ₹3,000,
still to pay ₹5,000, contact shows You owe ₹5,000.

The two sides never produce a single "net" figure. If a contact is both buyer
and supplier, the page shows "Owes you ₹6,000" and "You owe ₹5,000" as separate
facts.

### 11.4 New action layer

One new server module, `src/lib/actions/settlement.ts`, with two actions:

- `settleBillAction` — authorises `transaction:write`, validates ids and amount,
  calls `allocatePayment`, revalidates the contact, the bill and the payment.
- `undoSettlementAction` — authorises `transaction:write`, calls
  `reverseAllocation` with an optional reason.

It must not write SQL for allocations itself. It must not catch a refusal and
retry with a different amount. A refusal is shown as plain text: "That is more
than the bill has left."

---

## 12. Phased implementation sequence

Each phase is a separate approval. A phase ships only when its own checks pass
and the existing suites still pass unchanged. No phase may change a ledger rule.

### Phase 2A — Roles, accounts and city fields (foundation)

**Size:** medium. **Blocks:** everything else.

**Work:**

1. Schema v16: `party_roles`, `party_accounts`, four city columns, indexes,
   tenant triggers, in `SCHEMA_SQL` and the v16 step.
2. Backfill roles and accounts from `parties.kind` and
   `parties.ledger_account_id`.
3. Version bump in `migrate.ts` and `driver.ts`.
4. `resolvePartyAccount` helper and a role-aware `listParties`. Keep the `kind`
   fallback.
5. Contact form: role checkboxes, city field with **Not known**, duplicate
   warning, alias field.
6. Contact page: role chips, two balances when both sides apply, city display.

**Acceptance:**

- An existing database migrates with a backup, and the journal totals, party
  balances and entry counts are identical before and after.
- A new contact can be both buyer and supplier, with two separate balances.
- A buyer cannot be posted to a supplier payment, and the reverse still fails.
- A city can be saved, left unknown, or left unreviewed; none is guessed.
- All existing suites pass.

### Phase 2B — Settlement the owner can use

**Size:** medium. **Depends on:** 2A for the two-sided contact page.

**Work:**

1. `settleBillAction` and `undoSettlementAction` with `transaction:write`.
2. One settlement sheet, shared by buyers and suppliers.
3. Entry points: after a payment is saved, and from an open bill.
4. Bill display: total, matched, remaining, overdue, **Settle**, **Undo**.
5. Payment display: matched and unmatched amounts.
6. Plain error messages for each engine refusal.

**Acceptance:**

- ₹10,000 bill, ₹4,000 payment, ₹6,000 remaining, from the UI.
- A second payment can clear the rest; the bill reads fully settled.
- An over-payment, a wrong party, a wrong direction and a cash sale are each
  refused with a plain message.
- Undo restores the remaining amount and leaves both ledger entries.
- The contact balance does not change when a payment is matched.

### Phase 2C — Buyer on a cash sale

**Size:** small. **Depends on:** 2A.

**Work:**

1. `income` accepts an optional `partyId` with the customer role; no new journal
   line.
2. Sale form: **Paid now** / **On credit**, optional buyer with **Walk-in**.
3. Purchase history adds tagged cash sales, with a **Paid now** label.
4. A report line states how many cash sales have no buyer.

**Acceptance:**

- Tagging a cash sale changes that contact's purchase total only.
- It does not change cash, profit, receivables or payables. A test compares all
  four before and after.
- A walk-in sale still saves with no contact.
- Old untagged sales stay untagged.

### Phase 2D — Home and add-flow simplification

**Size:** medium. **Depends on:** 2B and 2C, because the home screen links to
both.

**Work:**

1. Home order: today, owes you, you owe, attention, position, recent.
2. Profit label and query agree (calendar month recommended).
3. Add flow: purpose first, person when it matters, eight types behind **More**.
4. Plain labels; accounting detail behind **How this was recorded**.

**Acceptance:**

- A first-time owner can answer "who owes me", "what came in today" and "what do
  I owe" without leaving Home.
- Adding a sale starts from "I sold something", not from "income".
- Every old `/transactions/new?type=...` link still works.
- No financial figure changes meaning.

### Phase 2E — City report and duplicate review

**Size:** small to medium. **Depends on:** 2A.

**Work:**

1. **By city** report with the **Not known** row and the cash-sale note.
2. Possible-duplicates list with **Not a duplicate**.
3. One-time unreviewed-city list.

**Acceptance:**

- The city report totals reconcile to the ordinary sales and collections report
  for the same period, plus the stated untagged amount.
- No contact appears under a city it was not given.
- A correction moves the contact's history in the report.
- A dismissed duplicate pair does not return.

### Sequence rationale

The role model is first because purchase history, city grouping and duplicate
prevention all read it. Settlement is second because it is the critical financial
requirement and it is independent of the tag. The cash-sale tag is third because
it needs the customer role, not the settlement sheet. Home and add-flow come
fourth because they link to the new actions, and a link to a missing screen would
be worse than the current home. Reporting is last because it must not show a city
before the owner can correct one.

### Brief item to section map

| Brief requirement | Where answered |
|---|---|
| 1. Existing data model and safe evolution | §3, §6 |
| 2. Allocation engine and missing workflow | §4, §5.3, §11.4 |
| 3. Historical-data migration | §6.4, §10 |
| 4. Deduplication and identity safeguards | §7 |
| 5. City reporting data requirements | §8 |
| 6. UI architecture for low-tech owners | §9 |
| 7. Reports, search, AI entry, history | §10 |
| 8. Tests and data integrity | §13 |

---

## 13. Tests and data-integrity requirements

### 13.1 Regression floor (must pass unchanged)

| Suite | Checks today |
|---|---:|
| `qa/financial-tests.cjs` | 107 |
| `qa/financial-correctness-tests.cjs` | 122 |
| `qa/security-closure-tests.cjs` | 161 |
| `qa/security-tests.cjs` | 79 |
| `qa/upi-tests.cjs` | 148 |
| `qa/sound-tests.cjs` | 38 |

No check may be weakened or removed. A changed expectation needs its reason in
the test comment.

### 13.2 New tests

**`qa/migration-v16-tests.cjs`**

- Build a v15 fixture with contacts, entries, one reversal and a zero allocation
  table. Migrate. Compare: journal debit total, credit total, per-party net,
  transaction count, type counts, allocation count.
- Run the migration twice. The second run applies nothing.
- Assert one role row and one account row per old contact.
- Assert every `city_status` is `unreviewed` and every city is NULL.
- Assert a backup path is returned for a populated database.
- Compare the fresh `SCHEMA_SQL` shape with the migrated shape.

**`qa/party-roles-tests.cjs`**

- One contact, both roles, two accounts, two balances, no netting.
- Posting a `money_in` to a supplier-only contact fails; the reverse fails.
- Removing the last financial role is refused.
- A distributor label creates no account.
- Role filters return each contact exactly once.
- Tenant triggers refuse a role row or account row from another business.
- A city change writes an audit event and changes no ledger row.

**`qa/settlement-tests.cjs`** (or additions to the financial suites)

- Partial, full, multi-bill and split-payment settlements.
- Over-payment, over-settlement, wrong party, wrong type, unposted entry,
  zero and negative amount are each refused.
- Undo restores the bill; a second undo does nothing.
- Settlement totals never exceed the payment amount.
- The contact balance is unchanged by matching.

**`qa/cash-tag-tests.cjs`**

- Tagged cash sale: cash, profit, receivables and payables identical before and
  after; purchase total increases by the sale amount; history shows the label.
- Untagged cash sale: no contact, no change anywhere.
- A supplier contact cannot be tagged on a sale.

### 13.3 Data-integrity checks to run in every phase

1. For every posted transaction, `SUM(debit) = SUM(credit) = amount`.
2. No `party_accounts` row points at a ledger account of the wrong kind.
3. Every `party_roles` party has at least one financial role.
4. For every bill, `SUM(active allocations) ≤ bill amount`.
5. For every payment, `SUM(active allocations) ≤ payment amount`.
6. No allocation links a payment and a bill with different parties.
7. Every `city_status = 'known'` row has a non-empty city.
8. No transaction row was added or changed by a migration.
9. Cross-business ids are refused by the existing triggers.
10. A viewer cannot settle or undo; an accountant can.

### 13.4 UI verification policy

Every screen change in 2B–2E is opened in the preview browser and reported.
A build or a typecheck is not evidence that a workflow works. If the browser
cannot run, the report says what was not seen.

---

## 14. Open decisions

These remain, and each one changes behaviour. The recommendation is given so the
work can continue if no answer arrives, but the answer is the owner's.

1. **Does a tagged cash sale count in "total purchased"?** Recommend yes, shown
   separately from credit purchases. Approved in principle by Decision 3; confirm
   the display.
2. **Do distributor and stockist stay labels?** Recommend yes, filters only. Any
   terms, commission or credit period would be a separate feature.
3. **May a contact have both financial sides?** Recommend yes, with two separate
   balances and no net figure. This is the core of Decision 1 and needs an
   explicit yes because it changes the contact page.
4. **What is a "regular" buyer?** Recommend: at least three purchases in the last
   90 days, counted across paid and credit sales; shown as **Buys regularly**.
5. **Is "Profit this month" a calendar month or rolling 30 days?** Recommend
   calendar month, with the label unchanged.
6. **Is a merge tool in scope?** Recommend no. Ship the duplicate warning and the
   review list in 2E; approve a controlled merge as its own phase.
7. **What happens to the 13 demo addresses?** Recommend leave them unreviewed.
   Show **Not known**; do not extract a city from the text.
8. **Does the daily summary ever leave the app?** Recommend in-app only. A message
   channel is a new integration and needs its own decision.
9. **Is supplier city optional in the report?** Recommend yes, with an empty
   column where no city is known. Do not force suppliers to have a city.
10. **Which language ships with each phase?** Recommend English and Hindi for
    every new key, because those two dictionaries are complete today. Other
    languages must not claim the new strings until translated.

---

## 15. What this proposal relies on, and what it does not claim

**Relies on:**

- The existing ledger engine, its posting rules and its test suites.
- The existing allocation layer, which already enforces the financial rules.
- The existing migration path, backup and tenant triggers.
- The existing component primitives and the two complete dictionaries.

**Does not claim:**

- No screen was run. This is a design, and all UI statements are proposals.
- No migration was run. v16 is a plan, not a tested script.
- No number in this document is a performance measurement.
- The demo counts describe one seeded ledger, not a market.
- No date or effort estimate is promised. The phases are ordered by dependency.

**The one rule that governs every phase:** a relationship may describe money,
but only a posting may create it. Roles, cities, tags and settlement links are
descriptions. The journal remains the truth.

---

*End of proposal. No source, schema, migration, dependency, configuration or
record was changed. No commit and no deployment. Waiting for approval before
Phase 2A.*

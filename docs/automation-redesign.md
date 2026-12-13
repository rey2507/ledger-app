# Automation-first redesign

What changed across the product, what is now discovered instead of asked, and
what still needs a person to type — with the reason each time.

The principle: **read → prepare → confirm → only then, type.** Manual entry is a
fallback that stays available everywhere, never the default path.

---

## 1. The audit: every form, and what happened to it

| Screen | Before | Now | Why |
| --- | --- | --- | --- |
| Header primary action | “Record” → the full entry form | “Add” → `/intake` (read text, review, confirm) | The product’s front door was a 13-control form. |
| `/transactions/new` | 13 visible controls; method had to be chosen; blank account and category | 6 controls (type, amount, date, party/category, account, description). Account and category pre-filled from the business’s last entries, method derived from the account, reference/notes/evidence behind one disclosure. Pre-fills from an intake handoff. | Repeated questions: account, category and method were almost always the same as last time. |
| `/intake` (new) | did not exist | Paste a bank alert, WhatsApp message, invoice or receipt → prepared drafts with evidence, uncertainty notes, and a one-tap confirm | This is the automatic discovery + preparation layer. |
| Customer / supplier dialog | 8 fields, all visible | Name and phone visible; contact person, email, GSTIN, address, notes behind “More details (optional)” | Two fields are enough to start tracking a balance. |
| Welcome (after phone sign-up) | Name, business name, business type, **language**, then a separate language step | Name, business name; business type inside one optional disclosure; **language select removed** | The language question was asked twice in a row. The dedicated language step owns it. |
| Business settings | 7 fields | unchanged | Editing an existing record: every value is already filled, so nothing is asked twice. Still manual; no authorised source can supply GSTIN/address reliably today. |
| `/upi` payment request | 7 fields | unchanged since the previous phase (already: pick a bill → amount/party/description auto-fill; confirmation step) | Already preparation-first; invoice selection is the discovery source. |
| `/upi` — save a customer’s UPI ID | visible form | behind “Save a UPI ID” disclosure | Manual handle entry is a fallback; discovery and statement import come first. |
| `/upi/setup` | — | unchanged: consent, statement import, paste detection, manual last | Already discovery-first with recorded consent. |
| SMS import | — | unchanged | Already automatic: bank messages are parsed on the server and proposed. |
| Transaction edit | full form | unchanged | Editing an existing record is a correction, not data entry. |
| Login / recovery / OTP | — | unchanged | Authentication is not a business form, and the Truecaller flow is untouched. |

Removed outright: the duplicated language question on the welcome screen.
Collapsed (still present, no longer in the way): reference, notes, evidence,
customer contact details, business type, manual UPI handle.

---

## 2. The discovery layer

Supported sources, all of them things the person already has:

- **The ledger itself** — customers, suppliers, open bills, accounts, categories,
  and the last account/category used (the preparation defaults).
- **Pasted messages** — a bank alert, a WhatsApp export, a sentence typed into
  the assistant. Text is read in the request and never stored; only the entry
  the person confirms is written.
- **Pasted documents** — invoice, bill and receipt *text*. The pipeline reads
  the same text a PDF or photo would be transcribed to; there is no OCR in this
  build (see limitations).
- **Own UPI IDs** — a handle in the text is matched against the business’s UPI
  profiles, and the existing “track only my default UPI ID” setting is enforced:
  a reference-only handle is never auto-matched.

Explicitly not used: SMS/notification/accessibility permissions, other apps’
data, private chats the person did not paste, or any background scraping. The
screen says this in plain words.

Tenant isolation: every lookup — party resolution, accounts, categories, bills,
UPI profiles, recent defaults — is scoped by the session’s `business_id`. The
test suite inserts a second tenant with the same person name and asserts the
name does not match across the boundary.

---

## 3. Extraction (what is read, and how)

`src/lib/intake/extract.ts` — pure, deterministic, offline. No network call and
no language model: the same text always produces the same candidates, which is
what makes it testable and reproducible.

Read: amount (currency-marked, or a bare number beside a payment verb), direction
(explicit prepositions and credit/debit wording), date (ISO, day-first, named
month, “today/yesterday”), person, UPI handle, reference/UTR, invoice number,
document kind, and personal-vs-business wording.

Bank messages are parsed by the **existing SMS parser**, not a second grammar, so
a balance can never become an amount and an OTP can never become a payment.

Deliberate refusals:

- A bare “paid” with nobody named is **not** given a direction — it is a
  question on the review card.
- A number with no currency marker and no payment verb is not money.
- A use of the business’s own UPI ID that the tracking setting excludes is not
  matched.
- Text with personal wording is **left out entirely**; it does not enter the
  business books.
- Confidence is capped at 0.95 and shown as wording, not a fake percentage.

---

## 4. Preparation (what is filled, what is asked)

`src/lib/intake/plan.ts` (pure) + `src/lib/intake/prepare.ts` (server).

Filled without asking: the matched customer/supplier (exact name, alias, or
whole-word partial — the existing resolver rules), the last account money moved
through, the last category on that side of the book, the type implied by the
wording, the date from the text or today, and a pointer to an open bill whose
remaining balance equals the amount exactly.

Asked, on the card, only when genuinely unknown: type (when the direction is not
stated), amount, person (including “add them as a new customer/supplier”, which
is a checkbox the person ticks), account (when there is no default, or the
tracking rule excluded the handle), category (when more than one fits and none
was used before).

Never done: choosing between two same-named people, inventing an amount, marking
an entry verified, settling a bill, or posting anything before confirmation.

Every card shows the exact source line it was read from, and each uncertainty in
plain language (“The text does not say whether money came in or went out.”).
“Change something first” opens the few corrections; “Enter it manually instead”
links to the full form pre-filled with what was read.

---

## 5. Conversational actions

The assistant now recognises an instruction to record something
(“record ₹5,000 received from Rahul”) and answers with **“I read that as an entry
to record. Nothing is saved yet”** plus a review link that opens `/intake` with
the sentence already prepared. Questions about balances, dues and evidence are
unchanged.

The assistant still never writes to the ledger. That is the same safety rule as
before, kept deliberately.

---

## 6. Financial safety

- Text is evidence of a claim, not proof of payment: every entry created from it
  is recorded `unverified` / `manual_entry`, with the source line in the notes
  and the reference in `evidence_ref`. No payment is ever marked successful
  without a statement or bank record.
- The confirmation action re-runs the whole pipeline on the pasted text; the
  browser cannot invent an amount, person or direction. Only explicit
  corrections (a chosen person, account, category, amount, date) are taken from
  the form.
- A draft that is still missing something is refused with a specific message,
  never committed with a guess.
- An audit event (`created_from_intake`) records confidence, reasons and the
  matched bill.
- Existing financial engine, double-entry posting, reversal and audit trail are
  untouched — intake calls the same `createTransaction`.

---

## 7. Tests

`node qa/automation-tests.cjs` — **70 checks, 0 failures**.

- 39 extraction/preparation rules (amounts vs balances, ambiguous direction, OTP,
  invoices, supplier bills, personal detection, partitioning a pasted chat,
  tracking exclusion, bill match, missing amount/account/category).
- 10 planner rules (ready vs needs-answer, never auto-choosing an ambiguous
  person, explaining each uncertainty).
- Tenant isolation against a real database copy: a second business with the same
  person name, a foreign party id rejected at posting, and an entry invisible to
  the other tenant.

Existing suites re-run unchanged: `product-upgrade` 55/55, `upi-tests` 148/148,
`financial-tests` 107/107. Typecheck and production build pass. A local
`next start` render check confirmed: empty intake, a matched draft, an ambiguous
draft showing both candidates, an invoice draft offering to create the supplier,
the pre-filled entry form, and the UPI manual-entry disclosure.

---

## 8. Limitations, stated plainly

- **No OCR or PDF parsing.** Documents are read from text the person pastes. A
  photo or PDF is not decoded in this build, and the UI does not claim it is.
- **No WhatsApp file or API import.** A chat is read when pasted. No messaging
  app is accessed.
- **Extraction is rule-based, not a language model.** It handles English and the
  Hindi direction/amount words it lists; other Eighth-Schedule languages have
  interface dictionaries only where previously reviewed (Hindi). A sentence in
  another script will usually produce an empty draft and the manual fallback.
- **One record per line/sentence.** A paragraph with several unrelated payments
  becomes several drafts; a table pasted as prose is not split into rows.
- **Bill matching is an exact remaining-balance match.** Partial or split
  payments are not inferred.
- **Nothing posts automatically.** Preparation still ends at a confirmation, by
  design.
- **No visual/browser pass of the new screens** — layout was verified by
  server-rendered HTML and the build, not by looking at it in a browser.
- The transaction form still exists and is still complete; it is the fallback,
  not the default.

# Intelligent entry — discovery audit and implementation plan

**Status: planning document. Stage 1 (§12) and Stage 2 (§10) are now
implemented.** The shared
discovery context (`src/lib/discovery/context.ts`), records-first offers on the
Add card, per-field origins and the corrected prefill count are in the app.
§13.2 and §13.3 are fixed as part of it; the other defects and later stages are
unchanged. Everything else here still describes a plan, not shipped work. This file was produced with no source change; the stages are separate
implementations.

Stage 2 is in `src/lib/discovery/types.ts` (rules), `discovery/duplicates.ts`
(one tenant-scoped evidence read per request) and `discovery/structured.ts` (the
item hand-off), connected in `intake/prepare.ts`, `actions/intake.ts` and the
review card. The evidence window is 180 days, at most 500 entries and 500
unmatched bank lines; entries that carry a reference are always included. A
partial bank line is never offered as a full match in Add — partial settlement
stays in the statement importer, which already supports it.

The product intent:

> The user tells Ledger what happened. Ledger finds the supporting information it
> already has, fills what it can, and asks only for what is missing.

The finding, in one paragraph: **most of the engine already exists, but it is
split across three pipelines that do not talk to each other.** Typed and spoken
text goes through `intake`. Scanned files go through `intake` plus on-device OCR.
Bank statements, bank SMS, QR codes, shared files and folder files go through
`acquisition` (or the older UPI/SMS importers) and stop at a *separate* review
queue. The records-first suggestions (`acquisition/suggest.ts`) are built and
tested but are rendered only on `/sources`; the Add screen never sees them. Two
concrete consequences:

- A person who pastes a bank alert that the business already imported as a
  statement line gets a clean draft and no warning that the money may already be
  in the books. There is no duplicate check at posting time for typed entries.
- A review item on `/sources` reaches Add as a flattened sentence
  (`/intake?text=<payee> <wording>`). The structured reading — VPA, per-field
  confidence, the matched acquisition row — is dropped on the way.

So the smallest useful next stage is not a new integration. It is one shared
context object, and one review card that shows what Ledger already knows.

---

## 0. How this was inspected, and the skills used

### What was read (code, not filenames)

| Area | Files |
|---|---|
| Home entry | `src/app/(app)/(overview)/page.tsx`, `src/components/tell-form.tsx` |
| Add / Intake | `src/app/(app)/intake/page.tsx`, `src/components/intake/intake-flow.tsx`, `document-source.tsx`, `voice-source.tsx`, `ocr-client.tsx` |
| Extraction / planning | `src/lib/intake/extract.ts`, `plan.ts`, `prepare.ts`, `prepare.ts` (server glue), `documents.ts`, `document.ts`, `language.ts`, `source.ts` |
| Posting | `src/lib/actions/intake.ts`, `src/lib/ledger.ts` (`createTransaction`, `prepareTransaction`), `src/lib/domain.ts` |
| Records | `src/lib/parties/resolve.ts`, `src/lib/queries/{recent,form-options,outstanding,parties,dashboard}.ts` |
| Acquisition | `src/lib/acquisition/{types,registry,engine,store,suggest,ai,adapters,whatsapp,upi-uri,phone,folder,sync}.ts`, `src/lib/actions/acquisition.ts`, `src/lib/actions/folder-sync.ts`, `src/app/(app)/sources/page.tsx` |
| Share | `src/app/share/receive/route.ts`, `src/app/api/share-file/route.ts` |
| Bank / UPI | `src/lib/upi/{service,matching,statements,tracking,upi}.ts`, `src/app/(app)/upi/import/page.tsx`, `src/app/(app)/upi/setup/page.tsx` |
| SMS | `src/lib/sms/{parse,match,reconcile,service,ai}.ts`, `src/lib/actions/sms.ts`, `android/` |
| Evidence | `src/lib/verification.ts`, `src/lib/db/schema.ts` (v1–v15) |
| Assistant | `src/lib/assistant/answers.ts`, `src/app/api/assistant/ask/route.ts` |
| Docs (cross-checked against code) | `docs/acquisition-engine.md`, `docs/acquisition-phase.md`, `docs/acquisition-phase2.md`, `docs/automation-redesign.md` |

The documentation was used only to find things to verify. Where this document
states a capability, it was checked in the source. Where source and docs differ,
the difference is named in §13.

### Skill use — stated plainly

Three skills are installed and were read in full for this task.

**`web-design-guidelines`** (instructions + `references/command.md`)
*Read:* yes, both files, before reviewing the entry journey.
*Applied as a read-only review of the existing screens:* form labels and `name`
attributes (`tell-form.tsx` has a visually hidden `<label htmlFor="tell">` and
`name="text"`); one `<h1>` and a `role="tablist"`/`role="tabpanel"` pair on Add;
icon-only and `aria-label` rules on the tab buttons and the example chips;
`aria-live` on the OCR progress block; "URL reflects state" — Add keeps the
selected source in `useState`, not in the URL, except for the initial deep link
(`?source=`); "deep-link all stateful UI"; error messages must include a next
step — `readError()` maps codes to sentences and the manual link sits beside
them.
*What it changed in this plan:* the journey in §8 keeps state in the URL
(`?source=`, `?text=`, `?item=`), keeps the review card's actions as real
`<button>`/`<Link>` elements, and rejects a "card grid of six sources" in favour
of one input with secondary affordances. It also made me keep the existing
44 px chips rather than shrink them to fit five sources.
*Limit:* this is a code review, not a rendered audit. `npm run test:ui`
(Playwright) cannot start in this VM — bundled Chromium fails on
`libglib-2.0.so.0`, and `npx playwright install-deps` needs `sudo`, which this
sandbox forbids. No axe, Lighthouse or screen-reader pass was run for this
document, and none is claimed.

**`accessibility`** (instructions; WCAG 2.2)
*Read:* yes, instructions in full; `references/A11Y-PATTERNS.md` and
`references/WCAG.md` were not opened, because the task is a plan, not a markup
change.
*Applied:* the criteria that constrain the proposed interaction — 3.3.2 form
labels, 3.3.1/3.3.3 error identification with `role="alert"` and a next step,
3.3.7 redundant entry (this is the whole argument for prefill: never ask for
what the records already hold), 3.2.6 consistent help (no permanent help panels;
the same one line in the same place), 2.4.7/2.4.11 focus visible and not
obscured by the sticky bottom bar, 2.5.8 target size, 4.1.3 live regions for
"found in your records" updates, and 3.1.1/1.4.3 (page language, contrast) for
the Hindi and dark-mode states.
*What it changed:* §8 forbids a silent auto-fill (a field that changes without an
announcement fails 4.1.3 and confuses a screen-reader user), §7 requires that
every prefilled field be reachable and overridable by keyboard, and §9 keeps
presentation of evidence text separate from its logic.
*Limit:* the accessibility criteria that depend on a rendered tree (focus order
in the tab panel, live-region politeness in practice, 200 % zoom) were **not**
tested. They are constraints for the implementation stage, not verified results.

**`frontend-design`**
*Read:* yes, instructions in full.
*Applied:* the guidance was used for the proposed *structure and copy* only, as
the brief requires, and not to produce a visual redesign. Specifically: the
subject (a shopkeeper's ledger, not a fintech dashboard) sets the language;
structural devices must encode information (so the review card's chips say what
they rest on, rather than decorating); no new permanent explanatory panel; one
orchestrated moment (the draft appearing) instead of scattered animation; and
the copy rules — active voice, the action's name stays the same from button to
result ("Add entry" → "Entry added"), errors say what to do next.
*What it changed:* §8 rejects five equally weighted source cards as the primary
structure, because that is the "SaaS card kit" the skill warns about *and* the
product behaviour the brief rejects. It also keeps the Home field as the hero of
the screen rather than adding a second large block.
*Limit:* no screenshots or visual pass were produced, by design (planning only).

**`verification-before-completion`** is named in earlier stage notes but is not
available in this account. It was not used and is not claimed.

---

## 1. Existing capability inventory

### 1.1 Home: the description field

`src/components/tell-form.tsx` renders a 3-row textarea (id `tell`, `name="text"`,
max 2000 chars) inside a GET form to `/intake`. Two example chips fill the field
with `dash.tellExample1/2` instead of navigating. Below it, two links: "Speak"
(`/intake?source=voice`) and "Scan" (`/intake?source=document`). The submit button
is "Add entry".

What this means in practice: Home is a **text-only** front door. Nothing is
discovered from the ledger until `/intake` runs the pipeline. There is no camera,
no share button and no "you have 3 items to review" on this screen.

`src/app/(app)/(overview)/page.tsx` shows the four figures (money available,
customers owe you, suppliers, profit), an attention list (overdue bills, entries
needing review), the tell panel, and the six most recent entries.

### 1.2 Add / Intake: five sources, one pipeline

`src/components/intake/intake-flow.tsx` defines `TABS = document | whatsapp |
voice | text | recent`. All five end in the same server action:

```
readIntakeAction (src/lib/actions/intake.ts)
  → document / OCR text / voice transcript / pasted text
  → extractCandidates (pure, deterministic)
  → prepareIntake (server: party, accounts, categories, last defaults, UPI
    profiles, open bills)
  → planDraft (pure: fill / ask / note)
  → PreparedIntake[] rendered as ReviewCard
  → confirmIntakeAction re-runs the whole pipeline and posts through
    createTransaction
```

Notable, verified behaviour:

- A scanned PDF without a text layer is returned as page pictures and read on the
  device (`ocr-client.tsx`, Tesseract); only the transcript returns to the server.
- A photo goes through the same on-device OCR; the bytes are hashed and dropped.
- `document` and `image` sources register a row in `intake_documents` with a
  content hash, and a `intake_document_signatures` row with a normalised text
  hash and invoice number. That gives three duplicate levels: bytes, text,
  invoice number.
- `recent` does not use the pipeline at all: it links to
  `/transactions/new?type=…&amount=…`, i.e. the manual form pre-filled.
- Manual entry (`/transactions/new`) and the statement importer (`/upi/import`)
  sit at the bottom of the panel as fallbacks.

### 1.3 Extraction (deterministic, offline)

`src/lib/intake/extract.ts` (1,202 lines) reads, from text:

amount, direction/type, date (ISO, day-first, month names, "today"/"yesterday"),
person, UPI handle, reference/UTR, invoice number, document kind, invoice
subtotal/tax/total/outstanding, due date and payment terms, line items, page
markers, personal-vs-business wording, and likely language from script share.

Each important field carries `{ confidence, evidence }` (`FieldReading`), capped
below 1. Indic numerals are normalised (Devanagari, Bengali, Tamil, Telugu,
Kannada, Malayalam, Gujarati, Gurmukhi, Odia, Arabic-Indic). Bank messages are
routed through the **existing SMS parser** (`src/lib/sms/parse.ts`) rather than a
second grammar.

Deliberate refusals that matter for this plan: no direction from a bare "paid";
no amount from a bare number; a balance-only bank line yields no amount; personal
wording is skipped entirely; confidence is capped at 0.95.

### 1.4 Planning (`plan.ts`) and preparation (`prepare.ts`)

`planDraft` fills, without asking:

- matched customer/supplier (only when exactly one party resolves),
- last account money moved through, or the only account,
- last category on that side of the book, or the only category,
- type when the wording states it,
- date from the text or today,
- a link to an open bill whose remaining balance equals the amount **exactly**.

It asks only for: type (when unknown), amount, party (including "add as new"),
account, category. Ambiguity is always a question, never a choice.

### 1.5 Party resolution

`src/lib/parties/resolve.ts`: normalises case, punctuation, honorifics and legal
suffixes; exact name → explicit alias (`party_aliases`, unique per business) →
whole-word containment. More than one match returns `ambiguous` with the
candidates. There is no fuzzy/Levenshtein match and no cross-tenant search.

### 1.6 Records-first suggestions (`acquisition/suggest.ts`)

`typicalAmount` (median of the last six posted entries, same direction),
`referencesFor` (last three references for the party, or a matching reference),
`documentsMatching` (imported invoice by number or filename), and `byVpa` /
`byPhone` / `byName`. It returns `missing` fields only after looking.

**This module is called only from `/sources`** (`src/app/(app)/sources/page.tsx`,
`SuggestionLines`). The Add screen does not import it. This is the single
biggest "backend only" item in the audit.

### 1.7 Acquisition engine

`acquisition/engine.ts#acquire()` is source-agnostic: consent check → descriptor
check → fingerprint (SHA-256 of source + identity) → duplicate/repeat/changed →
match (VPA → phone → name) → review reasons → `acquisition_items` row. It
imports no ledger module and cannot post; a test asserts zero transactions after
a run.

The registry (`registry.ts`) is the single honest catalogue: 8 sources
`implemented: true` (upi_qr, upi_link, document, folder, contacts, whatsapp,
bank_statement, sms) and 4 `implemented: false` with the blocking requirement
(account_aggregator, payment_provider, email, whatsapp_business).

`/sources` renders status, permission, what each source reads, its limit, last
attempt/success, counts, a review queue, and one Connect/Revoke per source. Each
review item offers **Prepare entry**, Dismiss, Delete evidence. Prepare entry
links to `/intake?text=<payee> <evidence>` — text only (see §13.1).

### 1.8 Bank statements and UPI

- `importStatement` (`upi/service.ts`) parses CSV/TSV/XLSX, refuses a re-upload by
  file hash, fingerprints each line (`account|date|amount|direction|narration|
  refs`), skips duplicates, and stores `statement_lines` only. **Nothing is
  posted by the import.**
- `suggestMatches` (`upi/matching.ts`) scores every line against parties (VPA
  70, name 30/18, phone 12), open bills (exact/partial), payment requests and
  existing unverified payments; returns at most 3 candidates with visible
  reasons. `confidenceOf` maps 80+ → exact, 45+ → strong.
- `recordStatementLine` posts **only after a person picks a party**, reuses an
  existing SMS-detected payment instead of posting a second one, and calls
  `recordReconciledEvidence` (the only path to `verification_authority =
  authoritative`).
- `discoverUpiCandidates` reads only the business's own imported statement lines,
  and only after a stored consent timestamp.

### 1.9 SMS (Android companion)

`android/` reads new bank-alert SMS and posts parsed fields to `/api/sms/*`.
`parse.ts` (622 lines) extracts amount, direction, reference, counterparty,
balance guard; `match.ts` matches VPA → alias → name, then finds duplicates by
reference, by amount-and-date, by amount-and-party; `reconcile.ts` links a later
statement line to an SMS-detected entry instead of double-posting. `ai.ts` has a
budgeted model seam (disabled; no key).

### 1.10 Evidence and verification

`src/lib/verification.ts` keeps five facts apart: entry recorded, payment state,
a person's claim, evidence rows, and agreement with an imported record. Only
`recordReconciledEvidence` (statement id + unique line ref + exact amount) writes
`matched` + `authoritative`. A claimed "successful" without that is downgraded to
`needs_review`. This is the model any new discovery path must use unchanged.

### 1.11 Assistant

`answerQuestion` (`assistant/answers.ts`) recognises a record instruction
(`/^(record|add|log|enter|note|create)\b/i`) and answers "I read that as an entry
to record" with a link; it never writes. All other answers restate ledger figures
and evidence counts. `/api/assistant/ask` is session-scoped, 300-char limit.

### 1.12 Sharing

`/share/receive` (PWA share target) handles: text containing `upi://` or `@psp` →
`/share`; other text → `/intake?text=`; PDF/TXT → read server-side → `/intake?text=`;
image → staged for one hour under `upload/share/<business>/<token>/`, then
`/share` decodes a QR or runs on-device OCR. Session and `transaction:write` are
checked; `/api/share-file` serves only the session's own business.

### 1.13 Data structures that already exist

`party_aliases`, `party_upi_ids`, `payment_profiles`, `upi_profiles`,
`payment_requests`, `statement_imports`, `statement_lines`,
`payment_request_payments`, `verification_evidence`, `payment_allocations`,
`intake_documents`, `intake_document_uses`, `intake_document_signatures`,
`acquisition_sources`, `acquisition_items`, `acquisition_sync_state`,
`acquisition_sync_runs`, `acquisition_folder_entries`, `sms_devices`,
`sms_events`, `sms_sync_runs`. Schema v15. Tenant triggers and immutable
`business_id` on every business-scoped table.

---

## 2. Capability matrix

Legend: **W** working · **P** partially working · **B** backend only · **M**
missing · **I** integration required · **U** unavailable/restricted.

### Working

| Capability | Where | What the user can do today |
|---|---|---|
| Typed description → prepared draft (W) | `tell-form.tsx`, `intake-flow.tsx`, `readIntakeAction` | Type or paste one message; get a card with amount, person, date, type, account, category pre-filled where known |
| Document read: PDF text layer (W) | `intake/document.ts` | Choose a PDF; server extracts text with page markers |
| Invoice fields (W) | `intake/extract.ts` | Total, tax, subtotal, invoice no., due date, terms, line items read with per-field confidence |
| Per-field evidence (W) | `CandidateFields`, `ConfidenceRow` | Hover/long-press a chip to see the words it came from; audit stores them |
| Party match by exact / alias / word (W) | `parties/resolve.ts` | Name resolves to a customer/supplier, or the card asks |
| Last account / last category prefill (W) | `queries/recent.ts` | Fewer questions on repeat entry |
| Open-bill link by exact remaining amount (W) | `prepare.ts`, `upi/service.ts#openBills` | Draft shows "matches bill X"; bill is never settled by this |
| Duplicate document detection, 3 levels (W) | `intake/documents.ts`, `intake_document_signatures` | Re-upload shows the earlier file/entry; second confirm refused |
| On-device OCR, photos + scanned PDF (W) | `ocr-client.tsx`, `document.ts` | Read a photo or a scanned PDF without uploading the picture |
| Multilingual extraction (W, with limits) | `extract.ts`, `language.ts` | Hindi + other Indic scripts for amount/direction; numerals normalised |
| Browser speech (W where supported) | `voice-source.tsx` | Speak a sentence; audio stays on the device; transcript editable |
| WhatsApp export / pasted chat (W) | `DocumentSource mode="chat"`, `acquisition/whatsapp.ts` | Read a `.txt`/`.zip` export or pasted thread message by message |
| CSV/TSV/XLSX statement import (W) | `importStatement` | Lines imported, duplicates skipped, matched lines suggested |
| Statement line → posting, per line, on confirm (W) | `recordStatementLine` | Person confirms; only then an entry exists; reconciles SMS-detected payments instead of duplicating |
| SMS bank alerts (W, Android only) | `android/`, `sms/*` | Paired device posts parsed alerts; match and duplicate rules run |
| Evidence model (W) | `verification.ts` | Only an imported statement line can make a payment authoritative |
| Review and confirm (W) | `plan.ts`, `ReviewCard`, `confirmIntakeAction` | Draft → answer only what is missing → confirm → one posting path |
| Consent, revoke, audit (W) | `acquisition/store.ts`, `actions/acquisition.ts` | Connect/revoke per source; revocation deletes unreviewed items |
| Sources catalogue honesty (W) | `acquisition/registry.ts` | Unimplemented sources have no Connect button and state the blocker |
| Share target (W, browser-verified) | `share/receive`, `/api/share-file` | Share a link, text, PDF or image into Ledger from Android |
| Folder index, no rescan (W, desktop Chromium) | `folder.ts`, `folder-store.ts` | New/changed files only; duplicates by hash; retry per file |

### Partially working — a stated limit exists

| Capability | Limit, as implemented |
|---|---|
| P: OCR beyond English/Hindi | Packs ship for 15 languages; real accuracy per script is not claimed. Only eng/hin paths are exercised end to end in the repo records |
| P: Scanned PDFs | Only JPEG and uncompressed Flate page pictures; CCITT/JP2 reported as skipped; max 4 page pictures per read |
| P: Voice | Only live Web Speech; no uploaded audio; no recogniser in Firefox; accuracy device-dependent |
| P: WhatsApp | User-selected export or pasted text only; promises classified as promises (confidence 0.55); no chat reading |
| P: Folder sync | Desktop Chromium only; no watcher, no persisted permission; pass runs when the folder is opened |
| P: Bill matching | Exact remaining amount only; partial/split payments are never inferred |
| P: Bank statements | CSV/TSV/XLSX only; PDF statements need a per-bank parser (none enabled) |
| P: Contacts | Chrome-on-Android picker only; selected rows only; a contact is never a customer |
| P: Multi-item drafts | One card confirmed at a time; no batch confirm |
| P: Hindi interface | Intake and Home entry copy is translated (Stage 3); `/sources` and other screens fall back to English |

### Backend only — built, not connected to the entry experience

| Capability | Where it lives | Why it counts as backend only |
|---|---|---|
| B: Typical amount per party (median of 6) | `suggest.ts#typicalAmount` | Rendered on `/sources` only; Add never shows it |
| B: Known references per party | `suggest.ts#referencesFor` | Same |
| B: Imported invoice lookup by number/filename | `suggest.ts#documentsMatching` | Same |
| B: Party suggestion by VPA/phone/alias/name with basis | `suggest.ts#byVpa/byPhone/byName` | Same |
| B: Statement-line match suggestions (3 candidates + reasons) | `upi/matching.ts#suggestMatches` | Only on `/upi/import`; a pasted alert in Add does not look at statement lines |
| B: SMS duplicate detection (ref, amount+date, amount+party) | `sms/match.ts` | Only on the SMS screen; Add does not consult `sms_events` |
| B: Acquisition fingerprint / repeat / changed | `engine.ts` | Add sees none of it |
| B: AI capability list and policy | `acquisition/ai.ts` | No provider; `suggestWithModel` returns `no_provider` |
| B: Draft status | `transactions.status = 'draft'` in schema and filters | Nothing creates a draft; a refresh loses the prepared card |

### Missing

| Capability | Evidence |
|---|---|
| M: Duplicate check for a typed/spoken entry against posted entries, statement lines and SMS events | `createTransaction` has no duplicate query; only documents, statements and SMS carry dedupe |
| M: One context that spans intake + acquisition + statements + SMS | `prepareIntake` reads parties, accounts, categories, recent, UPI profiles, open bills only |
| M: Field-origin record for planner-filled fields | `plan.notes` are prose; only `candidate.fields` carries confidence+evidence |
| M: Structured hand-off from an acquisition item to Add | `/sources` passes a flattened string (§13.1) |
| M: Draft persistence / resume across devices | No table; `draft` status unused |
| M: Batch review (confirm several drafts in one action) | One form per card |
| M: Bank/UPI account inference from a bank alert | Plan uses the last-used account only; an SMS naming a bank does not choose that account |
| M: Learned per-party defaults (usual account, usual category) | One global default per business |
| M: Telling the person "this looks like an entry you already made" | No such note in `PlanNote` |
| M: Reconciliation suggestion in the Add card ("a bank line matches this") | Not in `PlanNote` / review card |
| M: Server-side OCR / PDF-statement parsing | Stated as unavailable in `registry.ts` and docs |

### Integration required

| Capability | Requirement | Current state |
|---|---|---|
| I: Bank feeds (Account Aggregator) | FIU registration + AA agreement | Registry entry `implemented: false`; no credential field anywhere |
| I: Authoritative payment status | Merchant account + provider API | Registry entry; QR/screenshot stays `payment_unverified` |
| I: Email invoices | OAuth mailbox + provider review | Registry entry; nothing reads a mailbox |
| I: WhatsApp Business messages | Meta Business verification + WABA | Registry entry; separate from shared exports |
| I: Uploaded-audio transcription | Speech-to-text provider key | Voice is browser-only today |
| I: Server-side OCR | Hosted OCR key | On-device only today |
| I: Any language model | Provider key + privacy review | `ai.ts` seam only; `no_provider` |

### Unavailable / restricted — must not be attempted

| Capability | Reason |
|---|---|
| U: Reading another UPI app's database | No API; would be a security bypass |
| U: Reading WhatsApp chats in the background | No supported personal-chat API; scraping forbidden |
| U: SMS/notification/accessibility capture in the web app | Cannot be done legitimately; the Android companion holds the SMS permission |
| U: Bulk address book upload | Platform picker returns only selected rows; bulk needs a permission the product does not ask for |
| U: Asking for bank PIN, UPI PIN, OTP or net-banking password | Never collected; no field exists |
| U: Auto-marking a payment successful from a link or screenshot | A claim is not settlement; the verification model refuses it |

---

## 3. Reusable backend components and APIs

Reuse first. Nothing below needs a rewrite.

| Need in the new engine | Reuse | Notes |
|---|---|---|
| Read text into fields | `intake/extract.ts#extractCandidates` | Pure; add no second parser |
| Decide fill vs ask | `intake/plan.ts#planDraft` + `PlanContext` | Extend the context, not the rules, where possible |
| Gather tenant context | `intake/prepare.ts#prepareIntake` | Already scoped by `businessId`; see §13.3 for its N+1 |
| Party identity | `parties/resolve.ts` (+ `party_aliases`, `party_upi_ids`) | Ambiguity stays a question |
| Last-used defaults | `queries/recent.ts` | Extend to per-party without new tables |
| Open bills | `upi/service.ts#openBills`, `queries/outstanding.ts` | Exact-match link only |
| Records-first suggestions | `acquisition/suggest.ts` | **Call it from Add.** This is free intelligence |
| Bank line matching | `upi/matching.ts#suggestMatches` | Needs a single-line entry point, not only the 200-line batch |
| SMS duplicate rules | `sms/match.ts#suggestSmsMatch` | Reusable for "did this already arrive by SMS?" |
| Acquisition contract | `acquisition/types.ts#AcquisitionOutcome` | Already source-agnostic; keep it as the evidence shape |
| Fingerprints / repeat / changed | `acquisition/engine.ts` | Same idea for entry drafts (§7) |
| Evidence + posting | `ledger.ts#createTransaction`, `verification.ts#recordReconciledEvidence` | Unchanged; the only write paths |
| Audit | `ledger.ts#logAudit`, `db/events.ts` | Every confirm already writes `created_from_intake` with field evidence |
| Permissions | `auth/context.ts#authorize`, `auth/permissions.ts` | Every action re-authorises |
| Uploads | `storage.ts`, `attachments/store.ts`, `intake/documents.ts` | Tenant-partitioned; do not add a second registry |
| Share | `/share/receive`, `/api/share-file` | Already the "information arrived from outside" door |

### APIs and routes that exist

`/intake` (page + 2 server actions), `/transactions/new`, `/transactions/[id]`,
`/sources` (page + 12 server actions), `/upi/import`, `/upi/setup`, `/upi`,
`/sms`, `/sms/import`, `/share`, `/share/receive` (POST), `/api/share-file`,
`/api/assistant/ask`, `/api/assistant/summary`, `/api/sms/*`, `/api/export`,
`/api/attachments/[id]`.

---

## 4. Missing capabilities (ranked by value per unit of work)

1. **A shared discovery context.** One loader that returns everything the
   records know for one candidate: matched party, last account, last category,
   open bills, typical amount, known references, similar posted entries,
   matching statement lines, matching SMS events, matching acquisition items.
2. **Duplicate awareness in the entry path.** Typed and spoken entries are
   checked against posted transactions and imported records, and the card says
   "this may already be recorded" with a link. Advisory, never a silent block.
3. **Field provenance.** Every prefilled field carries where it came from, even
   when it came from the ledger (account, category, bill) and not from the text.
4. **Structured item → draft hand-off.** Carry the acquisition row id and
   parsed fields into Add instead of flattening to a sentence.
5. **Draft persistence.** A prepared draft survives a refresh and a device
   switch. Requires a table and a migration — deliberately later.
6. **Batch confirm** for a chat export with several messages. Design later;
   not in the first stage.
7. **Per-party learned defaults** (usual account, usual category, usual
   description) derived from posted entries. No new table needed: it is a query.
8. **Bank-name → account inference** for SMS/statement text ("HDFC", "SBI"
   against `financial_accounts.institution`). Needs a deterministic name rule.

---

## 5. Required external integrations

None for the first three stages. That is the point of this audit.

| Stage | Integration | Why it is needed | Prerequisite |
|---|---|---|---|
| Not needed | — | Records, pasted text, documents, exports, statements and SMS already arrive | — |
| Later | Account Aggregator (FIU) | Bank feeds without a file | RBI FIU registration, AA agreement, consent artefact |
| Later | Payment provider / PSP | Authoritative payment status | Merchant onboarding, API credentials, webhook signing |
| Later | Email OAuth | Invoices in a mailbox | Provider verification, scopes, revocation |
| Later | WhatsApp Business Platform | Inbound messages directly | Meta business verification, WABA, template policy |
| Later | Hosted OCR | Photos that the device reads badly | Key, data-processing terms, regional storage decision |
| Later | Speech-to-text | Uploaded audio files | Key, retention policy |
| Later | Language model | Long/unusual documents | Provider, privacy terms, cost ceiling, prompt-injection review |

Each one, when added, must produce the same `AcquisitionOutcome` and must not
gain a posting path of its own.

---

## 6. Unified discovery-engine architecture

### Principle

```
one input surface
        │
        ▼
   DiscoveryRequest  ────────────────► sources (all optional)
   (text | document | item | statement line | SMS | share)
        │
        ▼
   read (pure):   extract fields + evidence
        │
        ▼
   context (per tenant, gathered once):
        records  ·  history  ·  open bills  ·  payment profiles
        bank lines  ·  SMS events  ·  acquisition items
        │
        ▼
   resolve: party, amount, date, account, category, bill,
            duplicate, bank-evidence offer
        │
        ▼
   Draft { fields[{value, origin, confidence, evidence}],
           asks[], notes[], duplicate, offers[] }
        │
        ▼
   one Review card  →  confirm  →  existing posting engine
```

### Modules

| Module | New or extended | Responsibility |
|---|---|---|
| `lib/discovery/types.ts` | new | `Draft`, `FieldOrigin`, `DraftOffer`, `DuplicateHint` |
| `lib/discovery/context.ts` | new | One tenant-scoped gather: parties, accounts, categories, recent, bills, profiles, per-party history |
| `lib/discovery/evidence.ts` | new | Look up statement lines, SMS events, acquisition items for a candidate (reference first, then amount+date, then party+amount) |
| `lib/discovery/duplicates.ts` | new | Compare a draft with posted entries; return hints with links |
| `lib/intake/plan.ts` | extend | Accept the wider context; emit `FieldOrigin` per field; add `duplicate` and `offer` notes |
| `lib/intake/prepare.ts` | extend | Call `discovery/context` once per request, not per candidate; attach offers |
| `lib/actions/intake.ts` | extend | Accept `itemId` / `statementLineId` / `smsEventId` as the source, keep the id in the audit |
| `lib/acquisition/engine.ts` | unchanged | Still the only door for acquired items; it still cannot post |
| `lib/upi/matching.ts` | extend | Add `suggestForSingleLine(line)` by reusing `suggestMatches` internals |
| `lib/verification.ts` | unchanged | Still the only path to `authoritative` |

### Backwards compatibility

`prepareIntake(businessId, {text, today, timeZone, businessName})` keeps its
signature and return type (`PreparedIntake[]`) while the plan gains optional
fields. The review card reads optional data, so an old draft still renders.

### Performance

The gather must be one round of parallel queries per request, then pure
resolution per candidate. Today `prepareIntake` calls `resolveParty` inside the
candidate loop, and `resolveParty` loads all parties plus all aliases each time
(§13.3). A 30-message chat export therefore does 60+ queries and re-reads the
party table 30 times. The new context loads parties/aliases once and resolves in
memory. That change alone is a prerequisite for showing more intelligence
without making the screen slower.

---

## 7. Draft preparation and evidence model

### The draft

```ts
type Origin =
  | { kind: "text"; evidence: string; confidence: number }
  | { kind: "document"; documentId: string; page: number | null; evidence: string; confidence: number }
  | { kind: "record"; record: "party" | "account" | "category" | "bill"; id: string; basis: string }
  | { kind: "history"; basis: "median_amount" | "last_reference"; count: number }
  | { kind: "bank_line"; statementLineId: string; evidence: string }
  | { kind: "sms"; eventId: string; evidence: string }
  | { kind: "acquired_item"; itemId: string; evidenceRef: string | null }
  | { kind: "typed_by_user"; field: string };

interface Draft {
  fields: Partial<Record<FieldName, { value: unknown; origin: Origin; confidence: number }>>;
  asks: Ask[];                    // only missing or ambiguous
  notes: DraftNote[];             // plain sentences, one idea each
  duplicate: DuplicateHint | null;
  offers: DraftOffer[];           // bank line / SMS / invoice that may match
  evidence: { ref: string | null; text: string };  // what this draft rests on
}
```

`FieldName` = type, amount, date, party, account, category, description,
reference, dueDate.

### Rules

1. **Nothing is invented.** A field with no reading and no record stays absent
   and becomes an `ask`. This is already the planner's rule; keep it.
2. **Every filled field has an origin.** Planner-filled account/category get
   `{kind:"record"}` with the basis (`last_used`, `only_account`,
   `bill_match`). Today they carry only a prose note.
3. **A record is not a reading.** `{kind:"record"}` can fill a *default*
   (account, category). It cannot fill an *amount* or a *direction*; those must
   come from the text, a document, or a bank line the person pointed at.
4. **Suggestions are offers, not fills.** Typical amount, a matching statement
   line, an open invoice and an SMS event appear as offers with a confidence and
   a one-click accept. The matching in `suggest.ts` already does the querying;
   the card must never apply it silently.
5. **A duplicate is a hint.** Exact reference match → strong hint. Same amount,
   direction and party within ±1 day → weak hint. Same amount, direction and
   date with no party → "possible". Never a hard block: two identical payments on
   one day are legitimate. The confirm path may require an explicit "Yes, add
   it again" only for the strong case.
6. **Evidence follows the entry.** On confirm, the draft's `origin` list and the
   evidence text are written to the audit detail; `verification_status` stays
   `unverified` and `verification_authority` stays `none` unless
   `recordReconciledEvidence` runs from a real statement line.
7. **The review card shows what it knows before asking.** Order: matched person
   and amount → what the records add → what is missing (as questions) → evidence
   → actions. The current card already follows this order; the change is the
   middle section.
8. **Accessible by default.** Every prefilled value is a real form control with
   a label, shown with its origin in text (not colour alone), announced through a
   polite live region when the draft changes, and never replaced while the person
   is typing in it.

### What must never happen

- AI writing a balance, a posting or a verification status.
- A statement line being treated as a customer payment before a person picks
  the party.
- An ambiguous party resolved by "best match".
- A bill settled because an amount happened to match.
- A due date copied into the entry date.
- A second workflow for a sixth source.

---

## 8. Proposed Home and Add entry journey

No visual redesign is proposed here; this is the interaction structure, with the
constraints the later design must satisfy.

### Home

One field at the top of the work area (today's `TellForm`), unchanged in shape:

```
[ What happened?  e.g. "Received 5,000 from Suresh"        ]
[                                   Add entry →  ]
  🎤 Speak   📷 Photo   💬 Paste a chat        (quiet links, one row)

  When something is already waiting:
  "2 items from your sources are ready."   Review →      (one line, dismissible)
```

- The waiting line appears **only** when `reviewCounts` is non-zero. It is not a
  permanent help card and it is not a fifth navigation item.
- Typing, speaking, photographing and pasting all land in the same Add screen
  with the text or file already in place.
- No new instructions, no step strip, no duplicate Add button (the bottom
  navigation action stays the only raised button).

### Add

```
[ one input area: paste text, or the chosen file's reading ]
  🎤  📷  💬  🕘                              (source affordances, secondary)

Draft card
  ₹5,000 · Received · Suresh Kumar            [from your records]
  ─────────────────────────────────────────────
  Bank · Cash?  (last used: HDFC Current)      [change]
  "Usually ₹4,800 from Suresh (6 entries)"     [use]
  "Bill INV-204 has ₹5,000 left"               [link]
  ⚠ "This may already be recorded — 12 Aug"    [open]
  ─────────────────────────────────────────────
  What it rests on: "Received 5,000 from Suresh on 12 Aug"
  [ Add entry ]   [ Change something first ]   [ Enter it manually ]
```

- The five current tabs become one primary input with secondary affordances.
  Five equally prominent cards is the pattern the brief rejects, and it also
  fails on a 360 px screen (the current grid drops to 2 + 3 rows).
- **Manual document selection stays secondary** — a quiet link, not a tab of
  equal weight.
- "Add entry" keeps its name through the flow ("Entry added") and is the only
  primary action on the card.
- The review card is the single confirm step for every source. There is no
  second review screen per source.
- A draft that is still missing something shows the question where the value
  will be, not a banner at the top.
- The two long-standing rules stay: no step strip, no permanent explanatory
  panel.

### What the person sees when Ledger knows nothing

The same card, with no middle section and the same questions as today. The
screen must never look broken or empty because discovery found nothing.

---

## 9. Security, privacy and financial safeguards

### Financial

| Rule | How it is enforced today | What the new work must keep |
|---|---|---|
| One posting path | `createTransaction` called from intake, statement line and manual form | No new insert into `transactions` |
| Double-entry integrity | `journal_lines`, `entryBalances`, `npm run integrity` | Unchanged |
| Integer paise | `amount_minor`, `money.ts` | No float arithmetic in discovery |
| No silent posting | Confirm action re-runs the pipeline | Keep; a draft is never a transaction |
| Claims vs evidence | `applyVerificationClaim` downgrades; `recordReconciledEvidence` only from a statement | Offers must not write `matched` |
| Bills not auto-settled | `prepareIntake` links, never allocates | Keep |
| AI cannot post or calculate | `AI_POLICY`, `suggestWithModel` returns `no_provider` | Keep the policy as data; cap confidence at 0.6 |

### Privacy

- **Consent is checked server-side** on every acquisition read; a revoked source
  cannot be replayed (`engine.ts#acquire`). Keep the check in whichever action
  reads a source.
- **Tenant scoping** on every query by `business_id`, plus database triggers for
  party/document/account links. New queries reuse the same pattern; a new table
  (only in a later stage) needs the same triggers.
- **No new permissions.** No SMS, notification, accessibility or contacts
  permission in the web app. The Android companion keeps the SMS grant.
- **No scraping.** No WhatsApp database, no other app's data, no bulk address
  book, no bank credentials, PINs or OTPs. Any proposal that needs one of these
  is out of scope.
- **Shared files**: staged for one hour, served only to the owning business,
  `no-store`. Keep the TTL and the path scoping.
- **Model boundary**: text only, no business id, no query handle, no write, one
  document at a time. A prompt-injected document must have nothing to reach.
- **Retention**: `acquisition_items` keeps evidence; revoke deletes unreviewed
  items; document registry keeps the hash, not the bytes, for duplicate checks.
  New draft persistence would need its own retention rule and a delete action.

### Security engineering

- New server actions re-authorise (`authorize("transaction:write")`) and re-check
  the source permission; never trust a hidden field for `businessId` or party.
- New read endpoints must be session-scoped and `no-store`, with a bounded input
  (character and row limits, as `readIntakeAction` already does with 20,000
  chars).
- Rate-limit the discovery endpoints if they trigger external calls. Today
  nothing external runs, so the existing auth throttle is enough.
- Audit every confirm with origin, evidence and duplicate decision, so a later
  dispute can see what was suggested and what was accepted.

---

## 10. Phased implementation roadmap

Each stage is independently shippable and leaves the product usable if the next
stage never happens.

### Stage 1 — One context, fewer questions (smallest useful stage, §12)

Extend the plan context with records-first suggestions and field origins. No
schema, no new route, no new dependency. Add: typical amount, open-bill link,
known references, per-party last account, and field provenance. Call
`suggest.ts` from Add. Replace the per-candidate `resolveParty` loop with one
context load. Fix the misleading "N details filled from your records" count.

### Stage 2 — Do not enter it twice

Duplicate and "already arrived" awareness for typed, spoken and document
entries: check posted transactions, `statement_lines`, `sms_events` and
`acquisition_items`. Advisory hint on the card; explicit confirm for the strong
reference match. Also carry `itemId` from `/sources` so an acquired item is not
flattened to text, and mark the item `imported` on confirm instead of leaving it
in the queue.

### Stage 3 — Bank evidence in the entry card

Expose `suggestMatches` for a single line and show a matching bank row as an
offer ("A bank line of ₹5,000 on 12 Aug matches this"). Accepting it links the
evidence through `recordReconciledEvidence` **after** the entry is posted, using
the existing statement id and line ref. This is the first stage where an
ordinary entry can become `matched` — and it does so through the one function
that already owns that transition.

### Stage 4 — Keep the draft

Persist drafts (`discovery_drafts` table + migration, tenant trigger, retention
rule, delete action), so a prepared card survives a refresh and can be resumed
on another device. Enables batch review of a chat export. Needs a schema
version bump and the full integrity suite.

### Stage 5 — First provider

Choose one: Account Aggregator (widest value, hardest eligibility) or a payment
provider (narrower, clearer authority). Either way it must write
`AcquisitionOutcome` and get no posting path. This stage is a business decision
before it is an engineering one.

### Stage 6 — Model assistance

Only after Stage 3, and only behind `AI_POLICY`: long or unusual documents,
multilingual invoices, ambiguous messages, name relationships. Suggestions, not
fills. Cost ceiling and a kill switch are part of the design, not an afterthought.

---

## 11. Dependencies, risks, complexity

Estimates assume one engineer familiar with the codebase; they exclude review and
release.

| Stage | Depends on | Main risk | Complexity |
|---|---|---|---|
| 1 | Nothing new | Over-showing suggestions slows the card and looks busy; a wrong typical amount anchors the person | **S** (3–5 days) |
| 2 | Stage 1 | A false "already recorded" hint trains people to ignore warnings; two honest identical payments must still be possible | **M** (4–6 days) |
| 3 | Stage 2, statement import in use | Matching a bank line to the wrong party creates authoritative evidence on the wrong entry — mitigate: person picks the party, exact amount required, evidence written only after posting | **M** (5–8 days) |
| 4 | Stages 1–3 | Drafts become a second source of truth; stale drafts age into wrong entries | **M** (5–7 days, plus migration + full suite) |
| 5 | Business/legal eligibility | Provider lock-in, consent artefact drift, false sense of "connected" | **L** (weeks, mostly non-code) |
| 6 | Stage 3, provider terms | Hallucinated fields, prompt injection in documents, cost | **L** |

### Risks that apply to every stage

1. **Intelligence that is wrong is worse than a question.** Every suggestion
   needs a visible basis and a one-tap rejection. The existing confidence
   vocabulary (0.5–0.95, shown as words) is the model to keep.
2. **The card must not become a dashboard.** The brief's excluded list (step
   strips, permanent help cards, long explanations) is the failure mode of this
   feature.
3. **Performance regression.** Adding lookups per candidate without the shared
   context would make a 30-message export unusable on a mid-range Android phone.
   Stage 1 must fix the N+1 first.
4. **Hidden financial semantics.** "Matched", "verified", "paid" already have
   precise meanings in `verification.ts`. New copy must not borrow them loosely.
5. **i18n debt.** Hindi covers the entry screens, not all of `/sources`. New
   strings must land in both dictionaries with interpolation preserved.
6. **Documentation drift.** The docs are strong but already claim more than the
   code does in one place (§13.2). Update the doc in the same change as the code.

---

## 12. The smallest useful first implementation stage

**Goal: on the Add screen, show what the ledger already knows, and stop counting
text-read fields as "filled from your records".**

Scope (no schema, no migration, no new dependency, no new route):

1. `src/lib/discovery/context.ts` — load parties, aliases, accounts, categories,
   recent defaults, open bills and UPI profiles **once per request**; resolve
   party in memory with the same rules.
2. Call `suggestForItem` (or a thin wrapper) from `prepareIntake` for each
   candidate: typical amount for the matched party, known references, imported
   invoice by number, missing fields.
3. Extend `PlanNote` with `suggestion` and `origin` entries; render them in
   `ReviewCard` as offers with an "use" action that sets the field, never
   auto-applies.
4. Fix `prepared` in `plan.ts` so `preparedFromRecords` counts only
   record-derived values, and add a separate count for text-derived values.
5. Keep `confirmIntakeAction` behaviour identical: re-run, ask, refuse when
   incomplete, post through `createTransaction`, write the audit.

Acceptance checks:

| Check | How |
|---|---|
| A repeat customer's draft shows the usual amount and the open bill, with basis text | Existing seeded business (`biz-kaveri`), a sentence naming Suresh Kumar with no amount |
| A first-time customer's draft shows no invented amount | Same, unknown name |
| "N details filled from your records" equals the number of record-derived fields | Unit test on `planDraft` |
| A 30-message chat export still prepares in a comparable time | Time the action before/after on the same text |
| No new transaction is created by reading | `npm run integrity` before/after; count unchanged |
| Typecheck and the existing financial/boundary suites pass | `npm run typecheck`, `npm run integrity`, `npm run test:boundary` |

What this buys: the product starts behaving like the intended experience on the
screen people already use, using only information the business already gave it.
It also proves the shared-context shape before any schema or provider decision.

---

## 13. Defects and misleading claims found (not fixed — planning only)

These are recorded, not changed, because this task forbids code edits.

**13.1 An acquired item loses its structure on the way to Add.**
`src/app/(app)/sources/page.tsx` builds
`/intake?text=${payee} ${text}`. The extraction re-reads that string, so the
item's VPA, per-field confidence and the acquisition row id are lost. A UPI
reading whose payee name is not in the captured text can lose the tracking rule
that `plan.ts` applies to a known VPA. It also means the item is never marked
`imported`, so the review queue keeps it after the entry exists.

**13.2 The progress line overstates what the records supplied.**
`plan.ts` starts `prepared` from values read out of the text (amount, party name,
date, reference) and then emits
`intake.note.preparedFromRecords: "{n} details filled from your records."` A
draft where everything came from the sentence can therefore say several details
were filled from records. This is precisely the "track the origin of every
extracted or prefilled field" requirement, and it is currently wrong. It should
be split into text-derived and record-derived counts.

**13.3 `prepareIntake` re-reads the party table per candidate.**
`prepare.ts` loops candidates and awaits `resolveParty`, which loads all active
parties and all aliases on every call. A chat export with 30 messages does 30+
such loads. Correct today, but it blocks richer discovery.

**13.4 No duplicate awareness for typed or spoken entries.**
`createTransaction` performs no duplicate query. Statement lines, SMS events and
documents each have their own dedupe; a hand-typed sentence that repeats an
imported payment has none. The statement importer's `already_recorded` reason and
`sms/match.ts` show the rule already exists in the codebase — it is simply not
connected to Add.

**13.5 `docs/automation-redesign.md` is out of date and still reads as current.**
It states "No OCR or PDF parsing" and "No WhatsApp file or API import". Later
phases added on-device OCR, scanned-PDF page lifting and `.txt`/`.zip` chat
import (`docs/acquisition-phase.md`, `ocr-client.tsx`, `document.ts`). The file
should be marked historical, otherwise a reader will trust it over the code. No
code conflict; documentation only.

**13.6 `/sources` review chips are translated but system-flavoured, and have no
Hindi.** `src/components/sources/reasons.tsx` maps each code through
`sources.reason.*`, so nothing is a raw code on screen. The English wording is
still engineer-speak in places ("Low confidence", "Source details changed",
"Not supported"), and `hi.ts` has none of these 15 keys, so a Hindi screen reads
them in English. Outside this task's scope; listed because it affects how
"supporting information" reads when it appears next to a draft.

**13.7 Voice has no fallback beyond a link.**
`voice-source.tsx` handles no recogniser, denied permission, silence and network
failure with distinct messages. On Firefox the person is told the browser has no
recogniser and must switch. That is honest, but it means "speak" is not a
universal input; the plan must keep typing as the guaranteed path.

---

## 14. Summary of the recommendation

1. **Do not add integrations yet.** The records, pasted text, documents, exports,
   statements and SMS already give enough raw material.
2. **Build one context and one card.** The intelligence exists in
   `suggest.ts`, `upi/matching.ts` and `sms/match.ts`; it is not connected to the
   screen where people enter things.
3. **Make provenance real.** Every prefilled field says where it came from, and
   the count stops overstating.
4. **Then prevent double entry**, because that is the first place where richer
   discovery changes a financial outcome.
5. **Only then** persist drafts, and only after that consider a provider or a
   model. Each later stage must reuse `AcquisitionOutcome`, `planDraft`, the
   review card and `createTransaction` — no second workflow, no second parser,
   no second posting path.

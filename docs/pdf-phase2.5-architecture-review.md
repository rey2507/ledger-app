# PDF statement import — Phase 2.5 architecture review

Status: inspection and planning only. No source code, schema, dependency or
configuration was changed. Nothing was deployed and no transaction was posted.
Date: 13 December 2026.

All findings come from this repository. No real bank statement was available, so
no real-world accuracy claim is made here.

---

## 1. Scope and method

This review answers one question: how should the Phase 2 PDF reader join the
existing Ledger App without a second importer, a second duplicate rule or a
second posting path?

Files read for this report:

- `src/lib/intake/pdf-statement.ts`, `pdf-layout.ts`, `document.ts`, `plan.ts`,
  `prepare.ts`, `documents.ts`, `source.ts`, `extract.ts`
- `src/lib/actions/intake.ts`, `src/lib/actions/upi.ts`
- `src/lib/upi/service.ts`, `statements.ts`, `matching.ts`, `types.ts`
- `src/lib/sms/dedup.ts`, `reconcile.ts`
- `src/lib/discovery/types.ts`, `duplicates.ts`
- `src/lib/ledger.ts`
- `src/lib/db/schema.ts`, `src/lib/db/migrate.ts`
- `src/lib/auth/context.ts`, `src/lib/storage.ts`,
  `src/lib/attachments/store.ts`, `src/app/api/attachments/[id]/route.ts`
- `src/components/intake/ocr-client.ts`
- `src/app/(app)/upi/import/page.tsx`
- `docs/pdf-statement-import-plan.md`, `docs/pdf-phase2-report.md`

The Phase 2 module is **not wired to any route or server action**. It is a pure
reader plus a posting gate. That is the right seam to build on.

---

## 2. What already exists

| Area | Current state | Evidence |
| --- | --- | --- |
| CSV / TSV / XLSX import | Working. Writes `statement_imports` + `statement_lines` in one transaction. | `importStatement`, `upi/service.ts` |
| PDF row reader | Working on synthetic files. Columns, wraps, page breaks, balances, issues. | `pdf-layout.ts`, `pdf-statement.ts` |
| PDF validation | Per-field confidence, direction evidence, reconciliation, duplicates, gate. | `pdf-statement.ts` |
| Review UI | `/upi/import`: line list, suggestions with reasons, record / reconcile / ignore. | `upi/import/page.tsx` |
| Posting | One path: `createTransaction`. Integer paise, balanced journal lines, audit. | `ledger.ts` |
| Intra-app idempotency | Claim row before post, settle after, release on failure. | `intake/documents.ts` |
| SMS ↔ statement link | Recorded or pending SMS is reused, never doubled. | `sms/dedup.ts`, `sms/reconcile.ts` |
| Entry duplicate hints | Reference, amount+party+date, amount+date. Advisory only. | `discovery/types.ts` |
| Tenancy | `business_id` on every query, session-derived; database triggers. | `auth/context.ts`, `db/schema.ts` |
| File storage | Business-partitioned; filesystem or R2 behind one interface. | `attachments/store.ts` |
| OCR | On-device tesseract.js. Server has no OCR and no key. | `components/intake/ocr-client.ts` |
| Statement source file | **Not stored.** Only the hash and parsed rows are kept. | `importStatement` |
| Opening/closing balance | **Not stored** on the import. | `statement_imports` |
| Attachment link to an import | **Cannot exist today.** `attachments` has no statement column. | `db/schema.ts` |

Two facts decide the whole design:

1. `statement_lines` is already the canonical "bank fact" table. PDF rows should
   land there, not in a new table.
2. `recordStatementLine` / `reconcileStatementLine` are already the only
   statement-to-ledger writers. PDF rows should use them unchanged.

---

## 3. Recommended end-to-end architecture

One reader gate, one stored line table, one review screen, one posting path.

```
PDF chosen on /upi/import
        |
        v
[1] validateUpload: size, byte signature, PDF only
        |
        v
[2] encrypted? -> typed message, no password in v1
        |
        v
[3] text layer? --no--> readPdfScan -> device OCR -> text (needs_review)
        |                                  (never a silent import)
        v
[4] pdfToRuns -> readLayout -> readStatementBatch        (already built)
        |
        v
[5] persist the import, not the ledger:
        statement_imports (format 'pdf', hashes, balances, validation)
        statement_lines   (one row per row, status 'unmatched')
        attachments       (original PDF, business partition)
        audit_events
        |
        v
[6] /upi/import review: per-row issues, raw cells, suggestions, archive link
        |
        v
[7] recordStatementLine | reconcileStatementLine | ignoreStatementLine
        |
        v
[8] createTransaction -> posted entry -> line 'matched' -> evidence recorded
```

Rules for every step:

- Steps 1–6 write evidence, never money.
- A blocked row is stored, shown and explained. It is never dropped and never
  posted.
- No "post all" action. One row, one confirmation, one entry.
- The PDF reader never calls `createTransaction`.
- The CSV, TSV and XLSX path keeps its current behaviour. The only shared change
  is that `importStatement` accepts pre-parsed rows as well as file bytes.

### 3.1 Where the code should go

| File | Change | Phase |
| --- | --- | --- |
| `src/lib/upi/service.ts` | `importStatement` accepts `rows` + `source` metadata; writes PDF import in the same transaction shape | 3 |
| `src/lib/upi/pdf-import.ts` (new) | Glue: bytes → `readStatementBatch` → import payload. No SQL. | 3 |
| `src/lib/actions/upi.ts` | `importStatementAction` detects PDF and routes to the PDF glue | 3 |
| `src/app/(app)/upi/import/page.tsx` | Accept `.pdf`; show import-level banner and per-row issues | 3 |
| `src/lib/intake/pdf-statement.ts` | No change to its rules. Add a mapper to the import payload. | 3 |
| `src/lib/db/schema.ts` + `migrate.ts` | Additive columns and one index (see section 8) | 3 |
| `src/lib/upi/claims.ts` (new) | Per-line claim before posting, mirroring `sms_event_claims` | 3 |

Do **not** add a second statement table, a second review page or a second
posting function.

### 3.2 Why the existing intake flow is not the right home

`prepareIntake` treats a document as an invoice: one candidate, one amount, one
confirmation. A statement is many rows with a shared account and a running
balance. Sending 140 rows through the intake planner would create 140 separate
documents and lose the statement-level reconciliation.

The intake flow still has one job here: the **on-device OCR transport**
(`ocrPages` → `ocrText` → `documentId`). The PDF import should reuse that
transport for scans, then feed the text into the statement reader instead of the
invoice planner.

---

## 4. Duplicate matching policy across PDF, SMS and CSV

One policy, ordered by evidence strength. Weaker evidence never overrides
stronger evidence, and amount alone never merges anything.

| Rank | Evidence | Where it is checked | Result |
| --- | --- | --- | --- |
| 1 | Same file bytes (business + account + SHA-256) | `statement_imports` unique key | Refuse the upload: `fileAlreadyImported` |
| 2 | Same line fingerprint on the same account (`v1|accountId|fingerprint`) | `statement_lines.line_hash` unique key | Skip the row, count it as a duplicate |
| 3 | Same bank/UPI reference, same business, same direction, same amount | `verification_evidence` unique index; `sms/dedup.ts`; `discovery/duplicateFor` | Offer **reconcile** to the existing entry; never auto-link |
| 4 | Same amount + same day + same party | `discovery/duplicateFor` (`possible`) | Show a hint. Never block. |
| 5 | Same amount + same day, no party | `discovery/duplicateFor` (`possible`) | Show a hint only when exactly one candidate |
| 6 | Same row inside one PDF (in-file repeat) | `pdf-statement.ts` (`duplicate_row`) | Review-only flag. Both rows kept. |
| 7 | Same date + amount only, no reference | `pdf-statement.ts` (`similar_row`) | Info note. No action. |

### 4.1 Cross-source behaviour

| Situation | Behaviour |
| --- | --- |
| PDF row already imported from CSV | Same fingerprint → same `line_hash` → line is skipped as duplicate. The original line and its review state are kept. |
| CSV row already imported from PDF | Same rule, in the other direction. |
| PDF row matches a **recorded** SMS payment | `recordStatementLine` reuses the entry, records authoritative evidence, marks the SMS event `reconciled`. No second entry. |
| PDF row matches a **pending** SMS message | The statement claims the message, posts one entry, links the message. The message can never post later. |
| PDF row matches an existing hand-entered entry | Shown as a suggestion with `already_recorded`. A person may reconcile; nothing merges by itself. |
| Two genuine identical rows in one PDF | The occurrence counter keeps both. Neither is called a duplicate. |
| Two identical rows in two different PDF imports of the same account | The second is a line duplicate. The person sees the original import. |
| Same rows on a different account | Not a duplicate. The account id is part of the hash. |
| Reference reused for a different amount or direction | `conflict`. Never merged. Shown as a warning. |

### 4.2 One policy gap to fix before Phase 3

The Phase 2 in-file policy says an identical row is `duplicate_row` and stays
review-only. The CSV path instead increments an occurrence number and imports
both rows. These are different answers to the same question.

Recommendation: **keep both behaviours, but make the difference explicit.** A
CSV export states each transaction once; a PDF can repeat a printed row when a
page overlaps. Phase 3 must therefore:

- keep the occurrence rule for persistence, so the database stays correct, and
- keep the `duplicate_row` flag for the reviewer, so a real page overlap is not
  silently doubled.

The review screen must say which rule applied. This needs one new import-level
field, `duplicate_policy = 'occurrence' | 'pdf_repeat_review'`.

---

## 5. Storage and retention recommendation

### 5.1 What to store

| Item | Store? | Why |
| --- | --- | --- |
| Original PDF | **Yes**, private, business partition | A disputed row needs its source. Today there is no source to open. |
| Extracted rows (raw cells, page, y) | Yes, with the line | Reproduces a reading without re-parsing |
| Parsed fields | Yes, in `statement_lines` | The claim being reviewed |
| Validation result | Yes, JSON on the import | Explains why a batch was refused |
| OCR text | No, beyond the lines it produced | Minimises sensitive text |
| Passwords / bank credentials | Never | Out of scope; encrypted PDFs stay refused |

Use the existing `getAttachmentStore()` (`filesystem` or R2). The key is
generated (`<uuid>.pdf`), never client-supplied. The business directory comes
from the session.

### 5.2 Retention

Recommended default:

- Source PDF: **24 months** from import, then delete the file and keep the
  import row, hashes and audit trail.
- Import row, lines and evidence: kept with the books. They are accounting
  records, not files.
- Delete action: an owner may delete an import. It deletes the stored file, the
  lines, and any unattached evidence; it never deletes a posted transaction.
  A posted entry keeps its transaction and audit row.

These are policy defaults, not facts about the current code. No retention job
exists today, and none should be added without approval.

### 5.3 Security limits that must be set with the archive

- 5 MB per PDF (matches the statement path and the action body limit).
- Page cap and inflation-ratio cap before parsing (Phase 1 plan section 11.2).
- No logging of narration, account numbers or PDF text.
- Attachment reads already send `no-store`, `nosniff` and a strict CSP.
- The archive is reachable only through an id-scoped, business-scoped route.

---

## 6. Review screen requirements

The existing `/upi/import` page is the right screen. It needs an import header
and a richer line card. It does **not** need a new page.

### 6.1 Import header (one per import)

1. File name, account, format `PDF`, import time, actor.
2. Row counts: found, confirmable, needs review, blocked, duplicates, skipped.
3. Opening and closing balance, each labelled `statement` or `derived`.
4. Reconciliation state in words: reconciled, mismatch, unavailable, and the
   difference in rupees and paise when it is not zero.
5. A plain statement that a mismatch blocks the import, or that it does not.
   (Phase 2: a mismatch blocks the batch gate. Phase 3 must show that rule.)
6. Link to the archived PDF.
7. Reader version and whether OCR was used.

### 6.2 Row card (one per row)

| Element | Requirement |
| --- | --- |
| Raw cells | Show the printed cells as read, so a person can compare |
| Date / narration / reference | Value plus confidence plus reason |
| Amount | Value, direction, and the evidence used (column, type cell, sign, balance delta) |
| Balance | Printed balance and the check result for that row |
| Issues | One badge per issue, blocking vs review vs info, in plain words |
| Page and line | Source position, so the PDF can be checked |
| Duplicate | Which rule applied and what it matched |
| Actions | Record, reconcile, ignore — unchanged |

Rules for the screen:

- A blocked row has no confirm control. Its explanation is always visible.
- A `needs_review` row may be corrected by a person. The correction is recorded
  with the actor and time, and the reader's original value is kept.
- No "confirm all", no bulk post, no background auto-match.
- An OCR row always says so, and always starts at least at `needs_review`.
- The screen never claims the file is correct. It reports what the file proves.

---

## 7. Safe, idempotent ledger posting design

### 7.1 Reuse the proven pattern

The SMS path already solves this problem: claim before write, settle after,
release on failure, and a unique evidence index as the backstop.

Recommended flow for one PDF row:

```
1. Re-read the stored line by id, scoped to business.
2. Refuse unless status = 'unmatched' and the row is confirmable.
3. Claim the line: INSERT into statement_line_claims (line_id PRIMARY KEY).
   - conflict + transaction_id present  -> return the existing entry (done)
   - conflict + claim fresh             -> "posting in progress"
   - conflict + claim stale (>5 min)    -> steal, then continue
4. Re-check duplicate evidence inside the claim.
5. Build TxFormInput from the stored row only (never from browser fields),
   using integer paise and an explicit direction.
6. createTransaction(...)
   - failure -> release the claim, return the typed error
7. settle the claim with transaction_id
8. record verification_evidence (unique on statement_line_ref)
9. mark the line matched
10. audit: import id, line id, entry ref, amount, actor
```

The claim makes a double tap, a retry and a crash all safe:

- At most one ledger entry per statement line.
- The unique `(business_id, evidence_type, statement_line_ref)` index is the
  database-level backstop if a claim is stolen after a crash.
- A crash after `createTransaction` but before settle is recovered by the
  existing-entry branch, not by posting again.

### 7.2 Non-negotiable invariants

- Amount from the stored line, in paise, never re-parsed from a form string.
- Direction from the stored line, never inferred from a description.
- Party, account and category chosen by the person and checked against the
  business.
- `verification_status` starts `unverified`; only an imported bank line can
  make it authoritative.
- The ledger entry is never created for a `blocked` or unconfirmed row.
- A rejected or failed row keeps its raw cells and its issue list.

### 7.3 Import-level idempotency

- Whole-file hash refuses a second upload of the same bytes.
- `line_hash` refuses the same line from a re-saved file.
- The import itself is one database transaction: either the import row, all its
  lines and the audit row exist, or none do.
- The archive write happens **before** the database transaction. A failed write
  aborts the import; an orphaned file with no import row is harmless and can be
  cleaned by id.

---

## 8. Database changes required

No change is needed for the Phase 2 reader to keep working. Phase 3 needs the
following. All are additive except the format check.

### 8.1 Required

| Change | Table | Reason |
| --- | --- | --- |
| Allow `format = 'pdf'` | `statement_imports` | One import table for all formats |
| Add `source_attachment_id` (nullable) | `statement_imports` | Link the archived file |
| Add `opening_minor`, `closing_minor`, `reconciliation_status`, `validation_json`, `reader_version`, `ocr`, `duplicate_policy` | `statement_imports` | Store what validation proved |
| Add `statement_import_id` (nullable) | `attachments` | An archive without a transaction |
| Add `source_page`, `source_y`, `raw_cells` | `statement_lines` | Reproduce and show the reading |
| Add `issue_codes`, `field_confidence` | `statement_lines` | Show issues after the request ends |
| New `statement_line_claims` | new table | At-most-once posting per line |
| Tenant trigger on `statement_line_claims` | trigger | Match the SMS claim table's guard |

`format` is a `CHECK` constraint. SQLite cannot alter it in place, so this
migration must rebuild `statement_imports` and copy its rows inside one
transaction. That is a larger step than the other changes and should be reviewed
before it runs. If a rebuild is not acceptable, the alternative is a new
`source_format` column with `format` left as is; that duplicates a fact and is
the weaker option.

### 8.2 Explicitly not needed

- No new transaction table.
- No new evidence table. `verification_evidence` already fits.
- No second duplicate table.
- No schema change for SMS, CSV or intake.

---

## 9. AI integration: opportunities and boundaries

The current build has no AI in the statement path, and none is needed for
accuracy. AI must not be added to the gate.

| Opportunity | Allowed? | Boundary |
| --- | --- | --- |
| Suggest a category for a narration | Yes, later, opt-in | Suggestion only. The person accepts it. Never changes a row by itself. |
| Normalise a counterparty name for search | Yes, later | Display and matching aid only. Never sets a party. |
| Explain an issue in simpler words | Yes | Presentation only. The issue code and severity stay authoritative. |
| Read amounts, dates or direction | **No** | These come from the file or are left empty. |
| Decide debit vs credit | **No** | Phase 2 evidence rules are the only authority. |
| Resolve a duplicate or a reconciliation gap | **No** | Deterministic rules and a person. |
| Post or settle anything | **No** | `createTransaction` needs a human confirmation. |
| Send statement text or the PDF to a provider by default | **No** | Opt-in only, with the existing budget table and no retention by the provider. |

Reuse the existing `sms_ai_usage` budget pattern if this is ever enabled. The
statement file itself must never be uploaded to an AI provider.

---

## 10. Test and regression plan

All fixtures stay synthetic. No customer data.

### 10.1 New tests for Phase 3

| Group | Checks |
| --- | --- |
| Import persistence | PDF rows land in `statement_imports` + `statement_lines`; counts add up; every line is `unmatched` |
| Atomicity | A failed insert leaves no import, no lines, no archive row |
| Idempotency | Same bytes refused; same rows from a re-saved file skipped; double confirm yields one entry; crash between post and settle is recovered |
| Concurrency | Two confirms of one line: exactly one entry, the other returns it |
| Direction safety | A row with no direction evidence cannot post; a conflict cannot post |
| Reconciliation | Correct file reconciles; one wrong balance is caught with the right row; derived balances are labelled `derived`; mismatch blocks the batch gate |
| Cross-source | PDF ↔ CSV line duplicate; PDF ↔ recorded SMS reuse; PDF ↔ pending SMS link; hand-entered entry offered, not merged |
| Tenancy | Another business's import, line, claim and attachment all read as not found |
| Archive | File is stored under the business partition, reads back, and is refused across tenants; delete removes the file, not the posted entry |
| Scanned PDF | Scan produces `needs_review`; OCR text reaches the server; a page that cannot be decoded is reported; no silent import |
| Security | Renamed HTML refused; oversized file refused; traversal name refused; error text has no path |
| Regression | `qa/upi-tests.cjs`, `qa/discovery-tests.cjs`, `qa/acquisition-tests.cjs`, `qa/sms-tests.cjs`, `qa/financial-correctness-tests.cjs`, `npx tsc --noEmit` |

### 10.2 Existing checks that must keep passing

- Phase 1 layout: 89 checks.
- Phase 2 validation: 120 checks.
- Comparison harness: 9 statements, 29 rows, 155 fields, 0 direction errors.
- UPI, discovery, SMS, acquisition and financial correctness suites.
- Typecheck.

### 10.3 Real-statement gate

Unchanged from the Phase 2 report:

- At least 20 real redacted statements from 4 banks.
- Zero direction errors.
- ≥ 95% balance reconciliation.
- ≥ 90% high-confidence rows.

None of these has been evaluated. The Phase 2.5 numbers remain synthetic.

---

## 11. Remaining blockers before Phase 3

| # | Blocker | Why it blocks | Needed decision |
| --- | --- | --- | --- |
| 1 | No real statement PDFs | Reader accuracy on real files is unknown | Provide redacted files, or accept a synthetic-only Phase 3 with a written limit |
| 2 | Duplicate policy difference | PDF review-only repeat vs CSV occurrence import | Approve the split policy in section 4.2 |
| 3 | Source archive | No column links a file to an import | Approve the additive schema change and the retention default |
| 4 | `format` check rebuild | SQLite cannot alter a `CHECK` in place | Approve the table rebuild, or the weaker `source_format` column |
| 5 | Per-line claim table | Double confirm is only advisory today | Approve `statement_line_claims` |
| 6 | Review screen work | The current page does not show issues, balances or raw cells | Approve the Phase 3 UI scope |
| 7 | Scanned statements | 4-page extraction cap and column loss in OCR | Approve "born-digital first; scans review-only", or raise the caps |
| 8 | Posting approval | Phase 2 gate is closed by design | Approve the single-row posting flow and its invariants |
| 9 | Permissions | Import and post use `transaction:write` today. No separate statement role. | Confirm that this permission is enough |
| 10 | Encrypted PDFs | Refused, with no password path | Confirm v1 stays "remove the password first" |
| 11 | Audit retention | No retention job exists | Confirm the 24-month default or state another |

Items 1–5 must be settled before any code is written. Items 6–11 can be settled
alongside the implementation, but before posting is enabled.

---

## 12. Recommendation

1. Keep `statement_lines` as the only bank-fact table.
2. Keep `recordStatementLine` and `reconcileStatementLine` as the only writers.
3. Add a PDF reader adapter that feeds them, and nothing else.
4. Add the archive, the validation columns and the per-line claim before any
   PDF row can post.
5. Keep every number synthetic until real statements exist, and say so in the
   app and in the report.

No code was changed. I will wait for your approval before Phase 3.

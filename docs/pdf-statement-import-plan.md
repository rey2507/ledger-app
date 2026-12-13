# PDF bank statement import — inspection and implementation plan

Status: inspection only. No code, schema, dependency or configuration was changed.
Date: 12 December 2026.
App: Ledger App (`package.json` name `khata`), Next.js 16 App Router.

This document answers the five phases of the request. Every claim below comes from
the repository in this folder. File paths are given so each claim can be checked.

---

## 1. How this inspection was done

Read only. I opened the intake, statement, storage, money, database and UI files
listed in section 18. I did not run the app, the tests, a build or any PDF.

Nothing here is borrowed from another product. All findings are from this
repository.

Terms used below:

- **Intake**: the existing "add from a document" flow. It reads a file, makes
  draft candidates, and posts one entry after a person confirms.
- **Statement import**: the existing CSV/TSV/XLSX flow on `/upi/import`. It reads
  bank rows into `statement_lines`, and a person resolves each line.
- **OCR**: optical character recognition. It turns a picture of text into text.

---

## 2. Existing architecture findings

### 2.1 PDF reading and text extraction — exists, but not for tables

`src/lib/intake/document.ts` has a dependency-free PDF reader.

| Item | Finding |
| --- | --- |
| Text layer | Read for unencrypted PDFs. `/FlateDecode` streams are inflated with `DecompressionStream`. |
| Fonts | `ToUnicode` CMaps read, including `beginbfchar` and `beginbfrange`. |
| Text operators | `Tj`, `TJ`, `'`, `"`, `Td`, `TD`, `Tm`, `T*`, `T*` leading tracked. |
| Pages | Each page is emitted with a `[Page N]` marker. |
| Limits | 6 MB per file (`MAX_DOCUMENT_BYTES`), 20,000 characters kept (`MAX_DOCUMENT_CHARS`). |
| Encrypted PDFs | Refused. `pdfToText` throws `encrypted_pdf` when it sees `/Encrypt`. |
| Other filters | ASCII85, LZW, JPEG2000 and similar set `partial_pdf`; those pages are dropped. |
| Output shape | Plain text. `runsToText` sorts runs by `y` then `x` and joins each line with spaces. |

The important limit: **the reader throws away column geometry**. Text runs keep
`x`, `y` and `size` inside `parseContentStream`, but `runsToText` returns only
lines of text. A bank row such as `01/04/2026  UPI/ABC 500.00  12,500.00` becomes
one string with spaces, and the position of each field is lost. `README`-level
claims that "a PDF invoice is read" are correct; a PDF *table* is not read as a
table.

So: text extraction exists and is reusable. Table extraction does not exist.

### 2.2 Scanned documents and OCR — exists, and runs on the device

`readPdfScan` in the same file lifts page pictures out of a scanned PDF:

- JPEG (`DCTDecode`) pages are returned as-is.
- Flate-compressed 8-bit grey or RGB samples are wrapped in a minimal PNG.
- At most 4 pages, 1.25 MB per page, 3.5 MB in total (`MAX_SCAN_PAGES` and friends).
- CCITT fax, JPEG 2000 and predicted samples are counted as `skipped`, not guessed.

`src/components/intake/ocr-client.ts` is the OCR engine:

- `tesseract.js` 7 with a bundled WASM core and worker under `public/ocr/`.
- Runs in the browser. Picture bytes never go to the server.
- EXIF rotation applied, small scans enlarged, contrast stretched.
- Retries at 90° and 270° when the first pass is weak.
- Up to 12 pages. Mean confidence is reported.
- Typed failures: `engine_unavailable`, `language_unavailable`,
  `image_unreadable`, `no_text`.

`src/lib/actions/intake.ts` wires this up: the server returns page pictures as
data URLs in one response (`ocrPages`), the browser reads them, and the text comes
back with `ocrFromPdf=1` and the registered `documentId`.

So: OCR exists, is free, is private, and is reusable for scanned statements.
It is tuned for invoices and receipts, not for wide tables.

### 2.3 CSV, TSV and XLSX importers — exist and are solid

`src/lib/upi/statements.ts`:

- `parseDelimited`: RFC 4180-style reader, quoted commas, quotes, BOM, CRLF.
- `detectFormat`: bytes first (ZIP → xlsx), then extension, then a tab check.
- `mapColumns` + `findHeaderRow`: maps a header row onto date, description,
  debit, credit, amount, type, reference, balance, VPA. Exact match first, then
  a contained-key fallback ("Debit Amount (INR)").
- `parseStatementDate`: ISO, `DD/MM/YYYY` day-first, `MM/DD/YYYY` when the first
  part is above 12, `01-Apr-2026`, `01 Apr 2026`, `April 1, 2026`, Excel serials,
  `YYYYMMDD`. Impossible dates such as `31/02/2026` return null.
- `parseStatementAmount`: `₹`, `Rs.`, commas, parentheses as negative, `Dr`/`Cr`
  suffix, `+`. Returns signed paise.
- `normaliseStatementRow`: date, amount, direction, method, counterparty name,
  VPA, UPI 12-digit reference, bank reference, balance.
- `lineFingerprint`: date, direction, amount, VPA, references, narration, and an
  occurrence number for genuine repeats in one file.

`src/lib/upi/xlsx.ts`: dependency-free XLSX reader. ZIP via `src/lib/files/zip.ts`,
first worksheet, shared strings, inline strings, cached formula values. No styles,
no second sheet.

`importStatement` in `src/lib/upi/service.ts`: 5 MB file cap, 5,000 line cap,
whole-file SHA-256 uniqueness (`UNIQUE (business_id, account_id, content_sha256)`),
per-line hash duplicate skip, one transaction for the whole insert, audit row.

### 2.4 Transaction normalisation pipeline — exists

`src/lib/intake/extract.ts` turns text into candidate fields with per-field
confidence and evidence. `src/lib/intake/plan.ts` and `prepare.ts` decide what is
missing. `src/lib/discovery/structured.ts` fills gaps from a review item.

For bank data specifically, the statement path is better than the intake path:
`normaliseStatementRow` already produces a typed line with no fuzzy text reading.
The intake path would treat a statement as an invoice.

### 2.5 Duplicate detection — exists, at three levels

| Level | Mechanism | File |
| --- | --- | --- |
| Whole file | `content_sha256` with a unique constraint; re-upload refused as `fileAlreadyImported` | `src/lib/upi/service.ts`, `src/lib/db/schema.ts` |
| Line | `line_hash` = SHA-256 of `v1|accountId|fingerprint`; existing hashes are skipped and counted as duplicates | `src/lib/upi/statements.ts`, `service.ts` |
| Document | Bytes hash, normalised text hash, printed invoice number; plus claim rows that stop a double confirm | `src/lib/intake/documents.ts` |
| Entry | Recent evidence index, reference reuse, amount/date windows | `src/lib/discovery/duplicates.ts` |

The line hash includes the account id, so the same amount on two accounts is not
a duplicate. It includes an occurrence number, so two genuine ₹500 credits on one
day both survive.

### 2.6 Transaction review and confirmation — exists for statement lines

`/upi/import` (`src/app/(app)/upi/import/page.tsx`) shows imported lines with up
to three suggestions and a reason for each. A person can:

- record a new entry from a line (`recordStatementLine`),
- reconcile a line to an existing unverified payment (`reconcileStatementLine`),
- ignore a line.

`reconcileStatementLine` refuses unless the line is unmatched, the transaction is
posted, the type matches the direction, the amount matches exactly, and a party is
set. A line can reach `matched` only through this function.

The intake flow (`confirmIntakeAction`) is separate: it posts one transaction from
one candidate and keeps the source wording as evidence.

### 2.7 Financial calculations and validation — integer paise, no balance check

- Money is integer minor units everywhere (`src/lib/money.ts`). Parsing is string
  based, so no float touches an amount. Maximum is ₹900 crore.
- Statement amounts are integers (`amount_minor INTEGER CHECK (amount_minor > 0)`).
- `statement_lines.balance_minor` is **stored and never checked**. No file sums
  debits and credits, and no file compares a row balance with the next row.
- There is no opening or closing balance on `statement_imports`.
- `src/lib/queries/accounts.ts` computes an account balance from the opening
  balance plus posted entries. It does not read statement balances.

So: arithmetic is safe; reconciliation against the printed balance is missing.

### 2.8 File upload and document storage — exists, private and partitioned

- `src/lib/storage.ts`: 5 MB cap, byte-signature sniffing, four allowed types
  (PNG, JPEG, WebP, PDF), declared type must agree with bytes, generated stored
  name, business directory from the session.
- `src/lib/attachments/store.ts`: two backends behind one interface — filesystem
  (`data/uploads/<businessId>/…`, mode 0700/0600) and Cloudflare R2 (binding
  `FILES`). `resolveStoredFile` refuses a path outside the business directory.
- `src/app/api/attachments/[id]/route.ts`: tenant-scoped read, `no-store`,
  `nosniff`, `inline`, and a stricter CSP (the `EVIDENCE_CONTENT_SECURITY_POLICY`
  rule is listed last on purpose, so it wins).
- `attachments` table: `business_id`, `transaction_id`, `party_id`, filename,
  mime, size, stored name, actor.

Important: the statement importer **does not store the uploaded file**. It keeps
the hash and the parsed lines only. The intake flow also drops bytes after
hashing, except that a scanned PDF's document row is registered.

### 2.9 Android and web compatibility

- The Android app (`android/app/src/main/java/com/ledgerapp/sms/`) is a **native
  Kotlin SMS companion**: `SmsReceiver`, `SmsFilter`, `UploadWorker`, `SmsApi`,
  `SecureStore`. It has no WebView, no file picker and no PDF code.
- The web app is a Next.js PWA (`src/app/manifest.ts`). PDF/OCR work happens in
  the browser, so Android support means "the Chrome browser", not the Kotlin app.
- The runtime is Cloudflare Workers through `@opennextjs/cloudflare`. There is no
  writable filesystem there; evidence goes to R2. A PDF library must therefore
  run in Workers — no `node:canvas`, no native bindings, no `child_process`.
- Server action body limit is 6 MB (`next.config.ts`).

### 2.10 Tests and dependencies

- Test runner: plain Node scripts under `qa/`, run by `node`, with a small
  `check()` helper. `npm run typecheck` is `tsc --noEmit`.
- `qa/upi-tests.cjs`: 149 checks. Covers CSV parsing, header mapping, date
  formats, amount formats including `₹1,23,456.78` and `Dr`/`Cr`, VPA and UPI
  reference extraction, fingerprints, XLSX rows. Synthetic data only.
- `qa/financial-correctness-tests.cjs`, `qa/financial-tests.cjs`: money and ledger
  arithmetic.
- `qa/discovery-tests.cjs`: evidence index and duplicate awareness.
- No test reads a real PDF. No test covers encrypted PDFs. No test covers OCR.
  No test covers a scanned statement. No test covers balance reconciliation.
- Dependencies (`package.json`) relevant here: `tesseract.js` 7.0.0. Nothing else
  for documents, PDF, XLSX or CSV. No PDF library, no OCR server, no AI key.

---

## 3. Reusable components

| Component | Reuse | Change needed |
| --- | --- | --- |
| `readDocumentFile` text layer | Yes, as pass 1 | Needs a geometry-preserving variant (section 5) |
| `readPdfScan` | Yes, as pass 1 for scans | Raise page cap for statements, or stream |
| `ocr-client.ts` | Yes, wholesale | None for v1; OCR of tables needs review only |
| `parseStatementDate` / `parseStatementAmount` | Yes, wholesale | None. Add `DD-MMM-YY` and `MMM DD, YYYY` cases if a real file fails |
| `mapColumns` / `findHeaderRow` | Yes | Reuse the same column vocabulary for PDF rows |
| `normaliseStatementRow` | Yes | Accept a "no header" mode and a supplied column map |
| `lineFingerprint` / `sha256Hex` | Yes | None |
| `importStatement` | Yes | Accept pre-parsed rows, not only file bytes |
| `statement_imports` / `statement_lines` | Yes | Add format `pdf`, validation columns (migration) |
| `/upi/import` review UI | Yes | Add PDF upload fields, column-map step, issue badges |
| `validateUpload` / attachment store | Yes | Use it to archive the source PDF |
| `claimIntakeUse` | Yes | Guards a repeated confirm of one row |
| Audit (`insertAudit`, `logAudit`) | Yes | Add import-level validation details |

---

## 4. Missing components

1. **A PDF table reader.** `runsToText` discards `x`. Without positions, a debit
   and a credit on one line cannot be told apart when the header is unknown.
2. **A statement detector.** Nothing decides "this PDF is a bank statement, not an
   invoice". Today a statement PDF would produce invoice-like candidates.
3. **A PDF entry point.** `/upi/import` accepts only `.csv,.tsv,.xlsx`, and its
   hint says 5 MB.
4. **A row model from PDF text.** Header + body reconstruction, wrapped
   narration joining, page-break continuation, repeated header rows.
5. **Layout profiles.** Per-bank column order, date order, Dr/Cr mode, and
   multi-line rules.
6. **A column-map review step.** For an unknown layout, a person maps columns
   once; the mapping is remembered for that layout.
7. **Opening/closing balance capture and validation.** No table column, no check.
8. **Encrypted PDF support.** Refused today, with no password prompt.
9. **Source-document archiving.** The statement file is not stored, so a disputed
   row has no original to open.
10. **Row-level issue reporting.** No "amount could not be read" list; a bad row is
    silently skipped (`skipped` count only).
11. **PDF-specific tests.** None exist.

---

## 5. Recommended libraries and licences

### 5.1 First choice: no new dependency

Extend the existing reader to return positions, and build rows from them.

- `parseContentStream` already produces `{ x, y, size, text }` runs.
- Add a `pdfToRuns(bytes)` that returns runs per page, and keep `pdfToText` as a
  thin wrapper over it. No new bytes ship, no licence question, works in Workers.
- Then group runs into rows by `y`, and into cells by gaps in `x`. This is the
  same logic a table extractor uses, at a scale a bank statement needs.
- Risk: a bank that draws every character separately (rare, but it happens) makes
  the x-gap heuristic weak. Mitigation is the column-map review step.

Estimated size: about 250–350 lines added to `src/lib/intake/document.ts`, or a
new `src/lib/intake/pdf-layout.ts`.

### 5.2 Fallback, if real statements defeat the reader

| Library | Licence | Size | Workers | Password PDFs |
| --- | --- | --- | --- | --- |
| `unpdf` (unjs) | MIT | Bundled serverless PDF.js; v3 claim: 16% smaller bundle | Yes, tested; has a Cloudflare example | Yes, `{ data, password }`, `PasswordException` on a wrong password |
| `pdfjs-serverless` | PDF.js is Apache-2.0; the bundle adds no dependencies | About 1.7 MB minified | Yes, tested in Node, Bun and Workers | Via PDF.js `getDocument` password |
| `pdfjs-dist` | Apache-2.0 | Large; needs Node or DOM shims | Not directly | Yes |

Recommendation: add `unpdf` only if section 5.1 fails on real files, and only with
your approval. Apache-2.0 and MIT are both compatible with this project. Do not
use `pdf-parse` (unmaintained) or a paid API.

### 5.3 Not recommended

- Paid PDF or OCR APIs: cost per page, and the file leaves the device.
- A server-side OCR engine: needs native binaries, which Workers cannot run, and
  the existing free on-device engine already covers it.
- A PDF-to-HTML converter: it renders to a DOM, which the server cannot use.

---

## 6. Proposed processing architecture

One pipeline, two entry points (PDF and the existing table files), one review.

```
PDF chosen (≤ 5 MB statements / 6 MB actions)
        |
        v
[1] byte sniff + size + page count sanity      validateUpload, detectFileKind
        |
        v
[2] encrypted?  --yes--> "Remove the password" (v1) / password field (v2)
        |
        v
[3] text layer?  --no--> readPdfScan -> device OCR -> text (marked ocr: true)
        |
        v
[4] statement detector: header keywords + at least N dated money rows
        |                                    (not a statement -> intake flow)
        v
[5] layout: runs -> rows -> cells            pdf-layout.ts
        |
        v
[6] header map: known profile, else column-map review
        |
        v
[7] row normalisation: date, narration, debit, credit, balance
        |                                    normaliseStatementRow
        v
[8] file fingerprint + line fingerprints      sha256Hex, lineFingerprint
        |
        v
[9] balance validation: opening + credits - debits = closing; per-row check
        |
        v
[10] insert statement_imports + statement_lines (status 'unmatched'),
     store source PDF in the attachment store, audit
        |
        v
[11] review on /upi/import: per-row issues, suggestions, confirm
        |
        v
[12] record or reconcile -> posted transaction -> matched line
```

Rules that must hold at every step:

- Steps 1–10 write no transaction. A line is not money.
- A row that cannot be read is reported with its page and line number, not
  dropped silently.
- A low-confidence OCR row is shown, never auto-posted.
- Re-uploading the same bytes is refused before any read (step 8 uses the whole
  file hash first, then per-line hashes for overlapping files).

### 6.1 Where the code goes

| New file | Purpose |
| --- | --- |
| `src/lib/intake/pdf-layout.ts` | runs, rows, cells, wrapped narration joining |
| `src/lib/upi/pdf-statement.ts` | detector, layout profiles, PDF rows → `NormalisedStatementLine` |
| `src/lib/upi/format-profiles.ts` | known bank layouts as data |
| `src/lib/upi/balance-check.ts` | opening/closing and per-row balance validation |
| `src/app/api/...` | none needed; the existing server action covers it |

| Changed file | Change |
| --- | --- |
| `src/lib/intake/document.ts` | expose `pdfToRuns`; keep `pdfToText` behaviour |
| `src/lib/upi/statements.ts` | allow a supplied `ColumnMap` and a no-header mode |
| `src/lib/upi/service.ts` | `importStatement` accepts pre-parsed rows; store the PDF; record validation |
| `src/lib/actions/upi.ts` | extend `importStatementAction`; add a column-map action |
| `src/app/(app)/upi/import/page.tsx` | accept `.pdf`, show issues and validation |
| `src/lib/db/schema.ts` | migration: `format` allows `pdf`; validation columns; attachment link |

Do not create a second importer. The statement importer stays the only place that
writes `statement_lines`.

---

## 7. Bank statement layouts

### 7.1 Identification

No AI, no network. A layout is recognised by evidence on page 1 and by row shape:

1. **Header keywords.** Scan the first 40 lines for bank names and statement words
   (`statement of account`, `account statement`, `closing balance`, `narration`,
   `withdrawal`, `deposit`, `debit`, `credit`).
2. **Header row.** Find a line whose cells map via `mapColumns` (date plus one
   amount column). Header rows repeat on each page; treat the second match as a
   page header, not data.
3. **Row shape.** At least 5 rows with a parseable date and at least one
   parseable amount, and dates inside the found statement period.
4. **Score.** A statement needs a header row plus row shape. A header row alone is
   a page of an invoice with a date column, and goes to the intake flow.

If the score is weak, ask the person: "Is this a bank statement?" Do not guess.

### 7.2 Layout profiles

Store profiles as plain data, keyed by a signature of the header cells:

```ts
{ id: "hdfc-v1",
  signature: ["date", "narration", "chq/ref", "value dt", "withdrawal", "deposit", "closing balance"],
  dateOrder: "dmy",
  amountMode: "debit_credit",      // or "signed" or "dr_cr_suffix"
  balanceColumn: true,
  joinNarration: "same_date_only" }
```

Matching rule: normalise the header cells, compare with the signature, and require
a high overlap. An exact match uses the profile. No match uses the column-map
review, and the saved mapping becomes a new profile for that business only.

Do not hard-code a bank's private layout from guesswork. Add a profile only after
a real file from that bank is tested.

### 7.3 Table shapes this must survive

- Debit and credit as two columns, one of them blank per row.
- One signed amount column plus a `Dr`/`Cr` type column.
- `Dr`/`Cr` suffix inside the amount cell.
- Date and value date as separate columns.
- Narration wrapped over 2–3 lines, with the amount only on the last line.
- A row split across a page break.
- Repeated column headers on each page.
- Footer text (`page 1 of 4`, `computer generated`, GSTIN lines).
- A `Closing balance` line after the last row, plus an opening balance in the
  preamble.

Rules: join wrapped narration while the amount cell is empty and the date column
is empty. Stop a row at the first amount. Never move a row across a page unless
the previous page's last row has no amount.

---

## 8. Value extraction rules

### 8.1 Dates

Reuse `parseStatementDate` unchanged. It already covers ISO, `DD/MM/YYYY`,
`MM/DD/YYYY` when unambiguous, `01-Apr-2026`, `01 Apr 2026`, `April 1, 2026`,
Excel serials and `YYYYMMDD`.

Add only for a real observed failure: `01-APR-26`, `01APR2026`, `01/04/26 14:00`.
Statement period is the min and max value date, as the table importer does now.

Ambiguity rule: an ambiguous slash date is day-first, which is the Indian
convention. If the file has any date whose first part is above 12, the whole file
is day-first. If the file has any date whose second part is above 12, the whole
file is month-first. A file that mixes both is flagged for review, not guessed.

### 8.2 Amounts and Indian grouping

Reuse `parseStatementAmount`. It removes `₹`, `Rs.`, `INR`, spaces and commas, so
`1,23,456.78` is 12,345,678 paise. It reads `(250.50)` as negative and `1,000.00 Dr`
as negative.

Additional rules for PDF cells:

- A cell with digits and no decimal point is rupees: `1234` → 123400 paise.
- A cell with `.5` is 50 paise; a cell with `.505` is rejected, not rounded.
- A blank debit cell is null, not zero. Only null means "this row is a credit".
- A cell that fails to parse makes the row an issue, not a zero.
- More than two decimals, or a value above ₹900 crore, is an issue.

### 8.3 Debit and credit

Order of precedence, same as `resolveAmount`:

1. Non-empty debit cell → debit; non-empty credit cell → credit.
2. If both are empty, and both columns exist, the row is not an amount row.
3. One amount column plus a type cell → read `Dr`/`Cr`, `debit`/`credit`, `D`/`C`.
4. One signed amount column → negative is debit, positive is credit.

A row that says both debit and credit is an issue. A row where the sign contradicts
the type cell is an issue.

Direction is stored, never inferred later from a phrase.

### 8.4 Narration and counterparty

Keep the narration text as printed, trimmed, with whitespace collapsed, capped at
400 characters. Then reuse the existing helpers unchanged:

- `extractVpa` for a UPI handle,
- `extractUpiReference` for a 12-digit RRN/UTR,
- `extractCounterparty` for a suggested name,
- `detectMethod` for `upi`, `bank_transfer`, `card`, `cheque`, `other`.

These are hints attached to the line. They never set a party. A party is set only
when a person confirms.

### 8.5 Balances

Read the balance column when it maps. Read the opening and closing balance from
the preamble and footer when the text says so. Both are stored, and both feed
section 10. A missing balance is `null`, never zero.

---

## 9. Proposed user experience

### 9.1 Upload

On `/upi/import`, above the existing form:

```
Import a statement
[ Account ▾ ]  [ Choose file: PDF, CSV, TSV or XLSX ]  [ Import ]
PDF up to 5 MB. The file is read on this device when it is a scan.
```

One form, one importer, one review list. The file type decides the reader, not the
person.

### 9.2 After a PDF is read

Three outcomes, all honest:

1. **Read cleanly.** "142 rows found. Opening ₹12,300.00. Closing ₹18,940.50.
   The running balance matches." Rows are listed for review.
2. **Read with issues.** "138 rows found. 4 rows need a check." A list shows page
   and line, the raw text, and the reason. The person can fix a row's amount or
   date, or mark it ignored. An unfixed row cannot be confirmed.
3. **Not usable.** A typed message: encrypted, scanned but not readable, no text
   layer, not a statement, too many pages. Each message says the next step.

### 9.3 Unknown layout

A single column-map panel:

```
We do not know this bank's layout yet.
Match the columns (page 1 shown below):
  Date: [col 1 ▾]  Narration: [col 2 ▾]  Debit: [col 5 ▾]  Credit: [col 6 ▾]
  Balance: [col 7 ▾]  Reference: [col 4 ▾]
  Date order: (•) Day first  ( ) Month first
[ Preview 5 rows ]   [ Use this mapping ]
```

The mapping is saved for this business and this header signature, so the second
import of the same bank needs no mapping. A preview shows five parsed rows before
anything is stored.

### 9.4 Review

Reuse the current line list. Add per line:

- a page/line reference for a PDF row,
- an "amount was read from OCR" badge when OCR was used,
- one issue badge with a plain reason,
- the existing record / reconcile / ignore actions unchanged.

Confirming is per line, the same as today. A PDF import never posts 100 entries
in one click, and a "confirm all" button is not added.

### 9.5 On Android

The web flow is the Android flow. A PDF chosen in Chrome from Downloads or from a
bank app's share sheet opens the same page. The Kotlin app is not involved. If a
bank app blocks file download, the person saves the PDF first and then imports it.

---

## 10. Financial validation strategy

Validation runs on the parsed rows before any insert, and its result is stored on
the import.

### 10.1 Running balance check (preferred)

When every row has a balance:

1. Start from the opening balance, or from the first row's balance minus its
   signed amount.
2. For each row: `previous ± amount` must equal the row balance.
3. Report the first mismatch with its page and line. Continue and count all
   mismatches.

Stored result: `balance_check = 'ok' | 'mismatch' | 'unavailable'`, plus
`balance_mismatch_count`, `computed_closing_minor`, `reported_closing_minor`.

### 10.2 Sum check (fallback)

When the preamble and footer carry opening and closing balances but rows have no
balance column:

`opening + credits − debits = closing`

A difference is shown in rupees and paise. It is not rounded away. A difference is
a review flag, not a refusal: a statement can be truncated, and the person may
still need the rows.

### 10.3 Per-import invariants

- `row_count = imported + duplicates + skipped + issues`.
- Every imported row has a positive integer amount and a valid ISO date.
- `period_from <= period_to`.
- The number of imported rows never exceeds the file's data rows.

### 10.4 What is still refused

- A row with no amount, or an unparseable amount, is never inserted as zero.
- A row that is a summary line (`Opening Balance`, `Closing Balance`, `Total`) is
  not a transaction.
- A line is `unmatched` until a person acts. No background job matches money.
- A posted transaction needs an explicit confirm, with a party, a type, and an
  amount checked against the line.

---

## 11. Security considerations

### 11.1 Already in place

- Byte sniffing, not the declared MIME type (`validateUpload`). PDF, PNG, JPEG,
  WebP only.
- 5 MB statement cap; 6 MB server action cap.
- Generated stored names. No client-supplied path. Business directory from the
  session. `resolveStoredFile` refuses traversal.
- Every database query is scoped by `business_id`. A record from another business
  reads as "not found".
- Private evidence read: `no-store`, `nosniff`, explicit CSP, no directory listing.
- Server actions re-check the session and the role.
- No `eval`, no dynamic import of file content, no shell.
- Parsers are pure functions over bytes and strings. No network calls.

### 11.2 Must be added for PDFs

1. **Page and byte caps on the server.** Reject a PDF above 200 pages or with a
   page tree that does not agree with the page count. Stop reading after N seconds
   of CPU and report `too_complex`.
2. **Stream object caps.** Refuse a single stream above 20 MB after inflation, and
   refuse an inflation ratio above 200:1. This blocks a decompression bomb.
3. **Recursion caps.** The reader walks objects by number today; a new row reader
   must not follow `/XObject` chains recursively.
4. **No JavaScript, no launch actions.** The reader never executes PDF actions. A
   PDF with `/JS` or `/Launch` is read as text only, and the flags are logged.
5. **Encrypted PDFs.** Never try to crack. Ask for the password, and keep it in
   memory for that one request only. Do not log it, do not store it.
6. **Archive the source.** Store the PDF through `attachments/store.ts` under the
   business partition, and link it from `statement_imports`. Archive is the
   evidence; parsed rows are the claim. Deleting the import must delete the file.
7. **Retention.** State a retention period for source PDFs and make delete work.
8. **Malformed input.** Any parser error becomes a typed message. No stack trace,
   no internal path, no partial row insert.
9. **OCR stays on the device.** A scanned statement's page pictures are returned
   in one response and not stored. Only the text comes back.
10. **Rate limit.** Cap imports per business per hour, using the existing
    rate-limit helper, so a 5 MB file cannot be pushed in a loop.

### 11.3 Privacy

A bank statement is the most sensitive file this app handles. It contains a
full name, an account number, a closing balance and every counterparty. Therefore:

- the file is read in the request that uploaded it, or on the device,
- nothing is sent to a third party, and no AI service sees it,
- the archived copy is private to the business,
- the audit row records filename, counts and period, not the full text.

---

## 12. Test plan

All fixtures are synthetic. Use invented names, `@oktest` handles and made-up
account numbers. No real statement goes into the repository.

### 12.1 Unit tests (Node scripts under `qa/`, same `check()` style)

**PDF layout**

1. A 3-column PDF with clean x gaps yields 3 cells per row.
2. A wide gap inside a narration does not split a row.
3. A wrapped narration of 3 lines joins into one row.
4. A repeated header row on page 2 is not treated as data.
5. A row split across a page boundary is rejoined.
6. A page with no text yields no rows and one issue.

**Statement detection**

7. A bank statement PDF is detected.
8. An invoice PDF with a date column is not detected.
9. A receipt PDF is not detected.
10. A statement with no header row falls back to the column-map step.
11. A statement with fewer than 5 dated money rows is not auto-detected.

**Dates**

12. `01/04/2026` → `2026-04-01`.
13. `04/25/2026` → `2026-04-25`.
14. `31/02/2026` → null (existing behaviour kept).
15. `01-Apr-2026`, `01 Apr 2026`, `April 1, 2026`, `20260403`, Excel serial.
16. A file with one unambiguous date fixes the order for the whole file.
17. A file that mixes orders is flagged.

**Amounts**

18. `₹1,23,456.78` → 12345678.
19. `1,000.00 Dr` → debit 100000.
20. `(250.50)` → debit 25050.
21. `1234` → 123400.
22. `.50` → 50.
23. `1.005` → issue, not rounded.
24. Empty debit plus `500.00` credit → one credit row.
25. Both debit and credit filled → issue.
26. Sign contradicts the type cell → issue.
27. Amount above ₹900 crore → issue.

**Direction and duplicates**

28. Two identical ₹500 credits on one day in one file both import (occurrence).
29. Re-importing the same bytes is refused.
30. Re-importing a re-saved file with the same rows is refused per line.
31. The same rows on a different account are not duplicates.
32. The same amount on a different date imports.

**Balances**

33. A correct running balance passes.
34. One changed row balance fails at the right page and line.
35. A missing balance column reports `unavailable`, not a failure.
36. Opening plus credits minus debits equals closing.
37. A truncated statement with a real difference is flagged, rows still import.

### 12.2 Integration tests

38. PDF import writes `statement_imports` and `statement_lines` in one transaction.
39. A failed insert leaves zero rows and zero import rows.
40. Every row is `unmatched` after import.
41. The import is scoped to the session's business; another business reads nothing.
42. The source PDF is stored under the business partition and reads back.
43. A deleted import deletes its lines and its stored file.
44. An audit row exists with counts, period and validation result.

### 12.3 Security tests

45. A file that is HTML renamed to `.pdf` is refused by signature.
46. A ZIP with a `.pdf` name is refused.
47. A PDF with 500 pages is refused with `too_complex`.
48. A PDF with a 100 MB inflated stream is refused.
49. A traversal stored name is refused on read.
50. Another business's attachment id returns 404.
51. A 6.5 MB upload is refused before parsing.
52. The error message contains no path and no stack trace.

### 12.4 Scanned statements

53. A scanned statement with no text layer returns page pictures.
54. Device OCR text reaches the server with `ocrFromPdf=1`.
55. An OCR row with low confidence is marked and cannot be confirmed silently.
56. A page the reader cannot decode is counted as skipped and reported.
57. A scan with 0 readable pages gives a typed failure, not an empty import.

### 12.5 Encrypted PDFs

58. An encrypted PDF is reported as `encrypted_pdf`, not `corrupt_pdf`.
59. With a password (phase 2), the correct password reads the rows.
60. A wrong password is a typed failure with no partial rows.

### 12.6 UI (checklist, not full automation)

61. `/upi/import` accepts `.pdf` and shows the size hint.
62. The column-map panel previews 5 rows before storing.
63. The issue list shows page and line.
64. The existing CSV, TSV and XLSX imports still pass `qa/upi-tests.cjs`.
65. `npm run typecheck` passes.

Fixtures needed: 6 born-digital statements (3 layouts), 2 scans, 1 encrypted, 1
malformed, 1 oversized, 1 invoice PDF as a negative case. Build them with a small
script that writes the PDF bytes directly, so no real bank file is committed.

---

## 13. Estimated implementation complexity

Engineer-days. These are estimates, not quotes. They assume one experienced
engineer and no surprises in real files.

| Phase | Work | Days |
| --- | --- | --- |
| 0 | Fixtures, layout reader spike on 3 real-shaped statements | 3–4 |
| 1 | `pdf-layout.ts`: runs → rows → cells, wrapped lines, page breaks | 4–6 |
| 2 | Statement detector and routing away from intake | 2 |
| 3 | Layout profiles and column-map panel | 4–5 |
| 4 | PDF rows into `normaliseStatementRow`; `importStatement` accepts rows | 2–3 |
| 5 | Migration: `format` allows `pdf`, validation columns, attachment link | 1 |
| 6 | Balance validation module and stored result | 2–3 |
| 7 | Source PDF archive through the attachment store | 1–2 |
| 8 | UI: upload, issues, preview, validation banner, 2 languages | 3–4 |
| 9 | Scanned statement path on top of the existing OCR | 2–3 |
| 10 | Security caps and malformed-input tests | 2–3 |
| 11 | Test suite (sections 12.1–12.4) | 4–5 |
| 12 | Hardening against real statements from 3 banks | 4–8 |
| | **Total** | **34–49** |

Optional, after approval:

| Item | Days | Note |
| --- | --- | --- |
| Password-protected PDFs via `unpdf` | 3–5 | New dependency, MIT, Workers-tested |
| Second language for the new messages | 1 | Uses the existing i18n files |
| Native Android "share to Ledger" intent | 4–6 | Kotlin work, out of scope here |

Recurring cost: **₹0**. No paid API, no server OCR, no per-page fee. Only the
existing hosting cost, plus storage for archived PDFs (about 200–600 KB each).

---

## 14. Risks and limitations

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Column geometry is lost today | PDF rows are unusable without work | Phase 1 adds runs with positions |
| Some banks draw text character by character | x-gap cell detection is weak | Column-map review; fallback to `unpdf` |
| Scanned tables lose columns in OCR | Rows may merge or split | Low-confidence badge; every row reviewed; no auto-post |
| A statement is long | 6 MB and 20k char caps truncate it | Statement path bypasses the 20k char cap; page cap instead |
| Workers CPU limit | A big PDF can time out | Page, byte and time caps; typed `too_complex` |
| Encrypted PDFs are common | User cannot import | Clear message in v1; password field in v2 if approved |
| Bank layouts change | A profile stops matching | Signature match fails safely into the column-map step |
| A wrong row is confirmed | Wrong books | Amount, direction and party checks; balance check; evidence kept |
| Two people import the same file | Duplicates | Whole-file hash and per-line hash; both already exist |
| Storing PDFs grows storage | Cost and privacy duty | Retention rule and a working delete |
| Statement text may include the account number | Privacy exposure in logs | Never log text or full narration; audit keeps counts only |

Limitations I could not remove by reading:

- I had **no real bank statement PDF** to test with. The reader's behaviour on
  real files is unproven.
- I did not run the app, the OCR engine, or any test.
- I could not measure parse time or memory on Workers.
- The Android app has no file picker, so "Android support" means a browser.

---

## 15. Recommended implementation sequence

Each step ends in a working state and a passing check.

1. **Fixtures first.** Write synthetic PDFs (3 layouts, 1 scan, 1 broken). Add a
   failing test that says "a PDF statement yields rows". Confidence before code.
2. **Geometry.** Expose `pdfToRuns`; keep `pdfToText` output identical. Run the
   existing intake checks to prove nothing regressed.
3. **Rows.** Build rows and cells; join wrapped narration; skip repeated headers.
   Tests 1–6.
4. **Detector.** Classify statement vs invoice. Route a statement PDF away from
   the intake flow. Tests 7–11.
5. **Rows into lines.** Feed cells to `normaliseStatementRow` with a supplied map.
   Tests 12–27.
6. **Import.** Let `importStatement` accept rows. Store the PDF. Tests 28–32,
   38–44.
7. **Balance check.** Module and stored result. Tests 33–37.
8. **UI.** PDF upload, issues, column map, validation banner. Tests 61–65.
9. **Scans.** Reuse the device OCR path for statements. Tests 53–57.
10. **Security and hardening.** Caps, malformed input, real files. Tests 45–52,
    58–60.
11. **Only then** decide on `unpdf` for encrypted PDFs, with your approval.

Do not skip step 1. Do not start step 8 before step 5 passes its tests.

---

## 16. What exists vs what is missing, in one table

| Requirement | Exists | Automatic | Notes |
| --- | --- | --- | --- |
| PDF text layer reading | Yes | Yes | Dependency-free, Workers-safe |
| PDF table reading | No | — | Geometry is discarded today |
| Scanned PDF page extraction | Yes | Yes | 4 pages, 3.5 MB total |
| OCR | Yes, on device | Yes | tesseract.js, 12 pages, free |
| OCR of tables | No | — | Text only; columns are lost |
| CSV/TSV/XLSX | Yes | Yes | 149 checks |
| Column mapping | Yes, for tables | Yes | Reusable for PDF rows |
| Indian dates and amounts | Yes | Yes | Day-first, lakh grouping, Dr/Cr |
| Line normalisation | Yes | Yes | VPA, reference, method, balance stored |
| Duplicate detection | Yes | Yes | File, line, document, and entry levels |
| Review and confirm | Yes | No, by design | `/upi/import` |
| Balance reconciliation | No | — | Column stored, never checked |
| Password PDFs | No | — | Refused today |
| Source PDF archive | No | — | Bytes are dropped |
| Encryption at rest (app level) | No | — | Files are on a private volume or R2 |
| PDF tests | No | — | None |

---

## 17. Decisions I need from you

1. **Approve the no-new-dependency path**, or approve `unpdf` (MIT) up front.
2. **Encrypted PDFs in v1**: clear message only, or a password field now?
3. **Scanned statements in v1**: include, or ship born-digital first?
4. **Source PDF archive**: store the original, and for how long?
5. **Column-map step**: accept a one-time manual mapping per bank, yes or no?
6. **Start date**: may I begin Phase 0 (fixtures and the geometry spike)?

No code, schema, dependency or data was changed. Nothing was deployed. I will
wait for your approval before implementing.

---

## 18. Evidence index

Read for this report:

- `package.json`, `next.config.ts`
- `src/lib/intake/document.ts` — PDF text, scan extraction
- `src/lib/intake/extract.ts` — candidates, confidence, evidence
- `src/lib/intake/documents.ts` — fingerprints, claims
- `src/lib/actions/intake.ts` — read and confirm
- `src/components/intake/ocr-client.ts` — on-device OCR
- `src/components/intake/document-source.tsx` — file picker and OCR bridge
- `src/lib/upi/statements.ts` — columns, dates, amounts, fingerprints
- `src/lib/upi/xlsx.ts` — XLSX reader
- `src/lib/upi/service.ts` — `importStatement`, `recordStatementLine`,
  `reconcileStatementLine`
- `src/lib/upi/matching.ts` — suggestions with reasons
- `src/lib/upi/types.ts` — statement row shapes
- `src/app/(app)/upi/import/page.tsx` — import and review UI
- `src/lib/actions/upi.ts` — statement actions
- `src/lib/db/schema.ts` — `statement_imports`, `statement_lines`, `attachments`,
  `intake_documents`
- `src/lib/money.ts` — integer paise
- `src/lib/storage.ts`, `src/lib/attachments/store.ts` — upload rules and storage
- `src/app/api/attachments/[id]/route.ts` — private evidence read
- `src/lib/discovery/duplicates.ts`, `src/lib/discovery/structured.ts`
- `android/app/src/main/java/com/ledgerapp/sms/**` — SMS companion only
- `qa/upi-tests.cjs`, `qa/discovery-tests.cjs`, `qa/financial-correctness-tests.cjs`
- `src/lib/i18n/en.ts`, `src/lib/i18n/hi.ts` — current upload hints (CSV only)

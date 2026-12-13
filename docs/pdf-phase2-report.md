# Phase 2 — PDF statement validation, reconciliation and review gate

Date: 13 December 2026
Status: **Complete. Validation uses synthetic statements only.**
Real-statement validation is still blocked: no real bank statement exists in this
workspace. Nothing here is a real-world result. Nothing was posted, deployed or
written to a database.

## 1. What Phase 2 adds

`src/lib/intake/pdf-statement.ts` turns the positioned rows of Phase 1 into
statement rows that carry an opinion about themselves:

- every field (`date`, `narration`, `reference`, `amount`, `direction`,
  `balance`) has a value, the raw cell text, a confidence and its reasons;
- every row has a list of issues, each marked `blocking`, `review` or `info`;
- every row has a disposition: `confirmable`, `needs_review` or `blocked`;
- the extraction, the running balance chain and the opening/closing balance are
  checked in integer paise;
- repeats and look-alike rows are flagged, never merged;
- a row can enter the ledger only through an explicit gate, and that gate is
  closed for any row that needs review or is blocked.

The module imports no ledger, database or action code. `posting.allowed` is
always `false`.

### 1.1 Field validation

| Field | Rule | What is never done |
| --- | --- | --- |
| Date | Read with the existing `parseStatementDate` (day-first, `01-Apr-2026`, `20260401`, Excel serial). Stored as ISO. | A missing or impossible date is not replaced with a nearby date. |
| Amount | Read from a debit column, a credit column, or an amount column, with `parseStatementAmount`. Stored as positive integer paise. | A zero or blank amount is not invented. |
| Direction | Debit or credit comes from the column, then a `Dr`/`Cr` type cell, then a minus sign, then the running balance moving by exactly the amount. | A bare positive amount with no other evidence is left unassigned and blocked. Two money cells on one row, or a type that contradicts the column or sign, is a blocking conflict. |
| Balance | Printed balance in signed paise. `Dr` makes it negative. | A missing balance cell stays missing; the chain then resumes at the next printed balance. |
| Reference | Kept as printed, up to 80 characters in the normalised line. A missing reference is an `info` note. | A reference is not built from the narration except through the existing UPI reference extraction, which is also kept separate. |
| Narration | The joined text of the narration column, including a wrapped second line. | No text is dropped when it does not fit a column: it stays in `raw.cells`. |

### 1.2 Reconciliation

Two checks run on every statement:

1. **Row chain.** For a row with an earlier balance, an amount and a direction,
   the expected balance is `previous + credit` or `previous − debit`. A
   difference is a blocking `balance_mismatch` with both numbers in the message.
2. **Statement totals.** `opening + credits − debits = closing`. The opening and
   closing balances come from printed `Opening Balance` / `Closing Balance`
   summary lines when they exist. Otherwise they are derived from the first
   checked row and the last printed balance, and are labelled `derived`, never
   `statement`.

The result is `reconciled`, `mismatch` or `unavailable`, with the difference in
paise and the reasons in words. A statement with an unusable row is never
`reconciled`, because its totals are incomplete.

### 1.3 Duplicates and look-alikes

The existing `lineFingerprint` is reused, with the existing occurrence number.
Two extra rules apply to a PDF:

- a row whose date, direction, amount, reference and narration all equal an
  earlier row is flagged `duplicate_row` and needs review; it is kept, not
  removed;
- a row with the same date, direction and amount but different text is flagged
  `similar_row` as a note, and both rows stay confirmable and separate.

Rows are never merged, and an amount alone never makes a duplicate.

### 1.4 Review and posting gate

- `confirmable`: no blocking or review issue. It may post only after
  `canEnterLedger(row, { confirmed: true })`.
- `needs_review`: ambiguous or repeated. It cannot post.
- `blocked`: missing or invalid date, amount or direction, a contradiction, or a
  broken balance. It cannot post.
- `canBatchEnterLedger` also refuses a batch that is only partly read or whose
  balances do not reconcile.

A row that cannot post is never discarded. The full extracted cells stay in
`row.raw`, and every reason stays in `row.issues`.

### 1.5 All money is integer paise

Amounts and balances are integers. Parsing is string based, through the existing
`parseStatementAmount`. `formatMinor` is used only in messages.

## 2. Files changed

| File | Change |
| --- | --- |
| `src/lib/intake/pdf-statement.ts` | New. Field validation, balance chain, reconciliation, duplicates, dispositions, posting gate. No ledger import. |
| `src/lib/intake/pdf-layout.ts` | One guard: a header row must have at least two cells. A one-cell title that contains the words "date" and "amount" was taking the header role from the real labels below it. Phase 1 checks still pass. |
| `qa/pdf-phase2-tests.cjs` | New. 120 checks over the Phase 2 behaviour and the posting gate. |
| `qa/pdf-statement-compare.cjs` | New comparison harness for one PDF plus a human-verified expected JSON, or a folder of both. Also prints a template to check by hand. |
| `qa/lib/pdf-statement-fixtures.cjs` | Added `PHASE2_FIXTURES`: 7 layouts with balances, a broken balance, duplicates, missing values, unknown direction, contradictory sides and a type conflict. Existing fixtures are unchanged. |
| `qa/fixtures/pdf/` | 7 new fixture PDFs and 9 expected JSON files. |
| `docs/pdf-phase2-report.md` | This report. |

No dependency was added. No schema, migration, production data or deployment
was touched. CSV, TSV and XLSX code was not changed.

## 3. Test results

### 3.1 New Phase 2 checks

`node qa/pdf-phase2-tests.cjs` — **120/120 checks passed.**

Covered:

- clean rows: ISO date, integer paise, direction, balance, reference, narration,
  raw cells, field reasons, high confidence, fingerprints;
- a wrong running balance: the right row is blocked, the chain resumes, the batch
  difference is ₹500.00;
- an identical repeat: flagged, kept, review-only, not merged, fingerprints
  differ, the batch cannot post;
- a look-alike row: noted, confirmable, separate from the repeat;
- missing date and missing amount: not invented, blocking, batch not reconciled;
- unknown direction: no side chosen, amounts kept, every row blocked, a
  confirmation alone cannot post;
- both debit and credit filled: conflict, no side chosen, blocked;
- a type cell that contradicts the sign: conflict, no side chosen, blocked;
- multi-page: 6 rows over 2 pages, derived opening and closing, reconciled, all
  high confidence;
- wrapped narration: joined, missing balance not invented, chain resumes,
  reconciled;
- posting gate: no confirmation, false confirmation, clean confirmed row, review
  row, blocked batch, mismatch batch, partial read;
- fingerprint equality with the existing `lineFingerprint`;
- helper functions.

### 3.2 Comparison harness on synthetic statements

`node qa/pdf-statement-compare.cjs --dir qa/fixtures/pdf`

| Measure | Result |
| --- | --- |
| Statements compared | 9 |
| Rows found / expected | 29 / 29 |
| Field accuracy | 155 / 155 (100.0%) |
| Direction errors | 0 |
| Clean statements reconciled | 4 / 4 |
| Deliberately broken statements detected | 5 / 5 (4 mismatch, 1 unavailable) |
| High-confidence rows, clean statements | 14 / 15 (93.3%) |
| Confirmable / review / blocked on clean statements | 14 / 1 / 0 |

The one non-high row in the clean set is the deliberate identical repeat, held
for review on purpose. The 5 broken statements are built to fail and are reported
as failures, so their blocked rows lower the overall 29-row figure to 20/29.

**These numbers are synthetic. They are not real-world validation.** They show
that the rules fire where a fixture says they must, not that a real bank file
will read the same way.

The harness also caught a deliberately wrong expected amount
(`9,999.99` for `1,200.50`), reported the row and field, and exited 1. It is not
a script that always passes.

### 3.3 Regression checks

| Check | Result |
| --- | --- |
| `node qa/pdf-layout-tests.cjs` | 89/89, reliable layouts 100.0% |
| `node qa/upi-tests.cjs` | 148/148 |
| `node qa/acquisition-tests.cjs` | 178 passed |
| `node qa/acquisition-sync-tests.cjs` | 102/102 |
| `node qa/discovery-tests.cjs` | 127 passed |
| `node qa/sms-tests.cjs` | 200/200 |
| `node qa/financial-correctness-tests.cjs` | 122 passed, 0 failed |
| `npx tsc --noEmit` | clean |

Pre-existing failures were left alone: `scripts/architecture.mjs` still flags
`src/lib/actions/sound.ts:setSound`, and `qa/phase2a-tests.cjs` keeps its stale
v15→v16 schema pin.

## 4. How to use the harness on a real statement

```bash
node qa/pdf-statement-compare.cjs --pdf statement.pdf --expected statement.expected.json
node qa/pdf-statement-compare.cjs --template statement.pdf   # extraction only, not truth
```

The expected JSON needs opening and closing balance and one row per transaction
with date, direction, amount, balance, reference and a narration phrase. A person
must verify it against the printed statement. The harness never treats extraction
output as truth: the template is marked `"verified": false`.

## 5. Limitations

1. **No real statement has been read.** Every number above is synthetic. Real
   files can still fail on scans, unusual fonts, multi-line references and
   statements without a running balance.
2. **The fixture layouts are simpler than real banks.** No vertical rules, no
   rotated Phase 2 pages, no scanned pages, no multi-line reference column.
3. **A missing balance breaks the chain.** The next row waits for the next
   printed balance. That is reported, not repaired.
4. **Totals use only usable rows.** A statement with a missing amount cannot
   reconcile, even if the visible numbers happen to add up.
5. **A derived opening can hide a truncated statement.** The first checked row's
   balance minus its amount is a useful number, but it is labelled `derived` and
   never treated as proof. A statement that starts mid-page can reconcile
   locally and still be incomplete.
6. **Duplicate detection is inside one file.** Cross-file duplicates need the
   account id and the existing line hash at import time, which is Phase 3.
7. **No persistence, no UI, no OCR path.** Rows live in memory for the caller.
   Report 1.5 already showed there is no real corpus to measure OCR quality.
8. **The duplicate policy differs from CSV.** The CSV importer keeps identical
   rows through the occurrence number. The PDF path flags the second identical
   row for review. This is deliberate for a file that may be re-read, but it must
   be agreed before import.
9. **The Phase 1 header guard is a behaviour change.** It only rejects a one-cell
   header candidate. All 89 Phase 1 checks still pass, but it is a change outside
   the new module and is listed here so it is not invisible.

## 6. Conditions required before Phase 3

Phase 3 must not start until all of these are true:

1. **Written approval of Phase 3**, with the scope of the ledger write path.
2. **Real-statement evidence.** Run at least 20 redacted statements from 4 banks
   through this harness with human-verified expected results, and report:
   zero direction errors, at least 95% of rows reconciled by the balance chain,
   and at least 90% of rows at high confidence.
3. **A decision on duplicates.** Agree whether an identical row in one PDF stays
   review-only, and whether the CSV occurrence rule must be matched.
4. **A storage decision.** Phase 3 needs a place for validated rows, a source
   PDF archive and a retention rule. That needs a schema change and its own
   approval; Phase 2 deliberately has none.
5. **A review screen.** A person must see the fields, the reasons and the
   dispositions, and confirm each row. Phase 2 has no UI.
6. **A separate posting approval.** No ledger write exists yet. Phase 3 must add
   it with its own tests, its own gate and its own audit record.
7. **A stated position on scans.** Either validate the OCR path on real scans, or
   declare it out of scope for the first release.

## 7. What was not done

- No transaction was posted to the ledger.
- No schema or production data changed.
- No real customer data was used.
- No AI service was connected.
- No CSV, TSV or XLSX behaviour changed.
- No deployment happened.
- No unrelated failure was fixed.

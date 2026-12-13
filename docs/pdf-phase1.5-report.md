# Phase 1.5 — Supervised real-bank-statement validation

**PRELIMINARY — NOT PRODUCTION VALIDATION**

Date: 13 December 2026
Status: **Stopped. No real statements are available. No validation results exist.**

## 1. Summary

Two attempts to start Phase 1.5 found the same blocker: the workspace holds
**0 real bank statement PDFs**. All PDF inputs are synthetic files built by the
QA writer in `qa/lib/pdf-fixture.cjs`.

Attempt 1 (full sample) asked for 20 statements from 4 banks.
Attempt 2 (approved smoke test) asked for 1 statement from each of 4 banks.
Both found 0 of 4 banks. I did not fabricate statements or expected results.
I did not reuse synthetic accuracy as real-world evidence.

No Phase 2 code was written. No ledger row was posted. No schema, production
data, dependency or deployment was changed.

## 2. What I searched (both attempts)

| Search | Result |
| --- | --- |
| `*.pdf` in every folder of this chat | 9 files: 8 synthetic fixtures in `qa/fixtures/pdf/`, 1 scanned invoice `qa/scanned-invoice.pdf` |
| Images and PDFs changed since 12 Dec 2026 | Only app screenshots in `artifacts/` and `.open-next/` |
| `data/uploads/` | 2 UPI QR GIF files, no statements |
| File names with `statement` or `bank` | Code and docs only |
| Statement or intake folders | `src/lib/intake`, `src/components/intake` (app code), `data/uploads` (QR files only) |
| Repo docs for a real corpus | `docs/pdf-statement-import-plan.md`, `docs/android-sms-companion.md`: both record that no real corpus exists |

## 3. Smoke-test report (all fields blocked)

| Field | Result |
| --- | --- |
| Banks tested | 0 of 4 |
| Statements tested | 0 |
| Transaction rows tested | 0 |
| Dates, narration, direction, amounts, balances, references | Not validated |
| Opening + credits − debits = closing | Not checked |
| Ambiguous rows flagged for review | Not checked |
| Extraction failures found | None. No real file was read |
| Unsupported PDF features found | None new. No real file was read |
| Confidence distribution | Not measured |
| Acceptance gates | **Not evaluated** |

Because no statement was read, this report contains no error counts, no
reconciliation rate and no confidence numbers. A row of zeros here would look
like a measurement. It is not one.

## 4. Original gates (Phase 1.5)

| Gate | Result |
| --- | --- |
| Zero incorrect debit/credit assignments | Not evaluated |
| Balance chain reconciles for at least 95% of rows | Not evaluated |
| At least 90% of rows at high confidence | Not evaluated |

The smoke test, if it ran, would be engineering evidence only. It still would
not replace these gates.

## 5. What is needed to run the smoke test

1. Four redacted statement PDFs, one per Indian bank. Redact names, account
   numbers and addresses before the files reach this workspace.
2. For each file, a human-checked expected result:
   - one line per transaction: date, amount, direction, balance, reference, narration
   - opening balance and closing balance
   - a note for each bank convention, for example value date versus posting date
3. A folder path in this chat for the files, or upload them to the chat.

The reader runs locally. No statement leaves this machine.

## 6. Limitations

- The engine is still untested on real files, so all Phase 1 numbers come from
  synthetic layouts. Real statements can still fail on scanned pages, unusual
  font encodings, multi-line narration, and files with no running balance.
- One statement per bank cannot show layout variation inside a bank. It is a
  smoke test, not coverage.

## 7. Decision requested

Supply the four statements and their expected results, then I run the smoke
test. Otherwise tell me to stop, or to build the comparison harness first so
that the run is one command when the files arrive.

I am waiting for your instruction. I will not start Phase 2.

**PRELIMINARY — NOT PRODUCTION VALIDATION**

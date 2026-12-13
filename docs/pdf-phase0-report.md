# PDF bank statement importer — Phase 0 report

Status: Phase 0 complete, waiting for approval before Phase 1.
Date: 12 December 2026.

Phase 0 asked one question: can the existing PDF reader keep text positions, and
can those positions be grouped into statement rows and columns? The answer is
yes for aligned, headed statements. Three cases still break, and this report
says exactly which.

Nothing was imported, posted or deployed. No database schema or migration was
changed in this phase. No package was added.

---

## 1. What was built

| File | Kind | Purpose |
| --- | --- | --- |
| `src/lib/intake/document.ts` | changed | `pdfToRuns` returns positioned runs per page. `pdfToText` output is unchanged. |
| `src/lib/intake/pdf-layout.ts` | new prototype | Runs → rows → cells → named columns. Nothing imports it yet. |
| `qa/lib/pdf-fixture.cjs` | new test helper | Writes valid PDFs with text at chosen x/y. Test only. |
| `qa/lib/pdf-statement-fixtures.cjs` | new test helper | Six synthetic statement layouts with expected values. |
| `qa/pdf-layout-tests.cjs` | new test | Builds the PDFs, measures accuracy, prints the table below. |
| `qa/fixtures/pdf/*.pdf` | new fixtures | The seven generated PDFs, about 17 KB in total. |

The reader change is a refactor of an existing loop, not a second parser. The
old `pdfToText` now calls the shared run reader and turns runs back into lines.
Its text, page markers and page count are identical, and the existing invoice
tests still pass.

No production code path calls `pdfToLayout`, `rowsFromRuns` or `assignRow`.

---

## 2. The fixtures

Every name, account, UPI handle, amount and reference is invented. No customer
file was used.

| Fixture | Layout | Pages | Data rows |
| --- | --- | --- | --- |
| `debit-credit-two-page` | Debit and credit columns, repeated header, lakh grouping, repeated page title | 2 | 6 |
| `signed-amount-drcr` | One amount column with `Dr` / `Cr` | 1 | 3 |
| `wrapped-missing-values` | Wrapped narration, missing balance, missing reference | 1 | 3 |
| `tight-columns` | 7 pt type, wide right-aligned amounts | 1 | 3 |
| `char-by-char` | Every glyph placed with its own text object, no space glyph | 1 | 2 |
| `no-header` | Data rows with no column headings | 1 | 2 |
| `compressed` | Flate-compressed content streams | 1 | 2 |

Regenerate them with `node qa/pdf-layout-tests.cjs --write`.

---

## 3. How the grouping works

These are prototype rules, written to be measured, not to be clever.

1. **Runs to rows.** Sort runs from top to bottom. Two runs share a row when their
   baselines are within `max(2, 0.35 × type size)` points. This is the same
   tolerance the text reader already uses for a line.
2. **Rows to cells.** Inside a row, a new cell starts at a gap wider than
   `max(8, 0.9 × type size)` points. Runs closer than that are one cell, joined
   by a space when the gap is more than a quarter of the type size.
3. **Wrapped lines.** A row with no date and no money value is a continuation of
   the row above, but only when it sits within `2.5 × type size` points of it.
   The distance guard is what stops a page footer from joining the last row.
4. **Header labels.** Header cells are named from a small vocabulary (`date`,
   `narration`, `reference`, `debit`, `credit`, `amount`, `balance`, `type`).
   A header run that holds more than one label is split by finding the labels in
   its text and advancing half an em per character.
5. **Column bands.** A band starts at its header cell and ends at the next header
   cell. A missing cell in a body row does not shift the columns.
6. **Assignment.** A cell's left edge is compared with each column start; for a
   money column, its right edge is also compared with the column end. The smaller
   distance wins. A 12-digit reference therefore stays in the reference column,
   and a wide right-aligned amount stays in its own money column.

---

## 4. Measured accuracy

Each expected field (date, debit, credit, amount, type, balance and one narration
word) is compared with the reading. `ms` is the mean parse time over three runs.

| Fixture | Pages | Runs | Rows found | Field accuracy | ms |
| --- | --- | --- | --- | --- | --- |
| `debit-credit-two-page` | 2 | 45 | 6 / 6 | 100% | 2.8 |
| `signed-amount-drcr` | 1 | 21 | 3 / 3 | 100% | 0.8 |
| `wrapped-missing-values` | 1 | 22 | 3 / 3 | 100% | 0.5 |
| `tight-columns` | 1 | 18 | 3 / 3 | 100% | 0.7 |
| `char-by-char` | 1 | 129 | 2 / 2 | 100% | 2.1 |
| `compressed` | 1 | 17 | 2 / 2 | 100% | 22.1 |
| `no-header` (stress) | 1 | 11 | 2 / 2 | 0% | 0.2 |

Six reliable layouts, average field accuracy 100.0%.

The 22 ms on the compressed file is the first inflate in the process, not the
cost of one document. Later runs are in the same range as the others.

The `no-header` row is not a bug in row grouping: both transaction rows are found
with the right number of cells. It has no header, so there are no column names,
and every field is unknown. That is the case a column-map step must cover.

---

## 5. Failure cases found by experiment

### 5.1 Header labels set closer than one type size merge

The first run of the debit/credit fixture scored 80%, not 100%. The header
`Withdrawal Amt Deposit Amt` arrived as one cell, because the gap between the two
labels was 4 pt at 8 pt type — below the 7.2 pt cell gap. The merged label was
named `debit`, so every credit was posted to the debit column.

Splitting the labels inside a header cell fixed it. The split places the second
label at `x + characters × 0.5 × size`, which landed within 1 pt of its true
position on the fixture. That is an estimate, and it is the main reason Phase 1
needs real font widths.

### 5.2 A page with no header cannot be named

`no-header` finds both rows and all their cells, then assigns nothing, because
there is no header to name the columns. Any fallback must be a person mapping
columns once per layout, not a guess. This is the same conclusion the
implementation plan reached, now measured.

### 5.3 Per-character text is readable, but only by luck

The `char-by-char` fixture draws every glyph as its own text object and never
draws a space glyph: 129 runs for two rows. The narration came out as
`UPI RECEIPT RAVI` — correct — because the real glyph widths happened to exceed
the reader's 0.5 em advance estimate, leaving gaps that became spaces.

A font with narrower glyphs will weld words together; a wider one will insert
false spaces. The reader currently has no font widths, so this is not reliable.
Fix: read `/Widths` and `/FirstChar` from each font and use the real advance.

### 5.4 Absolute coordinates only

`pdfToRuns` reports the `Tm` translation. It does not apply the page rotation,
the `CropBox` origin, or a `cm` transform, and it does not follow form XObjects.
A rotated statement, or text drawn inside a form, will report positions that do
not match the page. Phase 1 must resolve these before any row grouping.

### 5.5 Content stream order is assumed to be page order

The reader walks stream objects in file order and numbers them as pages. A real
PDF can have several content streams per page, or a page whose text lives in an
XObject. The page tree is not followed yet. This held for all seven fixtures and
is a known limit, not a proven behaviour.

### 5.6 A summary line can join the last row

Continuation merging is guarded by distance, and the footer did not join. But a
`Closing Balance` line placed within about 2.5 line heights under the last
transaction would join it when it carries no date or money cell. Phase 1 should
treat known summary words as a hard stop.

### 5.7 Row tolerance is a fixed ratio

At 9 pt type, lines closer than about 3 pt merge into one row. A statement with
two-line rows at 11 pt spacing is safe. A dense statement with 6 pt line spacing
at 12 pt type would merge two rows into one. The ratio needs to adapt to the
document's own line spacing.

---

## 6. Technical limitations

- **No font metrics.** Advances are estimated at half an em per character. All
  x positions of runs are the `Tm` value, which is exact; the *ends* of runs and
  every word break are estimates.
- **No page tree walk.** Stream order is assumed to be page order.
- **No transforms.** Rotation, `cm`, `CropBox` and form XObjects are ignored.
- **One text column assumed per row.** A two-column newspaper-style page or a
  side-by-side statement will merge into one wide row.
- **English header words only.** The vocabulary is small and Latin-script. Hindi
  or Tamil statement headings are not named, though their positions still group.
- **No OCR.** A scanned statement has no text layer; the existing on-device OCR
  path is unchanged and out of scope for this phase.
- **No amounts are parsed.** The prototype compares strings. Turning a cell into
  paise stays with `parseStatementAmount`, which already handles lakh grouping,
  `Dr`/`Cr` suffixes and parentheses.
- **One page size assumed.** Column bands beyond the last header run to a fixed
  760 pt unless a page width is supplied.

---

## 7. Recommended next step for Phase 1

Do these in order. Each one removes a measured failure above.

1. **Font widths (fixes 5.3).** Read `/Widths`, `/FirstChar` and `/FontDescriptor`
   for each font, with the standard 14 metrics as a fallback. Use the real advance
   for cell ends and word breaks. Estimated 3–4 days.
2. **Page tree and transforms (fixes 5.4, 5.5).** Walk `/Pages` to `/Kids`, follow
   `/Contents` arrays, apply the page `Rotate` value, `CropBox` and the text matrix
   to absolute page coordinates. Estimated 4–5 days.
3. **Header map and a column-map fallback (fixes 5.2).** Keep the label split,
   add a preview of five parsed rows, and let a person set the columns once per
   layout. Estimated 3–4 days.
4. **Summary and total guards (fixes 5.6).** Stop a continuation merge at a known
   summary phrase, and never treat a summary row as a transaction.
5. **Real-file corpus.** Six files from three banks, with consent and redacted,
   then run this same measurement. Estimates from synthetic pages are not proof
   of real-world accuracy.

Do not start the importer (statement rows into `statement_lines`) until items 1–4
pass on that corpus. Estimated Phase 1 total: 12–18 engineer-days, no new
dependency and no recurring cost so far.

The `unpdf` fallback is not needed for Phase 1. The reader reaches the text of
every fixture, including compressed streams. Keep `unpdf` for the case where a
real file defeats font widths and transforms, and only with approval.

---

## 8. Tests run and results

| Command | Result |
| --- | --- |
| `node qa/pdf-layout-tests.cjs` | 59 / 59 checks passed |
| `node qa/acquisition-tests.cjs` | 178 passed, 0 failed |
| `node qa/acquisition-sync-tests.cjs` | 102 / 102 checks passed |
| `node qa/discovery-tests.cjs` | 127 passed, 0 failed |
| `node qa/upi-tests.cjs` | 148 / 148 checks passed |
| `node qa/sms-tests.cjs` | 200 / 200 checks passed |
| `node qa/financial-correctness-tests.cjs` | 122 passed, 0 failed |
| `npx tsc --noEmit` | clean, exit 0 |

Two test-only version pins were moved from 16 to 19 because they follow the
schema version: `qa/acquisition-tests.cjs` and `qa/acquisition-sync-tests.cjs`.
No behaviour changed; the pin exists to catch a half-applied migration.

Not run, and why:

- `npm run build`: Phase 0 changes no request path, and dependencies were
  installed with `--ignore-scripts` for these scripts only.
- Playwright UI tests and the Android app: no UI changed.
- D1 and a deployed environment: nothing is deployed in this phase.
- `scripts/architecture.mjs` has one pre-existing failure,
  `src/lib/actions/sound.ts:setSound` does not call `authorize`. That file is from
  earlier work and was not touched.
- `qa/phase2a-tests.cjs` has a pre-existing stale pin (it expects the migration to
  report v15 → v16, and reports v15 → v19). It is untracked earlier work; it was
  not touched.

---

## 9. Constraints honoured

- The complete importer was not built. `pdf-layout.ts` is not imported by any
  application code, route or server action.
- No database schema or migration was changed in this phase.
- No dependency was added. The fixture writer uses `node:zlib`, a standard
  library, and only inside `qa/`.
- Nothing was deployed.
- CSV, TSV and XLSX import behaviour is untouched; `src/lib/upi/*` was not edited.
- No ledger transaction was created, changed or posted. The Phase 0 test does not
  open the database.
- No real financial data was used.
- Pre-existing working-tree changes were left as they were.

---

## 10. Decision needed

Approve Phase 1 with the order in section 7, or approve a narrower step: font
widths only, measured against these same fixtures plus six real redacted files.
I will wait for that decision before writing the page-tree walk or touching the
statement importer.

# PDF bank statement reader — Phase 1 report

Status: Phase 1 complete, waiting for approval before Phase 2.
Date: 12 December 2026.

Phase 1 made the Phase 0 geometry prototype read real PDF structure: the font's
own glyph widths, the page tree, page rotation, crop boxes, coordinate
transforms, form XObjects and object streams. It also made the layout rules
safer around dense pages, summary lines and debit/credit.

No importer was built. No extraction result reaches the ledger. No schema,
migration or production data was changed. No dependency was added. Nothing was
deployed. CSV, TSV and XLSX behaviour is untouched.

---

## 1. Implementation summary

### Text accuracy

- The reader now reads `/Widths`, `/FirstChar`, `/LastChar` and
  `/FontDescriptor /MissingWidth` from the font dictionary, including when those
  entries are indirect references.
- A font with no `/Widths` falls back to the standard Helvetica, Times or
  Courier metrics. A font with no usable metrics at all gets an estimated
  advance and every run from it is marked `measured: false`, so the caller can
  see which text is not trusted.
- Type0 (CID) fonts are supported: two-byte codes, widths from `/W` and `/DW`,
  text from `/ToUnicode` (which may be Flate-compressed).
- Every run carries its advance width and whether that width came from metrics.
  Text extraction uses the real advance, so word gaps in the text output are no
  longer a character count.

### Document structure

- The page tree is walked from the catalog through `/Kids`, in tree order, not
  file order. `/Resources`, `/MediaBox`, `/CropBox` and `/Rotate` are inherited
  from parent nodes as the format specifies.
- `/Contents` may be one stream or an array; every stream is read.
- `q`/`Q`, `cm`, `BT`/`ET`, `Tm`, `Td`, `TD`, `T*`, `TL`, `Tf`, `Tc`, `Tw`,
  `Tz`, `Ts`, `Tj`, `TJ`, `'` and `"` are interpreted with a real matrix chain.
  The page rotation and crop origin are applied to every run, so `x` and `y` are
  the position a person sees.
- Form XObjects are followed through `Do`, with the form's `/Matrix` and its own
  resources, up to six levels deep.
- Inline images (`BI … ID … EI`) are skipped instead of being read as text.
- Objects stored in object streams (`/ObjStm`) are opened, so modern exports
  that compress their page tree and fonts are readable.
- A file with no usable page tree falls back to the stream-order reader, so no
  file that read before reads differently now.

### Layout recognition

- Row bands use the page's own line spacing (median gap between text lines), not
  only the type size. Five rows four points apart at 14 pt type stay separate.
- Summary lines — `Closing Balance`, `Opening Balance`, `Total`, `Page N of M`,
  `Generated on`, `End of statement` and similar — are marked, are never
  transactions, and are never a continuation target.
- A wrapped description still joins its row, but never into or out of a summary.
- Column labels that were set tighter than one type size (a merged header cell)
  are reopened inside the cell's measured width, not by a fixed half em.
- When there is no header, columns are derived from the data: dates by content,
  the rightmost money column as the balance, the other text columns as narration
  and reference.
- Debit and credit are named from the header only when the header names them, or
  from the data only when the running balance proves the side: a column that
  makes the balance fall twice is a debit, one that makes it rise twice is a
  credit. One contradiction, or fewer than two votes, leaves both unnamed.
- Each row gets a confidence (`high`, `low`, `none`) and a list of reasons. A cell
  that fits two columns equally, an unnamed column, or both debit and credit
  filled in one row makes the row `low`.

---

## 2. Files changed

| File | Change |
| --- | --- |
| `src/lib/intake/pdf-bytes.ts` | New. Objects, streams, PDF strings, character maps, object streams. Shared by the two readers below. |
| `src/lib/intake/pdf-structured.ts` | New. Page tree, fonts and widths, matrix interpreter, form XObjects, display mapping. |
| `src/lib/intake/document.ts` | Uses the structured reader first, keeps the old stream reader as fallback, keeps `pdfToText` output and page numbering. |
| `src/lib/intake/pdf-layout.ts` | Adaptive row bands, summary rules, header split by measured width, derived columns, balance proof, row confidence. |
| `qa/lib/pdf-fixture.cjs` | Real Helvetica metrics, `/Widths`, rotation, crop box, multiple content streams, form XObjects and a caller-built object list. |
| `qa/lib/pdf-statement-fixtures.cjs` | Two new layouts (`no-header` with five rows, `one-sided-money`), corrected per-character spacing. |
| `qa/pdf-layout-tests.cjs` | 89 checks: Phase 0 accuracy plus Phase 1 width, structure, layout and malformed-file checks. |
| `qa/fixtures/pdf/*.pdf` | Regenerated, eight files, about 25 KB in total. |
| `docs/pdf-phase1-report.md` | This report. |

`src/lib/intake/pdf-structured.ts` and `src/lib/intake/pdf-layout.ts` are still
not imported by any route, server action or job. The only production path that
uses the new code is `pdfToText`, through the shared reader.

---

## 3. Fixtures and what they cover

| Fixture | Pages | What it proves |
| --- | --- | --- |
| `debit-credit-two-page` | 2 | Debit/credit columns, repeated header, lakh grouping, page boundaries |
| `signed-amount-drcr` | 1 | One amount column with `Dr` / `Cr` |
| `wrapped-missing-values` | 1 | Wrapped narration, missing balance and reference |
| `tight-columns` | 1 | 7 pt type, wide right-aligned amounts |
| `char-by-char` | 1 | One text object per glyph, no space glyph, real Helvetica advances |
| `no-header` | 1 | Column derivation: date, narration, reference, debit, credit from the balance |
| `one-sided-money` | 1 | Two money columns, one side only: sides left unnamed |
| `compressed` | 1 | Flate-compressed content streams |

Structural checks build their PDFs inside the test, so the coordinates are
visible next to the assertion:

- a `/Widths` array where digits are one em: `1234` at 10 pt measures 40 pt,
  against 22.24 pt from the standard Helvetica table;
- an unknown font with no widths: measured `false`, estimate 20 pt;
- a Type0 font with `/W`, `/DW` and a compressed `/ToUnicode`: text `AB A`,
  width 22 pt;
- `/Rotate 90` with a turned text matrix: display position 100, 400 and display
  size 842 × 595;
- `CropBox [50 50 545 792]` with `2 0 0 2 0 0 cm`: display position 0, 700 and
  type size 18;
- a form XObject with `/Matrix [1 0 0 1 10 20]`: text at 70, 720;
- a page with two content streams: both are read;
- a page tree that lists page 4 before page 3, with `/Resources` on the `/Pages`
  node: page order and resource inheritance both hold;
- five rows four points apart at 14 pt type: five separate rows;
- a `Closing Balance` line ten points under the last transaction: marked as a
  summary and not joined;
- a file with the cross-reference table removed: still reads both pages;
- a file truncated to 30%: fails with `corrupt_pdf`, not a crash;
- a content stream with an unbalanced string: returns no runs, does not throw.

---

## 4. Test results

| Command | Result |
| --- | --- |
| `node qa/pdf-layout-tests.cjs` | 89 / 89 checks passed |
| `node qa/acquisition-tests.cjs` | 178 passed, 0 failed |
| `node qa/acquisition-sync-tests.cjs` | 102 / 102 checks passed |
| `node qa/discovery-tests.cjs` | 127 passed, 0 failed |
| `node qa/upi-tests.cjs` | 148 / 148 checks passed |
| `node qa/sms-tests.cjs` | 200 / 200 checks passed |
| `node qa/financial-correctness-tests.cjs` | 122 passed, 0 failed |
| `npx tsc --noEmit` | clean, exit 0 |

Measured accuracy on the eight synthetic layouts:

| Fixture | Rows | Fields | Advance from metrics | Low-confidence rows |
| --- | --- | --- | --- | --- |
| `debit-credit-two-page` | 6 / 6 | 100% | 100% | 0 |
| `signed-amount-drcr` | 3 / 3 | 100% | 100% | 0 |
| `wrapped-missing-values` | 3 / 3 | 100% | 100% | 0 |
| `tight-columns` | 3 / 3 | 100% | 100% | 0 |
| `char-by-char` | 2 / 2 | 100% | 100% | 0 |
| `no-header` | 5 / 5 | 100% | 100% | 0 |
| `one-sided-money` | 2 / 2 | 100% | 100% | 0 |
| `compressed` | 2 / 2 | 100% | 100% | 0 |

Seven reliable layouts, average field accuracy 100.0%.

"Advance from metrics" counts both the file's own `/Widths` and the standard
font metrics. It does not mean every file carried a width table; most fixtures
use the standard Helvetica table, and the `/Widths` path is checked separately.

Not run, and why:

- `npm run build`: no request path changed. Dependencies were installed with
  `--ignore-scripts` for these scripts only.
- Playwright and the Android app: no UI changed.
- A deployed environment and D1: nothing is deployed in this phase.
- `scripts/architecture.mjs` still reports the pre-existing `setSound` finding,
  and `qa/phase2a-tests.cjs` still has its stale schema pin. Both are earlier
  work and were not touched.

---

## 5. Known limitations and unsupported structures

These are real and measured, not a wish list.

**Filters**

- Only `FlateDecode` and uncompressed streams are read. `ASCII85Decode`,
  `LZWDecode`, `RunLengthDecode` and `DCTDecode` content streams mark the page
  `partial` and are skipped. A statement using any of them reads no text from
  that page.
- Encryption is still refused with `encrypted_pdf`, as before.

**Structure**

- The cross-reference table is not used. Objects are found by scanning, and
  object streams are opened. A file whose objects are compressed with a filter
  other than Flate loses them.
- Page rotation is honoured at multiples of 90°. An unusual `/Rotate` value is
  rounded to the nearest quarter turn.
- `/UserUnit` is ignored, so a page that declares a scale other than 1 reports
  points, not the declared unit.

**Fonts**

- Type3 fonts (glyph procedures) use `/Widths` without the `/FontMatrix` scale,
  so their advances are wrong.
- Vertical writing (`/WMode 1`) is not handled.
- `/ActualText` and ligature replacement are ignored: text is read from the
  character codes and `/ToUnicode`.
- A font whose `/ToUnicode` stream uses a non-Flate filter falls back to raw
  codes, which can produce the wrong characters. The runs are still placed, and
  `measured` is true, so this is not visible from the width flag alone.
- Text drawn in rendering mode 3 (invisible) is included. A PDF with an
  invisible OCR layer over a scan can therefore produce duplicate text.

**Layout**

- One text column per row is assumed. A newspaper-style page, or two statements
  side by side, merges into one wide row.
- One column map is used for the whole document. A statement whose later pages
  use a different column layout is not re-mapped per page.
- Header words are English and Latin script. Hindi or Tamil headings keep their
  positions but are not named; the rows come out `low` confidence.
- A bare integer of six or more digits is treated as a reference, not money. An
  amount written `150000` with no grouping and no paise is not recognised.
- The balance proof needs two votes per side. A statement with one credit and
  one debit leaves both sides unnamed — safe, but a lower yield.
- Confidence is per row, not a probability, and it is not per field.

---

## 6. Is the engine ready for real bank statements?

Not yet for unattended use. Ready for a supervised trial, which is the next step
and does not need Phase 2.

What it can do now: read the page tree, the fonts and the transforms of a
normal, text-based statement; place every run; group rows and columns; and
refuse to name a debit or credit it cannot prove.

What may still stop it on a real file: a non-Flate filter, a Type3 or vertical
font, an encrypted file, two-column pages, or a statement whose headings are not
in the vocabulary. Every one of those is reported — `partial`, `measured:
false`, `low` confidence or `no columns` — and none of them invents a value.

Recommended trial before Phase 2:

1. Take 20 statements from four banks, with consent and redacted: savings,
   current, credit card and one Hindi or Tamil statement if available.
2. Run the reader on each and record: pages read, `partial` flag, share of runs
   with metrics, rows found against a manual count, field accuracy against a
   manual reading, and how many rows are `low`.
3. Acceptance gates for Phase 2: no wrong debit/credit assignment in any file;
   the balance chain reconciles for at least 95% of rows; and at least 90% of
   rows map at `high` confidence. A file that cannot reach the gates is a
   documented refusal, not a guess.

Phase 2 should start only after that trial, and should build the importer against
the trial's real files, not against more synthetic ones.

---

## 7. Decision needed

Approve the supervised trial in section 6, or approve Phase 2 with a named bank
format as the first target. I will wait for that decision before writing any
statement importer or touching the ledger.

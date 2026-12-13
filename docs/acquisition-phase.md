# Source-aware acquisition — reliability, language and performance

Add is no longer a paste box. A merchant can bring a document, a chat, a spoken
sentence, a pasted message or an existing record; every path feeds one pipeline
and nothing reaches the ledger until the merchant confirms it.

This document states what actually works, what works only within a stated limit,
and what is unavailable — with the reason. It is written to be read before the
next phase, not as marketing.

## 1. The pipeline

```
Source → Extraction → Entity matching → Preparation → Confidence
      → Clarification → Confirmation → existing posting engine
```

There is exactly one posting path. `readIntakeAction` turns any source into the
same `candidate` objects; `confirmIntakeAction` re-runs extraction server-side
from the original text and only accepts explicit corrections (a chosen person,
account or amount). A draft missing a required field is refused, never guessed.
No source has its own posting logic, and the ledger engine, journal lines and
audit trail are the ones that already existed.

Every confirmed entry is `unverified` and keeps its source, document name,
per-field confidence and the original wording in `audit_events`. A payment link
or a screenshot of a successful transfer changes none of that: only an imported
bank or UPI record can reconcile an entry.

## 2. What the Add screen offers

| Order | Source | What happens |
|---|---|---|
| 1 | **Document** | PDF text layer read on the server; a scanned PDF's pages are read on the device; photos/screenshots read on the device; `.txt` read as text. Duplicate files, re-scans and repeat invoice numbers are recognised. |
| 2 | **Chat** | WhatsApp export `.txt` or `.zip`, or pasted conversation. System lines and media placeholders stripped; each real message is its own candidate. |
| 3 | **Speak** | Browser speech recognition with language detection, a listening timer and an editable transcript. Same pipeline as typing. |
| 4 | **Type** | Bank alert, customer message, invoice text. Still the fastest path for a one-liner. |
| 5 | **Past entry** | Reuse a recent entry as a starting point, with the same review card. |

Manual full-form entry and the CSV/XLSX bank-statement importer remain as
fallbacks at the bottom of the panel.

## 3. Capability matrix

### Working

| Capability | Evidence / limit |
|---|---|
| PDF with a text layer | Dependency-free extractor (Flate, ToUnicode CMaps, rough layout). Page markers are kept, so a two-page invoice stays one draft with `pageCount = 2` and its page-two total. |
| Scanned / image-only PDF | Server lifts JPEG (`DCTDecode`) and raw Flate RGB/grey page pictures; the device OCRs each page (up to 4 page pictures per read, 12 client pages). Tested end-to-end: scan → OCR → review → `TXN-2026-0150`. |
| Invoice / receipt photo | On-device OCR with EXIF orientation, enlargement of small scans, percentile contrast stretch, and a 90°/270° retry when the first reading is weak. |
| Rotated and low-resolution photos | Rotation retry and upscaling are implemented; extreme blur/motion remains a photo-quality limit, and the reading is always shown as editable evidence. |
| Compressed images | JPEG, PNG and WEBP are decoded by the browser; OCR assets are lazy-loaded and cached by the engine after first use. |
| Duplicate evidence, different filenames | Three levels: identical bytes (`file`), normalised text (`content`, catches a re-scan) and printed invoice number (`invoice`, catches a different reading of the same bill). Each names the earlier file and date and links to the entry it made. |
| Per-field confidence and evidence | Amount, date, person, type, reference, due date, total and tax each carry a 0–1 confidence and the words they came from; shown as chips on the review card and stored in the audit detail. |
| Multilingual extraction | Native scripts and transliteration: Devanagari (hi/mr/ne), Bengali (bn/as), Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam, Perso-Arabic (ur), plus Latin-script Hinglish. Indic digits are normalised. Each script has its own passing direction/amount test. |
| Indic currency words | `₹`, `Rs`, `INR`, `रु`, `रुपये`, `৳`, `টাকা`, `ரூ`, `రూ`, `ರೂ`, `രൂ`, `ਰੁ`, `روپے`, and transliterated `rupaye` are read, before or after the number. |
| Language detection | Script-share detection returns a likely language and a mixed-script flag. It drives the OCR pack and the speech default; it is a hint, never a claim about a person's language. |
| WhatsApp export `.txt` / `.zip` | User-selected file only; media lines and system messages ignored. |
| Pasted chat transcript | Same cleaning; each message becomes a candidate. |
| Voice | Web Speech API; audio never leaves the device. Denied permission, no microphone, silence and network failure each have their own message; the transcript is editable and a detected-language retry is offered. |
| Bank alert text | Amount, direction, reference, counterparty, balance-only guard. |
| Reuse of records | Recent entries and existing customers/suppliers are matched before asking. |
| UPI links in documents | `upi://pay` parsed as a *request*: payee, amount, note. Never a direction or a verification. |
| Lazy loading | Opening `/intake` requests no OCR file at all (measured: 0 `/ocr/` requests). The loader, WASM core and only the needed traineddata are fetched when a picture is chosen. |

### Partially working — stated limit

| Capability | Limit |
|---|---|
| OCR languages beyond English/Hindi | Packs ship for `eng, hin, mar, nep, ben, asm, guj, pan, ori, tam, tel, kan, mal, urd, snd`; each is 0.5–5 MB and downloaded only when selected. Recognition quality varies with the pack and the photo; extraction tests cover the scripts, but real-world OCR accuracy per script is not claimed beyond the runs recorded here. |
| Scanned PDFs | Only JPEG and uncompressed Flate page pictures are decoded. CCITT fax and JPEG 2000 pages are counted and reported (`skippedPages`), not guessed. At most 4 page pictures per read. |
| Multi-page OCR | The engine reads up to 12 page pictures and keeps `[Page n]` markers; the review card shows the page a candidate came from. |
| Auto-rotation | 0°, 90° and 270° are tried when the first pass scores poorly. 180° is not attempted separately (it is rare and costs another full pass). |
| Voice | Works where the browser exposes a recogniser (Chrome/Edge, Android, Safari with the webkit prefix). Firefox has none, and the panel says so. Accuracy depends on the device; the transcript is always editable. |
| Interface languages | Acquisition strings are complete in English and Hindi. Other interface locales fall back to English and are not claimed as translated. |
| Contacts picker | Chromium/Android only; typed names remain available. |

### Unavailable — needs a provider, credential or approval

| Capability | Why |
|---|---|
| Server-side OCR | Needs a hosted OCR provider and key. OCR runs on the device instead, so pictures never leave it. |
| Transcription of a recorded audio file | Needs a speech-to-text provider key. Live speech uses the browser API; an uploaded `.m4a`/`.ogg` is not transcribed. |
| Reading WhatsApp in the background | No supported API; only user-selected exports/shared files are read. Nothing is scraped. |
| Bank feeds / Account Aggregator | Needs an AA/FIU agreement and credentials. Only user-authorised CSV/XLSX imports and the SMS companion exist. |
| CCITT / JPEG 2000 scanned pages | No decoder in this build. Reported as skipped pages with a suggestion to photograph the document. |
| Payment proof from a link or screenshot | Reading a `upi://pay` link or a screenshot proves nothing about settlement. Entries stay `unverified` until a statement reconciles them. |

## 4. What is extracted, and what each field rests on

Amount, date, direction/type, customer or supplier, invoice number, line items,
tax (with *every* printed component, e.g. `CGST 9% + SGST 9%`), total before
tax, outstanding amount, due date, payment terms, payment reference, UPI
handle/link, and the original wording as evidence.

Each important field now carries its own reading:

| Field | Strong | Weak |
|---|---|---|
| Amount | Bank message / link / printed total (0.90–0.95) | A bare number next to a verb (0.55) |
| Date | Explicit date (0.85) | "today"/"yesterday" (0.60) |
| Person | Bank/link/printed seller-buyer (0.88–0.90) | A sentence pattern (0.70) or WhatsApp speaker (0.50) |
| Type | Explicit direction or credit wording (0.78–0.85) | Implied direction (0.50) |
| Reference | Labelled UTR/RRN/ref/tr (0.90) | A 12-digit number (0.70) |
| Due date | Printed due date (0.90) | Derived from stated terms (0.70) |
| Total / tax | Printed label (0.90 / 0.85) | — |

Guard rails unchanged: a printed invoice is one candidate; a chat stays
per-message; a balance-only bank line yields no amount; a due date is never the
entry date (and confirm drops a due date that equals the entry date); every
confirmed entry is unverified with source and document in the audit trail.

## 5. Performance measurements

Measured on 5 December 2026 in Chromium using a Pixel 7 profile
(390 × 844, DPR 3, touch), **4× CPU throttling**, with browser cache cleared.
These are emulated mobile numbers, not a physical handset.

| Measurement | Result | Conditions |
|---|---|---|
| `/intake` TTFB | 464 ms | Fast 3G (1.6 Mbps, 150 ms latency), 4× CPU |
| DOMContentLoaded | 897 ms | same |
| Largest Contentful Paint | 812 ms | same |
| Load event | 1.93 s | same |
| Requests / transfer | 49 requests, 580 KB total, 208 KB JavaScript | same |
| OCR assets on first screen | 0 requests | same — OCR is not loaded until a picture is chosen |
| JS heap after load | 13.3 MB | same |
| Photo → review card | 3.7 s warm; 4.2–5.8 s with a cold engine | 4× CPU, network unthrottled |
| Peak JS heap during OCR | 17.2 MB (baseline 14.0 MB) | sampled every 80 ms |
| Scanned PDF → review card | 4.5 s | 4× CPU, 900 × 1150 page, 36 KB PDF |
| Typed sentence → review card | 1.48 s | 4× CPU, server action + render |

First-run OCR payload (downloaded once, then cached by the engine):
`tesseract.min.js` 63 KB, `worker.min.js` 111 KB, WASM core 3.9 MB, `eng`
traineddata 4.1 MB. A Hindi photo adds `hin` 1.1 MB; a Tamil photo adds `tam`
3.2 MB instead. A second photo costs no download.

Accuracy was not traded for speed: the same extraction, total/due-date and
per-field evidence rules run before and after these changes.

## 6. Financial-safety checks

| Scenario | Result |
|---|---|
| Same bytes under a different filename | Recognised as `file`; earlier filename and date shown. |
| Re-scan with different bytes | Recognised as `content` by normalised text. |
| Same invoice read differently | Recognised as `invoice` by normalised invoice number (`inv/214` → `INV214`). |
| Two tenants with the same document | Independent rows; no cross-tenant duplicate or claim. |
| Double tap on Confirm | Second attempt sees the settled claim and reports the entry already created. |
| Claim abandoned by a crashed request | Retry succeeds after the 5-minute window. |
| Two confirmations in flight | Exactly one claims; the other reports in progress (tested concurrently; also fixed a real bug where the insert was not awaited and both could claim). |
| Releasing a failed attempt | Cannot erase a claim that already has a transaction. |
| Invoice date vs due date | Kept distinct in the candidate and plan; a due date is never copied into the entry date. |
| Payment link / "Payment successful" screenshot | Stays unverified; no direction is invented from a link, and the UTR is kept as evidence. |
| Posting engine and audit | Unchanged; all financial, automation and UPI suites pass. |

## 7. Checks run

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npm run build` | passed |
| `node qa/acquisition-tests.cjs` | 178/178 |
| `node qa/automation-tests.cjs` | 70/70 |
| `node qa/financial-tests.cjs` | 107/107 |
| `node qa/upi-tests.cjs` | 148/148 |
| `node qa/sms-tests.cjs` | 157/157 |
| `node qa/product-upgrade.mjs` | 56/56 |
| Browser: typed invoice → card → confirm | `TXN-2026-0149`, ₹1,180.00, unverified |
| Browser: photo → OCR → card → confirm | passed; Amount 90%, party 88%, total 90% chips; `TXN-2026-0149` |
| Browser: scanned PDF → device OCR → card → confirm | passed; 95% OCR confidence, ₹1,180.00; `TXN-2026-0150`, unverified |
| Browser: re-upload and re-confirm | duplicate banner shown; second confirm refused with "This draft was already added" |
| Screenshots | `qa/acq2-intake-1440.png`, `qa/acq2-intake-390.png`, `qa/acq2-ocr-review-390.png`, `qa/acq2-scanned-review-390.png`, `qa/acq2-confirmed-390.png`, `qa/acq2-scan-confirmed-390.png`, `qa/acq2-duplicate-390.png`, `qa/acq2-perf-load-390.png`, `qa/acq2-perf-ocr-390.png` |
| Raw measurements | `qa/acq2-perf-load.json`, `qa/acq2-perf-processing.json` |

## 8. Deployed preview

- Site: `282a3063-7e56-4061-bed1-3856344b8703`, preview environment only.
- Health on the deployed preview reports `schemaVersion: 13`, `database: ok`,
  and `schema.intakeRegistry / intakeSignatures / intakeClaims: true`.
- Anonymous `/intake` is redirected to `/login` (307).
- **Not verified on the deployed preview:** an authenticated upload and
  confirmation. The preview has no working sign-in path in this environment —
  no SMS provider is configured for OTP, no Truecaller device flow, and no test
  credentials exist for its D1 database. The same actions were exercised
  end-to-end on the local production server and its SQLite database, and the
  migration is the same additive script D1 replays. This remains an acceptance
  gap, not a claim.
- Production was not deployed.

## 9. Limits

- Files up to 6 MB; recognised text capped at 20,000 characters; 30 candidates
  per read.
- Scanned PDF: at most 4 page pictures, each up to 1.25 MB, JPEG or raw Flate.
- OCR runs in the browser; a large photo can take several seconds and the first
  run also downloads the engine and one language pack. Progress is shown and
  the page stays usable.
- Encrypted PDFs are refused with a clear message.
- OCR accuracy depends on the photo; the recognised text is always shown as
  evidence, never hidden.
- One draft from one document may be posted once; re-uploading shows the earlier
  entry instead of creating a duplicate.

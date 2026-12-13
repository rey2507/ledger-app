# Acquisition engine — phase 2

**From "fetch this for me" to "this arrived, and here is what I already know".**

Phase 2 keeps the phase-1 rule: an acquired item is evidence, and only a person
confirms a prepared draft in Add. What changed is how things arrive, how a source
behaves over time, and how much the records answer before a question is asked.

The schema moved from v14 to v15, additively. No ledger row, amount, verification
status or confirmation was rewritten.

---

## 1. Android: what was inspected, what was used, what was not built

The existing Android project is the SMS companion (`android/`, a Compose app that
reads only new bank alerts). It was inspected and **not extended**: the SMS
companion is not part of this phase, and no new APK was built or claimed.

| Capability | How phase 2 provides it | Verified where |
|---|---|---|
| Android share intents | PWA **share target** (`share_target` in the manifest, POST to `/share/receive`) | Emulated with real multipart POSTs in Chromium (see §7) |
| Shared QR images | The shared image is staged for one hour, then decoded on the device with `jsqr` | Browser, end to end |
| Shared payment links / text | Read as a UPI *request*, stored as evidence | Browser, end to end |
| Shared PDFs, invoices, receipts | Text layer read server-side, handed to Add as prepared text | Browser, end to end (text invoice) |
| Live camera QR | `BarcodeDetector` in Chrome/Edge on Android (phase 1), unchanged | Not re-tested (no camera in this VM) |
| Native contact picker | `navigator.contacts.select` (Chrome Android), unchanged | Not re-tested (no device) |
| Photo/document pickers | Android Photo Picker and SAF through `<input type="file">` | Not re-tested on device |
| True background folder sync | **Not possible** without a native app | Stated as a limit, not simulated |

**No physical Android device was available in this environment.** Every Android
statement below is browser emulation of the exact HTTP and DOM contracts that
Android uses (multipart share POST, File objects, `showDirectoryPicker`), not a
device result. The device checklist is in §9.

---

## 2. Folder acquisition: indexed, not rescanned

The phase-1 "open a folder, pick files" block was replaced by an indexed pass on
the Connected Sources screen. The browser lists the folder the person opened and
hashes each file (`SHA-256` in the tab); the server compares that listing with the
index it kept from last time.

- **Authorisation.** The `folder` source must be connected (one click). Every
  plan call and every file read re-checks the stored permission server-side; a
  revoked source cannot be replayed.
- **What is read.** Only `pdf`, `png`, `jpg/jpeg`, `webp`, `txt`, up to 100 files
  per pass and 25 MB per file. Nothing else in the folder is touched, and nothing
  outside the folder the person opened is ever listed.
- **New vs changed.** A file is re-read only when its bytes could differ: new
  path, different hash, or (when a hash is unavailable) different size or modified
  time. A file that was merely touched (same bytes, new timestamp) is *unchanged*.
- **Duplicates.** Two paths with the same content are one document: the copy is
  reported, not queued. The original wins over a `-copy` name, and an already
  indexed file wins over a new one. The document registry still refuses a second
  import of the same invoice (tested: a changed file reported "Already imported"
  while its draft was still prepared).
- **Queue.** Added and changed files appear as *Waiting*; the panel reads them one
  at a time through the existing intake pipeline (`readIntakeAction`), so there is
  no second parser and no second posting path.
- **Failure and retry.** Each file records status, attempt count and an error
  class. A failure keeps the file in the list with a Retry action; nothing loops
  invisibly. A pass over 100 files is marked partial and says so.
- **Removal.** A file missing from a *complete* listing is removed from the
  index; a partial listing never reports removals.
- **Revocation.** "Revoke and delete index" disconnects the source, deletes every
  index row and every unreviewed folder item, and leaves imported documents alone.

## 3. Synchronisation state

`acquisition_sync_state` and `acquisition_sync_runs` (new in v15) record:

- last attempt and last success (the source table already had both);
- a cursor (for a folder, the folder label — the only thing that can be resumed;
  see the limit below);
- consecutive failures, the next allowed retry time and the error class;
- failed item count, and a run history with outcome (`ok`, `partial`, `failed`,
  `blocked`), found/added/changed/duplicate/failed counts.

Failure classes: `permission`, `network`, `unsupported`, `invalid`, `too_large`,
`storage`, `rate_limit`, `unknown`. Retry backoff is 30 s, 2 min, 10 min, 1 h,
6 h; only network, storage and rate-limit classes are treated as transient. Health
on each card is derived from those values (`healthy`, `retrying`, `failed`,
`revoked`, `never`, `not_connected`).

**There is no background sync, and the UI does not imply one.** A folder pass
happens when the person opens the folder; the screen says the folder is never
watched. The share endpoint only runs when Android shares something.

## 4. Fewer questions: what the records already know

`suggest.ts` searches, for each review item and before the card asks anything:

| Searched | Basis | Confidence |
|---|---|---|
| `party_upi_ids`, saved payment profiles | `vpa` | 0.95 |
| Party phone, normalised to E.164 | `phone` | 0.90 |
| Confirmed party aliases | `alias` | 0.80 |
| Party name fragments | `name` | 0.65 |
| Posted ledger entries for that party | `history` (median of the last six, same direction) | shown with its sample count |
| Existing transaction references | `reference` | shown verbatim |
| Imported invoices by number or filename | `document` | shown verbatim |

The card shows the basis in words ("UPI ID … is saved for …", "Seen before:
INV/2026/911") and offers one action where it is safe: saving the payee for the
suggested person. It never inserts an amount into a draft, never picks a person
without a click, and reports a field as missing when nothing was found. No value
is invented to avoid a question.

## 5. AI preparation

`AI_CAPABILITIES` in `src/lib/acquisition/ai.ts` states the six jobs a future
model may help with: multilingual invoice reading, complex documents, party
relationships, invoice↔payment matching, ambiguous payment messages, and changed
source information. Every entry is `requiresReview: true` and `mayConfirm: false`,
and the existing policy (no database, no business id, no write, no override of
payment evidence, confidence ≤ 0.6) is unchanged. **No provider is configured**;
`suggestWithModel` still returns `no_provider`, and there is no model settings
screen.

## 6. Screen changes

- Source cards now show health, last attempt, last success, found / to review /
  failed, the pending folder queue, and the last run's counts.
- Folder has its own section: access state, connect, open/rescan, queue, per-file
  outcome, retry, and revoke.
- Each review item shows "Found in your records" before its actions.
- Shared content lands on `/share` with the two device-side readings (decode the
  QR, or read the text on this device) and one honest sentence about evidence.

## 7. Validation

### Automated

| Suite | Result |
|---|---|
| `node qa/acquisition-sync-tests.cjs` (new) | **102/102** |
| `node qa/acquisition-engine-tests.cjs` | 113/113 |
| `node qa/acquisition-tests.cjs` | 178/178 |
| `node qa/automation-tests.cjs` | 70/70 |
| `node qa/upi-tests.cjs` | 148/148 |
| `node qa/sms-tests.cjs` | 157/157 |
| `node qa/financial-tests.cjs` | 107/107 |
| `node qa/financial-correctness-tests.cjs` | 122/122 |
| `npx tsc --noEmit` | clean |
| `npm run build` | passes; `/share`, `/share/receive`, `/api/share-file`, `/sources` in the route table |

The new suite covers: schema v15 and its tenant triggers; error classification and
transient-ness; backoff growth and cap; every health state and retry gate; run
outcomes; folder first pass, repeat, touched, edited, added, removed, partial
listing, same-content duplicate, cross-folder duplicate, original-over-copy,
edited-over-new-copy, extension and size filters; index store transitions,
rescans not requeueing read files, tenant isolation, revocation clearing; sync
state failures/success/backoff reset, cursor, run history and isolation;
suggestions by VPA, phone, alias, name, median amount, references, imported
invoice, missing fields, no invention, no cross-tenant leak; AI capability policy;
the manifest's share target; and that no sync test wrote a transaction.

### Browser (Chromium, production build, temporary database copy)

| Interaction | Observed |
|---|---|
| Allow folder access | Panel switches to "Folder access is on"; flash "Source connected." |
| Open folder (3 files, one byte-identical copy) | "3 found · 2 new · 1 already known"; the copy is reported, the original queued |
| Read 2 new | Each row "Read"; drafts 12,500 (Suresh Kumar) and 8,000 (Anita Textiles); "Open in Add" |
| Rescan unchanged | "0 new · 0 changed · 2 unchanged · 1 already seen" — nothing re-read |
| Change one file's content, add one | "1 new · 1 changed · 1 unchanged"; queued 1003 (new) and 1001 (changed) |
| Read again | 3,200 (Ravi Motors) and 12,600 (Suresh Kumar) — the changed amount, not the old one |
| Revoke and delete index | Returns to "Folder access is off", flash "Source disconnected and pending items deleted." |
| Share a payment link (multipart POST → 303) | Lands on `/share?text=…`; "Read this payment request" produces Lakshmi Traders, ₹2,400, "Payment not verified" |
| Share a QR image (multipart, image/gif) | Staged, shown at 192×192 to its owner only, "Decode the QR code" produces Lakshmi Traders, ₹1,875.00, "Payment not verified" |
| Share a text invoice | Lands on `/intake?text=…` with the draft ₹7,400 and INV-2001 recognised |
| Review queue | "Found in your records" with the matched person and "Seen before: INV/2026/911" |

Database after those passes: schema v15, 146 transactions (unchanged), folder
index three rows all `ready` (attempts 2/1/1), sync cursor `Invoices`, four run
records, one staged share image.

### Not tested

- A physical Android device: share sheet hand-off, native contact picker, live
  camera, SAF/Photo Picker, share of a PDF from a real file manager.
- OCR of a shared photo (the shared-image path was exercised with a QR; reading
  text from a photo still runs on-device OCR, which is the phase-1 path).
- Folder access outside desktop Chromium (Firefox and Safari have no picker).
- Large real folders beyond the synthetic 3-file listing and the 100-file cap.
- Anything on a host other than this VM's Chromium.

## 8. Permissions and limits

| Source | Permission | Automatic? |
|---|---|---|
| Folder | Read access to the folder you open (desktop Chromium) | On request |
| Share | The share itself; session required | On request |
| UPI / contacts / conversations | As in phase 1 | On request |

Limits kept honest on screen: no folder watching or persisted permission; no
background sync; no bulk address book; no WhatsApp database; no bank credentials;
no provider integrations; a share is a request or a claim, never a payment.

## 9. Device checklist (for a real Android run)

1. Install the PWA from Chrome; share a payment link from Google Pay/PhonePe to
   Ledger → `/share` → read → item appears in Sources.
2. Share a QR screenshot from the gallery → decode → payee and amount.
3. Share a receipt photo → "Read the text on this device" → draft.
4. Contact picker: deny, then allow; selection returns names and numbers only.
5. Camera: deny, then allow; scan a printed QR; check the "not verified" chips.
6. Revoke folder access on desktop and confirm the index is gone.

## 10. Files changed in phase 2

**New**

- `src/lib/acquisition/sync.ts`, `sync-store.ts`
- `src/lib/acquisition/folder.ts`, `folder-store.ts`
- `src/lib/acquisition/suggest.ts`
- `src/lib/actions/folder-sync.ts`
- `src/components/sources/folder-sync.tsx`
- `src/app/share/receive/route.ts`, `src/app/(app)/share/page.tsx`
- `src/app/api/share-file/route.ts`
- `src/components/share/shared-image.tsx`, `shared-text.tsx`
- `qa/acquisition-sync-tests.cjs`
- `docs/acquisition-phase2.md`

**Modified**

- `src/lib/db/schema.ts`, `migrate.ts`, `driver.ts` (v15)
- `src/lib/acquisition/registry.ts` (folder scope and limits)
- `src/lib/acquisition/ai.ts` (capability list)
- `src/app/(app)/sources/page.tsx` (health, last run, folder section, suggestions)
- `src/app/manifest.ts` (share target)
- `src/lib/i18n/en.ts` (folder, share, health and suggestion strings)
- `src/components/intake/document-source.tsx` (old folder picker removed)
- `qa/acquisition-tests.cjs`, `qa/upi-tests.cjs` (schema version assertions)

No dependency was added in this phase.

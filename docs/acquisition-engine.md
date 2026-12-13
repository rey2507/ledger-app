# The acquisition engine

> Phase 2 (sync state, indexed folders, records-first suggestions, the Android
> share target) is documented in [acquisition-phase2.md](./acquisition-phase2.md).
> This file describes phase 1 and remains accurate for the pipeline it covers.

**Connect once → fetch → understand → match → prepare → confirm only when necessary.**

This document is the record of what the engine actually does, what it reuses from
the pipelines that already existed, what it refuses to do, and what still needs a
provider, an Android device or a regulatory agreement. It is written to be read
before the next phase, not as a feature announcement.

The one rule everything below serves: **an acquired item is evidence, never a
transaction.** Acquisition writes to its own tables. The ledger is only written
when a person opens the evidence in Add, reads a prepared draft and confirms it
through the posting engine that already existed.

---

## 1. What was already there, and is now reused

| Capability | Where it lives | How acquisition uses it |
|---|---|---|
| One intake pipeline (source → extraction → matching → preparation → confirmation) | `src/lib/intake/*`, `src/lib/actions/intake.ts` | Every "Prepare entry" link in the review queue opens this pipeline with the evidence as text. No second posting path exists. |
| Per-field extraction, confidence and evidence | `src/lib/intake/extract.ts` | Unchanged. Acquisition adds provenance around it, not a competing parser. |
| PDF text layer, scanned-PDF page lifting, on-device OCR | `src/lib/intake/document.ts`, `src/components/intake/ocr-client.ts` | Reused for documents and for `.txt`/`.zip` conversation exports. Not duplicated. |
| WhatsApp export cleaning | `src/lib/intake/document.ts` | Still reads user-selected exports; the new classifier adds promise/due/dispute signals on top. |
| Document registry, content/text/invoice fingerprints, confirmation claims | `src/lib/intake/documents.ts` | Unchanged. Acquisition does not create a second document registry. |
| Customer/supplier resolution and explicit aliases | `src/lib/parties/resolve.ts` | Called by the engine for name matching; aliases remain equalities a person established. |
| UPI IDs saved per person, and VPA validation | `src/lib/upi/service.ts`, `src/lib/upi/upi.ts` | `party_upi_ids` is the match index for a scanned payee, and `normaliseVpa` validates every URI. |
| UPI payment requests, statement import and reconciliation | `src/lib/upi/*` | Untouched. A QR scan still cannot reconcile anything. |
| Bank SMS companion (Android) | `android/`, `src/lib/sms/*` | Surfaced in Connected Sources as an Android-only, automatic source. |
| Evidence store (filesystem or R2, tenant-partitioned) | `src/lib/attachments/store.ts` | Unchanged; acquisition stores references and small extracted fields, never a second copy of the bytes. |
| Session auth, roles, tenant scoping, audit events | `src/lib/auth/*`, `src/lib/db/events.ts` | Every action re-authorises and every connection/revocation writes an audit event. |
| Schema migrations | `src/lib/db/migrate.ts` | v14 adds three tables and tenant triggers, additively. |

## 2. Gap analysis

### Automatable now — implemented in this build

| Source | What is fetched | Permission | Automation |
|---|---|---|---|
| UPI QR (camera or image) | Payee name, VPA, amount, note, reference | Camera while scanning; or the image you choose | On request |
| UPI link / payment text | Same fields from `upi://pay` | None beyond sharing it | On request |
| Documents and photos | Existing PDF/OCR pipeline | The file you choose | On request |
| A folder you open | Invoice-like PDFs/images listed, then read one at a time | Read access to that folder (desktop Chromium only) | On request |
| Contacts | Name and phone of contacts you pick | The picker's own consent sheet (Chrome on Android) | On request |
| Bank statements | Existing CSV/TSV/XLSX importer | The file you choose | On request |
| Shared conversations | Promises, dues, disputes, references from an export or paste | The file or text you share | On request |
| Bank SMS | Existing companion app | SMS access granted to the app | Automatic while paired |

### Needs Android native or a platform API

| Capability | Status | Why |
|---|---|---|
| Reading the address book in bulk | **Not done, deliberately** | The platform picker returns only what the person taps. Bulk reading would need a native permission this build does not ask for. |
| Background detection of new files in a folder | **Not possible in a web app** | The File System Access API has no watcher and no persisted permission across sessions. The folder is listed when opened. |
| Reading WhatsApp in the background | **Not possible without a Business API** | There is no supported API for a personal chat. Nothing is scraped. |
| Reading another UPI app's data | **Never attempted** | Google Pay, PhonePe and Paytm do not expose their databases, and reading them would be a security bypass. |
| PDF bank statements | **Not enabled** | Needs a per-bank parser. The importer reads CSV/TSV/XLSX only. |
| Live QR scanning in every browser | **Partial** | Camera decoding uses the browser's `BarcodeDetector` (Chrome/Edge on Android). Any browser can decode a QR image; nothing claims a camera that is absent. |

### Needs a provider or regulatory eligibility

| Integration | Requirement | What this build does instead |
|---|---|---|
| Account Aggregator (bank feeds) | FIU registration and an AA agreement | Shown as a provider source with the reason. No bank password, PIN or OTP field exists anywhere. |
| Payment provider / acquirer status | Merchant onboarding and API credentials | Shown as a provider source. Only a provider that reports a status can make a payment authoritative. |
| Email invoices | OAuth mailbox connection and provider review | Shown as a provider source; nothing reads a mailbox. |
| WhatsApp Business Platform | Meta Business verification and a WABA | Shown as a provider source, separate from reading a shared export. |

## 3. Architecture

```
Source adapter ──► AcquisitionReading ──► Engine ──► acquisition_items
 (pure, no DB)      (fields + evidence)     │            │
                                            │            └─► Review queue ──► Add ──► confirm ──► ledger
                                            ├─ fingerprint / duplicate / change
                                            ├─ match (VPA → phone → name/alias)
                                            └─ review requirements
```

| Module | Responsibility |
|---|---|
| `src/lib/acquisition/types.ts` | The result contract: source, identifier, retrieval time, evidence reference, extracted fields with confidence, consent, duplicate status, match result, review requirements. |
| `src/lib/acquisition/upi-uri.ts` | Deterministic `upi://pay` parsing, VPA and amount validation, changed-payee detection. |
| `src/lib/acquisition/phone.ts` | Phone identity: `98765 43210`, `09876543210`, `+91 98765 43210` are one number. |
| `src/lib/acquisition/whatsapp.ts` | Message-by-message classification: promise, claim, due, dispute, reference, attachment. |
| `src/lib/acquisition/adapters.ts` | Source adapters that turn a URI, a contact or a conversation into a reading. Pure; no database, no posting. |
| `src/lib/acquisition/registry.ts` | The source catalogue: implemented or not, availability, automation, permissions, reads, and the exact limit. Drives the screen. |
| `src/lib/acquisition/store.ts` | Source permissions, items, reusable payee profiles, and counts from the pre-existing pipelines. |
| `src/lib/acquisition/engine.ts` | Fingerprinting, change detection, matching, review requirements, persistence. Imports no ledger module. |
| `src/lib/acquisition/ai.ts` | A provider interface with a hard policy: no database, no business id, no confirmation, confidence capped at 0.6. No provider is configured. |
| `src/lib/actions/acquisition.ts` | Server actions: connect, revoke, ingest UPI, save payee, read contacts, add person, read a conversation, dismiss, delete. |
| `src/app/(app)/sources/page.tsx` | The Connected Sources screen and review queue. |
| `src/components/sources/*` | QR scanning/decoding, the contact picker, conversation intake, review chips. |

### The result contract

Every source produces the same shape (`AcquisitionOutcome`):

- `sourceType`, `sourceId`, `retrievedAt`;
- `evidenceRef` (the URI, the document id, or `chat line N`) and `evidence` (the wording);
- `fields` — each with its own `confidence` and the words it came from;
- `consent` — the permission state at the moment of reading;
- `duplicate` — `new`, `repeat` or `changed`, with the earlier item's id;
- `match` — `none`, `matched`, `ambiguous` or `conflict`, with the basis;
- `review` — `ready` or `needs_review`, with stable reason codes.

## 4. UPI acquisition

**Working, verified end to end in the browser:**

- A `upi://pay` URI is parsed from a QR image (decoded in the tab with `jsqr`), a camera scan (`BarcodeDetector`), an Android `intent://pay?...` wrapper, or pasted text.
- Payee name, VPA, amount, note and reference are extracted; the VPA is validated by the same rule the rest of the app uses.
- Amount zero, a non-numeric amount, a foreign currency, a collect request, a lookalike PSP and a missing payee are each refused with their own message.
- The payee can be saved as a reusable profile, optionally linked to a customer or supplier (which also writes the existing `party_upi_ids` row, with its own duplicate rules).
- A saved payee whose name changed for the same VPA, or whose VPA changed for the same name, is flagged `payee_conflict` and the saved profile is marked `conflict`.
- A second QR for the same payee is detected as `changed`, with a link to the earlier item.

**Never:** a scan is not a payment. Every UPI reading carries `payment_unverified` and `request_only`. There is no code path from a QR, a screenshot or an opened payment app to a reconciled entry. No private app database is read, and no "universal UPI discovery" is pretended.

## 5. Document acquisition

The existing pipeline is reused rather than rebuilt:

- Android's file chooser already provides the Photo Picker for `image/*` and the Storage Access Framework for PDFs; the panel takes one file at a time with no storage permission.
- A new **folder** option lists invoice-like files (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.txt`, up to 50) from a folder the person opens, and reads only the file they pick. It is desktop Chromium only and is not watched in the background; the screen says so.
- Duplicate detection by bytes, normalised text and printed invoice number is unchanged (`intake_documents`), as is the one-confirmation claim.

## 6. Contact acquisition

- The platform picker (`navigator.contacts.select(['name','tel'])`) is used where it exists — Chrome on Android. The address book is never uploaded in bulk; the page receives only the selected rows.
- Numbers are normalised to E.164 before matching, so a contact saved with a trunk zero matches a customer saved with `+91`.
- A matched contact is reported as "Already in your records"; an unmatched one is offered as "Add as customer" or "Add as supplier" — one explicit click, through `createPartyRecord`.
- A contact is never treated as a verified customer, never assumed to have a UPI ID, and always carries `contact_not_customer` into review.
- Duplicate selections and invalid numbers are counted and skipped.

## 7. Bank data

- CSV, TSV and XLSX statements continue through the existing importer and reconciliation, with line fingerprints and suggestions.
- The Account Aggregator boundary is stated in the source catalogue: FIU eligibility, no credential collection, no simulated connectivity.
- Imported transaction data remains separate from verified payment status until evidence exists.

## 8. WhatsApp acquisition

- A shared `.txt`/`.zip` export or pasted conversation is read message by message. Both export shapes (`[date, time] Speaker:` and `date, time - Speaker:`) are parsed; system lines and attachment-only placeholders are dropped; wrapped lines stay one message.
- Each message that mentions money is classified: **promise to pay**, **claim of payment**, **amount due**, **dispute**, **payment reference**, **invoice attachment**.
- A future marker always wins: "I will pay ₹4,500 by Friday" is a promise and is never classified as completed. Its confidence is 0.55, below any printed document.
- A claim of payment ("Received ₹1,200 UTR …") is stored as `payment_unverified`: a claim is not a settlement.
- Each item keeps its line number and wording as evidence, and offers "Prepare entry" into Add.

## 9. Connected Sources screen

`/sources` shows, per source: status, permission, what it reads, what it asks for, how it runs, last successful sync, items found, items to review, and last error. It offers exactly one Connect action per source, in that source's own section.

- **Connect** records the permission decision and writes an audit event. Revoking is one button and deletes anything still waiting for review, keeping evidence that already became a ledger entry.
- Sources this build cannot read (Account Aggregator, payment provider, email, WhatsApp Business) are listed with the specific requirement. They have no Connect button and no credential field.
- Documents, statements and SMS show the counts their existing pipelines actually produced, instead of a misleading zero.
- The review queue shows source, retrieval date, matched person, amount, reason chips, and three actions: Prepare entry, Dismiss, Delete evidence.

## 10. AI readiness

`src/lib/acquisition/ai.ts` defines the only door a model may come through. `AI_POLICY` is data, not prose: no database access, no business id, no write, no confirmation, no override of payment evidence, deterministic pass required, confidence capped at 0.6. `suggestWithModel` returns `no_provider` today — there is no fake model and no configuration screen pretending one exists. A future provider receives one document's text and returns field suggestions; the review screen still needs a person.

## 11. Financial and security guarantees

- **No posting from acquisition.** The engine imports no ledger module; `qa/acquisition-engine-tests.cjs` asserts zero transactions, zero journal lines and zero allocations after a full acquisition run.
- **Consent is checked server-side.** Every ingest action reads the stored permission; a revoked source cannot be read again by calling the action directly. The engine refuses a reading whose consent is not `granted`.
- **Tenant isolation.** Every query is scoped by the session's business id; `acquisition_items` and `payment_profiles` have database triggers refusing a party from another business, and `business_id` is immutable. Tests confirm the same VPA in two businesses produces independent items and that neither list sees the other's.
- **Evidence retention.** Each item stores the original URI, document reference or chat line, the wording, the per-field confidence and the consent at the time of reading.
- **Deletion.** Dismissing hides an item; Delete evidence removes it; revocation removes everything unreviewed from that source.
- **Unchanged:** double-entry posting, integer paise, allocation logic, verification rules, reconciliation, document deduplication and the existing UPI restrictions. The financial and UPI suites pass unchanged (one version assertion was moved from v13 to v14 because the schema moved).

## 12. Tests run

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npm run build` | passed; `/sources` present in the route table |
| `node qa/acquisition-engine-tests.cjs` | **113/113** |
| `node qa/acquisition-tests.cjs` | 178/178 |
| `node qa/automation-tests.cjs` | 70/70 |
| `node qa/upi-tests.cjs` | 148/148 |
| `node qa/sms-tests.cjs` | 157/157 |
| `node qa/financial-tests.cjs` | 107/107 |
| `node qa/financial-correctness-tests.cjs` | 122/122 |
| `npm run integrity` on the real ledger | schema v14, integrity ok, fks ok, 146 entries, debit = credit |
| Live ledger after all tests | 146 transactions — unchanged; no acquisition rows were written to it |

The new suite covers: UPI parsing and refusals; changed payee detection; phone
normalisation; conversation classification (including that a promise is never a
payment); consent granted/denied/revoked; duplicates and repeats; changed
sources; matching by VPA, phone and ambiguity; payee conflicts; cross-tenant
isolation; revocation purging; the absence of any ledger write; audit events; the
registry's honesty about unimplemented sources; and the AI policy.

### Browser verification (Chromium, this build, temporary database copy)

| Interaction | Observed |
|---|---|
| Sign in, open `/sources` | Rendered; nav shows Sources; anonymous request redirects to sign-in |
| Connect UPI | Section switches to the scanner; source shows Granted |
| **Share a QR image** (a test QR generated for `upi://pay?pa=lakshmi.traders@…&am=1875`) | Decoded in the tab into the URI field, then read: Payee Lakshmi Traders, ₹1,875.00, chips "Payment not verified", "Request, not a payment" |
| Paste a valid URI, read it | Payee, VPA, ₹4,500.00, reference shown; chips "Payment not verified", "Request, not a payment", "Payee not in your records" |
| Prepare entry | Opens `/intake?text=…`, which prepares a draft (₹2,000, matched Suresh Kumar, asks direction) — nothing posted |
| Save payee with a person | Saved; `?saved=1` flash "Payee saved."; appears under Saved payees |
| Invalid VPA | "The UPI ID in that link is not valid." |
| Changed name for a saved VPA | "Payment details changed" + "Source details changed"; profile marked conflict |
| Connect conversations, paste four messages | Four findings: promise, claim, dispute, due — each with its own chip and Prepare link |
| Connect contacts, press Choose contacts on desktop | "The contact picker is available in Chrome on Android…" — no silent failure |
| Dismiss a review item | Flash "Dismissed."; queue count drops |
| Disconnect UPI | Flash; UPI needs connecting again; unreviewed UPI items deleted; saved payee kept |
| Widths 360/390/430/768/1024/1440 | No horizontal overflow (document width ≤ viewport at every width) |
| Light and dark at 390 and 1440 | Rendered; contrast reads correctly in both |

Screenshots: `qa/acq3-sources-light-390.png`, `qa/acq3-sources-light-1440.png`,
`qa/acq3-sources-dark-390.png`, `qa/acq3-sources-dark-1440.png`.

**Not verified, and not claimed:** the native contact picker and live camera
scanning on a physical Android device; QR decoding of a printed or laminated
code in poor light; folder access beyond this Chromium build; any provider
integration. The picker fallback, the QR-image decode path and the paste path
were exercised in the browser; the camera path was not (this VM has no camera).

## 13. Permissions required

| Source | Permission | When |
|---|---|---|
| UPI QR camera | Camera | Only while the scan is open |
| UPI QR image / documents / folder / statements / chat | File or folder selection | When the person chooses |
| Contacts | Contact picker consent sheet | Each selection, Chrome on Android |
| Bank SMS | SMS, granted to the companion app | When pairing the device |
| Everything else | None | — |

No source requests storage access, and no source asks for a bank password, PIN or
OTP.

## 14. Remaining manual steps

1. A physical Android check of the contact picker and live camera scan.
2. An eligible Account Aggregator and a payment-provider agreement before either
   can be implemented; the adapters must then write the same `AcquisitionOutcome`.
3. A QR decoder is currently a browser dependency (`jsqr`, Apache-2.0, no
   transitive dependencies); if it is replaced, keep the image path and its tests.
4. Hindi and other interface locales fall back to English for the new source
   screen; only the acquisition strings that existed before are translated.
5. The schema bump to v14 means a deployment migrates additively on first boot;
   the D1 schema version constant was moved to 14 to match.

## 15. Files changed in this phase

**New**

- `src/lib/acquisition/types.ts`
- `src/lib/acquisition/upi-uri.ts`
- `src/lib/acquisition/phone.ts`
- `src/lib/acquisition/whatsapp.ts`
- `src/lib/acquisition/adapters.ts`
- `src/lib/acquisition/registry.ts`
- `src/lib/acquisition/store.ts`
- `src/lib/acquisition/engine.ts`
- `src/lib/acquisition/ai.ts`
- `src/lib/actions/acquisition.ts`
- `src/app/(app)/sources/page.tsx`
- `src/components/sources/upi-acquire.tsx`
- `src/components/sources/contact-picker.tsx`
- `src/components/sources/chat-ingest.tsx`
- `src/components/sources/reasons.tsx`
- `qa/acquisition-engine-tests.cjs`
- `docs/acquisition-engine.md`

**Modified**

- `src/lib/db/schema.ts` (v14 tables and tenant triggers)
- `src/lib/db/migrate.ts` (v14 migration)
- `src/lib/db/driver.ts` (D1 schema version 14)
- `src/lib/i18n/en.ts` (source strings)
- `src/components/chrome.tsx` (Sources in the tools nav)
- `src/components/icons.tsx` (plug icon)
- `src/components/intake/document-source.tsx` (folder acquisition)
- `qa/acquisition-tests.cjs`, `qa/upi-tests.cjs` (schema version assertions)
- `package.json`, `package-lock.json` (`jsqr` for QR image decoding)

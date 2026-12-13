# Automatic Data Discovery — Audit

Date: 12 December 2026  
Mode: planning and read-only inspection. No source, schema, configuration, dependency or translation file was changed. No service was registered. No provider was contacted. No app was built, installed or deployed.

This report separates what the current code does, what Android or a bank/provider can actually provide, and what is only theoretically possible. A capability is not called available because an API exists.

---

## 1. Scope and method

Inspected:

- The Next.js PWA, its manifest and service worker.
- The Android SMS companion in `android/` (Compose app, not a WebView wrapper).
- Every acquisition source and the source registry.
- UPI parsing, QR scanning, payment requests, statement import and reconciliation.
- Contact import, PDF reading, on-device OCR and document intake.
- Dependencies, permissions and existing tests/docs.

Not done: no device test, no Play Console action, no Account Aggregator or PSP sign-up, no bank API call, no notification-listener prototype. Statements about Android APIs come from Android documentation and the existing manifest, not from a phone run.

---

## 2. What the app is today

### Architecture

- **Web app:** Next.js 16 App Router, server-rendered pages and server actions, SQLite/D1. It is an installable PWA; `src/app/manifest.ts` declares a share target (`POST /share/receive`) and icons.
- **Service worker:** `public/sw.js` caches only icons, sounds and the manifest. It never caches documents, API responses or page data, and it does no background sync.
- **Android companion:** `android/` is a small native Compose app for **new bank SMS only**. It is not a Capacitor wrapper. The web app works without it; the fallback is pasting a message at `/sms/import`.
- **No native bridge** from the PWA to Android. The PWA cannot call Android package, SMS, contact or notification APIs.

### Android permissions

`android/app/src/main/AndroidManifest.xml` requests exactly:

- `INTERNET`
- `RECEIVE_SMS` (new messages only; no inbox, no backfill)

It deliberately does **not** request `READ_SMS`, the default-SMS role, contacts, call log, location, storage, notification access or camera. WorkManager merges non-sensitive framework permissions (`WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`); none reads user data.

The SMS receiver is guarded by the signature permission `BROADCAST_SMS`, so another app cannot forge a bank message into it.

### Browser capabilities already used

| Capability | Where | Notes |
|---|---|---|
| Camera + QR | `src/components/sources/upi-acquire.tsx` | `getUserMedia` and `BarcodeDetector`; Chrome/Edge on Android |
| QR image decode | same file + `jsqr` | Runs in the tab; works in any modern browser |
| Contact picker | `src/components/sources/contact-picker.tsx` | `navigator.contacts.select(["name","tel"])`; Chrome Android only |
| File/folder selection | intake, folder sync | Android Photo Picker / Storage Access Framework through `<input>`; folder access only desktop Chromium |
| On-device OCR | `src/components/intake/ocr-client.ts` | `tesseract.js`; 15 language packs in `public/ocr/` |
| Share target | `src/app/manifest.ts`, `/share/receive` | Accepts text, URL, image and PDF shares |

### Source registry

`src/lib/acquisition/registry.ts` is the single catalogue. Each source declares `implemented`, availability, automation, permissions, what it reads and its exact limit. The `/sources` screen is generated from it, and only `implemented: true` gets a Connect action.

Implemented today (8): UPI QR, UPI link, document, folder, contacts, WhatsApp export, bank statement (CSV/TSV/XLSX), SMS.

Provider-only, not implemented (4): Account Aggregator, payment provider, email, WhatsApp Business. These have no Connect button and no credential field.

### Existing pipelines

- **Acquisition engine:** adapter → reading → fingerprint → match → review → evidence. It cannot post to the ledger.
- **UPI:** merchant VPA profiles, QR generation, payment requests, `upi://` parsing, intent handoff to four allowlisted apps (Google Pay, PhonePe, Paytm, BHIM), statement import, matching, reconciliation, consent-gated discovery of **counterparty** VPAs in imported statements.
- **SMS:** on-device filter drops OTPs, promotions and personal numbers; candidates are encrypted and queued; server parses amount, direction, date, UTR/RRN, VPA, counterparty, balance, confidence; the owner reviews before any entry.
- **Documents:** dependency-free PDF text-layer reader, scan-page lifting, on-device OCR, document registry and duplicate detection.
- **Statements:** CSV/TSV/XLSX only; 5 MB and 5,000 lines per import; line fingerprints; suggestions; reconciliation. PDF is not accepted by the importer.
- **Dependencies:** `jsqr`, `tesseract.js`, `jpeg-js`, `qrcode-generator`, `libphonenumber-js`; no PDF library, no bank/AA/PSP SDK, no native networking library beyond the companion.

---

## 3. Capability matrix

Status meanings: **Implemented** = in this build and covered by tests or source; **Possible** = technically possible, not built; **Partner** = needs a regulated/commercial agreement; **Unavailable** = no legitimate route.

| Capability | Method | Cost | Permission | Limitations | Existing implementation | Recommendation |
|---|---|---|---|---|---|---|
| Discover installed UPI apps | Native Android `PackageManager.queryIntentActivities` with `<queries>` for `VIEW` + `upi` scheme | Free | None beyond install visibility; no runtime prompt | Native app only; returns packages/names, not IDs; some filters need extra schemes; Play dislikes broad visibility | None. The web app hardcodes four package names for handoff | Low-value extra: show only installed apps in the handoff. Not a data source |
| Discover UPI IDs / linked bank accounts | No public Android API. NPCI `List Account` is PSP-only (SIM binding, OTP, PSP onboarding) | Partner (PSP/bank); not self-serve | UPI app's own user consent + SIM/device binding | A third-party ledger cannot enumerate a person's VPAs or linked accounts; merchant PSP APIs give the merchant's own VPA only | Merchant VPA is typed by the owner; counterparty VPAs are learned from statements/QRs | Do not build. State clearly in product |
| Read bank accounts from Android | None | — | — | Bank apps sandbox their data; `AccountManager` does not expose bank accounts; SMS may reveal last 4 digits only | Last-4 "account hint" parsed from SMS, not authoritative | Do not claim account discovery |
| Bank statements through an authorised feed | RBI Account Aggregator (AA): consent → FIU → AA → FIP | Free sandbox; paid production per fetch | Explicit AA consent, OTP/AA app, account selection, purpose, expiry | FIU must be regulated by RBI/SEBI/IRDAI/PFRDA; 130+ FIPs, ~16 AAs; data varies by FIP; per-fetch fee; integration effort | AA is listed as `needs_provider`; no flow, no credentials, no SDK | Evaluate an AA/FIU partnership later. Not the first task |
| Direct bank statement API | Bank corporate API (e.g. HDFC Bank developer portal statement APIs) | Partner/relationship-based; sandbox free | Corporate onboarding, keys, certificates | Usually for corporates/partners with an existing bank relationship; not a consumer self-serve API; per-bank formats | None | Only if a specific bank offers terms; not general |
| PDF statement fallback | User downloads PDF from net banking; server extracts text (and OCR for scans) | Free (development needed) | File picker only | Password-protected PDFs are common; existing reader rejects encrypted files; tables vary by bank; scans need OCR | PDF text/scan/OCR exists for invoices; statement importer accepts only CSV/TSV/XLSX | **Best first task** (see §9) |
| Contacts (selected) | `navigator.contacts.select` (Chrome Android) or Android Contact Picker | Free | Per-selection consent sheet; no standing permission | Chrome Android only; one-off selection; name/tel only; no bulk | Implemented, with E.164 normalisation and explicit "add as customer/supplier" | Keep. Reuse for supplier/customer creation |
| Contacts (whole address book) | Android `READ_CONTACTS` via `ContactsContract` | Free | Runtime contacts permission + Play declaration | From Android 17 / Play policy (27 Jan 2027), broad access needs justification; not needed for our use case; privacy risk | Not implemented, deliberately | Do not add. Use the picker |
| UPI QR scan | Camera (`getUserMedia`) + `BarcodeDetector`; `jsQR` for images | Free | Camera while scanning; file selection for image | Chrome/Edge Android for live camera; Play Services needed; iOS/Firefox need image path; static QR may omit amount; QR is a request, never proof of payment | Implemented end to end; extracts payee, VPA, amount, note, reference; rejects collect/other actions | Keep. No external service needed |
| UPI payment link/text | Parse `upi://pay` and `intent://` text | Free | None beyond paste/share | A request only; no settlement; no account data | Implemented | Keep |
| New bank SMS | Android `RECEIVE_SMS` + on-device filter | Free | SMS permission (restricted on Play) | New messages only; no history; Play requires default SMS/Assistant or an approved exception; bank formats vary; no guarantee every bank sends SMS | Implemented companion; server parser; review; not on Play; no device test | Keep as primary free automatic source; finish Play declaration and device test |
| Historical SMS / inbox | `READ_SMS` | Free permission, but restricted | SMS permission + Play review | Needs default-handler role or exception; broad privacy exposure; not in current design | Deliberately not implemented | Do not add for backfill |
| Bank app notifications | Native `NotificationListenerService` | Free (development needed) | User enables "Notification access" in Settings; device-wide | Reads all notifications unless filtered; bank apps may hide amounts; duplicates SMS; Play review risk; no guarantee of content | Not implemented; web app cannot do it | Optional second sensor, only after policy review and with on-device filtering |
| Bank app databases / screen scraping | Root, accessibility, or private storage | — | None legitimate | Violates sandbox, Play policy and bank terms; accessibility must be for accessibility | Not attempted | Do not build |
| UPI transaction history from UPI apps | No public API | — | — | Google Pay/PhonePe/Paytm do not expose history; reading their data would be a security bypass | Not attempted | Unavailable |
| Payment status / settlement | PSP/acquirer API or webhook (Razorpay, Cashfree, PayU, Setu, M2P, etc.) | Partner; per-transaction/API fees; UPI MDR rules apply | Merchant onboarding, KYC, API keys | Only covers payments collected through that PSP; not the person's other VPAs; status is authoritative only from the PSP | `payment_provider` is `needs_provider`; QR scanning never marks paid | Partner later if collection volume justifies it |
| Email receipts/invoices | Gmail API/Outlook Graph, or inbound email address | Free API but paid security assessment (Gmail restricted scopes, annual CASA); provider fees possible | OAuth mailbox consent; Google verification | Restricted scopes; CASA assessment by approved lab, no published price, ~6 weeks; unverified apps capped at 100 users; mailbox data is sensitive | `email` is `needs_provider`; nothing reads a mailbox | Not first. Use share/paste now |
| WhatsApp personal chats | No supported API | — | — | Only user-shared exports; scraping is not allowed | Export/paste implemented | Keep export/paste only |
| WhatsApp Business messages | Meta WhatsApp Business Platform | Paid (per-conversation, BSP fees) | Business verification, WABA, opt-in | Only messages sent to the business number; cannot read personal chats | `whatsapp_business` is `needs_provider` | Only if the business uses WhatsApp as a channel |
| Transaction confirmation from a QR/link | None | — | — | A QR/link proves a request, not payment | Correctly marks `payment_unverified` / `request_only` | Never change this |

---

## 4. Findings by area

### 4.1 UPI discovery

**Installed UPI applications — possible, native only.** Android 11+ filters package visibility. A native app can see apps that match a declared `<queries>` intent, for example `VIEW` with scheme `upi`. This is the privacy-friendly route; `QUERY_ALL_PACKAGES` is restricted by Play and is not needed. The result is a list of packages/names, not accounts or IDs. The PWA cannot do this at all.

The existing app already names four UPI packages for handoff (`src/lib/upi/upi.ts`). It does not check which are installed, and it does not discover others. Showing only installed apps would be a small UX improvement, not a discovery feature.

**UPI IDs and linked bank accounts — not accessible.** There is no Android API that lists a person's VPAs or the bank accounts linked to them. NPCI's `List Account` API exists for PSPs, with per-user rate limits and SIM/device binding; it is not open to a third-party merchant. The UPI apps themselves do not expose their local databases, and reading them would be a security bypass.

A merchant PSP can create a **merchant VPA** and report payments made to it. That is not the same as discovering the user's existing UPI IDs. It requires PSP onboarding, KYC and a commercial agreement, and it only covers that PSP's flows.

**Verdict:** Installed app discovery is free and small but gives no financial data. UPI ID/account discovery is unavailable without becoming or partnering with a PSP, and even then is limited to that provider's own profile. Do not advertise "UPI discovery".

### 4.2 Bank account information

**From Android: nothing authoritative.** The OS has no bank-account API. A bank app's data is sandboxed. SMS can contain an account hint (last 4 digits) and a balance; the parser extracts these, but they are message claims, not a bank feed. Notifications can contain similar text if the user grants access.

**Direct bank integration:** some large banks publish corporate API portals with statement and balance APIs (HDFC Bank's developer portal, for example, lists corporate statement generation). Access is relationship/partner based, not self-serve; pricing is discussed with the bank. This is not a realistic path for a small merchant app across many banks.

**Account Aggregator:** the sanctioned route. The user consents, selects accounts at an AA, and the FIU fetches profile, summary and transaction data from FIPs. It covers bank deposits, including savings and current accounts; coverage varies by FIP and AA. Only entities regulated by RBI, SEBI, IRDAI or PFRDA can be FIUs. A fintech that is not regulated must partner with a regulated FIU; a TSP can build the technology but does not confer FIU status.

Published AA ecosystem fees from 1 December 2026 are per successful data fetch: roughly ₹8.64–₹9.60 for a 13-month packet, ₹0.96–₹1.01 for one month, ₹0.20 for a day or profile-only packet, plus GST and any TSP/AA commercial fees. Sandboxes (Finvu, OneMoney, Setu, Anumati/Perfios, Protean, NADL, Saafe, INK) are free for testing.

**Verdict:** Free on-device bank data does not exist. AA is the correct long-term feed but needs a regulated partner and per-fetch payments. Direct bank APIs are partner-only.

### 4.3 Bank statements

**Authorised retrieval:** yes, through AA, once the FIU/partner and consent flow exist. The user selects the bank account, approves consent, and the FIU fetches statements/transactions. This is not implemented and cannot be implemented without eligibility.

**Banks/providers:** 130+ FIPs are live with one or more AAs. AAs include Finvu, OneMoney, Setu, Anumati (Perfios), Protean, NADL, Saafe and INK. PSPs (Razorpay, Cashfree, PayU, Setu, M2P) provide merchant payment APIs and settlement reports, not a customer's bank statements. Bank corporate APIs provide statements to their own corporate customers/partners.

**Free fallback:** yes, and it is underused. Indian net banking lets customers download PDF, Excel, CSV or text statements. The app already has:

- a dependency-free PDF text-layer reader (`src/lib/intake/document.ts`), including barcode-free extraction of text runs by position;
- lifting of scanned page images and on-device OCR (`readPdfScan`, `ocr-client.ts`);
- a statement importer with header mapping, date/amount parsing, UPI/UTR extraction, fingerprints and reconciliation (`src/lib/upi/statements.ts`);
- duplicate detection and authoritative statement evidence.

The gap: `/upi/import` accepts only `.csv`, `.tsv` and `.xlsx`. It does not accept PDF. The PDF reader is used for invoices, not statements. Encrypted PDFs are rejected with `encrypted_pdf`; many Indian bank e-statements are password-protected (HDFC uses the customer ID; Axis uses name/date-of-birth patterns; SBI SMS statements use a chosen code). Scanned statements can be OCR'd, but the statement importer has no path from OCR text to rows.

**Verdict:** PDF statement import is the best free fallback. It needs development, not a partner, and reuses most of the pipeline. Password handling is the main missing piece.

### 4.4 Contacts

**Selected contacts: implemented and correct.** The web app uses the platform contact picker. Chrome on Android supports `navigator.contacts.select` from version 80, on Android 6+, in a secure context. It returns only the contacts and fields the person picks; it is one-off and requires a user gesture. It does not work on desktop Chrome, Firefox or iOS Safari. The app normalises numbers to E.164, matches existing parties and offers one explicit "add" action.

**Bulk address book: possible natively, but do not add it.** `READ_CONTACTS` plus `ContactsContract` can read the whole address book. That needs a runtime permission and a Play declaration. From Android 17 (API 37), Play requires the Android Contact Picker unless broad access is essential; compliance is mandatory from 27 January 2027. Picking someone to pay or transact with is explicitly a picker use case. The existing picker is the compliant design.

**Verdict:** Reuse the existing contact path. No new permission or native contact feature is needed.

### 4.5 UPI QR codes

**Implemented and free.** The scanner opens the rear camera with `getUserMedia`, detects `qr_code` with `BarcodeDetector` (Chrome Android 83+; requires Google Play Services), or decodes a chosen image with `jsqr` in the tab. The URI is parsed by `src/lib/acquisition/upi-uri.ts`: payee VPA, name, amount, currency, note, reference, merchant code, mode. VPA validation is shared with the UPI module. Only `upi://pay` is accepted; collect/other actions are refused.

Limitations:

- Live camera works in Chrome/Edge on Android, not on iOS Safari or Firefox. The image path is the fallback.
- A static shop QR often has no amount; the review asks for it. A dynamic QR may include an amount and reference.
- A QR is a payment **request**. It never proves settlement. The app correctly adds `payment_unverified` and `request_only`.
- Scanning does not reveal the payer, the payer's bank, or the payer's account. It reveals only what the QR encodes.
- No external service is needed, and none is used.

**Verdict:** Keep as is. It is the best free on-request acquisition path for a payee.

### 4.6 Transaction information

Legal and technical routes actually available:

1. **User-provided documents** — statements, invoices, receipts. Free; user-selected; already supported for invoices, partially for statements.
2. **New bank SMS** — free; restricted by Play; already built for new messages only. No historical inbox.
3. **Bank statements via AA** — sanctioned; consent-based; paid; requires a regulated FIU partner.
4. **PSP settlement/status APIs** — sanctioned for payments collected through that PSP; partner and fees.
5. **Email receipts** — Gmail/Outlook APIs; restricted; CASA assessment; paid/administrative.
6. **Bank notifications** — technically possible with a user-enabled `NotificationListenerService`; free but sensitive and fragile. Not implemented.
7. **UPI app history** — no API. Not available.
8. **Bank app data, screen scraping, accessibility automation** — not permitted. Do not build.

Play's SMS policy is the key constraint. The SMS permission group is restricted; the current policy requires the app to be the default SMS/Assistant handler, with limited temporary exceptions that include SMS-based financial transactions and money management, subject to review. The existing companion has not been submitted. `RECEIVE_SMS` captures new messages only; it does not read history.

Notification access is a special settings grant, not a runtime prompt. A listener can read all notifications unless it filters on-device. Bank apps may omit amounts from notifications, especially when the user hides sensitive content. Play treats notification access as sensitive and reviews the core purpose. It is a possible second sensor, not a guaranteed source.

**Verdict:** The free automatic set is small: new SMS (already built, Play approval pending) and, later, optional notification access. The paid/partner set is AA and PSP. Everything else is a user-shared document or unavailable.

---

## 5. Free vs development vs partner vs unavailable

### Free and immediately implementable

- UPI QR scanning and `upi://pay` parsing — already implemented.
- Contact picker (selected contacts) — already implemented.
- CSV/TSV/XLSX statement import — already implemented.
- Share target for images, PDFs and text — already implemented.
- Installed UPI app discovery in the native companion — small, but only improves handoff, not data.
- New-SMS capture — already implemented; Play approval is the remaining gate, not code.

### Free but requires development

- PDF bank-statement import, including a password prompt and text-to-row mapping. This is the only free route to authoritative history across banks.
- Bank-specific statement layouts and validation (HDFC, SBI, ICICI, Axis, Kotak, etc.).
- Optional bank-notification listener in the companion, with on-device filtering and explicit opt-in.
- Routing a shared statement PDF to the statement importer instead of invoice intake.
- Better statement OCR-to-table handling for scanned PDFs (OCR exists; table mapping does not).
- An inbound email address for forwarded statements (mail infrastructure and security work; potentially free tiers, but operational cost).

### Requires a regulated or commercial partner

- Account Aggregator bank feeds: regulated FIU status or a regulated FIU partner, AA agreements, per-fetch fees.
- PSP/acquirer for UPI payment status and settlement: merchant onboarding, KYC, API fees, MDR rules.
- Direct bank corporate APIs: relationship-based onboarding, certificates, pricing.
- Gmail/Outlook mailbox access: OAuth verification and annual CASA assessment (paid, assessor-set).
- WhatsApp Business Platform: Meta business verification and per-conversation fees.

### Technically unavailable or restricted

- Listing a person's UPI IDs or linked bank accounts.
- Reading UPI app transaction history or private databases.
- Reading bank app data or automating bank apps (including accessibility and screen scraping).
- Reading the full SMS inbox without a restricted permission and Play approval.
- Reading notifications without the user's notification-access grant.
- Treating a QR scan, payment screenshot or payment-app handoff as proof of payment.
- Background scanning of folders or the camera.

---

## 6. Legal and policy constraints

- **RBI Account Aggregator:** only regulated entities can be FIUs. Data must be purpose-bound, consent-based and time-limited. A non-regulated app cannot be the FIU; a partner must hold that role.
- **NPCI/UPI:** PSPs and banks are the regulated participants. Merchant APIs and VPAs come through a PSP. There is no open API for a user's UPI profile.
- **Google Play SMS:** restricted; default handler or an approved exception. The current companion's disclosure, privacy policy and data-safety form are prerequisites for review.
- **Google Play contacts:** picker first; `READ_CONTACTS` needs justification from Android 17 / 27 January 2027.
- **Google Play package visibility:** targeted `<queries>` is fine; `QUERY_ALL_PACKAGES` is restricted and unnecessary.
- **Gmail API:** restricted scopes need verification and an annual CASA assessment if data passes through a server.
- **DPDP Act:** financial data is sensitive personal data in practice. Collect the minimum, state purpose, keep consent records, support deletion, and do not train on or sell the data. Existing acquisition consent/audit patterns fit this.
- **Do not** use accessibility services, root, screen scraping or bank credential collection. The app currently stores no bank password, PIN or OTP, and that must remain true.

---

## 7. What this means for the product

The app already has the right architecture: a source registry, one review pipeline, evidence-first records, no posting from acquisition, and a clear "request is not payment" rule. The gap is not architecture. It is access.

- The only automatic source that works without a partner is bank SMS, and it is limited to new messages and Play approval.
- UPI IDs and bank accounts cannot be discovered on the device. The product must not imply otherwise.
- The only sanctioned automatic bank feed is AA, and it needs a regulated partner and per-fetch fees.
- The free statement path is CSV/TSV/XLSX. PDF is the common real-world format and is not wired in.

This means the product should keep manual/typed entry as a fallback, but it cannot promise "connect your bank and we fetch everything" today. The honest near-term story is: "Scan a UPI QR, pick a contact, share an invoice, import a statement, or pair the SMS companion."

---

## 8. Recommended implementation order (not implemented)

1. **PDF statement ingestion** (first task; see §9).
2. **Statement layout coverage and password support** for the top banks; test with real redacted statements.
3. **Finish the SMS companion's Play submission and real-device test.** This is already built; approval is the gate.
4. **Optional notification listener** for bank apps, off by default, only after Play policy review; reuse the encrypted queue and review pipeline.
5. **Installed UPI app discovery** in the companion for handoff quality (small; no data).
6. **AA partnership evaluation** — only with a regulated FIU; model per-fetch cost and consent UX before building.
7. **PSP integration** only if the business needs authoritative collection status at volume.

---

## 9. The single smallest implementation task to do first

**Add a PDF path to the existing bank-statement importer, using a free PDF library for text extraction and password handling, and map the extracted rows into the existing `statement_lines` model.**

Why this one:

- It is free. No partner, no per-fetch fee, no new Android permission.
- It reuses the existing statement parser, fingerprints, duplicate detection, suggestions and reconciliation. No schema change is needed.
- It unlocks the most common statement format Indian banks give customers. CSV/XLSX remain available; PDF is the missing fallback.
- It is smaller and lower-risk than AA (regulated partner), PSP (commercial), or a notification listener (sensitive permission and Play review).
- It does not make uploads the primary experience. It upgrades the fallback while the automatic routes remain blocked or paid.

Scope for the first cut:

- Accept `.pdf` in `/upi/import`.
- Extract the text layer with a maintained library (for example `pdfjs-dist`, Apache-2.0), including a password prompt for encrypted PDFs. The current hand-written reader rejects `/Encrypt` and is not a decryption engine.
- Reconstruct table rows from positioned text; reuse `mapColumns`, `normaliseStatementRow`, `lineFingerprint` and the existing review UI.
- If a PDF has no text layer, hand it to the existing scan/OCR path; do not guess amounts.
- Detect an unsupported layout and say so; do not silently import partial rows.
- Test with redacted PDFs from at least three banks, one password-protected and one scanned.
- Do not add AA, PSP, notification or contact code in this task.

Effort is a small, self-contained change: one adapter and one file-type branch, plus tests. It is the smallest task that adds a genuinely new free source of authoritative transaction data.

---

## 10. Verification statement

Inspected: manifest, service worker, Android manifest and companion code, acquisition registry and engine, UPI parsing/QR/statements/service, contact picker, PDF reader, OCR client, intake pipeline, dependencies and existing docs/tests.

Not tested: no physical Android device, no installed UPI app discovery, no notification listener, no AA/PSP/bank API call, no Gmail/WhatsApp provider, no Play submission. The Play, RBI, NPCI and browser facts above come from current public documentation, not from a live integration.

No source, schema, configuration, dependency or data was changed. No service was registered. Nothing was deployed.

### Key sources

- Android package visibility: https://developer.android.com/training/package-visibility/declaring
- Play package visibility policy: https://support.google.com/googleplay/android-developer/answer/18265346
- Play SMS/Call Log policy: https://support.google.com/googleplay/android-developer/answer/10208820
- Android notification listener: https://developer.android.com/reference/android/service/notification/NotificationListenerService
- Chrome Contact Picker: https://developer.chrome.com/docs/capabilities/web-apis/contact-picker
- Chrome Barcode Detection: https://developer.chrome.com/docs/capabilities/shape-detection
- RBI Account Aggregator directions: https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12936
- DFS Account Aggregator framework: https://financialservices.gov.in/account-aggregator-framework
- Sahamati FIP/FIU eligibility: https://sahamati.org.in/fip-fiu-in-account-aggregators-ecosystem
- Sahamati fee schedule (effective 1 Dec 2026): https://sahamati.org.in/schedule-of-fees/
- NPCI UPI circular (List Account is PSP-only): https://www.npci.org.in/uploads/UPI_Consolidated_Circular_0641e910f7.pdf
- NPCI MDR FAQ: https://www.npci.org.in/uploads/FA_Qs_Merchant_Discount_Rate_MDR_on_Select_UPI_P2_M_Transactions_Updated_15_October_2026_a1f433513f.pdf
- HDFC Bank corporate statement API: https://developer.hdfc.bank.in/node/4183
- Gmail restricted scopes / CASA: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Play contacts policy (Android 17): https://support.google.com/googleplay/android-developer/answer/16909972

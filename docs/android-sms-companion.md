# Android bank-SMS companion

A native Android companion that turns **bank transaction SMS** into proposed
Ledger App payments. The web application remains the product and the financial
source of truth; the phone is a sensor with no write authority.

## 1. Architecture decision

The existing application is a Next.js 16 app deployed through OpenNext to
Cloudflare Workers, with a D1 database in production and SQLite in local
development. It has server-rendered pages, server actions, a role-based session
cookie and an append-only audit trail.

- A **Capacitor/browser wrapper cannot read SMS**. No web view has an API for the
  Android SMS provider, and pretending otherwise would be a false claim.
- Adding a native module to the web app would disturb the working deployment for
  no benefit: the web app does not need SMS to function.
- A **separate native companion** is therefore the smallest maintainable option:
  one Gradle module, one permission, three screens. It uploads to a small,
  token-authenticated API. The web app can ignore its existence entirely.

The web app still works if the phone is never paired, and `/sms/import` offers a
paste fallback for merchants who decline the permission or use an unsupported
device.

## 2. Server surface (already built into Ledger App)

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/sms/register` | one-time pairing code | Exchange a code for a device token. |
| `POST /api/sms/events` | device bearer token | Upload up to 200 candidate messages; idempotent by fingerprint and batch key. |
| `POST /api/sms/heartbeat` | device bearer token | Report permission state and receive pause/revoke status. |
| `/sms` | session + role | Device list, pairing, review queue, recent messages. |
| `/sms/import` | session + `transaction:write` | Paste fallback using the same parser and review queue. |

A device token is `khsms.<deviceId>.<secret>`; only `SHA-256(secret)` is stored.
Every upload re-checks:
1. the token hash (constant-time),
2. the device is not revoked,
3. the paired user is still a member of the business,
4. the membership still has `transaction:write`.

The phone can never choose a ledger entry, mark a payment verified, or assert a
balance.

## 3. Schema v8 (additive)

- `sms_devices` — pairing hash, token hash, status (`pending/active/paused/revoked`),
  permission state, optional remote-AI consent, last sync, last error.
- `sms_sync_runs` — one row per accepted batch, unique on `(device_id, batch_key)`,
  with the stored receipt for retries.
- `sms_events` — raw message (or `[excluded:…]`), deterministic parse, confidence
  and reasons, match suggestion, duplicate link, resulting transaction, AI flag.
- `sms_ai_usage` — daily call counters per business and per device. It stores no
  message text and is claimed before a provider request.

Every new table has a tenant guard, and business ids are immutable. A cross-
business SMS event, device, sync run or AI counter is rejected by the database,
not just by application code.

## 4. Processing pipeline

1. **On-device gate** — bank-style sender, amount marker, credit/debit marker;
   OTP/password/promotion and personal numbers are dropped. No inbox access.
2. **Deterministic classification** — OTP, promotional, balance-only,
   non-transaction, transaction, unknown sender.
3. **Bank-specific parsing** — HDFC, ICICI, SBI, Axis, Kotak, PNB, BoB, Canara,
   IDBI, Yes, IndusInd, RBL, Union, Central, IOB, Paytm, PhonePe, Amazon Pay,
   Airtel, Jupiter and Federal are recognised by sender id. Both English and
   Devanagari/Hinglish direction words are supported.
4. **Extraction** — amount in paise, direction, value date and time, UTR/RRN,
   bank reference, account last-4, counterparty name and VPA, narration, and the
   *separate* available balance.
5. **AI only if ambiguous** — off by default. Requires a server switch, an API
   key, and explicit per-device consent read from the device row, never from the
   upload body. It receives minimised fields (no amount, date or reference) and
   may suggest only business/personal, a note, and a counterparty that already
   appears in the message. A per-business and per-device daily budget is claimed
   before every call; at the cap, or on any provider failure, the deterministic
   result stands.
6. **Matching** — known customer/supplier VPA, alias, name, phone/party data,
   open bills and open payment requests. Suggest-only.
7. **Business vs personal** — `unknown` unless a known party matches; never
   assumed to be income or expense.
8. **Duplicate detection** — existing transaction reference, amount + direction +
   date ±1 day, another recorded SMS event, or an already matched statement line.
9. **Confidence** — weighted observable facts (bank, explicit date, time, UTR,
   VPA, name, account hint) minus ambiguity/unknown sender. High ≥ 0.80,
   medium ≥ 0.55, low below that.
10. **Proposal** — high confidence with a known party becomes `proposed`; all
    else `needs_review`. Nothing is posted automatically, at any confidence.

### Status vocabulary

`proposed` / `needs_review` → confirm → `recorded` → statement import →
`reconciled`. Also `duplicate`, `personal`, `dismissed`, `failed`.

### Evidence

Recording from SMS writes `verification_source = bank_sms`,
`verification_status = needs_review`, `verification_authority = documentary`, and
a `verification_evidence` row of type `bank_sms`. Only
`recordReconciledEvidence` can produce `matched` + `authoritative`, and it
requires an imported statement line.

## 5. Statement reconciliation (no double entry)

When a statement line is recorded, the UPI importer first looks for an SMS event
that was already recorded for the same direction and amount (exact reference
within a three-day window, or the single candidate if no reference matches). If
found:

1. the existing transaction gets authoritative statement evidence;
2. the statement line is marked matched to it;
3. the SMS event moves to `reconciled`;
4. no second transaction is posted.

An ambiguous multi-candidate match is left for a person rather than guessed.

## 6. Privacy controls

- No inbox upload, ever: only candidate messages are queued.
- OTP/promotional bodies are replaced with `[excluded:…]` **before** insert and
  never parsed into an amount.
- Remote AI is disabled by default and requires per-device consent; the request
  contains the business name, direction, bank code, counterparty fields and a
  minimised narration (account hint, long digit runs and e-mails removed). The
  amount, date and reference are not sent at all.
- AI spend is capped per business/day (default 100, `KHATA_SMS_AI_DAILY_LIMIT`),
  per device/day (default 20, `KHATA_SMS_AI_DEVICE_DAILY_LIMIT`) and per batch
  (5). A cap is a silent fallback to deterministic processing.
- Device token, queue and recent results are AES-GCM encrypted with an Android
  Keystore key; `allowBackup=false`.
- The web dashboard can pause, resume, revoke, delete stored message text, and
  toggle AI consent. Deleting message text keeps ledger entries and the audit
  skeleton — deleting a financial entry would change the books.
- No sale, advertising use or model training. No data leaves the workspace
  except the optional AI call described above.
- Strict tenant isolation in queries and triggers.

## 7. Google Play readiness (review, not approval)

**Target API level.** Since 31 August 2026, new apps and app updates must target
Android 16 (API 36); the extension window closed on 1 November 2026. The project
now compiles and targets 36 (AGP 8.9.1, Gradle 8.11.1). Targeting 35 would be
rejected for a new submission.

**Which exception fits.** Google Play restricts the SMS permission group and
lists reviewable exceptions. The closest official wording is:

> "SMS-based money management — For example, apps that track and manage budget |
> READ_SMS, RECEIVE_MMS, RECEIVE_SMS, RECEIVE_WAP_PUSH"

and, separately, "SMS-based financial transactions" (UPI and financial
verifications). Both are subject to Google Play review and approval. This app
requests only `RECEIVE_SMS`, which is inside the allowed set, reads only new
messages (never the inbox), and uses them to prepare business payments. That is a
plausible fit for money management, **not a guarantee of eligibility**.

**Eligibility risks to argue explicitly in the declaration**

- The APK is a companion: SMS tracking is its core purpose, but the ledger lives
  in the web app. The store listing and declaration must present the companion's
  core function, not describe it as an optional accessory.
- A paste fallback exists (`/sms/import`). Google may ask why SMS is necessary if
  messages can be pasted; the answer is that automatic detection is the core
  feature and pasting is a degraded fallback for users who decline.
- The app is not the default SMS handler and does not request that role; the
  money-management exception does not require it.

**Declarations and disclosure**

1. Permissions Declaration Form in Play Console: `RECEIVE_SMS`, core function,
   the exact messages read, and a short screen-recorded demo (pair → disclose →
   grant → one bank SMS → review; no real customer data).
2. Prominent in-app disclosure **before** the runtime prompt: the first screen,
   checkbox-gated, naming the data (sender, time, bank message text), the purpose
   (prepare business payments for review), and the exclusions (OTP, passwords,
   personal conversations, inbox, default-SMS role, sale/ads/training).
3. Privacy policy URL that matches the app's behaviour; the `/privacy` page now
   has a bank-SMS section naming Freebuff AI and the fields sent.
4. Data safety: declare **Messages (SMS)** and **Financial info**, collected for
   app functionality, encrypted in transit, deletable, not sold, not used for
   ads; declare the optional AI sharing and that it is off by default. WorkManager
   adds `WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `RECEIVE_BOOT_COMPLETED` and
   `FOREGROUND_SERVICE` to the merged manifest; none are runtime or SMS-reading.
5. Account/data deletion path: the SMS dashboard can delete message text and
   revoke devices, but Play's account-deletion requirement also needs a
   documented way to delete the Ledger account itself. Confirm that path exists
   before submitting.

**Not claimed:** Play approval, guaranteed eligibility, or that the current
privacy policy is final (legal entity and grievance-officer placeholders remain).

## 8. What was verified

- **Android debug build:** JDK 17, Gradle 8.11.1, AGP 8.9.1, Kotlin 2.0.21,
  compile/target SDK 36. `:app:assembleDebug` produced a 10 MB
  `app-debug.apk` with `applicationId com.ledgerapp.sms`; `aapt2` confirms
  `targetSdkVersion 36` and only `RECEIVE_SMS` plus `INTERNET` as requested
  runtime permissions. `:app:testDebugUnitTest` ran **7/7** `SmsFilterTest`
  cases with no failures. The APK is debug-signed only.
- `node qa/sms-tests.cjs` — **157/157** checks: bank formats, English/Hindi/
  Hinglish, amount vs balance, OTP/promotion exclusion, unknown senders, refunds,
  internal transfers, confidence, matching, duplicates, idempotent retries,
  pairing/auth/pause/revoke, tenant triggers, AI hallucination guards, AI budget
  and payload minimisation, statement reuse, balanced journals, audit rows.
- `node qa/upi-tests.cjs` — **148/148** after the statement-reuse change
  (the expected schema version is now v8).
- `npx tsc --noEmit` and `npx next build` pass; the build emits `/sms` and
  `/sms/import`.
- v7→v8 migration on a copy of the real database: 146 transactions and 292
  journal lines before and after, debit = credit = ₹36,86,100.00, four SMS
  tables, seven tenant guards, automatic pre-upgrade backup. An earlier v6→v7
  run is recorded in the version history.
- Server-rendered check with a seeded session: `/sms` requires a session (307),
  renders the review queue, confidence and device list; `/sms/import` renders;
  `/privacy` includes the SMS section — 13/13 checks.
- Preview deployment succeeded and the environment is published; live checks
  report `schemaVersion: 8`, signed-out `/sms` and `/sms/import` redirect (307),
  the device endpoint returns 401 without a token, and an invalid pairing code
  returns 401 `invalidCode`. Production remains unpublished.
- **Not run:** any physical-device step. The detailed checklist is
  [the Android test plan](android-sms-test-plan.md).

## 9. Limitations and remaining approvals

- **No physical-device test, no release build and no Play review.** The debug
  APK compiles and its JVM filter tests pass, but nothing has run against a SIM,
  a carrier, multipart SMS, battery optimisation, Android 16 behaviour or a
  revoked permission on a real phone. Do not call the companion device-ready.
- No real bank SMS has been parsed; all fixtures are synthetic.
- AI remains disabled in preview/production. The request shape matches Freebuff's
  OpenAI-compatible API and the default model id is present in its live catalogue
  on 2026-12-04, but no completion has been made with a real key, so provider
  compatibility is not proven end-to-end.
- Google Play's SMS exception, Data safety form and final privacy policy are
  pending. Eligibility is a reviewable judgement, and the existence of the paste
  fallback is a plausible reviewer objection.
- Production is not deployed. Only the preview environment is updated.
- The companion does not read historical messages, so payments made before
  installation arrive through the statement import instead.
- Pairing was verified with an invalid code only; a full pair → permission →
  upload → review round trip needs a phone and has not been run.

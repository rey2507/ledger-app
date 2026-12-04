# Android SMS companion — physical-device test plan

Reproducible checklist for the native companion. **No step below has been run on
a physical device.** The only completed checks are the automated JVM tests and
the server-side suites listed under "Automated baseline".

Use synthetic messages only. The VPAs, account numbers, UTRs and names below are
invented; never send a real customer's bank SMS through a test device.

## Automated baseline (already run)

| Check | Command | Result |
|---|---|---|
| Android unit tests | `cd android && ./gradlew :app:testDebugUnitTest` | 7/7 passed |
| Debug APK | `cd android && ./gradlew :app:assembleDebug` | built, 10 MB, targetSdk 36 |
| SMS server suite | `node qa/sms-tests.cjs` | 157/157 passed |
| UPI/statement suite | `node qa/upi-tests.cjs` | 148/148 passed |
| Typecheck / web build | `npx tsc --noEmit && npx next build` | passed |

Artifact: `android/app/build/outputs/apk/debug/app-debug.apk`
(`applicationId com.ledgerapp.sms`, versionName 0.1.0, debug-signed only).

## Test environment

- One physical Android phone, Android 8.0–16, with an active SIM that can receive
  SMS. A second phone or the web browser signs in to Ledger App.
- Preview workspace: `https://payment-ledger-app-ndyeiw-preview.freebuff.site`.
- Two businesses (A and B) with at least one customer and one supplier each.
- Install with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.
- Capture logs with `adb logcat -s SmsReceiver UploadWorker` and the server's
  device row in `/sms`.

Emulator SMS injection (`adb emu sms send AD-HDFCBK "..."`) is useful for the
parser screens but is **not** a substitute for the carrier/SIM cases below.

## A. Pairing

| # | Step | Expected | Result |
|---|---|---|---|
| A1 | In Ledger App, open **Bank SMS** as owner/admin and choose **Add an Android phone** | 8-character code, 15-minute expiry shown | Not run |
| A2 | In the app, read the disclosure, tick the box, enter the workspace URL, code and label | Code is accepted; screen shows the business name and "permission: unknown" | Not run |
| A3 | Check `/sms` on the web | Device appears as `active` with its label; no SMS events yet | Not run |
| A4 | Reuse the same code on a second phone | Rejected (`invalidCode`), no second token | Not run |
| A5 | Wait 15 minutes and reuse a fresh code after expiry | Rejected (`expired`), device not activated | Not run |
| A6 | Kill and reopen the app | Still paired; token is not displayed anywhere | Not run |

## B. Disclosure and permission

| # | Step | Expected | Result |
|---|---|---|---|
| B1 | Fresh install, first screen | Full disclosure text and Hindi summary; **Continue** disabled until the checkbox is ticked | Not run |
| B2 | Pair, then accept the Android SMS prompt | `RECEIVE_SMS` only; home shows `granted`, tracking unpaused | Not run |
| B3 | Fresh install, deny the prompt | Home shows denied/paused; no crash; paste fallback `/sms/import` still works | Not run |
| B4 | Grant later from the app button | Permission state becomes `granted`; tracking resumes | Not run |
| B5 | Revoke SMS permission in Android Settings while the app is closed, then open it / let the worker run | Heartbeat reports `denied`; app pauses; no messages are queued | Not run |
| B6 | Confirm the app is not offered as a default SMS app | No `ROLE_SMS` request, no "set as default" prompt | Not run |
| B7 | Inspect merged manifest (`aapt2 dump badging`) | `RECEIVE_SMS` + `INTERNET`; no `READ_SMS`, `SEND_SMS`, contacts or location | Not run |

## C. Incoming bank credit

Send from a bank sender id (or use the emulator for the first pass):

```
AD-HDFCBK: Rs.2,500.00 credited to A/c XX1234 on 04-12-26 from RAVI KUMAR.
UTR 123456789012. Avl Bal Rs.18,400.00
```

Expected: one event, credit, ₹2,500.00, balance kept separate (₹18,400.00),
UTR stored, counterparty "Ravi Kumar". Unknown party → `needs_review`
(`no_party`), never auto-posted. After adding Ravi as a customer and re-sending
a *new* message with a new UTR and timestamp, it may become `proposed`; it is
still not posted until a person confirms.

## D. Outgoing bank debit

```
VM-ICICIB: INR 1,500.00 debited from A/c XX9876 to SUPPLIER CO on 04-12-26.
UPI Ref 666555444333.
```

Expected: debit, supplier-side review, `money_out`, UPI reference stored; the
customer list is not offered for a debit.

## E. OTP and promotional exclusion

| # | Message | Expected | Result |
|---|---|---|---|
| E1 | `AD-HDFCBK: OTP 998877 for a transaction of Rs 500.00. Do not share.` | Never queued or uploaded; no event | Not run |
| E2 | `AD-HDFCBK: Pre-approved loan of Rs 5,00,000. Apply now.` | Never queued (no credit/debit marker) | Not run |
| E3 | Personal 10-digit sender: `Rs 500.00 sent. See you tomorrow.` | Never queued (not a bank sender) | Not run |
| E4 | Balance-only: `Your A/c XX1111 balance is Rs 12,345.00` | Never queued (no direction) | Not run |
| E5 | Send a crafted OTP through the API/import path | Stored body is `[excluded:otp]`; no amount parsed | Not run |

## F. Duplicate notifications

| # | Step | Expected | Result |
|---|---|---|---|
| F1 | Send the exact same SMS twice (same timestamp if the tool allows) | One event; second is a duplicate, no second row | Not run |
| F2 | Send the same text again with a different timestamp/UTR | A new event is created but marked `duplicate` against the existing payment | Not run |
| F3 | Replay an upload batch after a timeout (disable network mid-request or repeat the batch key) | Same receipt returned; no additional events | Not run |

## G. Offline upload and retry

| # | Step | Expected | Result |
|---|---|---|---|
| G1 | Enable airplane mode, send a bank SMS | App queues it; status shows "waiting to upload"; no crash | Not run |
| G2 | Restore network | Worker uploads once, clears the queue, updates last sync | Not run |
| G3 | Force-stop the app before restoring network, then reopen | Queue survives (encrypted) and uploads | Not run |
| G4 | Revoke the device on the web while offline, then restore network | Upload gets 401; app pauses and records `revoked`; no retry loop | Not run |

## H. Device revocation and membership

| # | Step | Expected | Result |
|---|---|---|---|
| H1 | Web: revoke the device | Device leaves the active list; next upload 401; app pauses | Not run |
| H2 | Web: pause the device, send an SMS | Upload gets 409 `paused`; event is not stored | Not run |
| H3 | Remove the paired user from the business | Next upload 403 `membership`; no event stored | Not run |
| H4 | Re-pair after revocation | New code/token required; old token stays invalid | Not run |

## I. AI consent and revocation

Remote AI must stay **off** in preview/production for this test unless a key and
endpoint are configured deliberately; without configuration the app must behave
exactly as the deterministic path.

| # | Step | Expected | Result |
|---|---|---|---|
| I1 | Default state | Device shows AI off; `sms_events.ai_used = 0`; no provider request | Not run |
| I2 | Turn AI consent on, provider *not* configured | Ingest still works; `ai_used = 0`; no error shown to the phone | Not run |
| I3 | Configure provider and consent, send an ambiguous message | At most one capped call; only classification/note/name may change; amount/date unchanged | Not run |
| I4 | Turn consent off, send another ambiguous message | No further provider calls; deterministic result | Not run |
| I5 | Exceed the daily device or business cap | Requests stop; messages still ingest deterministically | Not run |
| I6 | Provider returns 500 / times out | Ingest succeeds; event stays for review; no retry storm | Not run |

## J. Statement reconciliation

| # | Step | Expected | Result |
|---|---|---|---|
| J1 | Confirm an SMS credit into a customer's bill | One posted `money_in`, evidence `bank_sms`/`documentary`/`needs_review` | Not run |
| J2 | Import a UPI statement containing the same credit (same amount/direction, reference within ±3 days) | No second transaction; existing entry becomes `matched` with authoritative statement evidence; SMS event `reconciled` | Not run |
| J3 | Import a statement with two plausible SMS candidates | Left for manual match; no guess | Not run |
| J4 | Re-import the same statement | Idempotent; still one transaction | Not run |

## K. Multiple businesses and tenant isolation

| # | Step | Expected | Result |
|---|---|---|---|
| K1 | Pair phone A to business A and phone B to business B | Each device appears only in its own workspace | Not run |
| K2 | Send SMS on phone A | Only business A sees the event; business B's queue and counts are unchanged | Not run |
| K3 | Use business A's token against business B's data (crafted request) | 401/403; no rows created | Not run |
| K4 | Attempt to insert an SMS event or AI counter with a foreign business id | Database trigger aborts | Not run |
| K5 | Switch active business in the web session | Devices, events and counts switch; no leakage | Not run |

## Sign-off

| Field | Value |
|---|---|
| Tester | |
| Device / Android version | |
| SIM / carrier | |
| APK SHA-256 | |
| Date | |
| Passed / failed steps | |
| Notes | |

Do not mark the companion production-ready until every row above is run on a
physical device, the Play SMS declaration is approved, and a release build is
signed and tested.

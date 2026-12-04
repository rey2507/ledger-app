# Ledger SMS companion (Android)

Native Android companion for Ledger App. It reads **new bank transaction SMS
only**, filters them on the phone, and uploads candidates to the existing web
application. All parsing, matching, confidence scoring and ledger writes happen
on the server; the phone has no authority over money.

This is not a Capacitor wrapper. The web app is untouched and keeps working
without the companion; the fallback is the paste page at `/sms/import`.

## Build status

**Debug build succeeded in this workspace** on 2026-12-04 with JDK 17, Gradle
8.11.1, AGP 8.9.1, Kotlin 2.0.21 and Android SDK 36:

```text
./gradlew :app:assembleDebug :app:testDebugUnitTest
BUILD SUCCESSFUL
app/build/outputs/apk/debug/app-debug.apk  (10 MB, debug-signed)
SmsFilterTest: 7 tests, 0 failures
```

**No physical-device test has been run.** The APK is debug-signed, and no
carrier, SIM, multipart-SMS, revocation or battery test has happened. Device
readiness is not claimed. The reproducible checklist is
[`docs/android-sms-test-plan.md`](../docs/android-sms-test-plan.md).

To rebuild:

```bash
cd android
./gradlew :app:assembleDebug     # APK at app/build/outputs/apk/debug/
./gradlew :app:testDebugUnitTest # Runs SmsFilterTest
```

`JAVA_HOME` must point at JDK 17 and `ANDROID_HOME` at an SDK containing
`platforms;android-36` and `build-tools;36.0.0`. The committed wrapper pins
Gradle 8.11.1; Android Studio can import `android/` directly.

Google Play now requires new apps and updates to target **API 36** (since
31 August 2026); this project targets 36.

## Permissions

| Permission | Why |
|---|---|
| `RECEIVE_SMS` | Read *new* bank transaction messages while the app is installed. |
| `INTERNET` | Upload candidate messages and heartbeat over HTTPS. |

WorkManager also merges non-sensitive framework permissions into the final
manifest (`WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `RECEIVE_BOOT_COMPLETED`,
`FOREGROUND_SERVICE`). They are not runtime-requested and do not read SMS.

Deliberately **not** requested:

- `READ_SMS` — no inbox access and no backfill.
- Default SMS handler role — not needed and not requested.
- Contacts, call log, location, storage, notification access.

The `SMS_RECEIVED` receiver is guarded by `android.permission.BROADCAST_SMS`
(a signature permission), so only the Android telephony stack can deliver a
message to it.

## How the data flows

1. `SmsReceiver` receives a new SMS, checks `RECEIVE_SMS` again, and drops OTPs,
   promotions, personal numbers and messages without an amount + credit/debit
   marker (`SmsFilter`).
2. Candidates are encrypted with an Android Keystore AES-GCM key and queued.
3. `UploadWorker` posts up to 50 at a time to `/api/sms/events` with the device
   token, exponential backoff and a stable batch key. Retries are idempotent.
4. The server classifies and parses deterministically, matches against this
   business's customers/suppliers/bills, scores confidence, detects duplicates
   and stores a proposal. **Nothing is posted.**
5. The owner reviews in `/sms`, chooses the person/bill, and only then is an
   entry created — with documentary bank-SMS evidence, never `matched`.
6. A later statement import reuses that entry and upgrades it to authoritative
   evidence instead of posting a second payment.

## Play Store requirements before release

1. **SMS-based money management exception.** Apply in Play Console → App content
   → Permissions declaration. The app must be the primary purpose of financial
   transaction management; this companion only prepares ledger entries.
2. A public privacy policy URL that states the SMS use, retention, deletion and
   no-advertising/no-training commitments (`/privacy` in the web app must be
   extended or a dedicated policy published).
3. Prominent disclosure **in the app** before the runtime permission dialog. The
   first screen is that disclosure; do not move the permission request earlier.
4. Data safety form: declare the SMS message content (financial), its purpose,
   encryption in transit and at rest, and the deletion path.
5. A real-device test matrix (Android 8–15, dual-SIM, multipart SMS) and a
   review build signed with the release key.
6. Google Play review approval. Until then, do not describe this as available on
   Play.

## Security notes

- Device tokens are stored only as SHA-256 hashes on the server.
- Pairing codes expire in 15 minutes and work once.
- A revoked device, a paused device or a removed membership is refused on the
  next upload.
- No client endpoint can write a transaction, set verification, or read another
  business's messages.
- `android:allowBackup="false"`; HTTPS-only (`usesCleartextTraffic="false"`).
- SMS content is not uploaded from OTP/promotional messages because it is never
  queued in the first place, and the server redacts them again defensively.

# Automatic Financial Data Acquisition — Implementation Plan

Date: 12 December 2026  
Status: **plan only. No code changed. Approval is required before any work starts.**

This plan inspects the existing acquisition architecture and proposes the order of work. It covers the eight priorities in the request. It separates work that needs no partner from work that needs a regulated or commercial agreement.

The companion audit [automatic-data-discovery-audit.md](automatic-data-discovery-audit.md) records what Android, Google Play, NPCI and the Account Aggregator ecosystem allow. This document turns those findings into work items.

---

## 1. Method

Inspected, read-only:

- `src/lib/sms/` — parser, matcher, duplicate logic, reconcile logic, device auth, ingest service, AI budget.
- `src/app/api/sms/` — pairing, upload and heartbeat endpoints.
- `src/lib/acquisition/` — registry, engine, store, adapters.
- `src/lib/upi/` — statement import, matching, `upi://` parsing, app handoff list.
- `android/` — manifest, receiver, filter, encrypted queue, upload worker.
- `docs/android-sms-companion.md`, `docs/acquisition-engine.md`, `docs/acquisition-phase2.md`.

Not done: no device run, no Play Console action, no provider sign-up, no partner contact, no code change.

Costs below are planning estimates in engineer-days. They are not quotes. Rupee figures come from published fee schedules and are marked as such.

---

## 2. Current architecture in one page

```
Bank SMS ──► Android receiver ──► on-device filter ──► encrypted queue
                                                        │ WorkManager (15 min + retry)
                                                        ▼
                                            POST /api/sms/events  (device token)
                                                        │
                          parse ─► match ─► duplicate check ─► sms_events row
                                                        │
                                              review on /sms (person confirms)
                                                        │
                                              posted transaction (needs_review)
                                                        │
                            statement import ─► reconcile by reference/amount ─► reconciled
```

The phone is a sensor. It has no write authority. The ledger is written only when a person confirms a proposal, or when a statement line is imported. This rule is correct and must stay.

Current state:

| Part | State |
|---|---|
| New-SMS capture | Built. `RECEIVE_SMS` only. No inbox, no backfill. |
| On-device filter | Built. Drops OTP, promotions, personal numbers. |
| Bank sender registry | Built. 21 sender ids and names. |
| Extraction | Built. Amount, direction, date, UTR/RRN, VPA, name, balance, confidence. |
| Matching | Built. VPA, alias, name, phone, open bills, payment requests. |
| Duplicate detection | Built, with gaps listed in §4.4. |
| Sync and auth | Built. Pairing code, device token, revocation, idempotent batch. |
| Statement reconciliation | Built for confirmed SMS entries only. |
| Notification listener | Not built. |
| Native UPI app discovery | Not built. The web app hardcodes 4 packages. |
| Account Aggregator | Not built. `needs_provider`. |
| Device test / Play approval | Not done. This is the main gate. |

---

## 3. Capability 1 — Automatic bank SMS detection and processing

**What exists.** A native Android companion with a manifest receiver for `SMS_RECEIVED`, a conservative on-device filter, an AES-GCM encrypted retry queue, WorkManager upload, and a server pipeline that parses, matches, checks duplicates and queues for review. Nothing posts without a person's confirmation. Evidence is marked `bank_sms` + `needs_review` + `documentary`.

**What is missing.**

1. No physical-device test. No release build. No Play review. The feature is not usable by a customer today.
2. No alert when a paired phone stops sending. A revoked permission or a killed app is visible on the dashboard only if someone looks.
3. No recovery for a missed message. The app reads new SMS only. A message that arrives while the app is force-stopped is lost until a statement import.
4. No monitoring of parse failures or new bank formats in production.

**Can it work automatically?** Yes, for new messages, after install and permission grant. It cannot see history. It cannot see messages that arrive while the app is force-stopped or the permission is off.

**Permissions.** `RECEIVE_SMS` (runtime, restricted group). `INTERNET`. WorkManager merges `WAKE_LOCK`, `ACCESS_NETWORK_STATE`, `RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`. No `READ_SMS`.

**Google Play.** SMS permission group is restricted. The app must be the default SMS handler or qualify for a reviewed exception. The money-management/financial-transaction exception is plausible here, but approval is not guaranteed. A Permissions Declaration, in-app disclosure before the prompt, matching privacy policy and a Data safety form are required. The paste fallback is a likely reviewer objection; the declaration must explain that automatic capture is the core purpose and pasting is the degraded path.

**Partners.** None.

**Development cost.** Device validation, fixes and submission package: about 5–8 days. Recurring: Play registration (one-time USD 25), plus normal server cost. No per-message fee.

**Security and privacy.** The phone sees bank alerts only. OTP and promotion bodies are replaced before storage. The device token is hashed at rest. The raw message is stored for review and can be deleted. Main risks: a stolen phone with the app unlocked, an over-broad sender filter, and Play rejection. No bank credential, PIN or OTP is ever collected.

**Recommendation.** Finish this first. It is the only free automatic source that works without a partner.

---

## 4. Capability 2 — Reliable detection of new incoming transaction messages

**What exists.** The receiver handles multipart SMS, groups PDUs by timestamp, builds a stable message id, checks permission and pause state, filters, queues, and schedules an upload. Retries are idempotent by message fingerprint and batch key.

**What is missing.**

1. **No detection of silence.** If the receiver is killed, the battery optimiser blocks it, or the permission is revoked, the server learns only from the next heartbeat, and only if the app runs. There is no "this phone has not reported for 24 hours" alert.
2. **No balance continuity check.** Each message can carry an available balance. The pipeline stores it but never uses it to detect a missing message. A gap between the previous balance, the amount and the new balance is direct evidence that an alert was missed.
3. **No OEM guidance.** Xiaomi, Oppo, Vivo and Samsung kill background receivers unless the user excludes the app. There is no onboarding step for this.
4. **No release channel.** Debug APK only.

**Can it work automatically?** Yes for delivery while the app is installed and permitted. Not guaranteed on aggressive OEM builds. Android gives no delivery guarantee for broadcast receivers.

**Permissions.** `RECEIVE_SMS`. Optionally `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is not recommended; guide the user through settings instead.

**Google Play.** Same SMS policy gate as capability 1. No additional permission.

**Partners.** None.

**Development cost.** Silence alert and heartbeat health: 2 days. Balance continuity check: 3–4 days (needs careful handling of multiple accounts and of SMS that omit the balance). OEM onboarding screen: 1–2 days. Recurring: none.

**Security and privacy.** A health alert must not expose message text in a notification. Use counts and device labels only.

**Recommendation.** Do this immediately after the device test. It turns "we hope messages arrive" into "we know when they do not".

---

## 5. Capability 3 — Bank identification and transaction extraction

**What exists.** A deterministic parser with a sender registry (HDFC, ICICI, SBI, Axis, Kotak, PNB, BoB, Canara, IDBI, Yes, IndusInd, RBL, Union, Central, IOB, Paytm, PhonePe, Amazon Pay, Airtel, Jupiter, Federal), English and Hindi direction words, separate amount and balance extraction, date/time with timezone, UTR/RRN, VPA and counterparty. Confidence is a sum of named facts. A parser version is stored on every event. 157 fixture checks pass.

**What is missing.**

1. **No real bank corpus.** All fixtures are synthetic. Real messages vary by circle, language, truncation and multipart split.
2. **Sender matching is regex-shaped, not a registry.** `^[A-Z]{2}-[A-Z0-9]{4,10}(-[A-Z])?$` and `^[A-Z]{4,10}$` accept non-bank senders that look like codes. That is a false-positive risk, not a data-loss risk, but it creates review noise.
3. **No unknown-format capture loop.** A parsed failure is stored, but there is no report that shows which senders and formats fail most.
4. **No amount-vs-balance confusion test against real traffic.** The parser separates them; only real messages prove it.
5. **Truncated or split messages** are handled by concatenation, but no fixture covers a 3-part message with the amount in part 1 and the balance in part 3.

**Can it work automatically?** Yes. Extraction is deterministic and offline. Ambiguity goes to review; it never guesses.

**Permissions.** None beyond SMS.

**Partners.** None.

**Development cost.** A redacted real-message corpus and corrections: 3–5 days per bank batch. A parse-failure report: 2 days. Recurring: none.

**Security and privacy.** Fixtures must be redacted: no real names, numbers, account digits or references. Store only what review needs. Keep `parser_version` so a later re-parse is possible.

**Recommendation.** Add a redacted corpus from the first pilot users, then fix formats by frequency. Do not add a language model to extraction; it is not needed and it would send financial text off-device.

---

## 6. Capability 4 — Automatic duplicate prevention and reconciliation

This is the most important correctness area, and it has real gaps.

**What exists.**

- Message-level idempotency: a SHA-256 fingerprint of sender, time and body, with a unique constraint and a race-safe fallback.
- Batch-level idempotency: `sms_sync_runs` returns the stored receipt for a repeated batch key.
- Cross-record duplicate suggestions: an existing transaction reference, a recorded SMS event with the same reference, a matched statement line, or amount + direction + date.
- Statement reconciliation: an imported line finds a **recorded** SMS transaction by reference, or by exact amount and direction inside a three-day window if it is the only candidate.
- Confirmation writes a linked transaction and an evidence row.

**What is missing.**

1. **No duplicate re-check at confirmation time.** `confirmSmsEvent` checks only whether the event already has a transaction. If a statement posted the same payment first, confirming the pending SMS event creates a second transaction. The duplicate check ran at ingest, not at the moment of posting.
2. **Pending SMS events are invisible to statement reconciliation.** `findSmsTransactionForStatement` requires `status = 'recorded'` and a non-null `transaction_id`. A statement line imported while the SMS event is still `proposed` or `needs_review` posts a new transaction, and the old event is left open.
3. **Repeats look like duplicates.** The event-level check is direction + amount + same date. Two genuine payments of ₹500 to different people on the same day collide. The transaction-level check also accepts the single amount-and-date candidate without a party match.
4. **No reversal/refund pairing.** A refund is sent to review as a separate item. Nothing links it to the original payment.
5. **No reconciliation queue.** Ambiguous cases are dropped from linking with no explicit "unmatched" list for a person to resolve.

**Can it work automatically?** Detection yes. Resolution must stay human for ambiguous cases. Automatic linking is safe only for an exact reference match.

**Permissions.** None.

**Google Play.** None.

**Partners.** None.

**Development cost.** Confirmation-time duplicate guard: 2 days. Pending-event statement linking: 2–3 days. Duplicate precision (definite vs likely, party-aware): 2–3 days. Refund pairing: 3–4 days. Unmatched queue: 2 days. Recurring: none.

**Security and privacy.** A wrong automatic link changes the books. Keep the rule: only a reference match links automatically. Everything else is a suggestion. Every link must write an audit row.

**Recommendation.** Fix items 1 and 2 before any pilot. They are silent double-entry bugs, and they are small.

---

## 7. Capability 5 — Safe synchronization with the backend

**What exists.** Pairing code (15 min, single use), device token `khsms.<id>.<secret>` with only the secret hash stored, per-request membership and permission re-check, pause/revoke, heartbeat with permission state, 50-message batches, 200-message hard cap, 400 KB body cap, exponential backoff, idempotent retry, tenant guards in the database.

**What is missing.**

1. **No queue-size cap on the phone.** A long offline period can grow the encrypted queue without a bound.
2. **No app attestation.** A copied token works from any client. Play Integrity would raise the bar.
3. **No replayed-request timestamp window.** TLS protects the token in transit, but a captured token can be reused until revoked.
4. **No organisation-level kill switch** for all devices at once.
5. **No sync observability** for the support team: per-device lag, last error class and pending count exist, but there is no alert.
6. **No backfill path** for messages received before pairing. This is a product gap, not a bug.

**Can it work automatically?** Yes. It already does, once paired.

**Permissions.** `INTERNET` on the phone; session role `transaction:write` on the web.

**Google Play.** Data safety declaration: Messages (SMS) and Financial info, encrypted in transit, deletable, not sold, not used for ads.

**Partners.** None.

**Development cost.** Queue cap and old-message trim: 1 day. Attestation: 3–5 days. Token expiry/rotation: 2 days. Alerting: 2 days. Recurring: none for the current stack; Play Integrity is free.

**Security and privacy.** The server must keep treating the phone as untrusted input. Validate every field, cap lengths, and never accept a device-sent status, amount or balance as authoritative. Current code does this; keep it in review checklists.

**Recommendation.** Add the queue cap and alerts now. Treat attestation as hardening, not a blocker.

---

## 8. Capability 6 — Payment notification access and Google Play policy

**What exists.** Nothing. The web app cannot read notifications, and the companion does not request access.

**What is needed.** A `NotificationListenerService` in the companion, declared with `BIND_NOTIFICATION_LISTENER_SERVICE`, plus a settings step where the user grants notification access. The service receives notifications from every app on the device. It can filter to a bank/UPI package allowlist on-device, but Android cannot scope the grant to those apps.

**Can it work automatically?** Yes, after a manual settings grant. It complements SMS: some banks post a notification and send no SMS, and UPI apps post payment confirmations before the bank SMS arrives. It is not a replacement. A notification exists only if that app is installed and running. A browser payment or a payment on another device produces nothing.

**Permissions.** `BIND_NOTIFICATION_LISTENER_SERVICE` (special access, granted in Settings). No runtime dialog.

**Google Play.** Notification access is sensitive. Play expects a genuine core feature, a clear in-app disclosure before sending the user to Settings, and a Data safety declaration. Google Play Protect treats notification-listener apps from outside Play as high-risk. Policy allows notification relay and aggregation use cases; harvesting financial data needs a strong, honest justification. Expect review questions, and do not promise approval.

**Partners.** None.

**Development cost.** Service, allowlist filter, encrypted queue reuse, dedupe against SMS, consent screen: 6–10 days, plus review time.

**Recurring cost.** None.

**Security and privacy.** Device-wide access is the main risk. The service can see OTPs and personal messages. Required controls: filter before storage, drop OTP and non-bank packages immediately, never store notification titles from other apps, never upload raw text that is not a bank alert, show the package allowlist to the user, and make the feature off by default. A breach here is worse than an SMS breach because the grant is broader.

**Recommendation.** Decide policy appetite before building. If approved, build it as an optional second sensor after the SMS path is live and stable. If Play review risk is unacceptable, skip it; do not hide it behind a different permission.

---

## 9. Capability 7 — Native Android UPI app discovery

**What exists.** The web app has an allowlist of four packages (`UPI_APPS` in `src/lib/upi/upi.ts`) and builds per-app intents with a Play Store fallback. It does not know which apps are installed. There is no `<queries>` element in the manifest.

**What is missing.** A `<queries>` declaration for `VIEW` with scheme `upi`, a `PackageManager.queryIntentActivities` call, and a way to pass the installed list to the payment handoff screen. The companion could expose it, or the web app could simply try the intent and fall back. The result is package names and labels only.

**Can it work automatically?** The query is immediate and free. It yields no financial data. It never lists UPI IDs or linked bank accounts. There is no Android API for those, and NPCI's `List Account` is PSP-only.

**Permissions.** None at runtime. Package visibility is declared, not granted. `QUERY_ALL_PACKAGES` is not needed and is restricted by Play.

**Google Play.** Targeted `<queries>` is allowed. Broad package visibility needs a declaration and is unnecessary here.

**Partners.** None.

**Development cost.** 1–2 days if done in the companion, 2–3 days if the result must reach the PWA through a deep link or a small native bridge.

**Recurring cost.** None.

**Security and privacy.** Low risk. Show only installed apps from the allowlist or from the `upi` intent filter. Never accept a package name from a URL without checking it.

**Recommendation.** Low priority. It improves handoff quality, not acquisition. Add it only after the SMS path is approved, and describe it as "open your UPI app", never as "discovery".

---

## 10. Capability 8 — Account Aggregator integration

**What exists.** A registry entry only: `account_aggregator`, `implemented: false`, `needs_provider`, no Connect button, no credentials, no flow.

**What is missing.** Everything: FIU eligibility or a regulated FIU partner, AA agreement, consent artefact and purpose code, consent UI, callback handling, fetch and storage of statement data, consent revocation, audit, fee handling, and a data-retention policy.

**Can it work automatically?** Yes, after one-time consent. It is the only sanctioned way to fetch bank statements automatically across banks. It is also the only route that gives authoritative statement data without the user downloading a file.

**Permissions.** None on Android. The user approves consent in the AA app or AA consent screen, with OTP.

**Google Play.** No special Android permission. Financial features declaration may apply. Data safety must cover financial data.

**Partners.** Required. Only entities regulated by RBI, SEBI, IRDAI or PFRDA can be an FIU. A non-regulated app must partner with a regulated FIU. A TSP can build the technology but does not confer eligibility. AA sandboxes (Finvu, OneMoney, Setu, Anumati/Perfios, Protean, NADL, Saafe, INK) are free for testing; production needs commercial agreements.

**Development cost.** Integration with a TSP/AA: roughly 6–10 weeks, plus legal and compliance work. This is not a small task.

**Recurring cost.** Published ecosystem fees from 1 December 2026 are per successful fetch: about ₹8.64–₹9.60 for a 13-month packet, ₹0.96–₹1.01 for one month, ₹0.20 for a day or profile packet, plus GST and TSP/AA commercial fees. Cost scales with users and refresh frequency.

**Security and privacy.** Highest sensitivity in this plan. Consent must be purpose-bound, time-limited and revocable. Store the consent artefact, not bank credentials. Never fetch more than the stated purpose. Support deletion. The app must never hold a bank password, PIN or OTP.

**Recommendation.** Do not start until the free path is live and there is evidence that users want automatic bank feeds enough to justify the fees. Start with a conversation with one AA/TSP about FIU partnership, not with code.

---

## 11. Prioritized roadmap

### Phase 0 — Make the existing SMS path real (immediate, no partner, no new permission)

| # | Work | Effort | Gate |
|---|---|---|---|
| 0.1 | Physical-device test matrix: pair, permission grant/deny/revoke, multipart SMS, reboot, battery saver, airplane mode, OEM kill, duplicate retry | 3–5 d | Needs a phone and a SIM |
| 0.2 | Release build, signing, privacy policy match, Data safety form, Permissions Declaration, demo recording, submit | 3–5 d | Play review |
| 0.3 | Confirmation-time duplicate guard (re-check before posting) | 2 d | None |
| 0.4 | Link pending SMS events to imported statement lines | 2–3 d | None |
| 0.5 | Duplicate precision: reference vs amount-and-date, party-aware, keep genuine repeats | 2–3 d | None |
| 0.6 | Device health: silence alert, revoked-permission alert, per-device lag | 2 d | None |
| 0.7 | Queue cap on the phone and trim of old queued messages | 1 d | None |
| 0.8 | Balance continuity check for missed messages | 3–4 d | None |

Exit criteria for Phase 0: a real bank SMS on a real phone becomes a reviewed proposal; a repeated message creates no duplicate; a statement import links to the SMS entry; a silent phone raises an alert.

### Phase 1 — Coverage and confidence (free, development)

| # | Work | Effort |
|---|---|---|
| 1.1 | Redacted real-message corpus, top 6 banks, English + Hindi | 5–8 d |
| 1.2 | Parse-failure report and sender-format review | 2 d |
| 1.3 | Refund/reversal pairing | 3–4 d |
| 1.4 | Unmatched reconciliation queue | 2 d |
| 1.5 | Sync hardening: token rotation, org kill switch, attestation (optional) | 3–5 d |

### Phase 2 — Second sensor (free, policy risk)

| # | Work | Effort |
|---|---|---|
| 2.1 | Policy decision and written justification for notification access | 1 d |
| 2.2 | `NotificationListenerService`, bank/UPI allowlist, OTP exclusion, queue reuse, SMS dedupe | 6–10 d |
| 2.3 | Separate consent screen and Data safety update | 1–2 d |
| 2.4 | Play review | External |

Do not start Phase 2 before Phase 0 exits. A second sensor does not fix an unapproved first sensor.

### Phase 3 — Handoff quality (free, small)

| # | Work | Effort |
|---|---|---|
| 3.1 | `<queries>` for the `upi` scheme and an installed-app list | 1–2 d |
| 3.2 | Show installed apps only in the payment handoff | 1 d |

### Phase 4 — Regulated feed (partner, paid)

| # | Work | Effort |
|---|---|---|
| 4.1 | FIU eligibility review or partner shortlist | 1–2 weeks, legal |
| 4.2 | AA sandbox: consent, fetch, normalise into `statement_lines`, revoke | 6–10 weeks |
| 4.3 | Production agreement, fee model, DPDP consent records | Commercial |

### Not in this plan

- Accessibility services, screen scraping, root, or bank-app automation.
- `READ_SMS` inbox backfill.
- `QUERY_ALL_PACKAGES`.
- Reading UPI app databases or transaction history.
- Automatic posting without a person's confirmation.
- Email mailbox access or WhatsApp Business (separate provider work; not requested here).
- PSP settlement integration (only if collection volume later justifies it).

---

## 12. Immediate vs partnership

| Category | Items |
|---|---|
| **Free, can start now** | Phase 0 items 0.3–0.8; Phase 3; Phase 1 |
| **Free, needs a device or an external review** | Phase 0.1 (phone), 0.2 (Play), Phase 2 (Play) |
| **Free but sensitive** | Notification listener |
| **Needs a commercial partner** | PSP settlement (later, optional) |
| **Needs a regulated partner** | Account Aggregator FIU |
| **Unavailable** | UPI ID/account discovery, UPI app history, bank-app data |

---

## 13. Risks

1. **Play rejection of `RECEIVE_SMS`.** The whole free automatic path depends on it. Mitigation: accurate declaration, honest fallback story, and a product that still works by statement import.
2. **Silent duplicate posting.** Items 0.3 and 0.4 are correctness bugs, not features. Fix them before a pilot.
3. **False duplicates on genuine repeat payments.** A merchant can receive the same amount twice. Current logic can call the second one a duplicate. Fix with party-aware and reference-first logic.
4. **OEM background killing.** Users will report missing messages. Balance continuity and the silence alert are the answer.
5. **Notification listener scope.** A device-wide grant is a large privacy promise. If the team cannot support the controls, do not ship it.
6. **AA cost and eligibility.** Per-fetch fees and a regulated partner make this a business decision, not an engineering one.

---

## 14. Decisions needed before work starts

1. Approve Phase 0 as the first batch, or change the order.
2. Confirm a physical Android phone with an Indian SIM is available for testing.
3. Confirm who owns the Play Console submission and the privacy-policy text.
4. Decide whether notification access is acceptable in principle (Phase 2 go/no-go).
5. Decide whether to explore an FIU partnership now or after the free path is live.

No code will change until these are answered.

---

## 15. Verification statement

This plan comes from reading the current source, schema, Android module and existing docs. No source, schema, dependency or configuration file was changed. No app was built, installed or deployed. No service was registered and no partner was contacted.

The device, Play, NPCI and Account Aggregator statements rest on public documentation and on the earlier audit. They were not verified on a live device, a live Play Console, or a live provider API.

### Key sources

- Google Play SMS/Call Log policy: https://support.google.com/googleplay/android-developer/answer/10208820
- Google Play personal and sensitive data policy: https://support.google.com/googleplay/android-developer/answer/18977446
- Play Protect sensitive-permission guidance (notification listener): https://developers.google.com/android/play-protect/warning-dev-guidance
- Android `NotificationListenerService`: https://developer.android.com/reference/android/service/notification/NotificationListenerService
- Android package visibility: https://developer.android.com/training/package-visibility/declaring
- RBI Account Aggregator directions: https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12936
- Sahamati FIP/FIU eligibility: https://sahamati.org.in/fip-fiu-in-account-aggregators-ecosystem
- Sahamati fee schedule: https://sahamati.org.in/schedule-of-fees/
- NPCI UPI circular (List Account is PSP-only): https://www.npci.org.in/uploads/UPI_Consolidated_Circular_0641e910f7.pdf

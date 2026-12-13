# Phone-first authentication

Indian mobile number (+91) is the account identifier. OTP over SMS is the
baseline. Truecaller is an optional accelerator behind the same interface, and
is never required.

## 1. Flow

```
/login            +91 number  ─────────────► startOtp()  → challenge (HMAC stored)
/login/code       6-digit code ────────────► verifyChallenge() → resolveAccount() → session
                  (Truecaller button, only when configured)
/welcome          name, business name, language (all optional, skippable)
```

A sign-in code is sent only to a number that already belongs to an account.
`startOtp` normalizes the number and looks it up in `phone_identities` on the
server. An unregistered number gets the same challenge, the same code screen,
the same five-minute expiry and the same "that code is not correct" answer, but
the challenge is written with delivery switched off: no SMS is dispatched and
the public response cannot be used to learn which numbers are registered.

A verified sign-in code never creates an account. `resolveAccount` runs with
`create: false` for OTP, so the second gate also refuses if an identity
disappeared between issuing and verifying. The remaining account-creating path
is Truecaller's first verification, unchanged, where the unique index on
`phone_identities.phone_e164` is the duplicate-account guard and a race between
two signups leaves exactly one account.

There is no separate self-serve sign-up screen: a new business is created by a
Truecaller first verification (or by the operator), and an existing email /
password account can attach a phone from Settings. A dedicated sign-up flow is a
product decision that has not been built.

Multi-tenancy and roles are unchanged: a session resolves a membership, and
every action re-checks the role. Existing email/password accounts still work at
`/login/password`.

## 2. Providers

### OTP SMS (India)

Every SMS sender must complete DLT registration before an operator will deliver
anything: Principal Entity registration, an assigned 6-character header, and a
registered content template (TRAI, TCCCPR 2018). A provider accepts the API call
without these and the message is silently dropped, so `configured` checks the
DLT values as well as the API key.

| Provider | Published India price (2026) | Notes |
| --- | --- | --- |
| MSG91 | ₹0.25 (5k) → ₹0.18 (30k) → ₹0.16 (9.6L) | default; SendOTP API, template + header parameters |
| 2Factor | ₹0.165–0.18 per delivered OTP | OTP-focused, voice fallback, DND delivery |
| Kaleyra | ~₹0.18, quote-based | `template_id` mandatory for India |
| Gupshup | quote-based | — |
| Twilio | $0.0832 (≈₹7.9) international route | works, but ~30× the domestic price |

Prices exclude 18% GST. The real cost per login is higher than per message
because of resends — the resend cooldown (60 s) and per-number cap (5/hour)
exist partly for that reason.

Chosen default: **MSG91**, because it publishes Indian per-message pricing, has a
dedicated OTP API with template/header support, and is the cheapest credible
route at small volume. Swappable through `KHATA_SMS_PROVIDER=twilio`.

### Truecaller

Truecaller's mobile-website product has no JavaScript bundle. It is a custom
scheme deep link (`truecallersdk://truesdk/web_verify`) carrying a partner key
and a `requestNonce`, followed by a **POST callback** from Truecaller's servers
and a server-side profile fetch with the returned access token. It is Android
browsers only, and a partner key bound to the domain and callback URL is
required; there is no self-serve credential.

The full verified contract, including what Truecaller does *not* document, is in
[`truecaller-integration.md`](./truecaller-integration.md). What matters here:

- `TRUECALLER_PARTNER_KEY` is the only switch. Without it
  `truecallerStatus().available` is false, the button is not rendered anywhere,
  and OTP is the only path. There is no exchange URL to configure: the profile
  endpoint arrives in each callback and is validated against `*.truecaller.com`.
- The callback is server-to-server, so the browser that started the flow is
  bound to the request by a separate HttpOnly cookie (`khata_tc`); only that
  browser can turn a completed verification into a session, once.
- The number is read only from Truecaller's profile API response, never from a
  client-supplied field. A Truecaller display name is not stored at all, so it
  can never be mistaken for verified business information.

**Not verified:** no partner key exists for this deployment, so no real approval
has ever run. The deep-link, callback, replay, expiry and session paths are
tested locally; the button stays hidden rather than pretending to work.

## 3. Security model

- **OTP storage:** never plaintext. `HMAC-SHA256(pepper, salt:code)` with a
  per-challenge salt and a server pepper (`KHATA_OTP_PEPPER`, ≥16 chars; absent
  in production the endpoint refuses instead of using a default). 6 digits,
  5-minute expiry, single use, 5 attempts.
- **Attempt accounting:** the counter is incremented atomically *before* the
  comparison, only while the challenge is open, so a parallel burst cannot
  exceed the cap. Comparison is constant time.
- **Abuse limits:** DB-backed counters (`auth_throttle`) — 1 send/60 s per
  number, 5 sends/hour per number, 20/hour per IP, verify-failure cap per IP. An
  in-memory limiter would be per-isolate on Workers and therefore useless.
- **Resend:** issues a fresh challenge and the code screen switches to that new
  challenge id, so the newly sent code is the one that verifies. The 60-second
  cooldown and hourly caps above are the only limits on repeat sends.
- **Delivery wording:** every OTP screen shows one sentence on failure —
  "We couldn't send your verification code right now. Please try again shortly."
  — and the provider name, missing variables and HTTP status stay in the server
  log (`otp.sms_unavailable`). No "code sent" state is shown; the code screen
  says only that a code is on its way *if* the number is registered.
- **Eligibility:** a sign-in code is only dispatched when the normalized number
  has a `phone_identities` row. The check is server-side; nothing the browser
  sends is treated as proof of ownership. Phone change and recovery are the two
  flows allowed to verify a number that is not an account identifier yet.
- **Enumeration:** registered and unregistered numbers get the same accepted
  response, challenge id shape, provider name, expiry and failure text, while
  only a registered number is handed to the provider. Recovery likewise writes
  its request before sending anything, so its response does not depend on the
  old number having an account.
- **Sessions:** opaque random token in an httpOnly, SameSite=Lax, Secure cookie;
  only its SHA-256 is stored. Sessions are listed in Settings with device label,
  IP and last seen, and revoking one deletes the row (scoped to the owner).
- **SIM loss / recovery:** two factors — a printed one-time recovery code
  (HMAC-stored, 10 per account) and control of a *new* number (OTP). Recovery
  moves the identity, revokes every session, and writes an audit event. The old
  number is never contacted because it is gone.
- **Phone change (signed in):** OTP on the new number, identity replaced in one
  batch with revoking all other sessions. A database trigger forbids reassigning
  an identity by UPDATE, so a takeover cannot rewrite history silently.
- **Auditability:** sign-in (with method and whether the account was new),
  phone change, recovery, recovery-code issuance, onboarding — all in
  `audit_events`, scoped to the tenant.
- **Tenant isolation:** unchanged and enforced by membership checks plus the
  existing schema triggers.

## 4. Configuration

| Variable | Purpose |
| --- | --- |
| `KHATA_OTP_PEPPER` | **required in production**; keys the OTP and recovery hashes. It is separate from the SMS settings: without it no OTP hash can be built, so phone sign-in cannot run at all |
| `KHATA_SMS_PROVIDER` | `msg91` (default), `twilio`, `console` |
| `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID` | MSG91 SendOTP (v5). These two are the whole MSG91 configuration |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Twilio |
| `TRUECALLER_PARTNER_KEY`, `TRUECALLER_PARTNER_NAME` | optional one-tap (Web app key) |
| `KHATA_ALLOW_CONSOLE_SMS=1` | development only: write codes to `.logs/otp-dev.txt` (0600) |

### 4.1 MSG91 and DLT: which identifier lives where

Five identifiers exist for an Indian OTP. Only two of them are read by this
app; the other three are set in the MSG91 dashboard.

| Identifier | What it is | Where it is set |
| --- | --- | --- |
| MSG91 auth key | The account API key. Sent as the `authkey` header | `MSG91_AUTH_KEY` |
| MSG91 OTP template id | The MSG91 template that holds the message text. Sent as `template_id` | `MSG91_OTP_TEMPLATE_ID` |
| DLT Principal Entity ID | The operator registration of the business as a sender | MSG91 dashboard, Sender ID section |
| Approved DLT sender/header | The 6-character header the operator approved | MSG91 dashboard, mapped to the Sender ID |
| DLT content template id | The operator-approved message template | MSG91 dashboard, on the OTP template |

The v5 SendOTP call is
`POST https://control.msg91.com/api/v5/otp?template_id=…&mobile=91…&otp=…&otp_expiry=5&realTimeResponse=1`
with the `authkey` and `content-type: application/json` headers. The documented
contract has no `sender` and no `DLT_TE_ID` parameter, so the app sends neither:
the OTP template carries the DLT content template id and picks the sender, and
the header and Principal Entity ID are mapped to the MSG91 account.

A send counts as delivered only when the body says so. MSG91 answers most
refusals with HTTP 200 and `{"type":"error",…}`, so the response body is
parsed and must hold a non-error object; anything else throws, the challenge is
burned, and the browser sees only the single delivery sentence.

Without the DLT registration no code reaches the number, even with both
variables correct. That step is the customer's and cannot be done in code.

## 5. What has been verified, and what has not

Verified on the Node preview (real browser, Chromium):

- `+91` entry → OTP challenge → 6-digit verification → dashboard, for a number
  that already had an account.
- Welcome screen updated the person's name, renamed the business, switched the
  interface to Hindi, and the dashboard rendered in Hindi.
- Duplicate number rejected by the unique index.
- OTP challenge stored hashed, consumed after one successful attempt.
- `qa/otp-login-tests.cjs` — 43/43: an existing account signs in and gets a
  session; an unregistered number gets the same response, no SMS, no account
  and no usable code; provider-missing, invalid-number, repeat, concurrent,
  expired and reused-code cases; the single customer-facing delivery sentence
  in both locales, with no provider or deployment wording; Truecaller/OTP
  fallback.

Truecaller, server side only (dummy local key, no real credential):

- The documented deep link is built with the right nonce, locale, `ttl` and
  `skipOption`; the button renders only on Android and only when a key exists.
- `qa/truecaller-flow.cjs` — 32/32: callback handshake/rejection/expiry, SSRF
  refusal, replay refusal, browser binding, single-use claim, session issuance,
  one account per number, `method:"truecaller"` audit.
- A bogus token was rejected by Truecaller's **real** profile API (HTTP 401).

Not verified:

- A real Truecaller consent sheet, approval and callback on a deployed origin.
- Real SMS delivery (no provider credentials; the development sender was used).
  The published preview has no MSG91 variables, so `/login` shows the
  single friendly delivery message; see section 4 for the two names.
- Truecaller one-tap with a real partner key on a physical Android device — the
  remaining gate, not something a mock can stand in for.
- Recovery, phone change and device revocation were implemented and type-check
  clean, but not exercised end to end in a browser.
- The published D1 deployment has **not** been redeployed with schema v5; it
  still serves the previous build. A deploy will run the additive v5 DDL once
  and set `schema_meta` to 5. `/login` will honestly report that SMS is not
  configured until provider secrets are set, and will show no Truecaller button
  until `TRUECALLER_PARTNER_KEY` is present on that environment.

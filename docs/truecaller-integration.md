# Truecaller one-tap on mobile web — protocol, implementation and status

**Status: implemented to Truecaller's documented protocol and exercised by real
approvals on a physical Android device (4–5 December 2026).** The deep link, the
`flow_invoked` handshake, the callback, Truecaller's profile API and the browser
reconciliation all work end to end against the live service. The one thing that
has never completed is a phone list this code could read — the third failure,
diagnosed from reference `f17b9287d69a`, is in §2.5.

The browser side (deep link, platform gating, polling, fallback) and the server
side (callback, profile fetch, replay/single-use state machine, session
issuance) are written and tested locally. What has *not* happened is a real
approval in the Truecaller app: that needs a partner key bound to this domain
and a physical Android device with Truecaller installed and signed in. Until
then the button stays hidden whenever `TRUECALLER_PARTNER_KEY` is unset, and
phone + OTP remains the shipped login.

Nothing here is simulated. There is no mock Truecaller endpoint and no
"always succeeds" branch.

---

## 1. The protocol, as documented

Source: `docs.truecaller.com/truecaller-sdk/mobile-websites/*` (read December
2026). Truecaller publishes no JavaScript SDK bundle for this product: the
"SDK" is a custom-scheme deep link plus a server callback.

### 1.1 Partner key

Created in the Truecaller developer console (**Add application → type Web**) with
three values that are bound together:

- app name (shown on the consent sheet),
- the website's domain,
- an **HTTPS** callback URL on the backend.

There is no self-serve signup and no anonymous mode.

### 1.2 Invocation (browser → Truecaller app)

```text
truecallersdk://truesdk/web_verify
  ?type=btmsheet
  &requestNonce=<8–64 char URL-safe unique id>
  &partnerKey=<app key>
  &partnerName=<app name>
  &lang=<locale>
  &privacyUrl=<optional, URL-encoded>
  &termsUrl=<optional, URL-encoded>
  &loginPrefix=getstarted
  &loginSuffix=loginsignup
  &ctaPrefix=continuewith
  &skipOption=useanothermethod
  &ttl=<milliseconds, minimum 8000>
```

Invoked with `window.location = "<deep link>"`. If the Truecaller app is absent,
nothing happens — the documented detection is `document.hasFocus()` about 600 ms
after the invocation: the sheet takes focus away, an absent app does not.

`requestNonce` is the only correlation handle. It must be unique per request,
8–64 characters, URL-safe.

Platform limit: **mobile browsers on Android only**. iOS and desktop are not
supported, so Ledger App does not render the button there.

### 1.3 Callback (Truecaller → our backend)

`POST` to the registered callback URL. Three documented shapes:

| Event | Body |
| --- | --- |
| Consent granted | `{"requestId":"…","accessToken":"…","endpoint":"profile4-noneu.truecaller.com/v1/default"}` |
| Consent refused | `{"requestId":"…","status":"user_rejected"}` (older integrations also send `flow_rejected`) |
| Sheet opened (handshake) | `{"requestId":"…","status":"flow_invoked"}` |

**`endpoint` has no scheme.** Truecaller's sample payloads, its curl example
and its testing guide all show a bare `profile4-noneu.truecaller.com/…`. Treating
it as a URL without adding `https://` first is what broke real approvals
(see §2.2); a scheme-less value is now normalised, a value that declares a scheme
is validated as written (so `http://` is still refused).

Constraints from the docs: HTTPS, respond within **3 seconds**, access token
**TTL 10 minutes**, and the callback is "async" — Truecaller only needs the
message accepted.

### 1.4 The number is not in the callback

The verified number comes from a second, server-side call:

```text
GET https://<endpoint from the callback>     # the callback's endpoint has no scheme
Authorization: Bearer <accessToken>
Cache-Control: no-cache
```

Response fields used: `phoneNumbers` (e.g. `["919999999999"]`, country code, no
`+`). The token is valid for 60 minutes for this call. The profile also carries
`name`, `addresses`, `onlineIdentities` and more — **Ledger App reads only the phone
number** (data minimisation, and a Truecaller name is not a verified business
identity).

### 1.5 Browser reconciliation

The callback is server-to-server, so the browser tab cannot be given a session by
it. Truecaller documents three options: long polling, periodic polling, or a
WebSocket. Its own recommendation is **five cycles at three seconds**.

Ledger App uses polling for ten cycles (30 s) so the user has time to read the sheet,
with a visible loader and an immediate "use OTP" escape.

### 1.6 Callback authenticity — what is *not* documented

Truecaller documents no signature, HMAC, shared secret or source-IP allowlist on
the web callback. Anything invented to "verify" it would be theatre, so Ledger App
does not pretend:

- **No forged identity is possible.** The callback carries a token, not a phone
  number. A number is only ever read from `truecaller.com` with a token that
  Truecaller issued. An attacker who knows a live `requestNonce` can mark that
  request failed, but cannot make a phone number appear.
- **Replay is refused.** The SHA-256 of the access token is `UNIQUE` in
  `truecaller_requests` and is written in the same conditional UPDATE that moves
  the request from `pending` to `exchanging`. A second callback with the same
  token cannot claim any request.
- **Guessing is impractical.** The nonce is 24 random bytes (192 bits,
  base64url), never sequential and never derived from a phone number.
- **Expiry is enforced** at 10 minutes, matching the token TTL. An expired
  request cannot be completed or claimed.
- **SSRF is blocked.** `endpoint` arrives in the callback body, so it is
  attacker-controlled. Only `https://` URLs whose host is `truecaller.com` or a
  subdomain of it are fetched; credentials in the URL are rejected.
- **State transitions are conditional** (`WHERE status = 'pending'` etc.), so
  out-of-order, duplicated or late callbacks cannot overwrite a finished
  verification.

Residual risk, stated plainly: someone who learns a live nonce *and* has their
own Truecaller account could attach their own verified number to that request.
The victim's browser would then sign in to the attacker's Ledger App account — which
exposes nothing of the victim's books, because a brand-new account is empty and
the victim's existing account is untouched. The nonce is only disclosed to the
Truecaller app through the deep link, the request lives 10 minutes, and the
binding cookie is `SameSite=Lax`. This is documented rather than hidden; closing
it fully would require a callback signature Truecaller does not offer.

---

## 2. What Ledger App implements

| Piece | Where | State |
| --- | --- | --- |
| Deep link with documented parameters | `truecaller.ts` (`buildDeepLink`) → `POST /login/truecaller/start` | Implemented |
| Android-only button, hidden unless configured | `components/truecaller-button.tsx`, gated by `truecallerStatus().available` | Implemented |
| Absent-app / no-action detection | `document.hasFocus()` after 600 ms | Implemented |
| POST callback, 3-second budget | `POST /login/truecaller/callback` | Implemented |
| Handshake, rejection, invalid shapes | same route | Implemented |
| Profile fetch with Bearer token + host allowlist | `truecaller.ts` (`fetchTruecallerProfile`) | Implemented |
| Scheme-less `endpoint` normalised before validation | `truecaller.ts` (`truecallerEndpoint`) | Implemented (§2.2) |
| Structured stage failure codes (`callback.*`, `profile.*`) | `truecaller.ts` (`TruecallerFailureCode`) | Implemented (§2.2) |
| Exactly one verified Indian number required | `verifiedPhoneFromProfile` (discriminated result) | Implemented (§2.4) |
| Ambiguous profile: the person chooses, masked | `POST /login/truecaller/choose` | Implemented (§2.4) |
| Request reference written at creation | `truecaller_request_state.request_ref` | Implemented (§2.4) |
| Replay guard (`access_token_hash UNIQUE`) | `truecaller_requests` + conditional update | Implemented |
| 10-minute expiry, state machine | `truecaller_requests.status` | Implemented |
| Browser binding (HttpOnly `khata_tc`, SHA-256 stored) | start + status routes | Implemented |
| Polling + session issuance, single use | `GET /login/truecaller/status` | Implemented |
| Poll rate limit (240 / 5 min per address) | `status/route.ts` → `consume` | Implemented |
| Callback body cap (64 KiB, enforced while streaming) | `callback/route.ts` (`readBounded`) | Implemented |
| `next` open-redirect guard | `lib/auth/safe-path.ts` | Implemented |
| Same account resolution as OTP | `service.ts` → `issueSignIn(..., "truecaller")` | Implemented |
| Audit with the real method | `audit_events.detail_json.method = "truecaller"` | Implemented |
| Duplicate-account guard | `phone_identities.phone_e164 UNIQUE` | Implemented |
| **Real approval in the Truecaller app** | — | **Not performed: no key, no device** |

The browser binding deserves a sentence: the nonce is sent to the Truecaller app,
so it is not a secret from that app. The browser that started the flow also holds
a separate 32-byte random value in an HttpOnly cookie; only its SHA-256 is
stored. A completed request can be claimed only by a client presenting that
cookie, atomically (`WHERE status='verified'`), so one approval yields at most one
session, and a stolen `requestId` is not a login.

No Truecaller name, address, e-mail, avatar or token is stored. Only the verified
E.164 number and non-personal state-machine timestamps.

### 2.1 Hardening pass — 4 December 2026

A security review of this implementation found three real defects. All three are
fixed and each has a regression check in `qa/truecaller-flow.cjs`.

1. **Open redirect through `next` (all sign-in methods, not just Truecaller).**
   The guard rejected `//host` but not control characters. A URL parser strips
   ASCII tab/CR/LF *before* parsing, so `/	/evil.com` becomes `//evil.com` and
   resolves to another site. Because the value ends up in `redirect()` and in
   `window.location.assign()`, a crafted login link could bounce a user off-site
   immediately after a successful sign-in — a phishing primitive with a real
   domain in the address bar. The fix is one shared validator
   (`src/lib/auth/safe-path.ts`) used by the OTP, password and Truecaller paths,
   which rejects tab/CR/LF/NUL/DEL and backslashes as well as `//`.
2. **Unbounded callback body.** The limit trusted `content-length`, which a
   chunked request does not send and any client can lie about. The route now caps
   while reading and drops the stream at 64 KiB, so an oversized body is never
   buffered or parsed.
3. **Unthrottled polling.** `GET /login/truecaller/status` cost a database read
   per call with no limit. It now shares the persisted `auth_throttle` limiter at
   240 requests per 5 minutes per address — far above one flow's ten polls, and
   high enough that several people behind one office NAT are not affected.

Reviewed and left unchanged, with the reasoning: the callback is server-to-server
and cannot issue a session (proven below — it sets no cookie); browser binding is
timing-safe and single-use; the profile endpoint is restricted to https on
`truecaller.com` / `*.truecaller.com` with credentials rejected; exactly one
Indian number is required; `access_token_hash` is UNIQUE; account resolution is
the same function OTP uses, so a number cannot acquire a second account.

### 2.2 Root cause of the first real-device failure — 4 December 2026

A real Android user approved the sheet and was told "Truecaller could not
confirm the number". The partner key, the deployment and the Deep link were all
fine: Truecaller's callback arrived carrying a valid access token, and Ledger App
threw it away before using it.

The callback payload's `endpoint` is documented as
`profile4-noneu.truecaller.com/v1/default` — **no scheme**. The validator did
`new URL(raw)`, which throws `TypeError` for a bare host, so every real approval
landed in the "invalid callback shape" branch: the request was marked `failed`
without the access token ever being claimed or the profile ever requested. The
browser's poll then showed the generic failure, which is exactly the message the
user saw.

The automated harness had not caught it because it always posted
`https://profile4-noneu.truecaller.com/v1/default` — a shape the integration
authored, not the one Truecaller sends. That is now fixed in the harness too.

Fix, and the diagnostics that make the next failure legible:

- a scheme-less `endpoint` is normalised to `https://` before validation. An
  `endpoint` that already declares a scheme is validated unchanged, so `http://`
  is still refused rather than silently upgraded;
- whitespace, backslashes and a leading `/` are refused, and the host allowlist
  (exactly `truecaller.com` or `*.truecaller.com`, no userinfo) is unchanged. The
  SSRF surface is therefore no wider than before;
- the two halves of the payload are diagnosed separately
  (`callback.missing_token` vs `callback.endpoint_untrusted`) instead of one
  opaque code;
- every stage now writes a namespaced code into
  `truecaller_requests.failure_reason` and one JSON log line
  (`{"evt":"truecaller.failure","code":…,"nonceHash":…,"httpStatus":…}`). The
  codes are `callback.payload_invalid`, `callback.unknown_request`,
  `callback.expired`, `callback.missing_token`, `callback.endpoint_untrusted`,
  `callback.token_replayed`, `callback.not_pending`, `profile.unreachable`,
  `profile.http_<status>`, `profile.malformed`, `profile.phones_missing`,
  `profile.phones_not_strings`, `profile.phones_non_indian`,
  `profile.phones_ambiguous`.
  `nonceHash` is a truncated SHA-256 of a 192-bit random nonce; no token, phone
  number, partner key or profile field is ever logged or returned to the browser;
- `flow_rejected` is accepted as an alias of `user_rejected` (seen in older
  integrations). Both only ever mark a request as not verified.

Nothing about nonce validation, browser binding, token expiry, single-use
claiming or the host allowlist was relaxed. A request is still only `verified`
after Truecaller's own profile API returns exactly one usable number.

Residual risk, unchanged by this fix: the profile call happens inline so the
callback can answer inside Truecaller's 3-second budget (observed ~1.5 s for a
401 against the real API, capped at 2.5 s). A slower profile API will show up as
`profile.unreachable` rather than as a mystery failure, and the user falls back to
OTP either way.

### 2.4 Ambiguous profiles, and the reference that finds a request

`verifiedPhoneFromProfile` no longer collapses four unrelated problems into one
opaque `null`. It returns a discriminated result whose failure names the cause and
carries three integers — entries listed, entries that were strings, distinct Indian
mobiles:

| Code | Meaning | Who can fix it |
| --- | --- | --- |
| `profile.phones_missing` | no `phoneNumbers` array, or an empty one | partner scope / API version |
| `profile.phones_not_strings` | entries exist but nothing in them reads as a number (not a string, not a known field of an object, not a JSON number) | API version / payload change |
| `profile.phones_non_indian` | strings exist but none is a usable Indian mobile | nothing; this number cannot be served here |
| `profile.phones_ambiguous` | two or more distinct Indian mobiles | the person, once — see below |

`profile.no_usable_phone` is no longer written. Rows created earlier may still carry
it and it still classifies as `verification`. Log lines carry the counts
(`{"evt":"truecaller.failure","code":…,"ref":…,"counts":{…}}`) and never a number,
a profile body or a token.

When a profile is ambiguous the request is **not** failed and nothing is chosen
automatically: it stays `exchanging` and the bound browser is shown each verified
number as a mask (`+91 ••••• 43210`). To answer, the browser posts the selected
index and the number the person typed to `POST /login/truecaller/choose`, which
requires the same `khata_tc` binding cookie and a same-origin request, and allows
three attempts per request. The server keeps only a salted SHA-256 per candidate,
never the numbers, so the typed number is what proves the choice — which is also why
the step asks for it. A match promotes the request to `verified`; the ordinary poll
then issues the session through the same single-use claim, so the choice itself can
never mint a session. A mismatch changes nothing, the digests are cleared as soon as
the request is resolved or expires, and OTP remains available throughout.

Every request also writes its 12-character reference (`SHA-256(nonce)[0..12]`) to
`truecaller_request_state.request_ref` at creation, indexed. Support can look up a
quoted reference such as `e5186caa94b0` with one read instead of hashing every
stored nonce. Rows created before schema v9 have no stored reference.

Verified on the preview deployment after the fix (4 December 2026): the
documented scheme-less payload spends ~0.8 s inside the callback because it
actually calls Truecaller's profile API, where the same payload used to answer in
~0.25 s from the validation branch — that latency is the observable difference
between rejecting the payload and using it. 48/48 local harness checks and 13/13
live checks passed (start, handshake, dismissal, form-encoded callback, unknown
request, foreign binding, poll states, 2xx inside the budget). A real approval in
the Truecaller app on a physical Android device is still the outstanding test:
the bogus-token path can prove the exchange runs, but only a real token can prove
Truecaller's answer is accepted.

### 2.3 Root cause of the second real-device failure — 4 December 2026

After the `endpoint` fix was deployed, a real approval still ended in "Truecaller
could not confirm the number". The remaining defect was not in the exchange: it
was in how the browser decided whether to keep waiting, and in what the server
told it.

**The browser gave up before the sheet appeared.** The button opened the deep
link and then ran one check 600 ms later: if `document.hasFocus()` was still
true it printed "Truecaller did not open" and **never polled**. On Android that
heuristic is wrong often enough to matter — the intent chooser, a cold-starting
Truecaller, or a slow device all keep Chrome focused past 600 ms — so the page
abandoned the flow while the consent sheet was still opening. Even a completed
approval then had nobody to claim it.

This is not a novel insight: Truecaller's own "Invoking verification" page says
the handshake exists so that partners do not have to rely on
`document.hasFocus()` ("This approach minimises reliance on document.hasFocus").
We had implemented the handshake on the server and then ignored it on the client.

**The server hid the handshake and every failure stage.** Verified against the
deployed preview immediately before the fix:

```text
POST /login/truecaller/callback  {"requestId":"…","status":"flow_invoked"}  → 200
GET  /login/truecaller/status    → {"status":"pending"}          # handshake invisible
POST /login/truecaller/callback  {…,"accessToken":"invalid",…}               → 200
GET  /login/truecaller/status    → {"status":"failed"}           # stage invisible
```

The handshake was written to `truecaller_requests.flow_invoked_at` and the stage
to `failure_reason`, but neither was ever returned, so the UI had exactly one
sentence for a user cancellation, a missing callback, an unregistered partner
key, a 401 from the profile API and a non-Indian number. That is why the first
real-device report could not be diagnosed from the phone.

**The callback did its network call before answering Truecaller.** The route
awaited the profile fetch (up to 2.5 s) plus a D1 read and write inside the
request. Truecaller's app-key documentation asks for the acknowledgement within
**3 seconds** and says the service should be async; a cold isolate could exceed
that, and Truecaller would then redeliver a callback the replay guard is designed
to drop.

Fix, in four parts:

1. **The client polls on the handshake, not on focus.** Polling always starts
   after the hand-off. If `flowInvoked` has not arrived after 8 s the page says so
   in a non-final hint and keeps polling to the full 30 s, so a slow device can
   still complete. `document.hasFocus()` is no longer used at all.
2. **The status endpoint returns the diagnostics.** The bound browser now gets
   `{status, flowInvoked, failure, ref}`. `failure` is a coarse class
   (`cancelled`, `expired`, `replayed`, `configuration`, `verification`,
   `unknown`), never the raw code, never a phone number or token; 403 is still
   returned for a wrong binding, so a non-owner learns nothing.
3. **The callback acknowledges first.** The state machine is started and the 2xx
   returned, with the exchange handed to `ctx.waitUntil` on Workers (`next start`
   awaits inline so the harness stays deterministic).
4. **Distinguishable messages and a retry.** *You cancelled in Truecaller*, *this
   request expired*, *Truecaller is not set up correctly for this site*, *Truecaller
   could not confirm the number* and *still waiting* are now separate sentences,
   each with the OTP form one tap away, a retry button and a short `Reference
   xxxxxxxxxxxx` correlation handle that matches the log line and the database row.

Also in this pass: the nonce is 48 hex characters instead of base64url, so no
character can be re-encoded on the way through a custom-scheme URL; a replayed
token now marks its target request `failed`/`replayed` instead of leaving the
browser polling a request that can never complete; and the pure protocol rules
live in `truecaller-parse.ts` with their own unit suite.

**What is still unproven.** No real token has been through this code. The
harness proves the parsers, the state machine, the diagnostics and that a bogus
token reaches Truecaller's real profile API and is refused there (401). It cannot
prove that a real approval yields a number — only a physical Android device with
the Truecaller app, on a domain matching the partner key, can do that.

### 2.5 Root cause of the third real-device failure — 5 December 2026

Reference `f17b9287d69a`, a real approval on a physical Android device, resolved
in one indexed read to:

```text
status          failed
failureCode     profile.phones_not_strings
createdAt       2026-12-05T10:13:15.749Z
flowInvoked     true      # the consent sheet really opened
callbackReceived true     # the token really arrived
profileRequested true     # Truecaller's profile API really answered
completedAt     2026-12-05T10:13:18.876Z   # 3.1 s after creation
```

So nothing about the integration, the partner key, the callback URL or the token
was wrong: Truecaller returned a **profile**, and the profile's `phoneNumbers`
was a list whose entries were not strings. `verifiedPhoneFromProfile` only read
`typeof entry === "string"`, so it discarded every entry and refused the whole
attempt — the same shape of mistake as §2.2, one layer further in.

Truecaller's mobile-web sample shows `{"phoneNumbers":["919999999999"]}`, which is
why the string form was the only one read. The rest of Truecaller's own material
publishes the same number as an object: the mobile SDK profile has `phoneNumber`
plus `countryCode`, and the drop-call verification endpoint returns exactly that
pair. A partner profile can therefore arrive in either form, and the code now
reads both.

What changed, in two parts:

1. **The parser reads the forms the API actually uses.** A string entry is taken
   as written; a JSON number is the same digits in another encoding (< 2^53, so
   exact); a one-level array is flattened; an object is read through a named
   field list (`phoneNumber`, `phone_number`, `number`, `phone`, `msisdn`,
   `e164`, `nationalNumber`, `national_number`, `value`). Only when an object has
   none of those fields is a value taken because it already satisfies the
   unchanged Indian mobile rule, so a city, a name or a zip code cannot become a
   phone number. Everything else is unchanged: exactly one distinct Indian mobile
   is required, two or more is still a question for the person (§2.4), and
   `phones_not_strings` now means “entries exist but nothing in them is a
   readable number”.
2. **A refusal records the shape of the list.** `failure_reason` names the stage
   but cannot describe a payload, and this failure was only diagnosable because
   the reference existed. Schema v10 adds `truecaller_diagnostics`: three counts,
   the JSON type of each entry, and the field names an object entry used —
   written beside the request for refused profiles only, in the same transaction
   domain, deleted with the request. No number, no value, no profile body. The
   next payload change is therefore one support reference away instead of
   another guessed fix.

How the reference was read (and how the next one is): `GET
/api/support/truecaller?ref=<12 hex>` with `Authorization: Bearer
<KHATA_DIAG_TOKEN>`. It is a single read of `idx_truecaller_state_ref`; without
the token, or with a wrong one, the route answers 404 exactly as an undeployed
one would, so production — which has no such token — exposes nothing. The answer
is the state machine, its timestamps, boolean stage flags and (for a refused
profile) the shape above. Never a phone number, nonce, cookie hash, token hash,
salt, digest or profile body.

**What is still unproven.** This fix has not yet carried a real profile to a
session. The local suites prove the parser reads each form and that a refusal
stores and returns its shape; only another approval on the device can prove which
form a live profile uses — and if it is a third form, `profileShape` will now say
so in one line.

---

## 3. Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `TRUECALLER_PARTNER_KEY` | for one-tap | The Web app key. Its presence is the only switch; unset ⇒ no button. |
| `TRUECALLER_PARTNER_NAME` | optional | Name shown on the consent sheet (default `Ledger App`). |
| `TRUECALLER_PRIVACY_URL`, `TRUECALLER_TERMS_URL` | optional | Links on the consent sheet. |
| `KHATA_DIAG_TOKEN` | optional, support only | Arms `GET /api/support/truecaller?ref=…`. Unset ⇒ the route is a 404. Never set in production. |

Registered callback URL (must match exactly):

```text
https://<your-domain>/login/truecaller/callback
```

There is no exchange URL to configure: the endpoint arrives in each callback and
is validated against `*.truecaller.com`.

---

## 4. Test evidence

### Automated (local production build, `qa/truecaller-flow.cjs`) — 82/82

Run against the real route handlers on `next start` with a locally generated
dummy key (never a real credential), against a disposable copy of the ledger so
no test account reaches the working database:

- deep link scheme, `requestNonce` length/charset, partner key/name, locale,
  `ttl`, `skipOption`;
- binding cookie `HttpOnly`, `Path=/login`, `Max-Age=600`, `SameSite=Lax`;
- a foreign `Origin` is refused (403);
- `flow_invoked` marks the request; `user_rejected` reaches the browser;
- expired request cannot become a session;
- non-Truecaller host, non-HTTPS host, and token-less callbacks all fail closed;
- unknown `requestId` accepted without leaking whether it exists;
- polling without / with the wrong binding cookie is refused (403);
- a bogus token is rejected by **Truecaller's real profile API** (`profile.http_401`);
- the documented scheme-less `endpoint` reaches the exchange instead of being
  rejected as a malformed payload, and a scheme-less foreign / lookalike /
  userinfo host is still refused;
- the same token cannot be replayed onto a second request;
- a verified request signs only the bound browser in, sets an HttpOnly session,
  creates exactly one account with an owner membership, writes
  `method:"truecaller"` to the audit trail, and cannot be claimed twice;
- a second sign-in for the same number reuses the account and honours `next`;
- `next` values `/	/evil.com`, `/
/evil.com`, `//evil.com`, `//evil.com`, `/\evil.com` and an absolute URL are all
  reduced to `/` before they are stored;
- an oversized callback body (with a truthful and with no `content-length`) is
  answered 200 and the request stays `pending` — nothing is parsed;
- the callback response carries no `Set-Cookie` at all;
- a burst of polls from one address is answered 429;
- the support lookup answers 404 without a token and with a wrong token, 400 for
  a malformed reference, `found:false` for one this deployment never issued, and
  the state of a live one;
- a refused profile's shape comes back as three integers, entry types and field
  names only, with an unsafe field name dropped and no ten-digit run anywhere in
  the answer.

`qa/truecaller-units.mjs` — 82/82 — additionally covers the list forms: string,
JSON number, object with `phoneNumber`/`number`, a differently-cased field, a
one-level nested array or object, an unknown field whose value is valid, an
unknown or nested field whose value is not, and the shape reported for each.

The "verified" precondition in that harness is seeded directly into the database.
That tests Ledger App's state machine; it is **not** a truecaller verification and is
labelled as such in the harness header.

### Browser (Cloud Chromium, 390×844, Android UA)

- desktop UA: no Truecaller control at all; phone field present;
- Android UA + key: one `Continue with Truecaller` button, hint, OTP form still
  present, 0 px horizontal overflow;
- Android UA without key: no Truecaller text anywhere; OTP only;
- `POST /login/truecaller/start` without a key returns 503 and the UI never calls
  it.

### OTP regression (same build, same browser)

Re-run 4 December 2026 on the same production build, through the preview origin
in Cloud Chromium at 390×844 (console SMS sender, codes read from the 0600 dev
file):

- `9877700042` (existing account) → code page → wrong code rejected with "That
  code is not correct." and no session → correct code → `/welcome` → dashboard
  "Overview" → `/api/assistant/summary` 200;
- a fresh number (`9000007771`) registered → `/welcome` → dashboard → signed out
  → signed in again → **same** user, one identity row, no duplicate account;
- resend within the 60-second cooldown refused with "Too many attempts";
- an expired challenge (seeded with a past `expires_at`) refused with "That code
  has expired.";
- sign-out from `/settings` revoked the session: the protected page redirected to
  `/login` and the authenticated API returned 401;
- phone field `type=tel`, `inputmode=numeric`, `autocomplete=tel-national`, 16 px
  text, 48 px target; code field `autocomplete=one-time-code`, `maxlength=6`;
  0 px horizontal overflow at 390 px.

### Not tested (cannot be, here)

- a real consent sheet and approval in the Truecaller app;
- Truecaller's callback reaching a public HTTPS deployment;
- the `flow_invoked` handshake on a real device;
- delivery of a real token's profile.

---

## 5. What is still required

1. **Commercial/partner approval.** Register at `developer.truecaller.com` with
   type **Web**, the production domain, and callback
   `https://<domain>/login/truecaller/callback`. Truecaller reviews the app.
   Since 1 April 2026 Number Verification is commercial; pricing comes from the
   agreement, and I will not quote a figure I cannot verify.
2. **The partner key** in the deployment's environment (Sites → Secrets for a
   published environment), as `TRUECALLER_PARTNER_KEY`.
3. **A physical Android device** with the Truecaller app installed and signed in,
   opening the deployed HTTPS origin (not a local preview), completing:
   tap → sheet → Continue → back to Ledger App → `/welcome` (new) or dashboard
   (existing). Then repeat with the app disabled/uninstalled to confirm the OTP
   fallback message, and once with "Use another method" on the sheet.
4. Only after (1)–(3) pass: nothing to switch on — the button appears as soon as
   the key is present. If the flow fails, removing the key hides it again.

Until then the honest state is: **OTP works; Truecaller is implemented against
the documented contract but unverified with Truecaller, and hidden.**

---

## 6. Sources

- App key, domain + callback binding: https://docs.truecaller.com/truecaller-sdk/mobile-websites/generating-app-key
- Initialisation parameters and locale list: https://docs.truecaller.com/truecaller-sdk/mobile-websites/integrating-with-your-mobile-website/initialisation
- Invocation, focus detection, handshake, Android-only: https://docs.truecaller.com/truecaller-sdk/mobile-websites/integrating-with-your-mobile-website/invoking-verification
- Callback payload, profile fetch, 60-minute token: https://docs.truecaller.com/truecaller-sdk/mobile-websites/integrating-with-your-mobile-website/fetch-user-profile
- Polling / WebSocket reconciliation: https://docs.truecaller.com/truecaller-sdk/mobile-websites/integrating-with-your-mobile-website/completing-user-verification
- Platform and callback timing FAQ: https://docs.truecaller.com/truecaller-sdk/faqs/mobile-web-sdk
- Commercial model notice: https://developer.truecaller.com/user-onboarding

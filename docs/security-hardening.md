# Security hardening — Stage 2

Read-only inspection first, then fixes only for confirmed issues. Nothing below
was inferred from the Stage 1 report; every statement was checked against the
code and, where it could be, against a running server.

Scope: development and preview only. No deployment, no production change.

## 1. How a request is trusted

```
browser ──cookie──▶ getWorkspace()          ─┐
                                                ├─▶ business id from the session
device  ──bearer──▶ authenticateDevice()    ─┘   role from business_members
operator ─token──▶ env token, fail-closed 404
```

- A client-supplied business id, user id or role is only ever a *candidate*.
  `switchBusinessForSession` accepts an id only if a membership row exists;
  `getWorkspace` re-reads the business from the membership it resolved.
- Sessions are server-side rows; the browser holds an opaque token whose SHA-256
  is stored. Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- Authorisation is separate from authentication: `authorize(permission)` returns
  null when the role lacks the grant, and every mutating action re-checks it.

## 2. Route-by-route inventory

| Route | Method | Credential | Authorisation | Tenant scope | Cache |
|---|---|---|---|---|---|
| `/api/attachments/[id]` | GET | session | membership | business from session | `private, no-store` |
| `/api/assistant/ask` | POST | session | membership | business from session | `no-store` |
| `/api/assistant/summary` | GET | session | membership | business from session | `no-store` |
| `/api/export` | GET | session | `financial:read` | business from session | `no-store` |
| `/api/share-file` | GET | session | membership | session directory + token | `private, no-store` |
| `/api/sms/events` | POST | device bearer | membership + `transaction:write` | device's business | `no-store` |
| `/api/sms/heartbeat` | POST | device bearer | membership + `transaction:write` | device's business | `no-store` |
| `/api/sms/register` | POST | pairing code | code possession + IP budget | code's business | `no-store` |
| `/api/health` | GET | none (public) | liveness only | none | `no-store` |
| `/api/support/truecaller` | GET | `KHATA_DIAG_TOKEN` | fail-closed 404 | reference only, no PII | `no-store` |
| `/api/admin/import` | POST | `KHATA_IMPORT_TOKEN` + enable flag | fail-closed 404 | operator SQL | `no-store` |
| `/login/truecaller/start` | POST | none | same-origin + budget | flow cookie | `no-store` |
| `/login/truecaller/callback` | POST | none (provider) | replay guard + token validation | none | `no-store` |
| `/login/truecaller/status` | GET | flow cookie | binding + single-use claim | none | `no-store` |
| `/login/truecaller/choose` | POST | flow cookie | same-origin + digest + budget | none | `no-store` |

Server actions: nine modules. The four public ones are sign-in/recovery and
preference cookies; every other action begins with `authorize()` or
`getWorkspace()`, and `scripts/architecture.mjs` fails the build if one stops
doing so.

Verified on the request boundary: server-side validation of every body and form
field; method handling (`405` on GET for POST-only flows); byte caps on the
public bodies (`callback` 64 KiB streaming cap, `register` 4 KiB streaming cap);
`no-store` on every API response; errors reduced to stable codes; CSV formula
injection neutralised on export; idempotency through the intake claim table
(one draft posts once) and the SMS `batchKey`.

## 3. Confirmed findings and what was done

| ID | Severity | Finding | Change |
|---|---|---|---|
| S2-1 | Medium | No response-header policy existed at all: no CSP, HSTS, nosniff, referrer, permissions or frame protection. | `src/lib/security/headers.ts` + `headers()` in `next.config.ts`. |
| S2-2 | Medium | Sign-in and password-change lockout used an in-process `Map`, so each instance (and each Workers isolate) handed out a fresh budget. | `src/lib/auth/rate-limit.ts` now uses the shared `auth_throttle` table. |
| S2-3 | Medium | `/api/sms/register` is unauthenticated by design, returns a device token, and had no attempt budget at all. | Persisted 20 attempts / 10 min per address, `429` with `Retry-After`. |
| S2-4 | Low | Public `/api/health` reported `COUNT(*) FROM business` — book volume with no operational value. | Count removed; the query is still exercised, only the number is not returned. |
| S2-5 | Low | `/api/share-file` served any staged filename, with `octet-stream` for unknown extensions. | Only the image types the share sheet stages are served; anything else is `404`. |
| S2-6 | Low | `/api/admin/import` responses were cacheable and echoed an unbounded driver error. | `no-store` on every response; message bounded to 300 characters. |
| S2-7 | Low | The public pairing body was bounded only by a declared `content-length`, and accepted any media type. | Streaming 4 KiB cap, `application/json` required. |

Two regressions were found while verifying, and both are fixed:

- **Evidence sandbox (introduced by this work).** A configured header replaces
  the route's own header of the same name, so S2-1 initially downgraded an
  attachment response from `default-src 'none'; sandbox` to the application
  policy. Caught by `qa/security-closure-tests.cjs` ("downloads are sandboxed").
  Fixed with a last-matching per-path rule and one shared constant
  (`EVIDENCE_CONTENT_SECURITY_POLICY`) used by both the route and the config.
  Verified: the 200 response now carries `default-src 'none'; sandbox`.
- **Truecaller unit harness (Stage 1 fallout).** `qa/truecaller-units.mjs`
  compiles two modules into a temp directory; the new `server-only` marker could
  not resolve there, so 82 protocol checks had silently stopped running. The
  harness now writes a local stub, the same way `qa/lib/ts-hook.cjs` does.

## 4. Header policy

| Header | Production | Development |
|---|---|---|
| `Content-Security-Policy` | full policy, `frame-ancestors 'none'` | same policy, preview framing allowed |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains` | not sent |
| `X-Content-Type-Options` | `nosniff` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | same |
| `Permissions-Policy` | `camera=(self)`, everything else denied | same |
| `Cross-Origin-Resource-Policy` | `same-origin` | same |
| `/api/attachments/*` CSP | `default-src 'none'; sandbox` | same |

Sources were derived from the rendered page, not guessed: every script is
`/_next/…` (same origin), one inline bootstrap script, one same-origin
stylesheet, no cross-origin assets, no inline event handlers. `worker-src` allows
`blob:` because tesseract boots its worker from a blob; `img-src`/`connect-src`
allow `data:` because scanned PDF pages and QR images arrive as data URLs. Camera
stays available because the QR scanner uses `getUserMedia`.

Deliberate residual gap: `script-src 'self' 'unsafe-inline'`. Next's App Router
emits its bootstrap and flight data as inline scripts, so a nonce-less CSP
without `unsafe-inline` breaks hydration. `'unsafe-eval'` is development-only and
a test asserts production never gains it.

## 5. Rate limiting

| Surface | Store | Budget |
|---|---|---|
| OTP start / verify / resend | `auth_throttle` | per phone + address |
| Truecaller start / choose | `auth_throttle` | per flow / address |
| Truecaller status poll | `auth_throttle` | 240 / 5 min / address |
| Device pairing exchange | `auth_throttle` | 20 / 10 min / address |
| Password sign-in | `auth_throttle` | 10 / 10 min / email + address |
| Password change | `auth_throttle` | 10 / 10 min / user + address |
| Device uploads | device token + `batchKey` | idempotent, capped batch |

All of these share one table, so they hold across instances. Not added, with
reason: the Truecaller webhook is provider traffic — throttling it by address can
drop a legitimate callback, and the replay guard already makes a repeat a no-op;
an edge IP allowlist is the correct control and belongs to infrastructure.

## 6. Error handling, logging, uploads, AI

- No route sends SQL, a stack trace, a path or a driver message to a normal user;
  failures become codes such as `generic` or `invalid`. The one place a driver
  message is returned is the operator-token import route, now bounded.
- No log call in the auth path contains an OTP, a password, a session token, a
  device secret or a phone number. Truecaller logs carry a truncated hash
  (`ref`) and state codes only. The development OTP file is 0600, under
  `.logs/` (git-ignored), and is never selected in production unless an operator
  sets `KHATA_ALLOW_CONSOLE_SMS=1`.
- Uploads: MIME from bytes (PNG/JPEG/WEBP/PDF only), declared type must agree,
  5 MB evidence cap, generated stored names, per-business partition, traversal
  refused before I/O, `attachment` responses `sandbox`ed and `nosniff`.
- AI: keys are server-only and never reach the browser (`NEXT_PUBLIC_` is
  prohibited by the checker and absent). The SMS interpreter receives derived
  fields only, has an 8 s timeout, and its output is rejected unless the
  counterparty name appears verbatim in the message; it cannot set an amount,
  date or direction. The acquisition provider seam has no database handle and no
  provider is registered. The assistant answers from local rules over the
  session's own business — no model call at all.

## 7. Automated enforcement

`scripts/architecture.mjs` now has twelve checks. New in this stage:

- every API route must declare `no-store` (a cached tenant response is a
  disclosure that outlives the request);
- no provider credential shape may be committed to source;
- the header policy must be wired into `next.config.ts` for `/:path*` — a policy
  that is not applied protects nothing and fails silently otherwise.

`qa/security-headers-tests.cjs` (33 assertions) encodes the invariants that would
matter in an incident: production never allows `unsafe-eval` or framing, HSTS is
present and long, development keeps preview framing and HMR but stays locked for
`object-src`/`base-uri`/`form-action`, and the features the app genuinely needs
(camera, `data:`, `blob:` worker) remain permitted.

## 8. Remaining risks

1. **CSP without a nonce** (`'unsafe-inline'`). The fix is a middleware that mints
   a nonce per request, which forces every page to render dynamically and needs a
   full browser pass (visual snapshots and auth flows) before it can be adopted.
   Not attempted blind.
2. **Preview framing** is enabled outside production only; production is
   `frame-ancestors 'none'`. A development preview is therefore framable by any
   HTTPS page — accepted for a dev-only surface.
3. **Truecaller webhook** is unauthenticated by design (provider POST). Replay is
   prevented by request state and the access token is validated against
   Truecaller before any session is issued. A provider IP allowlist or signature
   check needs provider support.
4. **Fixed-window limits** admit a burst at a window boundary, and per-address
   budgets are shared by everyone behind one NAT. Pairing codes are 8 characters
   (~2^40) and expire in 15 minutes, which bounds the residual risk.
5. **Body limits** are enforced on the two public bodies and by batch limits
   after parsing elsewhere; a reverse proxy body cap is still the right outer
   control (Cloudflare's edge limit, or `client_max_body_size` behind nginx).
6. **No CSP reporting.** Adding `report-uri` needs an endpoint and a privacy
   review of what a violation report contains.
7. **Rate-limit availability coupling**: the counters live in the application
   database, so an unavailable database fails the sensitive endpoints closed
   rather than open — acceptable, but it is one more thing to monitor.

## 9. Controls that need infrastructure

- TLS termination and the HSTS header at the edge (the app also sends it, but the
  redirect from HTTP to HTTPS is the proxy's job).
- Request body limits and connection timeouts at the proxy.
- Secret storage for `KHATA_IMPORT_TOKEN`, `KHATA_DIAG_TOKEN`, provider keys, and
  `OPENAI_API_KEY`; rotation after any operator import.
- Log retention and access policy: request logs identify a session id, never a
  token, but retention is a deployment decision.
- Provider-side IP allowlisting for the Truecaller callback, if offered.

## 10. Verification

| Suite | Result |
|---|---|
| `npm run typecheck` | 0 errors |
| `npm run build` | exit 0 |
| `npm run boundaries` | 12/12 |
| `npm run test:boundary` | 20/20 |
| `npm run test:headers` | 33/33 |
| `qa/security-tests.cjs` | 79 passed, 0 failed |
| `qa/security-closure-tests.cjs` | 161 passed, 0 failed |
| `qa/financial-tests.cjs` | 107 passed, 0 failed |
| `qa/financial-correctness-tests.cjs` | 122 passed, 0 failed |
| `qa/upi-tests.cjs` | 148/148 |
| `qa/acquisition-tests.cjs` | 178 passed, 0 failed |
| `qa/acquisition-engine-tests.cjs` | 113/113 |
| `qa/acquisition-sync-tests.cjs` | 102/102 |
| `qa/sms-tests.cjs` | 157/157 |
| `qa/automation-tests.cjs` | 70 passed, 0 failed |
| `qa/legal-export-tests.cjs` | 34 passed, 0 failed |
| `qa/truecaller-units.mjs` | 82/82 |
| `qa/tenant-audit.cjs` | no ownership problems; Σdebit = Σcredit = 368,610,000; 48 triggers |
| `npm run integrity` | 0 violations |

Headers were checked on a running server in both modes, and the attachment
sandbox on a real 200 from a throwaway database copy. Not checked: hydration in a
browser under the new policy (the preview tunnel in this environment requires an
interactive workspace sign-in, which the cloud browser cannot complete), and any
Workers-runtime behaviour, because nothing was deployed.

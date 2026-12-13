# Cloudflare AI — setup and connection test

The Ledger App can use Cloudflare Workers AI for **suggestions only**: a category
hint, a party-name hint and a short note on one bank narration. Amounts,
directions, dates, duplicate decisions and ledger postings never come from AI.

This page records what is connected today and how to finish it.

## 1. Where the app runs

| Item | Value |
| --- | --- |
| Framework | Next.js 16, `@opennextjs/cloudflare` 1.20.12 |
| Host | Cloudflare Workers (Freebuff Sites, OpenNext bundle) |
| Local | `next dev` on Node 22, or `wrangler dev` with the Sites config |
| Existing bindings | D1 `DB`, R2 `FILES` |
| Cloudflare config in the repo | none; the Sites pipeline generates it |

There is no `wrangler.toml`, `wrangler.jsonc` or `cloudflare.config.ts` in the
repository. Deployment uses the Sites pipeline, and that pipeline attaches only
D1 and R2 bindings. It cannot attach an `AI` binding today.

## 2. Authentication method

**Selected: Workers AI REST API with a scoped Cloudflare API token, routed
through AI Gateway `ledger-app`.**

Why not the `AI` binding: the binding is the cleaner option and this codebase
would prefer it, but the published Worker cannot receive an `AI` binding from the
current deploy pipeline. A binding that cannot be attached is not a working
connection. The REST path works from inside the Worker, keeps the token on the
server, and reaches the same gateway.

The service still supports a binding: `src/lib/ai/config.ts` checks for
`env.AI` first. If Freebuff Sites adds an `AI` binding later, the app uses it and
`CLOUDFLARE_API_TOKEN` becomes unnecessary. No code change is needed.

What the REST call does:

```
POST https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/run/{model}
authorization: Bearer {CLOUDFLARE_API_TOKEN}
cf-aig-gateway-id: ledger-app
content-type: application/json
```

- The token stays in the server process. It is never sent to the browser.
- The gateway header is what makes the request appear in the `ledger-app` gateway.
- No account-wide Global API Key is used.

## 3. Environment variables

| Name | Purpose | State |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Account that owns the gateway and the token | **set as a preview Worker secret** |
| `CLOUDFLARE_API_TOKEN` | Token with `Account > Workers AI > Read` only | **set as a preview Worker secret** |
| `CLOUDFLARE_AI_GATEWAY_ID` | Gateway that must carry the request | set: `ledger-app` |
| `KHATA_AI_MODEL` | Model id, checked against a strict pattern | set: `@cf/zai-org/glm-4.7-flash` |
| `KHATA_AI_TIMEOUT_MS` | Per-request timeout, clamped to 1–30 s | set: `12000` |
| `KHATA_AI_DIAG_TOKEN` | Optional. Arms `GET /api/support/ai` for one manual test | set in preview only |

They are documented with blank placeholders in `.env.production.example`.
`.env`, `.env*.local` and `.env.production` are gitignored, so real values never
reach a commit. Do not add real values to the example file.

## 4. Model

Default: **`@cf/zai-org/glm-4.7-flash`**

- Fast and cheap: $0.0605 per M input tokens, $0.40 per M output tokens.
- 131k context, but the service sends at most 2,000 characters.
- Multilingual (100+ languages), which suits English, Hindi, Marathi and mixed
  narration.
- Function calling and structured output, so a JSON reply is reliable.
- Zero data retention.

Alternatives, changeable with `KHATA_AI_MODEL` alone:

| Model | When to choose it |
| --- | --- |
| `@cf/qwen/qwen3-30b-a3b-fp8` | Better reasoning on messy narration, higher cost |
| `@cf/meta/llama-4-scout-17b-16e-instruct` | Needs image input later (scanned slips) |
| `@cf/meta/llama-3.1-8b-instruct-fast` | Cheapest fallback if the default is retired |

Model ids are retired. Check the Workers AI catalogue before changing one.

## 5. Dashboard steps still required

In the Cloudflare account that owns the `ledger-app` gateway:

1. Copy the **Account ID** from the dashboard overview.
2. Create an API token: **My Profile → API Tokens → Create Token → Custom token**.
   - Permissions: **Account → Workers AI → Read**. Nothing else.
   - Account resources: the one account above.
   - No Zone, DNS, Workers Scripts or AI Gateway permission is needed.
3. Confirm the gateway `ledger-app` exists under **AI → AI Gateway**, and that
   Workers AI is enabled for the account.
4. Store both values as Worker secrets for the deployment, not in the repo.

Through the Sites panel, add them as **Sites → Secrets** for the preview
environment (and production later):
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
A new secret is seen only by the next deployment.

For local development, put the same two values in `.env.local` (gitignored).

## 6. Code

| File | Role |
| --- | --- |
| `src/lib/ai/config.ts` | Reads and validates the configuration; picks binding or REST |
| `src/lib/ai/client.ts` | One HTTP or binding call, timeout, typed failures, JSON parsing |
| `src/lib/ai/service.ts` | Connectivity check and the narration suggestion with output guards |
| `qa/ai-connectivity.cjs` | Offline self-check and the opt-in live test |

Guards in the service:

- input: at most 8 messages, 2,000 characters total, no control bytes;
- narration: e-mail, long digit runs and UPI handles are replaced before sending;
- output: a category must be one of the business's own categories; a party must
  exist in the business or appear word for word in the narration; an amount or
  date in the reply is not a field and is ignored;
- failure: a timeout, an HTTP error, a network error or unusable JSON returns a
  typed value. Nothing throws into the caller and nothing is written to a log;
- the module is `server-only` and no financial code imports it.

## 7. Connection test

Offline checks (no network, no credentials, safe to run any time):

```bash
node qa/ai-connectivity.cjs
```

The live test sends exactly one sentence — `Reply with exactly:
LEDGER_AI_CONNECTED` — through the gateway and checks the reply:

```bash
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node qa/ai-connectivity.cjs --live
```

On the deployment, pass the values as secrets and run the same test from a
development machine, or call `checkConnectivity()` from a future admin screen.
The test proves authentication, gateway routing, model availability, response
parsing and the failure paths. It costs one small request.

A hosted Worker cannot be reached by that script, because the credentials there
are Worker secrets and cannot be read back. Use the gated diagnostic route
instead; it runs the same `checkConnectivity()` inside the Worker:

```bash
curl -H "authorization: Bearer ..." \
  'https://<preview-host>/api/support/ai'                 # presence only
curl -H "authorization: Bearer ..." \
  'https://<preview-host>/api/support/ai?live=1'         # one inference
```

`?live=1&timeout=30000` raises the per-call timeout for a cold model, and
`&debug=1` adds the field names and lengths of the reply (never its text). The
route is a 404 unless `KHATA_AI_DIAG_TOKEN` or `KHATA_DIAG_TOKEN` is set, and the
caller must present it as a bearer token.

### Result on 2026-12-13 08:05 (preview, redeploy)

- The preview Worker was redeployed with the Ledger AI code and a new
  one-time `KHATA_AI_DIAG_TOKEN`.
- Presence: `accountId: present`, `apiToken: present`, mode `rest`.
- Live: `ok: true`, model `@cf/zai-org/glm-4.7-flash`, gateway `ledger-app`,
  `requestId 01a26e6f-7072-7525-9db3-32ae10cf6b89`, reply
  `LEDGER_AI_CONNECTED` (exact).
- The local script still reports `missing_credentials`: project secrets have
  never reached the VM, so the proof ran inside the Worker.
- `/api/ledger-ai/ask` is present on the preview and answers 401 without a
  session.

### Result on 2026-12-13 (preview)

- Credentials: both reported `present` by the Worker.
- Gateway: the reply carried `cf-aig-request-id`, so the request was routed
  through `ledger-app`.
- Model: `@cf/zai-org/glm-4.7-flash` answered `LEDGER_AI_CONNECTED` exactly.
- Latency: about 1.1 s. Usage: 25 prompt + 48 completion tokens, 1.88 neurons.
- First attempt returned an empty `content` at `max_tokens: 20`: the model spent
  the cap on reasoning. The connectivity check now uses 200, which fixed it.
- Authenticated Gateway is not enabled on `ledger-app`: the Workers AI token and
  the gateway header were enough, so no separate run token is needed.

## 7a. Where the credentials actually live (checked 2026-12-13)

- Site **Payment ledger app**, environment **preview**: `CLOUDFLARE_ACCOUNT_ID`
  (set 05:20), `CLOUDFLARE_API_TOKEN` (05:22) and `KHATA_AI_DIAG_TOKEN` (05:31)
  are Worker secrets. The preview was deployed at 06:26, after all three.
- Environment **production**: never deployed, no secrets.
- Freebuff **project** secrets: none. The VM shell, the dev server process and
  `.env.local` / `.env.development.local` carry no `CLOUDFLARE_*` name, so
  `node qa/ai-connectivity.cjs --live` cannot see them.
- A `404` from `/api/support/ai` does not prove the secrets are absent: the
  route answers 404 for a missing or wrong bearer token by design.

To run the live script locally, add both values as Freebuff project secrets:
**Settings → Project settings → Secrets**. A site secret reaches only that site
and is never readable from the VM.

## 8. Security review

- The token is server-side only and `server-only` blocks a browser import.
- The token has one permission, not account-wide access.
- Only derived narration text is sent. No PDF, no statement file, no ledger, no
  party list beyond the names the suggestion needs.
- The gateway id and model id are pattern-checked, so neither can become an
  arbitrary URL.
- Responses are hints. A person confirms them in the review screen.
- No AI output reaches `createTransaction`, `reconcileStatementLine` or
  `recordStatementLine`.

Remaining blockers:

1. Production has no credentials yet. The live test passed on preview only.
2. The `AI` binding is not available from the Sites pipeline; the REST token is
   therefore required.
3. Cost control is not wired to business or day limits yet. Add a budget like
   `src/lib/sms/ai-budget.ts` before any screen calls the service automatically.
4. No consent screen exists for sending narration to a provider. Add one before
   the feature is visible to a user.
5. The model id must be re-checked against the catalogue before a production
   release, because Workers AI retires models.

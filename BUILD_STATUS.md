# Build status

Status: Phase 1.6 Cloudflare migration Step 1 in progress; D1 collection redesign is documented and not implemented. Phase 2 has not started.

## Decisions

- The repository starts as an empty Git worktree, so Phase 0 establishes the monorepo structure from scratch.
- The stack is React + TypeScript + Vite + PWA on the frontend and TypeScript + Fastify + Drizzle ORM + PostgreSQL on the backend.

## Open questions

- Early testing language set remains English, Hindi, and Bengali, subject to confirmation.
- GST tax rules remain subject to CA review and are not implemented in Phase 0.
- Backup and point-in-time recovery capabilities are unverified and are not assumed.

## Built in Phase 0

- React + TypeScript + Vite frontend shell configured as a PWA, with one placeholder home screen.
- Fastify TypeScript backend with `GET /api/health`.
- PostgreSQL connection through Drizzle ORM and a versioned migration runner.
- One migration creating only the placeholder `schema_health` table.
- Frontend call to `/api/health` with server-confirmed status display.
- Basic health endpoint tests for successful and failed database checks.

## Phase 1 scope

- Minimum core flow: contacts, cash/credit sales, customer collections, contact balances, and reversible entries.
- English is the only released language. Other scheduled-language resource files are present as unreleased placeholders.
- Login, suppliers, reports, GST screens, voice, AI, imports, UPI/bank/WhatsApp, and settings beyond language are not implemented.

## Phase 1 implementation

- Added `businesses`, `contacts`, `accounts`, `journal_entries`, and `journal_lines` through migration `0001_phase1_core.sql`.
- Seeded one default business and cash, sales, customer receivable, and unallocated customer credit accounts.
- Added exact rupee-to-paise parsing, balanced double-entry enforcement, business-scoped idempotency, transaction posting, receivable row locking, over-collection allocation, and reversal protection.
- Added contacts, sales, collections, balances, and reversal API routes.
- Added Home, Add Contact, Record Sale, Record Money Received, Balances, and Language screens.
- Added English as the only released language and unreleased resource placeholders for the other scheduled Indian languages.
- Added deterministic tests for money parsing, journal balance, sale sides, over-collection, walk-in credit rejection, and reversal symmetry.

## Phase 1.5 implementation

- Added Indian phone normalization and server-side validation.
- Added OTP request/verification with hashed codes, five-minute expiry, five attempts, single-use state, and three requests per phone per fifteen minutes.
- Added `ConsoleOtpSender` for development only and `ProviderOtpSender` as a vendor-neutral unconfigured stub.
- Added hashed random 256-bit session tokens, 30-day expiry, revocation, and HttpOnly SameSite=Lax cookies; cookies are Secure in production.
- Added users, owner memberships, OTP challenges, and sessions migration `0002_auth.sql`.
- Added staging access-code gating, rate limiting, security headers, 401 unauthenticated responses, and 404 cross-business responses.
- Scoped all business routes to the authenticated session membership; request bodies and query strings cannot select a business.
- Added login UI using the existing language picker and English resources.
- Added `npm run test:acceptance`; it fails when `DATABASE_URL` is missing and rejects skipped/pending tests.

### Phase 1 files added or changed

- `apps/api/src/db/schema.ts`, `apps/api/src/db/client.ts`, `apps/api/src/server.ts`, `apps/api/src/app.ts`
- `apps/api/src/db/migrations/0001_phase1_core.sql`, `apps/api/src/db/migrations/meta/_journal.json`
- `apps/api/src/ledger/domain.ts`, `apps/api/src/ledger/domain.test.ts`, `apps/api/src/ledger/integration.test.ts`
- `apps/api/src/ledger/money.ts`, `apps/api/src/ledger/store.ts`, `apps/api/src/ledger/routes.ts`
- `apps/web/src/main.tsx`, `apps/web/src/styles.css`, `apps/web/src/i18n/index.ts`
- `apps/web/src/i18n/resources/*.json` for English and unreleased scheduled-language placeholders
- `README.md`, `BUILD_STATUS.md`
- `apps/api/src/auth/phone.ts`, `apps/api/src/auth/otp.ts`, `apps/api/src/auth/rate-limit.ts`, `apps/api/src/auth/service.ts`, `apps/api/src/auth/routes.ts`
- `apps/api/src/auth/phone.test.ts`, `apps/api/src/auth/otp.test.ts`, `apps/api/src/auth/integration.test.ts`
- `apps/api/src/db/migrations/0002_auth.sql`
- `scripts/test-acceptance.ts`

## File list

- `AGENTS.md`, `PROJECT_SPEC.md`, `FINANCIAL_RULES.md`, `ARCHITECTURE.md`, `BUILD_STATUS.md`
- `README.md`, `.gitignore`, `package.json`, `package-lock.json`, `tsconfig.json`, `drizzle.config.ts`
- `apps/api/tsconfig.json`, `apps/api/src/app.ts`, `apps/api/src/app.test.ts`, `apps/api/src/server.ts`
- `apps/api/src/db/client.ts`, `apps/api/src/db/migrate.ts`, `apps/api/src/db/schema.ts`
- `apps/api/src/db/migrations/0000_schema_health.sql`, `apps/api/src/db/migrations/meta/_journal.json`
- `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`
- `apps/web/src/main.tsx`, `apps/web/src/styles.css`

## How to run

1. Create PostgreSQL database `ledger` and set `DATABASE_URL`.
2. Run `npm install` and `npm run db:migrate`.
3. Run `npm run dev`, then open `http://localhost:5173`.
4. Check `http://localhost:3000/api/health`.
5. Run `npm test` and `npm run build`.

## Verification

- `npm test`: passed, 2 tests.
- `npm run build`: passed for API TypeScript and frontend Vite/PWA output.
- The health endpoint contract returns `status: "ok"`, `db: "ok"`, and an ISO-8601 `time_ist` with `+05:30`.
- The failure-path test returns `status: "error"`, `db: "error"`, HTTP 503, and the server remains responsive to the request.
- A live PostgreSQL-backed server response and migration execution could not be verified because this environment has no PostgreSQL service, `psql`, Docker, or Podman available. The injected endpoint test and build are verified.
- The Vite development server was started successfully and served the placeholder home page with HTTP 200 at `http://localhost:5173/`.

## Assumptions made where the rules were silent

- Node.js 20+ and PostgreSQL 14+ are the local development prerequisites.
- The backend listens on port 3000 and the Vite frontend on port 5173.
- `DATABASE_URL` is the only required secret/configuration value and remains environment-only.
- A failed database health check returns HTTP 503 while preserving the required response shape.
- `time_ist` is represented as an ISO-8601 timestamp with the fixed Indian Standard Time offset.
- The PWA manifest has no icons yet because Phase 0 has no product branding assets.

## Assumptions requiring approval for Phase 1

1. No login or sessions exist yet; the app uses seeded business ID 1. Every Phase 1 table and query carries/filters `business_id` so login can be added later without changing the schema.
2. Cash sales post Dr Cash, Cr Sales; credit sales post Dr Customer receivable, Cr Sales.
3. Collections post Dr Cash, Cr Customer receivable for the allocated amount.
4. Collection excess posts to the Unallocated customer credit liability account and is never automatically applied.
5. Walk-in cash sales have no contact and post only to Cash and Sales.
6. Walk-in credit sales are rejected.
- The first five release languages, email fallback, test group, and GST starting point remain open product decisions.

## Assumptions requiring approval for Phase 1.5

1. The first verified phone is assigned seeded business 1; each later new phone receives a newly created single-owner business. Multi-business switching is not implemented.
2. The temporary staging gate uses the `x-app-access-code` request header and `APP_ACCESS_CODE` environment variable; the access code is never logged or returned.
3. The session cookie is named `ledger_session` and is scoped to `/`.
4. The in-memory endpoint rate limiter is process-local and resets on restart; database-backed OTP request limits remain authoritative per phone.
5. `ProviderOtpSender` remains a delivery stub even when configuration variables exist; no SMS vendor or DLT behavior is claimed.
6. The development/test harness may use the access gate's explicit test environment exemption; staging and other non-production environments require `APP_ACCESS_CODE`.
7. `@fastify/cookie@^11.1.5` was added because HttpOnly cookie parsing/setting is required for sessions. No other permanent dependency was added.

## Change log

- 2026-12-09: Created the required rule, product specification, architecture, and build status files before application code.
- 2026-12-09: Added the Phase 0 monorepo package configuration, TypeScript configuration, Vite PWA shell, Fastify API, Drizzle schema/migration runner, `schema_health` migration, health endpoint test, and README run instructions.
- 2026-12-09: Fixed Vite's monorepo root resolution and made `time_ist` an unambiguous ISO-8601 timestamp with the IST offset after verification found those issues.
- 2026-12-09: Added generated-file ignores and recorded the final Phase 0 scope, file list, run instructions, verification results, and assumptions.
- 2026-12-09: Marked the requested open product questions explicitly in `PROJECT_SPEC.md`: GST starting point, initial language/test-group selection, email fallback, and test-group validation.
- 2026-12-09: Confirmed `.env` is ignored and created a local-only PostgreSQL connection configuration for the live acceptance check; credentials are not recorded here.
- 2026-12-09: Ignored the embedded PostgreSQL data directory used only for local acceptance verification.
- 2026-12-09: Completed the live PostgreSQL acceptance check using `embedded-postgres` version `19.0.0-beta.20` as a devDependency. This is outside the approved stack and requires approval before Phase 1.
- 2026-12-09: Removed `embedded-postgres@19.0.0-beta.20` from `package.json` and `package-lock.json` by decision before Phase 1. The live verification evidence below remains historical; the package is not part of the repository.
- 2026-12-09: Removed the temporary ignored `.env` and embedded PostgreSQL `data/` directory after acceptance verification. The `.gitignore` rules for both paths remain.
- 2026-12-09: Started Phase 1 implementation with the core schema, transaction-backed ledger service, API routes, UI screens, and unreleased language resources.
- 2026-12-09: Added Phase 1 domain tests and verified the production build.
- 2026-12-09: Added server-derived Home totals and integer-paise Indian currency formatting in the UI; no floating-point money conversion is used for display.
- 2026-12-09: Ran the Phase 1 migrations and live core-flow checks against temporary local PostgreSQL 19.0; the temporary acceptance package and database artifacts will be removed after this verification.
- 2026-12-10: Started Phase 1.5 with phone OTP auth, hashed sessions, access gating, security headers, business-route session scoping, login UI, and the zero-skipped acceptance script.
- 2026-12-10: Added auth unit/integration tests, persisted OTP attempt state correctly, serialized acceptance execution, and live cross-business 404 coverage.
- 2026-12-10: Ran `npm run test:acceptance` against real local PostgreSQL 19.0; it passed with zero skipped or pending tests.
- 2026-12-10: Removed the temporary acceptance-only PostgreSQL package/data after the passing gate and verified no connection string, credential, `.env`, data directory, acceptance result file, or port 5432 listener remains.
- 2026-12-10: Removed the old README sample connection string, documented non-production access-code configuration without values, and serialized first-user seeded-business assignment with a PostgreSQL advisory lock.
- 2026-12-10: Removed the remaining repository connection-string fallback from `drizzle.config.ts`; database credentials are now required from the environment.
- 2026-12-10: Final clean verification after hardening: `npm test` passed 14 unit tests with two explicit database skips, `npm run build` passed, and no temporary acceptance artifacts or connection-string literals remain.
- 2026-12-10: Moved security headers and access gating into the Fastify route plugin scope to satisfy the plugin requirement without changing endpoint behavior.
- 2026-12-10: Enabled API JavaScript emission for the deployment build and verified the compiled server entrypoint required by the Docker start command.
- 2026-12-10: Began approved migration from Fastify + PostgreSQL to Hono + Cloudflare Workers + D1. Added the Worker entrypoint, Wrangler D1/Cron configuration, SQLite-compatible migrations, Web Crypto auth helpers, D1-backed relay/rate-limit state, and the unimplemented D1 collection design plan.
- 2026-12-10: Applied the local D1 migrations with Wrangler, ran the D1 migration/deterministic acceptance gate, and recorded that Wrangler's local HTTP port was unreachable from this host.
- 2026-12-10: Converted the staging reset command to Wrangler D1 and verified production and missing-confirmation refusals.

## Approved Cloudflare migration — Step 1

- Files added/changed: `apps/api/src/worker.ts`, `apps/api/src/db/d1-schema.ts`, `apps/api/src/db/migrations-d1/0001_core.sql`, `0002_auth.sql`, `0003_worker_state.sql`, `wrangler.jsonc`, `docs/D1_COLLECTION_DESIGN.md`, `scripts/reset-test-data.ts`, `scripts/test-acceptance.ts`, `drizzle.config.ts`, `package.json`, `package-lock.json`, `.gitignore`, `README.md`, and `ARCHITECTURE.md`.
- Runtime migrated to a Hono Cloudflare Worker in `apps/api/src/worker.ts`; the frontend remains React + Vite + PWA and is served through Worker assets.
- PostgreSQL SQL was converted to D1-compatible SQLite SQL in `apps/api/src/db/migrations-d1/0001_core.sql`, `0002_auth.sql`, and `0003_worker_state.sql`. Money remains integer paise in SQLite INTEGER (SQLite's signed 64-bit integer storage), not floating point.
- `wrangler.jsonc` defines the D1 binding, local/remote migration directory, Worker assets, and a five-minute Cron Trigger. Deployment migrations use `wrangler d1 migrations apply ledger --remote --config wrangler.jsonc`; local verification uses `wrangler d1 migrations apply ledger --local --config wrangler.jsonc`.
- Auth, OTP, sessions, access-code gating, security headers, health, contacts, sales, collections, balances, reversals, and staging OTP relay use Hono/D1 routes with Web Crypto hashing and random tokens. Relay state and request-rate buckets are stored in D1 tables, not process memory.
- Cron cleanup deletes expired OTP challenges, sessions, relay codes, and rate-limit buckets.
- SQLite differences: `bigserial`/`bigint` become SQLite INTEGER; timestamps become ISO-8601 TEXT; booleans are represented by existing text/null state; foreign keys and CHECK/UNIQUE constraints are declared in SQL. D1 does not provide PostgreSQL row locks or interactive transactions, so the collection read-then-write race is explicitly not redesigned in Step 1 and remains pending approval. PostgreSQL advisory locks and `FOR UPDATE` are not used in the Worker.
- Dependencies changed: added `hono`, `@cloudflare/workers-types`, and `wrangler`; removed Fastify runtime packages, `@fastify/cors`, `@fastify/static`, and the PostgreSQL runtime dependency from `dependencies`. `@fastify/cookie`, `fastify`, `pg`, and `@types/pg` remain only in `devDependencies` temporarily so the pre-migration unit harness can still run; they are not used by the Worker deployment. `drizzle-orm` remains and the Worker initializes its D1 driver.

## D1 collection gate

`docs/D1_COLLECTION_DESIGN.md` contains the plan only. Collection writes still use the existing read-then-write allocation behavior in the Worker and must not be treated as concurrency-safe. The concurrent-collection test is expected to fail or remain pending on D1 until Step 2 is approved and implemented. No Step 2 collection redesign was started.

## Cloudflare migration verification

- `npm run build`: passed.
- `npm test`: passed, 21 tests passed and two legacy PostgreSQL integration files explicitly skipped because no PostgreSQL `DATABASE_URL` was supplied.
- `npm run db:d1:migrate:local`: passed; all three D1 migrations applied successfully.
- `npx wrangler d1 execute ledger --local --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"`: passed; core, auth, relay, rate-limit, and migration tables were present.
- `D1_LOCAL=1 npm run test:acceptance`: passed the D1 migration gate and deterministic acceptance tests with zero skipped/pending in that selected gate. It explicitly excludes the legacy PostgreSQL integration files; D1 HTTP integration is not claimed.
- `npx wrangler dev --local --config wrangler.jsonc --port 8787 --var APP_ACCESS_CODE:<local value>`: Wrangler reported ready, but this host could not connect to the reported local port. Live Worker HTTP route checks therefore remain unverified.
- Reset refusals: `NODE_ENV=production npm run reset:test-data -- --confirm` refused production; staging without `--confirm` refused the command.
- Live D1 concurrency behavior: intentionally not accepted; pending the approved collection redesign.
- D1 Time Travel, production Cron execution, production HTTPS/proxy behavior, backup terms, SMS delivery, DLT compliance, and provider terms: unverified.

## Phase 1 verification

- `npm run db:migrate`: passed against real PostgreSQL 19.0 using the versioned migrations.
- `npm test`: passed, 8 tests with `DATABASE_URL` set; 7 deterministic tests plus 1 live PostgreSQL integration test.
- `npm run build`: passed for API TypeScript and frontend Vite/PWA output.
- Live contact creation: passed.
- Live credit sale of ₹1,000.50: passed; balance became 100050 paise.
- Live duplicate idempotency key: passed; returned original entry ID and created no new entry.
- Live collection of ₹1,500.00: passed; 100050 paise allocated and 49950 paise held as unallocated credit; receivable did not go below zero.
- Live walk-in cash sale: passed.
- Live walk-in credit sale: rejected with HTTP 400 and `A credit sale needs a contact`.
- Live reversal: passed; a second reversal was rejected with HTTP 400.
- Live concurrent collections: passed; one allocated 10000 paise and the other allocated 0 with 10000 paise unallocated; final receivable was zero.
- Live tenant isolation: passed; a contact inserted for business B was not visible in default business A's query.
- Live schema check: `businesses`, `contacts`, `accounts`, `journal_entries`, `journal_lines`, and `schema_health` were present.
- Live journal balance check: passed with zero unbalanced entries.
- `time_ist` and all server timestamps use IST; UI currency uses Indian digit grouping and the ₹ symbol.
- Temporary acceptance tooling used `embedded-postgres@19.0.0-beta.20` with `--no-save --package-lock=false`; it was removed from `node_modules` with its data directory and is not part of `package.json` or `package-lock.json`.

## Phase 1.5 migrations and verification

- `npm install @fastify/cookie`: passed; permanent dependency recorded in the assumptions section.
- `npm run db:migrate`: passed against real local PostgreSQL 19.0, including `0002_auth.sql`.
- `npm run test:acceptance` with `DATABASE_URL` and `NODE_ENV=test`: passed with 18 tests passed and zero skipped or pending tests.
- `npm run build`: passed for API TypeScript and frontend Vite/PWA output.
- Quick `npm test` without `DATABASE_URL`: passed unit tests and clearly reported that database integration tests were skipped; the acceptance script refuses that configuration.
- Final clean `npm test`: 14 tests passed and 2 database integration tests skipped with explicit warnings because `DATABASE_URL` was absent.
- Final clean `npm run build`: passed.
- Final clean `npm run test:acceptance` without `DATABASE_URL`: failed with exit code 1 as required.

## Phase 1 coverage matrix

| Required area | Test file and test name | Passed live |
|---|---|---|
| Journal entries balance; unbalanced entries rejected | `apps/api/src/ledger/domain.test.ts` — `requires balanced double-entry postings`; `apps/api/src/ledger/integration.test.ts` — `covers balance, idempotency, over-collection, reversal, walk-in rules, and journal balance` | Yes |
| Credit sale increases receivable; collection reduces it | `apps/api/src/ledger/integration.test.ts` — live integration test | Yes |
| Over-collection goes to unallocated credit; receivable never below zero | `apps/api/src/ledger/domain.test.ts` — `allocates collections without reducing receivables below zero`; live integration test | Yes |
| Duplicate idempotency key posts nothing new and returns original result | `apps/api/src/ledger/integration.test.ts` — live integration test | Yes |
| Reversal restores balances; double reversal rejected | `apps/api/src/ledger/integration.test.ts` — live integration test; `apps/api/src/ledger/domain.test.ts` — reversal symmetry test | Yes |
| Walk-in cash sale works; walk-in credit sale rejected | `apps/api/src/ledger/integration.test.ts` — live integration test | Yes |
| Rupee-to-paise parsing and invalid amounts rejected | `apps/api/src/ledger/domain.test.ts` — `parses rupees to paise exactly`; live invalid amount assertions | Yes |
| Tenant isolation | `apps/api/src/auth/integration.test.ts` — cross-business balance requests return 404 | Yes |
| “Today” uses IST across midnight | `apps/api/src/app.test.ts` — `uses IST across the midnight boundary` | Yes |
| Concurrent collections cannot over-collect | `apps/api/src/ledger/integration.test.ts` — live concurrent collection assertions | Yes |

## Phase 1.5 authentication coverage

- `apps/api/src/auth/phone.test.ts`: valid normalization and rejection of non-Indian, short, and non-numeric phones.
- `apps/api/src/auth/otp.test.ts`: production ConsoleOtpSender refusal, provider configuration requirement, and endpoint rate limiter.
- `apps/api/src/auth/integration.test.ts`: wrong, expired, reused, and sixth-attempt OTP rejection; fourth request rejection; session logout/expiry; staging access code; unauthenticated 401; cross-business 404.
- Live acceptance result: zero skipped or pending tests.

## Anything not verified

- Database-dependent integration coverage is committed and was exercised against the temporary real PostgreSQL server; it is skipped when no `DATABASE_URL` is available.
- The production provider's backup and point-in-time recovery terms remain unverified and require written confirmation before customer data is stored.
- Actual SMS delivery, DLT compliance, SMS provider terms, and production provider configuration were not verified; no vendor is claimed.
- Production deployment behavior behind a real HTTPS reverse proxy was not verified, though production cookie/security settings are implemented.

## Live PostgreSQL acceptance check

- Option used: (c), embedded PostgreSQL, because no local PostgreSQL executable/service, port 5432 listener, or Docker was available.
- PostgreSQL version: 19.0.
- Dependency added: `embedded-postgres@19.0.0-beta.20` as a devDependency only. No production stack dependency was changed.
- `.env` was created and is covered by `.gitignore`; its contents and credentials are intentionally not recorded.

### Commands and results

- `psql --version`: failed; executable unavailable.
- `postgres --version`: failed; executable unavailable.
- Port 5432 listener check: passed only after embedded PostgreSQL was started.
- `docker --version`: failed; executable unavailable.
- `npm install --save-dev embedded-postgres`: passed.
- Embedded PostgreSQL initialization/start and creation of local `ledger` database: passed.
- `npm run db:migrate`: passed against the real PostgreSQL server.
- `GET http://localhost:3000/api/health` while PostgreSQL was running: passed, HTTP 200, `{"status":"ok","db":"ok","time_ist":"2026-12-09T20:46:00.248+05:30"}`.
- `SELECT table_name FROM information_schema.tables WHERE table_name = 'schema_health';`: passed, `[ { "table_name": "schema_health" } ]`.
- PostgreSQL stop with API left running: passed; port 5432 was no longer listening.
- `GET http://localhost:3000/api/health` while PostgreSQL was stopped: passed, HTTP 503, `{"status":"error","db":"error","time_ist":"2026-12-09T20:46:41.271+05:30"}`. The API remained running and responded.
- PostgreSQL restart with the existing cluster via bundled `pg_ctl`: passed.
- `GET http://localhost:3000/api/health` after PostgreSQL recovery: passed, HTTP 200, `{"status":"ok","db":"ok","time_ist":"2026-12-09T20:47:50.373+05:30"}`.
- `npm test`: passed, 2 tests.
- `npm run build`: passed for API TypeScript and frontend Vite/PWA output.

### Historical assumptions requiring approval

- The historical use of `embedded-postgres@19.0.0-beta.20` was a temporary local acceptance mechanism only; it has been removed and is not part of the production runtime stack.
- PostgreSQL 19.0 is acceptable for this Phase 0 verification even though the README lists PostgreSQL 14+ as the minimum local prerequisite.
- A local-only password in the ignored `.env` is acceptable for the temporary embedded server; it was not printed, logged, committed, or included in this status file.
- The embedded cluster data is disposable local verification data and is ignored under `data/`.
- Direct use of the embedded package's bundled `pg_ctl` was acceptable for restart because the package's `initialise()` path does not reuse an existing non-empty data directory.

### Still unverified

- Backup and point-in-time recovery capabilities remain unverified. No provider claim is made.
- No external provider backup policy or written recovery guarantee was checked.

## Remaining open decisions before Phase 1

- Backup and point-in-time recovery terms for the production PostgreSQL provider must be confirmed in writing before customer data is stored.
- GST starting point remains unanswered and requires CA review before tax fields are designed.
- The first five release languages remain unanswered; the current candidate set is English, Hindi, and Bengali.
- Email as an optional login fallback remains unanswered.
- The initial test group and native-speaker validation plan remain unanswered.
- Database-dependent Phase 1 integration tests run when a real PostgreSQL `DATABASE_URL` is supplied; otherwise they are skipped and the live verification is recorded separately.

## Repository safety checks

- `.env` and `data/` are both ignored by `.gitignore`.
- The temporary `.env` and `data/` artifacts were removed.
- No PostgreSQL connection string appears in this file.
- After removal: `npm test` passed with 2 tests, `npm run build` passed, `embedded-postgres` is absent from `package.json` and `package-lock.json`, and no ignored temporary artifacts remain.
- 2026-12-09 Phase 1 final verification: live run passed 8/8 tests with PostgreSQL; final clean run passed 7 deterministic tests with 1 PostgreSQL integration test skipped because no `DATABASE_URL` was present. `npm run build` passed. The temporary PostgreSQL package, `.env`, `data/`, and port 5432 listener are absent after cleanup.

## Phase 1.6 staging readiness

Built and verified:

- Added startup configuration validation for `DATABASE_URL`, `NODE_ENV`, `PUBLIC_BASE_URL`, and non-production `APP_ACCESS_CODE`; startup errors name missing variables only. `SESSION_SECRET` is not used because sessions continue to use the existing hashed random cookie token design.
- Added `.env.example` with placeholders only and confirmed `.env` and `data/` are ignored. No real values are recorded here.
- Added staging-only in-memory `StagingRelayOtpSender` and `GET /api/staging/otp`; the relay requires its Authorization token, returns 404 without it, expires codes after five minutes, and consumes each code once. It refuses production use. Console delivery remains development-only.
- Added secure cookie selection from `PUBLIC_BASE_URL`, configurable proxy trust through `TRUST_PROXY`, security headers, the generic health response, and a Dockerfile that runs migrations before the server.
- Added the staging warning banner to every frontend state, `scripts/reset-test-data.ts` with a mandatory confirmation flag and production refusal, and `docs/STAGING.md`.

Files added or changed for Phase 1.6: `apps/api/src/config.ts`, `apps/api/src/config.test.ts`, `apps/api/src/staging/relay.ts`, `apps/api/src/staging/relay.test.ts`, `apps/api/src/staging/routes.ts`, `apps/api/src/staging/reset.ts`, `apps/api/src/staging/reset.test.ts`, `apps/api/src/app.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/server.ts`, `apps/api/tsconfig.json`, `apps/web/src/main.tsx`, `apps/web/src/i18n/index.ts`, `apps/web/src/styles.css`, `scripts/reset-test-data.ts`, `package.json`, `.env.example`, `Dockerfile`, and `docs/STAGING.md`.

Tests and commands:

- `npm test`: passed, 21 tests passed; two database integration tests were explicitly skipped without `DATABASE_URL`.
- `npm run build`: passed for emitted API JavaScript and frontend Vite/PWA output; the compiled server entrypoint is present for the Docker start command.
- `psql --version`, `postgres --version`, and Docker checks: unavailable on this machine.
- Real PostgreSQL option (c): temporary `embedded-postgres@19.0.0-beta.20`, PostgreSQL 19.0. Installed without saving, used for the live gate, then removed from `node_modules`; it is absent from `package.json` and `package-lock.json`.
- `npm run db:migrate`: passed against the real local PostgreSQL server.
- `npm run test:acceptance` with a real local `DATABASE_URL`: passed with zero skipped or pending tests. The acceptance result file and temporary database data were removed afterward.
- No live HTTPS host was deployed in this workspace, so hosting HTTPS behavior, proxy headers, and platform health-check integration remain unverified.

Acceptance coverage matrix (live):

| Area | Test | Live result |
|---|---|---|
| Startup missing variable names only | `apps/api/src/config.test.ts` — `refuses startup with missing variables and names only the variables` | Passed |
| Staging relay refuses production | `apps/api/src/staging/relay.test.ts` — `refuses to send in production` | Passed |
| Relay token gate, expiry, and single use | `apps/api/src/staging/relay.test.ts` — `requires the relay token, expires, and is single use`; `protects the relay endpoint with a 404 token gate` | Passed |
| Secure cookie selection | `apps/api/src/config.test.ts` — `is secure only for HTTPS deployments` | Passed |
| Reset confirmation and production guard | `apps/api/src/staging/reset.test.ts` — `refuses production and missing confirmation` | Passed |

Assumptions requiring approval:

- The staging OTP relay keeps only the latest code per phone in process memory and is an operator handoff mechanism, not SMS delivery. A restart loses pending codes.
- The relay endpoint is protected by both the existing staging application access code and its separate Authorization token.
- `TRUST_PROXY=true` is safe only when the deployment has a specifically trusted proxy; it defaults to false.
- The reset command deletes staging test data and recreates the seeded default business/accounts; operators must never point it at production.
- `embedded-postgres@19.0.0-beta.20` was a temporary acceptance-only dependency outside the approved stack and was removed. No permanent new dependency was added for Phase 1.6; `@fastify/cookie` remains the Phase 1.5 dependency.

Still unverified: HTTPS on the chosen host, SMS delivery, DLT compliance, SMS provider terms/configuration, database backups, and point-in-time recovery. GST starting point, first five languages, email fallback, and the test group remain open decisions. No Phase 2 work was started.

## 2026-12-10 priority follow-up

Current status: Step 1 local Worker connectivity is blocked on this host; Step 2 design-plan commit completed; Step 3 status recorded. Collection logic and `FINANCIAL_RULES.md` were not changed. Phase 2 was not started.

Verified:

- `docs/D1_COLLECTION_DESIGN.md` exists and was committed in root commit `4b92fad` (`docs: add D1 collection redesign plan`).
- `npx wrangler dev --local --config wrangler.jsonc --port 8787` reported a ready Worker.
- `npx wrangler dev --local --config wrangler.jsonc --ip 127.0.0.1 --port 8787` also reported a ready Worker.

Not verified:

- `GET /api/health` could not connect to `127.0.0.1:8787` for either attempt, so no HTTP status code or response body is claimed. Wrangler also reported a local `Request.cf` lookup warning and this host could not reach `workers.cloudflare.com`.
- No full money test suite was run in this follow-up, as instructed.

Open items: GST starting point; first five languages; email fallback; test group; production database backup and point-in-time recovery terms; SMS delivery and DLT/provider terms; and the concurrent collection redesign in `docs/D1_COLLECTION_DESIGN.md`, which remains pending approval and implementation.

Change log: attempted both requested Wrangler startup forms and health calls; committed the design plan; and recorded the connectivity limitation and open items here. No secrets, tokens, access codes, or connection strings were recorded.

## 2026-12-10 deployment lockfile fix

- Cloud deployment failed during `npm clean-install` because the dependency manifest and lockfile were not accepted as synchronized; the reported missing tree included Vitest packages.
- Pinned `vitest` to `2.1.9` in `package.json` and `package-lock.json` so the requested version and resolved version are identical.
- Verification: `npm ci --dry-run --ignore-scripts --no-audit --no-fund` passed, and `npm run build` passed for the Worker/API TypeScript and frontend Vite/PWA output.
- No application logic, collection logic, financial rules, or secrets changed.

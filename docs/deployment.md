# Ledger App — deployment runbook

Ledger App runs on **two supported runtimes from one codebase**:

| Runtime | Database | Files | Used for |
| --- | --- | --- | --- |
| Node.js 22+ (`next start`) | `node:sqlite` on a mounted volume | local filesystem | this chat's dev preview, local development, a VM/container host |
| Cloudflare Workers (Freebuff Sites / OpenNext) | D1 binding `DB` | R2 binding `FILES` | the published deployment |

Both run the same Next.js app, the same SQLite dialect, the same schema, the
same triggers and the same domain logic. Only the storage adapter underneath
`src/lib/db` differs.

## 1. Why the published runtime changed

An earlier build was deployed to Workers while the database layer was still
synchronous `node:sqlite`. Every dynamic route returned HTTP 500 with Next's
server digest (`ERROR 2285540667`) and `/api/health` answered
`503 {"database":"unavailable"}`. Workers have no `node:sqlite` and no writable
filesystem, so no build flag could fix it; the storage layer had to change, not
the host.

The fix kept the framework, the UI and all finance logic and replaced the
storage adapter with one asynchronous port (`src/lib/db/index.ts` →
`src/lib/db/driver.ts`) that has a `d1` and a `sqlite` implementation. D1 has no
synchronous API, which is why the helpers are now `async` everywhere.

## 2. Build directories — do not mix them

Publishing rebuilds `.next`; a Node server must serve its own build or it will
500 on missing chunks (this happened once and is the reason `distDir` is
configurable).

```bash
# Workers / Sites build (what `sites_prepare_next` produces)
npm run build                    # -> .next

# Node production build
KHATA_DIST_DIR=.next-node npm run build
KHATA_DIST_DIR=.next-node NODE_ENV=production npm start     # serves .next-node
```

Never let a publish rebuild `.next` while a Node server is serving it.

## 3. Node.js host

Requirements: Node 22.5+ (for `node:sqlite`), a writable directory for the
database and uploads, and the environment below.

| Variable | Purpose |
| --- | --- |
| `KHATA_DB=sqlite` | forces the SQLite driver (optional; auto-detected) |
| `KHATA_DATA_DIR` | directory holding `ledger.db` and `uploads/` |
| `KHATA_DB_PATH` | explicit database path (wins over `KHATA_DATA_DIR`) |
| `KHATA_ALLOWED_ORIGINS` | exact hostnames allowed to POST server actions |
| `KHATA_COOKIE_SECURE=0` | only for local HTTP tests; never on a public host |
| `PORT` | listen port |

Health: `GET /api/health` returns `200` with
`{"driver":"sqlite","storage":"filesystem","database":"ok","schemaVersion":2}`,
or `503` when the database or the upload store cannot be used.

## 4. Published deployment (Freebuff Sites)

Prerequisites: a Sites project (`sites_list`), and for each environment a D1
binding `DB` and an R2 binding `FILES` (`sites_add_storage`). The bindings are
attached by the *next* deployment, and a newly set secret is likewise only seen
by the next deployment — deploy again after adding either.

```bash
sites_prepare_next                 # builds .next and bundles the Worker
sites_deploy --environment preview --manifestPath freebuff-sites-build/manifest.json
```

Verify before believing it:

```bash
curl -s https://<site>/api/health          # driver=d1, storage=r2, schemaVersion=2
node scripts/verify-preview.mjs --url https://<site>
```

`verify-preview.mjs` checks the anonymous redirect, the login page and its form,
the health contract, every authenticated page with a real session cookie, the
assistant API, and that the dashboard renders the imported ledger.

Deploying a new version never touches the database or the uploads, and it does
not restart or break a running dev preview.

### 4.1 Workers rules this codebase depends on

These are not style preferences; each one caused a real failure.

- **Never cache a promise across requests.** A Workers promise belongs to the
  request that created it. Caching one on `globalThis` and awaiting it in a later
  request throws *"This promise was created by a request that has since ended,
  so it can never settle."* Cache resolved values only. Sign-in failed with a
  digest for exactly this reason; `getDriver()`, `getAttachmentStore()` and the
  D1 schema-ready flag are all value caches or per-request work.
- **No DDL on every isolate.** Schema creation is a single atomic `batch()` of
  44 statements, run only when `schema_meta.version` is missing or older. Store
  readiness in a boolean, not in a promise.
- **`exec()` is line-oriented.** Multi-line DDL and trigger bodies must be split
  into complete statements (`splitSqlStatements`) and executed as a batch.
- **Server actions and Host.** Next compares the `Origin` header with
  `x-forwarded-host`. On the real Sites origin these match, so no allowlist is
  needed there; a local `wrangler dev` behind a proxy does *not* match, and the
  action is refused with "Invalid Server Actions request". Keep
  `KHATA_ALLOWED_ORIGINS` for the Node runtime and for proxied local testing.
- **CPU:** a password verification (`scrypt`, N=16384) costs ~100 ms. It is fine
  on this platform, but do not add more synchronous work to a request.

### 4.2 Copying an existing ledger into D1

Re-seeding would destroy the real books, so the migration is an exact row copy
(ids, timestamps, totals, audit trail) through a one-time endpoint.

```bash
# 1. enable, with a generated token, as Sites secrets (never in the repo)
#    KHATA_IMPORT_ENABLED=1   KHATA_IMPORT_TOKEN=<random>
# 2. deploy so the Worker sees them
# 3. copy
KHATA_IMPORT_TOKEN=... node scripts/export-to-d1.mjs --url https://<site> --db data/ledger.db
# 4. mint a verification session (written 0600 to .logs/qa-session.json)
KHATA_IMPORT_TOKEN=... node scripts/export-to-d1.mjs --url https://<site> --session
# 5. close the endpoint again: KHATA_IMPORT_ENABLED=0, deploy
```

The script inserts in FK-safe order, omits the two self-references on
`transactions` (`reverses_id`, `reversed_by_id`) and sets them in a second pass,
then compares every table count, Σdebit, Σcredit and the reversal-link count
against the source. It fails loudly on any difference.

While enabled, the endpoint refuses everything without the token (404) and
reports the real error message of a rejected batch, which is what makes a
failed migration diagnosable from outside the Worker.

## 5. Backups and recovery

- Source snapshot: `backups/pre-d1-<stamp>/source.tar.gz`, with `STAMP` and
  `SHA256SUMS`.
- Database: `data/backups/<stamp>-pre-d1/ledger.db` (540,672 B, schema v2,
  146 transactions, 292 journal lines, Σdebit = Σcredit = 368,610,000 paise,
  sha256 `1d55e837e4ffa9bec90dbdf0165181f76d81471346d6635a3d3717b853ae3cba`).
- `node scripts/backup.mjs` takes consistent copies while WAL is in use;
  `node scripts/restore.mjs` restores one after stopping the server.
- `node scripts/ledger-integrity.mjs` reports schema version, FK status, row
  counts, Σdebit/Σcredit and violations. It must print `violations: none`.

The D1 copy is not a file, so it is backed up by taking another copy with
`export-to-d1.mjs` (the reverse direction is a SQLite export from D1 through the
same guarded route).

## 6. Health, limits, and what to watch

`/api/health` is unauthenticated and deliberately boring: it proves the process
can reach its ledger and write to its evidence store, and exposes no tenant data.

Platform allowances that shape the design: 50 queries per invocation (one
`batch()` counts as one), 100 bound parameters per statement, no
`BEGIN`/`COMMIT`, no `journal_mode` pragma, foreign keys always enforced. Every
posting is therefore read-then-write, assembled as one batch, with the human
reference allocated beforehand by a guarded upsert (a failed posting skips a
number and never duplicates one).

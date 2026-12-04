# Storage portability — decision record

**Status:** implemented. Two drivers ship: `sqlite` (`node:sqlite`) and `d1`
(Cloudflare D1). Published deployments run `d1` + R2; the Node preview runs
`sqlite` + the filesystem.

## 1. What touches storage

| Concern | Location |
| --- | --- |
| The port (`all`, `one`, `run`, `scalar`, `transaction`, `nextRef`, `ping`) | `src/lib/db/index.ts` |
| Drivers, schema bootstrap, statement splitter | `src/lib/db/driver.ts` |
| Schema, triggers, partial indexes | `src/lib/db/schema.ts` |
| Versioned migrations (SQLite only) | `src/lib/db/migrate.ts` |
| Evidence bytes | `src/lib/attachments/store.ts` (`filesystem` / `r2`) |
| Runtime paths | `src/lib/config/paths.ts` |

No domain module imports a driver. Money is integer paise; nothing floats.

## 2. Why a port and not a repository layer

A repository per entity would have meant rewriting every query, every report and
every test. The port keeps the SQL — which is the same SQLite dialect on both
engines — and replaces only the three things that genuinely differ: how a
connection is opened, how a transaction is expressed, and whether the driver is
synchronous.

The cost is that the helpers are `async`. That is paid once, in `src/lib/db`, and
it is the price D1 charges: a serverless database has no synchronous API.

## 3. Transaction model

Both engines expose one primitive: `transaction(fn)` where `fn` is **synchronous**
and queues statements with `queueRun`/`run`; the queue is then executed as one
atomic unit.

- D1: `db.batch([...])` — atomic, counts as one query against the 50-per-invocation
  limit, and cannot return a value per statement.
- SQLite: `BEGIN IMMEDIATE … COMMIT`, rolled back on any error.

Two consequences, both deliberate:

1. **Reads inside a batch throw.** On D1 the statements have not run, so a read
   would silently see stale data. Failing loudly keeps that from becoming a
   financial bug. Every workflow reads first, then writes.
2. **Reference numbers are allocated before the batch** with one guarded upsert
   (`ON CONFLICT … DO UPDATE … RETURNING`). If the batch then fails, the counter
   has advanced: a skipped number, never a duplicate.

## 4. Engine differences that are handled

| Difference | Handling |
| --- | --- |
| D1 rejects `BEGIN`/`COMMIT`/`journal_mode` | the D1 driver never emits them; schema carries no pragmas |
| D1 `exec()` is line-oriented | `splitSqlStatements()` splits the schema into 44 complete statements (9 triggers kept whole) and runs one atomic `batch()` |
| DDL would run per isolate | only when `schema_meta.version` is missing/older; readiness is a boolean flag |
| Foreign keys always on (D1) | import order is FK-safe; `transactions.reverses_id` / `reversed_by_id` are set in a second pass |
| No filesystem | attachments use R2 under binding `FILES`; the SQLite driver keeps using `data/uploads` |
| No `node:sqlite` | loaded through `process.getBuiltinModule`, and a `.env` that says `KHATA_DB=sqlite` cannot force it inside a Worker |

## 5. Runtime rule that is easy to get wrong

**A promise may not outlive its request on Workers.** Caching a promise on
`globalThis` (the obvious way to open a connection once) makes the *second*
request in an isolate fail with:

> This promise was created by a request that has since ended, so it can never
> settle.

So the driver and the attachment store cache **resolved objects**, and the D1
driver keeps schema readiness in a boolean. Concurrent first requests in a fresh
isolate may each open a handle; that is harmless and idempotent, and it keeps
every promise inside the request that awaits it.

## 6. Verified evidence

Published preview (`driver=d1`, `storage=r2`, `schemaVersion=2`):

- Exact copy of the source ledger: 1 business, 1 user, 31 ledger accounts,
  3 financial accounts, 13 parties, 15 categories, **146 transactions**,
  **292 journal lines**, 38 verification events, 189 audit events, 1 counter,
  **Σdebit = Σcredit = 368,610,000 paise**, 1 reversal link — every table
  matched row-for-row.
- Write path exercised on D1 inside a throwaway tenant: atomic batch write,
  sequential references (`TXN-2099-0001`, `TXN-2099-0002`), a balanced posting
  read back (250,000 = 250,000), the tenant trigger rejecting a journal line that
  claims another business, the rejected batch leaving **nothing** behind
  (atomicity), isolation from the real tenant, and full cleanup.
- 14/14 HTTP checks with a real session cookie; 20/20 consecutive health checks
  after the promise fix; sign-in server action returning a proper error state on
  the published runtime (it previously 500'd because of the promise cache).

## 7. If PostgreSQL is ever needed

The port is the boundary: add a `postgres` driver implementing the same
interface, translate the schema (triggers become constraints/checks where
possible), and keep `transaction(fn)` as "queue, then execute atomically".
Nothing above `src/lib/db` changes. That work has not been started and is not
needed for the current deployment.

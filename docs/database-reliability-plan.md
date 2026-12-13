# Ledger App — database reliability and migration plan

**Status:** plan only. No source file, migration, database record, configuration,
dependency or deployment setting was changed to write this document. Nothing was
deployed.

**Date:** 11 December 2026

**Context:** the published preview failed with "This page could not load" because
the deployed D1 database was missing `parties.city`, `state`, `pincode` and
`city_status`. A repair now exists in the working tree. It is **not committed and
not deployed**, so the live database may still be missing those four columns.
This plan does not assume the repair is live.

---

## 1. Current architecture assessment

### 1.1 One schema, two engines

| Concern | Where | Behaviour |
| --- | --- | --- |
| Storage port | `src/lib/db/index.ts` | `all`, `one`, `run`, `scalar`, `transaction`, `nextRef`; no domain code imports a driver |
| SQLite driver | `driver.ts` → `SqliteDriver` | `node:sqlite` on a file, synchronous, `BEGIN IMMEDIATE` for batches |
| D1 driver | `driver.ts` → `D1Driver` | Cloudflare D1, asynchronous, `batch()` for atomic writes |
| Schema text | `src/lib/db/schema.ts` → `SCHEMA_SQL` | the only definition of shape; both engines run the same text |
| Infrastructure pragmas | `schema.ts` → `SQLITE_PRAGMAS` | SQLite only (WAL, foreign keys, busy timeout); D1 rejects them |
| Historical migrations | `src/lib/db/migrate.ts` | v1–v16 steps, SQLite only |
| Schema helpers | `schema.ts` → `schemaColumns()`, `schemaFingerprint()` | parse the text; no database access |

The schema text produces **50 tables, 536 columns, 57 named indexes and 52
triggers**, split into **159 complete statements**. I measured this by building
`SCHEMA_SQL` in an in-memory SQLite database and counting `sqlite_master`.

### 1.2 Schema version tracking

There are two version stores and one hand-maintained mirror:

- `PRAGMA user_version` — SQLite only, set by `migrateDatabase()`.
- `schema_meta('version')` — both engines; `/api/health` reads this row.
- `SCHEMA_VERSION = 16` in `migrate.ts`, and a separate literal `"16"` in
  `driver.ts`. The comment in `driver.ts` says the two are kept in step by hand.
  No test compares them.

### 1.3 What happens at startup

**SQLite** (`openSqliteDriver`):

1. Apply `SQLITE_PRAGMAS`.
2. `db.exec(SCHEMA_SQL)` — all 159 statements, every one `IF NOT EXISTS`.
3. `migrateDatabase()` — returns immediately when `user_version >= 16`.
4. Upsert `schema_meta('version')`.

**D1** (`D1Driver.initialise`, on the first query of each isolate):

1. Read `schema_meta` for `version` and `schema_fingerprint`.
2. Return if `version >= 16` **and** the fingerprint matches the shipped text.
3. Replay all 159 statements in one `batch()`.
4. `addMissingColumns()` — one `PRAGMA table_info` per table, then one `batch()`
   of `ALTER TABLE … ADD COLUMN` for each missing column.
5. Stamp `version` and `schema_fingerprint`.

Skipping is deliberate: a Workers isolate is short-lived, and replaying 159
statements on every new isolate would add latency and write contention. The
readiness flag is a boolean, never a promise, because a promise cannot outlive
its request on Workers.

### 1.4 Schema fingerprint

`schemaFingerprint()` is FNV-1a over the text of `SCHEMA_SQL`, with the text
length appended (for example `6170d936-e5a9`). It answers one question well:
*"has the schema text changed since this database was stamped?"* It is stored
only by the D1 driver. SQLite never writes it and never reads it.

### 1.5 DDL, indexes, triggers, constraints

- All DDL is `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
  `CREATE TRIGGER IF NOT EXISTS`, plus plain `ALTER TABLE … ADD COLUMN`.
- Column additions are derived from `SCHEMA_SQL` itself, so there is no second
  list to forget.
- Indexes and triggers are created only from the text. Nothing compares them
  with the database at runtime.
- Constraints (CHECK, UNIQUE, foreign keys) are declared inline. There is no
  verification that an existing table still carries them.
- Foreign keys are always enforced on D1 and enforced on SQLite through
  `PRAGMA foreign_keys = ON`.
- Tenant isolation relies on 52 triggers. A missing trigger is a silent security
  and integrity gap, and no check looks for one.

### 1.6 Concurrency

- Readiness is one boolean per driver instance. Each isolate, and each concurrent
  first request in a fresh isolate, runs the bootstrap independently.
- D1 makes each `batch()` one atomic SQLite transaction. It does not make the
  read-then-write decision atomic: two callers can both read "column missing"
  and both try to add it.

### 1.7 Backup and recovery

| Runtime | Before a migration | Restore |
| --- | --- | --- |
| SQLite | `VACUUM INTO backups/ledger-pre-v16-<stamp>.db` when the database has data | `scripts/restore.mjs` after stopping the server |
| D1 | nothing in the code | D1 Time Travel exists (7 days on the free plan, 30 on paid, always on, no extra cost) but is not documented, not exercised and not captured per release |

`scripts/backup.mjs`, `scripts/ledger-integrity.mjs` and `scripts/restore.mjs`
cover SQLite only. There is no D1 backup in the release procedure.

### 1.8 CI and deployment verification

- There is no CI. `.github/workflows` does not exist. Checks are npm scripts run
  by hand: `typecheck`, `build`, `test:boundary`, `test:headers`, `test:pragma`,
  `test:d1-schema`, and the QA suites in `qa/`.
- Publishing is `sites_prepare_next` then `sites deploy`. The pipeline has no
  migration step and no hook between "built" and "serving".
- `freebuff.wrangler.jsonc` is generated for the local build and points at a
  placeholder D1 id (`0000…0001`). The real database is attached by Sites, so
  `wrangler d1 …` in this repository cannot reach the deployed database.
- The deployment runbook (`docs/deployment.md` §4) checks `/api/health`. That
  endpoint only reports `schema_meta.version` and whether three intake tables
  exist. During the incident it answered **200 with `schemaVersion: 16`** while
  `parties.city` was missing.

---

## 2. Weaknesses discovered

Each weakness below is either demonstrated or read directly from the code. The
demonstrations were run against the real driver in this working tree.

### W1 — Indexes are created before missing columns are added (severe)

`initialise()` sends the whole schema, including indexes, in one batch, and only
then calls `addMissingColumns()`. SQLite refuses to create an index on a column
that does not exist, and a failed D1 batch rolls back in full.

I built a database from `SCHEMA_SQL`, dropped `statement_lines.counterparty_vpa`
and its index, then ran the real `D1Driver`:

```
bootstrap failed: no such column: counterparty_vpa
counterparty_vpa restored: false
```

Today this is latent: no v16 column carries an index. The moment a migration
adds a column **and** an index on it, every database that needs that column will
fail every request. The current repair cannot fix such a database.

### W2 — Concurrent first requests can fail (demonstrated)

Three concurrent first requests against one database that needed the four v16
columns restored, through three driver instances:

```
request 1: ok
request 2: duplicate column name: city
request 3: duplicate column name: city
columns now: true,true,true,true
```

The data is correct and nothing is corrupted. The requests fail. On the live site
this is a burst of 500s right after a schema change: the worst possible moment,
because it is when users first arrive at the new version.

### W3 — Applied migrations are not recorded

Only the final version and the text fingerprint are stored. There is no row per
step, no checksum, no timestamp, no outcome. So we cannot answer: which steps ran,
which failed, when, and did the text match what ran? The v1–v16 functions exist,
but nothing records that a given one completed.

### W4 — The fingerprint checks text, not structure

A matching fingerprint only means *"the database was stamped by the same text"*.
It does not mean the objects are there. Delete an index or a tenant trigger by
hand and the fingerprint still matches, so nothing is repaired. It is also 32-bit
FNV-1a, so collisions are possible, and a comment-only edit changes it and
triggers a full replay. SQLite ignores it completely.

### W5 — SQLite does not repair drift at all (demonstrated)

`migrateDatabase()` returns as soon as `user_version >= SCHEMA_VERSION`. I built a
database at `user_version = 16`, dropped `parties.city`, and opened it with
`openSqliteDriver`:

```
sqlite query after drift failed: no such column: p.city
```

So the engine that runs the QA suites and the Node preview has no repair path.
The D1 driver is now safer than SQLite, which is backwards: the risky runtime
should not be the only one with a safety net.

### W6 — The version number is mirrored by hand

`migrate.ts` says `16`; `driver.ts` says `"16"` in a string. A bump in one place
and not the other either replays DDL forever or skips a needed change. No test
compares them.

### W7 — A failure appears as page errors, not as "not ready"

DDL runs inside a normal request. If it throws, that request fails. The next
request tries again and fails the same way. `/api/health` does not test the
structure, so it can report "ok" while pages fail. The error boundary then shows a
generic box, which is what the user saw.

### W8 — No deployment gate

Nothing forces the database to be current before users reach the new version.
The runbook's health check is too shallow to notice a missing column, and the
pipeline has no migration step.

### W9 — D1 recovery is undocumented and unrehearsed

SQLite has a backup and a restore script. D1 has Time Travel, which is always on
and free, but no one captures a bookmark before a release and no document says how
to restore. The first time we need it would also be the first time we try it.

### W10 — Two scripts still expect schema v2

`scripts/preflight.mjs` fails the check `ledger schema is current` unless
`PRAGMA user_version === 2`, and `docs/deployment.md` shows `schemaVersion: 2` in
its health examples. On a current v16 database the preflight would report a
blocking failure. This is stale, not harmful to data, but it trains people to
ignore the check.

---

## 3. Proposed migration architecture

The goal is: **a deployed version must know, before it serves money data, that
its database has the shape it needs — and must be able to reach that shape
without a human.**

### 3.1 One version, one source of truth

Move `SCHEMA_VERSION` into `schema.ts` (which imports nothing from Node) and
import it from `migrate.ts` and `driver.ts`. Delete the string literal in
`driver.ts`. A single test asserts that the value compiled into the Worker equals
the value used by the SQLite migrator.

### 3.2 A migration ledger

New table, in both engines:

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,      -- fingerprint of the statements for that step
  applied_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('applied','failed')),
  error TEXT
);
```

Every step writes a row with status `applied` in the **same transaction** as its
DDL. A failure writes a `failed` row in a separate, best-effort transaction
because the DDL transaction has rolled back. `schema_meta('version')` stays as
the fast-read mirror, so `/api/health` does not change shape.

### 3.3 One ordered, atomic bootstrap batch

Replace the three batches in `initialise()` with one ordered batch:

1. `CREATE TABLE … IF NOT EXISTS`
2. `ALTER TABLE … ADD COLUMN` for every column the database lacks
3. `CREATE INDEX … IF NOT EXISTS`
4. `CREATE TRIGGER … IF NOT EXISTS`
5. ledger row, `schema_meta('version')`, `schema_meta('schema_fingerprint')`

Order is the fix for **W1**: by the time an index statement runs, its column
exists. Atomicity is kept: D1 commits the whole batch or none of it. The cost is
one extra round trip to read `PRAGMA table_info` before the batch — acceptable,
because this path runs once per schema change, not once per request.

The statements are classified by their leading keyword after the splitter, so
there is still no second list to maintain.

### 3.4 Structural verification

Add `expectedSchema()` to `schema.ts`. It parses `SCHEMA_SQL` into four sets:
table names, `table.column` names, index names and trigger names. Add
`compareSchema(actual, expected)` that returns the four differences.

Two uses:

- **Repair:** the column diff drives step 2 above. (Already true; this makes it
  explicit and testable.)
- **Readiness:** a deep check on demand. One query is enough for names:
  `SELECT type, name, tbl_name FROM sqlite_master`. Columns can be read in one
  query on SQLite with a join on `pragma_table_info`:

  ```sql
  SELECT m.name AS tbl, p.name AS col
  FROM sqlite_master m JOIN pragma_table_info(m.name) p
  WHERE m.type = 'table'
  ```

  I ran this on SQLite: 536 rows, correct. **It has not been verified on D1**, so
  the deep check must fall back to per-table `PRAGMA table_info` until it is.
  That fallback is 50 statements against a 50-query-per-invocation budget, so the
  deep check belongs in an operator endpoint or a script, not in `/api/health`.

### 3.5 Failure classification

- `duplicate column name`, `already exists` → the intent is already true; re-read
  the structure and continue. These are the two errors that concurrent repair
  produces (**W2**).
- Anything else → stop, record `failed`, and let the request fail with the real
  message. Never continue to a query that will fail differently.
- At most two attempts per boot. A third attempt cannot succeed if two did not.

### 3.6 What stays

`migrate.ts` keeps the historical data steps: the v2 reclassification, the v16
role and account backfills. Those are data changes with audit trails, not shape
repairs, and they must not run twice. They stay versioned and guarded by
`user_version`, with the ledger recording what they did.

---

## 4. D1 and SQLite compatibility strategy

| Rule | Why |
| --- | --- |
| One schema text | The engines are the same SQLite; a second schema would drift. |
| No PRAGMA in `SCHEMA_SQL` | D1 rejects `journal_mode` with `SQLITE_AUTH`. |
| No `BEGIN`/`COMMIT` in D1 | D1 rejects transaction control; `batch()` is the transaction. |
| One statement per batch entry | D1 `exec()` is line-oriented; a merged statement silently runs only its first command. The splitter now produces 159 statements with no merges. |
| Table → column → index → trigger order | Column additions must land before anything that references them (**W1**). |
| Same repair code on both engines | Otherwise SQLite keeps a gap (**W5**). |
| `ALTER TABLE ADD COLUMN` only | Both engines support it. Neither supports adding a `UNIQUE` or `PRIMARY KEY` column, and a `REFERENCES` column needs a NULL default. |
| Additive changes only | Old code must keep reading a migrated database. This is the rollback story. |

Engine limits that shape the design: 50 queries per Worker invocation (a batch
counts as one), 100 KB per statement, no synchronous API on D1, foreign keys
always on. The proposed bootstrap costs **2 D1 calls** (read, then one batch),
down from 4 today.

Structural parity is checked by a test that builds both engines from the same
text and compares `sqlite_master` plus all 536 columns.

---

## 5. Deployment sequence

### 5.1 The honest constraint

The Sites pipeline builds and deploys the Worker. It exposes no migration hook,
and this environment holds no Cloudflare credential, so D1 cannot be reached
except through the Worker. `freebuff.wrangler.jsonc` points at a placeholder
database, so `wrangler d1 migrations apply` cannot target the real one.

**Therefore a strictly pre-traffic migration is not achievable today.** Two
honest options remain, and the plan uses both:

1. A **guarded migration route** inside the Worker, called once after deploy and
   before anyone is told the release is live. It uses the same token guard as the
   existing import route (`KHATA_IMPORT_TOKEN`, constant-time compare, 404 when
   unset).
2. The **lazy bootstrap stays** as a safety net, but fixed (W1, W2) and made
   observable (W7). A user must never be the first caller that discovers a schema
   problem.

If a Cloudflare API token is ever added to the deploy environment, option (3)
becomes the primary path: `wrangler d1 migrations apply <db> --remote` before
`deploy`, with the route kept as a fallback.

### 5.2 Target sequence

| Step | Who | Pass condition |
| --- | --- | --- |
| 1. Build | `sites_prepare_next` | build exits 0 |
| 2. Structure gate | `npm run test:db` (new) | fresh build, upgrade matrix, parity, splitter, no destructive statement |
| 3. Deploy | `sites deploy` | `published: true` |
| 4. Migrate | `POST /api/admin/migrate` with the operator token, once | 200, ledger row present, structure diff empty |
| 5. Ready | `GET /api/health?deep=1` with the operator token | `schema.ready: true`, `drift: []` |
| 6. Smoke | `node scripts/verify-preview.mjs --url <site>` | all checks pass |
| 7. Announce | operator | only after 4–6 |

Step 5 needs a secret because a deep check is 50+ queries. The public
`/api/health` keeps its current shape and gains one small field: the stored
fingerprint, so a mismatch is visible without a token.

---

## 6. Concurrency and recovery strategy

### 6.1 Concurrency

- **D1 facts:** `batch()` runs its statements in order in one SQLite transaction
  and commits them together; a failure rolls the whole batch back. Transaction
  control statements are rejected. Writes are serialised, decisions are not.
- **The race:** two isolates read the structure, both see a column missing, both
  batch an `ALTER`. One wins; the other gets `duplicate column name` and rolls
  back. Demonstrated in **W2**.
- **Minimal fix (recommended):** bounded retry plus error classification (§3.5).
  No new lock table, no clock dependency, self-healing.
- **Stronger fix (optional):** an atomic claim before doing work:

  ```sql
  INSERT INTO schema_meta (key, value) VALUES ('migration_lock', ?)
  ON CONFLICT (key) DO NOTHING RETURNING key
  ```

  A single statement decides one winner. Losers wait briefly and re-read; a stale
  lock expires by timestamp. This is a small addition but adds a failure mode
  (stuck lock), so it is Phase 3, only if the retry proves insufficient in
  practice.

### 6.2 Backup requirements

- **SQLite:** keep the existing `VACUUM INTO` backup before any step that changes
  a populated database, and keep printing its path.
- **D1:** Time Travel is always on, costs nothing, and holds 7 days on the free
  plan and 30 on paid. Before every release, record the current bookmark from
  `wrangler d1 time-travel info` (or the dashboard) in the release note. Restore
  is destructive and overwrites the database in place, and it cancels in-flight
  queries, so it is a last resort, not a routine step.
- **Independent copy:** the existing `export-to-d1.mjs` copies a ledger into D1.
  The reverse direction (D1 → SQLite file) should exist before the first
  destructive change, so a restored copy can be inspected without touching the
  live database.

### 6.3 Failure handling

1. DDL transaction fails → roll back everything, write a `failed` ledger row.
2. The request fails with the real message; the error boundary shows the box,
   as today, but health now reports `ready: false` with the drift list.
3. Every later request retries the same bounded repair, so a transient cause
   (a lock, a network error) heals without a redeploy.
4. A persistent cause needs a code fix or a restore. It must never be "fixed" by
   dropping tables or re-seeding.

### 6.4 Recovery procedures

| Situation | Action |
| --- | --- |
| Migration failed on SQLite | Stop the server, restore the `VACUUM INTO` file, open with the previous build |
| Migration failed on D1 | Restore the bookmark recorded before the release, then redeploy the previous build |
| Bad code, good schema | Redeploy the previous build; additive changes stay readable |
| Corrupted data, schema fine | Restore, then compare table counts and Σdebit = Σcredit with `ledger-integrity` |
| Missing financial rows after a restore | Restore to an earlier point. Never insert zeros to fill a gap |

After any restore: run `scripts/ledger-integrity.mjs` and require
`violations: none`, plus matching `Σdebit = Σcredit`. A restore that cannot pass
that check is not finished.

### 6.5 Rollback limits

- A committed `ALTER TABLE` or `CREATE` cannot be undone by reverting code. The
  only rollback is a restore.
- `DROP COLUMN` deletes data. SQLite also refuses to drop a column that an index
  uses (I hit this while building the W1 case), so a destructive change usually
  needs an index drop first, which is another irreversible step.
- A point-in-time restore loses every write after that point, including real
  payments.
- This is why the architecture is additive only. Additive changes need no data
  rollback, which is the whole safety argument in
  `docs/phase-2-architecture-proposal.md` §6.3.
- A future change that genuinely needs a drop or rename must use an explicit
  table rebuild (create new, copy, verify counts and totals, swap, keep the old
  table until a later release). That is not in scope here, and it must never be
  written as an automatic repair.

---

## 7. Automated testing plan

One new suite, `qa/database-migration-tests.cjs`, run by `npm run test:db`, with
the same fake-D1-over-`node:sqlite` harness that `qa/d1-schema-repair-tests.cjs`
already uses. It must not need network access or a paid service.

| # | Scenario | Setup | Expected |
| --- | --- | --- | --- |
| 1 | Fresh database | empty file | 50 tables, 536 columns, 57 indexes, 52 triggers; version and fingerprint stamped; no `ALTER` |
| 2 | Existing database upgrade | build at v15 shape, migrate | all steps applied in order, ledger rows for 16, data unchanged |
| 3 | Missing columns | drop `parties.city/state/pincode/city_status` | restored, query works, fingerprint stamped, version unchanged |
| 4 | Missing index | drop `idx_statement_lines_vpa` | recreated even though the fingerprint matches |
| 5 | Missing table | drop `party_roles` | recreated with its index and triggers |
| 6 | Missing trigger | drop a `trg_*_tenant_immutable` | recreated; tenant rule rejects a cross-business update again |
| 7 | Missing indexed column (W1) | drop `counterparty_vpa` and its index | bootstrap succeeds in one batch; column and index restored |
| 8 | Partially completed migration | ledger says applied, structure missing | detected as drift and repaired; ledger not duplicated |
| 9 | Duplicate migration attempt | run the bootstrap twice | second run does zero DDL, one read |
| 10 | Concurrent migration attempt (W2) | 3 drivers, same database, one tick | all 3 requests succeed; exactly one ledger row |
| 11 | Data preservation | 146 transactions, 292 lines, 13 parties | row counts, Σdebit = Σcredit and reversal links identical after every upgrade path |
| 12 | Version incompatibility | database newer than the build | clear refusal, no downgrade, no DDL, health `ready: false` |
| 13 | Version parity (W6) | compile-time constants | `SCHEMA_VERSION` in both engines equal; fails the build otherwise |
| 14 | Structure parity | build both engines | `sqlite_master` and all columns identical |
| 15 | Splitter | `SCHEMA_SQL` | 159 statements, one object each, trigger bodies whole |
| 16 | Additive only | scan migration text | no `DROP`, `DELETE`, `UPDATE … = 0`, `TRUNCATE`; fails the build |

Existing suites to keep in the gate: `test:d1-schema`, `test:pragma`,
`phase2a-tests`, `financial-correctness-tests`, `tenant-audit`.

Publish gate (`npm run test:db`) runs 1–16 and must exit 0 before a deploy.

---

## 8. Implementation phases

### Phase 0 — make the live repair real (no new code)

The repair exists in the working tree only. Before anything else: finish the
review, publish, open the site once so the first request repairs D1, then check
`/api/health` and `/customers`. Record the result. If the deployed database is
still missing the four columns, nothing in this plan is proven on the live
database.

Exit: `/`, `/customers`, `/transactions`, `/settings` return 200 on the live site.

### Phase 1 — smallest safe, lasting protection (recommended)

Six files, no new dependency, no change to authentication, OTP, financial
calculations or the phone layout:

1. `src/lib/db/schema.ts` — `SCHEMA_VERSION` here; `expectedSchema()`;
   `compareSchema()`.
2. `src/lib/db/driver.ts` — order the bootstrap batch (§3.3), retry once with
   error classification (§3.5), write the ledger row, keep the boolean flag.
3. `src/lib/db/index.ts` — pass the same repair path to the SQLite driver.
4. `src/lib/db/migrate.ts` — import the shared version; drop the early return
   when the fingerprint is not stamped (W5).
5. `src/app/api/health/route.ts` — add `schema.storedFingerprint` and
   `schema.ready`.
6. `qa/database-migration-tests.cjs` + `package.json` — the suite above.

This closes W1, W2, W3, W4 (partly), W5, W6, W7 (partly) with one reviewable
change. Effort: one day, plus the QA run. Risk: the bootstrap path changes, so
Phase 1 must be proved on a fresh database, the deployed shape and three
concurrent first requests before deploy.

### Phase 2 — deployment gate

Guarded `POST /api/admin/migrate` and `GET /api/health?deep=1`, plus a runbook
section that makes steps 4–6 of §5.2 mandatory. Closes W8.

### Phase 3 — SQLite parity and stale scripts

Unify the repair for both engines (part of Phase 1 above if done in one pass),
fix `scripts/preflight.mjs` to compare against `SCHEMA_VERSION` instead of `2`
(W10), and correct the health examples in `docs/deployment.md`.

### Phase 4 — CI

Run `typecheck`, `build`, `test:db` and the financial suites on every change. The
suite already exists by then; CI only needs to exist.

### Phase 5 — optional, later

Versioned `.sql` migration files and `d1_migrations` compatibility, only if a
Cloudflare credential becomes available. Not needed for the protections above and
not worth the dependency now.

---

## 9. Risks and trade-offs

| Risk / trade-off | Effect | Mitigation |
| --- | --- | --- |
| DDL in the request path | first request after a release is slower; a failure is a 500 | fixed ordering, retry, 2 D1 calls, health reports readiness, operator calls the route first |
| Self-repair hides a missing migration | a flaw in a step is papered over | ledger row per step plus a structural diff; the test suite pins both |
| Text fingerprint | collisions; comment edits trigger a replay | structure comparison for real checks; replay is idempotent by design |
| One batch is all-or-nothing | a single bad statement blocks the release | the build gate runs the same batch against fresh and upgraded databases |
| Additive-only rule | drops and renames need a manual rebuild | accepted: it is what makes rollback a code change, not a data change |
| D1 50-query budget | deep checks cannot run per request | deep check behind a token, public health stays 3–6 queries |
| No deploy hook | the migration cannot be strictly pre-traffic | guarded route + mandatory runbook steps; documented, not pretended |
| Time Travel restore | overwrites in place, cancels in-flight queries, limited window | record the bookmark per release; keep an independent SQLite copy |
| Hand-mirrored version | drift between engines | removed in Phase 1 by a single constant and a test |
| Retry before lock | two repairers can still both attempt | second attempt reads first and does nothing; a lock is Phase 3 if needed |

---

## 10. Recommendation

Adopt **Phase 0 and Phase 1**. That is the smallest safe implementation that
gives lasting protection.

Phase 1 is one reviewable change to five source files plus one test file. It
turns the bootstrap into a single ordered transaction, records what ran, repairs
both engines, survives concurrent first requests, and makes the schema state
visible from health. It adds no dependency, no paid service, no authentication
change and no financial change. It fixes the two defects demonstrated in this
document, W1 and W2, which today would turn a future column-plus-index change
into a total outage.

Do not start Phase 3 (a lock table) or Phase 5 (SQL migration files) unless a
real failure shows the simpler design is not enough.

Until Phase 0 is done, the deployed database must be treated as possibly
incomplete: the repair is in the working tree, not live.

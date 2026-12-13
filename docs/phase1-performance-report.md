# Ledger App — Phase 1 performance report

Date: 2026-12-11
Scope: the root causes named in `docs/performance-report.md`.
Status: implemented and tested locally. **Not deployed.** No production data was
touched.

---

## 1. Files changed

Database layer

| File | Change |
| --- | --- |
| `src/lib/db/driver.ts` | New `readBatch()` on both drivers. D1: one `batch()` call, results in order. SQLite: the same statements run in order. |
| `src/lib/db/index.ts` | New `readQueries()`: runs independent named reads in one round trip. Refuses to run inside a write batch. |
| `src/lib/verification.ts` | `trustBreakdownQuery()` and `trustBreakdownFromRow()` split out, so the evidence read can join a screen's batch. `trustBreakdown()` unchanged for callers. |
| `src/lib/finance/summary.ts` | Five sequential reads become `financialSummaryQueries()` (one batch) plus `financialSummaryFromRows()`. Same SQL, same figures. |
| `src/lib/queries/accounts.ts` | `accountsQueries()` / `accountsFromRows()`; three reads in one call. |
| `src/lib/queries/parties.ts` | `partiesQuery()` / `partiesFromRows()`. `partyTotals()` now takes the rows it already has, instead of reading the list again. |
| `src/lib/queries/outstanding.ts` | `openItemsQuery()`, `openItemsFromRows()`, `unappliedPaymentsQuery()`, `unappliedPaymentsFromRows()`. |
| `src/lib/queries/transactions.ts` | `transactionsQueries()` / `transactionsPageFromRows()`; `listTransactions()` keeps its signature. |
| `src/lib/queries/form-options.ts` | Query builders for the four option lists; `getFormOptions()` is one batch. |

Authentication

| File | Change |
| --- | --- |
| `src/lib/auth/context.ts` | New `resolveSessionContext(token)`: one joined query returns the session, its user, every membership with its business, and the declared language. The session is written only when it expired, is orphaned, points at a business the user is not in, or is more than 60 s stale. The language is part of the context. |
| `src/lib/workspace.ts` | `getLocale()` reads the language from the session context instead of its own query. |

Screens

| File | Change |
| --- | --- |
| `src/lib/queries/dashboard.ts` | Two batches instead of seven sequential waits. |
| `src/lib/queries/reports.ts` | One batch of 13 statements instead of 13 sequential reads. |
| `src/app/(app)/transactions/page.tsx` | Page rows, count and three filter lists in one batch. |
| `src/app/(app)/settings/page.tsx` | Four independent reads started together. |
| `src/components/party-list.tsx` | Totals from the list already loaded; no second read. |
| `src/app/(app)/{transactions,reports,customers,suppliers,intake,settings,accounts}/loading.tsx` | New loading states (7 files). |
| `package.json` | `npm run test:phase1`. |

Tests and tools

| File | Change |
| --- | --- |
| `qa/phase1-performance-tests.cjs` | New regression suite (39 checks). |
| `qa/phase1-snapshot.cjs` | Dumps every read model for a before/after comparison. |
| `qa/phase1-snapshot-compare.cjs` | Fails on any difference in a row or a figure. |

No change to: the posting engine, the money maths, balances, dues, collections,
supplier payments, OTP, Truecaller, password login, permissions, tenant
triggers, the schema, or the phone-only layout.

---

## 2. Root causes addressed

**R1 — Authentication was six round trips, and one of them was a write.**
The session, user, membership list, business row and last-seen update were five
separate reads plus a write on every page. They are now **one joined query**.
The join is by the SHA-256 of the token, and the business shown is always one of
the user's own memberships.

**R2 — The session was written on every navigation, even when nothing changed.**
The old `UPDATE ... WHERE last_seen_at < ?` skipped the *change*, not the
*statement*: D1 still took a write on every tap. The row is now checked after it
is read, and the statement is sent only when the stamp is over 60 s old. The
sliding expiry window is unchanged.

**R3 — Independent reads waited for each other.**
`getFinancialSummary()` was five sequential reads inside a "parallel" wave; the
dashboard had two more waves; reports had 13 sequential reads; the entry form
read four option lists one after another. These are now **D1 batches**: one
request, one transaction, results in order. Only genuinely independent
statements are batched — a read that needs an earlier result stays a separate
call.

**R4 — The same list was read twice on the people screen.**
`PartyList` read the contacts, then `partyTotals()` read them again. The totals
are now computed from the rows already in memory: **zero extra calls**.

**R5 — Every page waited on everything before it could draw.**
Seven screens had no loading state, so the old page stayed on screen until the
render finished. Each now has a skeleton that matches its real shape. This is
supplementary: it does not replace R1–R4.

**Why this is safe:** every batched statement is the same SQL text with the same
parameters as before. A snapshot of all 14 read models taken before the change
and after it is byte-identical (section 6).

---

## 3. Database round trips before and after

A "round trip" is one wait on the database. This is the number that sets the
delay on D1. A batch is one wait, however many statements it carries.

| Screen | Waits before | Waits after | Statements before | Statements after |
| --- | --- | --- | --- | --- |
| Home | 15 | **4** | 24 | 19 |
| Reports | 17 | **2** | 19 | 14 |
| Activity | 11 | **2** | 11 | 6 |
| People | 8 | **2** | 8 | 2 |
| Add entry | 10 | **2** | 12 | 7 |
| Settings | 11 | **3** | 11 | 6 |

Measured on the data layer alone by the new test (auth counted separately):

```
home:       2 calls, 16 statements, 0 writes
reports:    1 call,  13 statements, 0 writes
people:     1 call,   1 statement,  0 writes
add entry:  1 call,   4 statements, 0 writes
activity:   1 call,   5 statements, 0 writes
auth:       1 call,   1 statement,  0 writes
```

The remaining waits on Home are: auth (1), the welcome check (1), and the two
dashboard batches (2). `getLocale()` no longer costs a call.

---

## 4. Session writes before and after

| Situation | Before | After |
| --- | --- | --- |
| Ordinary navigation | 1 `UPDATE sessions` | **0** |
| Second navigation within a minute | 1 `UPDATE sessions` | **0** |
| Navigation after more than 60 s | 1 `UPDATE sessions` | 1 `UPDATE sessions` |
| Expired session | 1 read + 1 delete | 1 read + 1 delete |
| Session pointing at a foreign business | 1 read + 1 update | 1 read + 1 update |

Measured: `auth writes nothing on an ordinary navigation` — 0; `a repeat
navigation writes nothing` — 0; `a stale session is extended once` — 1, and the
stamp moved forward.

---

## 5. Response time

### Measured: the real server, signed in, locally

A production build (`npm run build`), `next start` on port 3105, a real session
cookie, a copy of the ledger. Three requests each, warm server:

| Screen | Status | TTFB |
| --- | --- | --- |
| Home | 200 | 30 ms (first 77 ms) |
| People | 200 | 13–21 ms |
| Activity | 200 | 26–44 ms |
| Reports | 200 | 23–39 ms |
| Add entry | 200 | 13–38 ms |
| Settings | 200 | 17–23 ms |
| Accounts | 200 | 11–22 ms |
| Suppliers | 200 | 11–14 ms |

No server error was logged. Every screen renders.

**Before, on the same machine:** not measured, and I will not pretend otherwise.
The local database answers in microseconds, so the wall time here is almost all
CPU and HTML rendering; the extra round trips cost nearly nothing on SQLite. The
old and new read models take the same SQL time (dashboard 21.5 ms before,
22.8 ms after, on a comparable dataset). **This local number therefore does not
show the gain, and is not evidence of one.**

### Estimated: the deployed D1 cost

The Phase 0 measurement on the live site put one D1 round trip at
**0.10–0.15 s**. Applying that to the waits above:

| Screen | Before | After |
| --- | --- | --- |
| Home | 1.5 – 2.3 s | **0.4 – 0.6 s** |
| Reports | 1.7 – 2.6 s | **0.2 – 0.3 s** |
| Activity | 1.1 – 1.7 s | **0.2 – 0.3 s** |
| People | 0.8 – 1.2 s | **0.2 – 0.3 s** |
| Add entry | 1.1 – 1.7 s | **0.2 – 0.3 s** |
| Settings | 1.1 – 1.7 s | **0.3 – 0.45 s** |

This is arithmetic on a measured per-call cost, not a new live measurement. It
was **not** re-measured on the deployed app: that needs a signed-in session on
the live database, and this phase does not deploy. The first real check after a
deploy is `curl` timing on `/api/health` and a signed-in click on Home.

---

## 6. Tests executed and results

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | 0 errors |
| `npm run build` | 0 errors, all routes built |
| `node scripts/architecture.mjs` | 1 violation, unchanged and pre-existing: `src/lib/actions/sound.ts:setSound` |
| `node qa/phase1-performance-tests.cjs` | **39 passed, 0 failed** |
| `node qa/phase1-snapshot-compare.cjs` | **Every read model returns the same rows and figures** |
| `node qa/financial-tests.cjs` | 107 passed, 0 failed |
| `node qa/financial-correctness-tests.cjs` | 122 passed, 0 failed |
| `node qa/phase2a-tests.cjs` | 43 passed, 0 failed |
| `node qa/discovery-tests.cjs` | 127 passed, 0 failed |
| `node qa/d1-schema-repair-tests.cjs` | 12 passed, 0 failed |
| `node qa/sqlite-pragma-tests.cjs` | 12 passed, 0 failed |

The new suite covers:

- **Authentication:** a valid session resolves to its user, business, role and
  memberships; a repeat navigation writes nothing; a stale session is extended
  once; an expired session is refused and deleted; a revoked token is refused;
  an unknown token is refused.
- **Tenant isolation:** a user with no membership sees no books and loses the
  session; a session pointed at another tenant falls back to a real membership
  and is corrected in the row; another tenant's dashboard is empty.
- **Round trips:** home ≤ 2, reports 1, people 1, add entry 1, activity 1; no
  read writes.
- **Duplicate reads:** `partyTotals()` makes 0 calls and returns the sum of the
  list it was given.
- **Financial consistency:** the ledger balances; the dashboard and the summary
  agree on profit for the same period; the report and the summary agree on cash
  received; cash + bank equals the total.
- **D1 compatibility:** a D1-shaped binding (same `prepare` / `batch` /
  `{ results }` shape) runs all reads in **one** batch call, returns one row set
  per statement in order, and returns byte-identical rows to the SQLite driver.

**Snapshot proof:** all 14 read models — dashboard, two report periods, two
transaction pages, both contact lists, accounts, financial summary, form
options, open bills for both sides, unapplied payments — were dumped before the
change and after it. `phase1-snapshot-compare.cjs` walked every field and found
no difference.

---

## 7. Remaining bottlenecks

Listed in the order they now cost the most:

1. **The welcome check on every app page.** `needsWelcome()` runs one query
   (two when the user has a phone identity). It can be folded into the session
   join as a `COUNT`, which removes the last auth-side wait.
2. **`ensureBootstrapPasswords()` on the first request of each worker.** One
   `SELECT` per new isolate. It exists to give the first account a password, so
   it should stay, but it could be skipped once the business has an owner with a
   hash — one cheap row in `schema_meta`.
3. **The schema check on each new D1 isolate.** `ensureSchema()` reads
   `schema_meta` before the first query. It is one call, not per statement, but
   it is still on the first request of every isolate.
4. **Auth is one call but still its own wait.** It cannot join a page's batch
   without passing the raw token into every query layer, which would weaken the
   boundary. One wait is a fair price.
5. **One session write a minute.** Sliding expiry needs it. It can move to
   `waitUntil` later so the person never waits for it.
6. **First load is unchanged.** 1.6 MB of static files and 328 KB of three font
   families. This affects the first open, not a tap.
7. **The client shell re-renders on every navigation.** `AppChrome` is a client
   component around every page and reads `useSearchParams()`. Separate work.
8. **No HTTP caching for pages.** Every screen stays dynamic by design because
   it depends on the session. That is correct for financial data; the answer is
   fewer calls, not a cache.

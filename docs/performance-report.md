# Why Ledger App feels slow — root cause report

Date: 2026-12-11
Status: report only. No source, database or deployment was changed.
Live site measured: `https://payment-ledger-app-ndyeiw-preview.freebuff.site`

---

## 1. The answer in one paragraph

Every tap on a link is a full server render, and that render must talk to the
remote database (Cloudflare D1) many times in a row. On the live deployment each
database call costs about **100–150 ms**, and the home screen needs **15 calls
one after another** (24 statements in total). So one tap waits about **1.5–2.5 s
before the first byte of the next page arrives**. The app then draws nothing new
until that render finishes, because only one of the 33 screens has a loading
state. The database is not slow and the SQL is not slow: the same home screen
runs in **21.5 ms** on a local database with 1,805 postings. The cost is the
**number of network round trips per navigation**, repeated on every tap.

---

## 2. What I measured, and how

| What | How | Result |
| --- | --- | --- |
| Remote cost of one page request | `curl` to the live site, 3–5 times each | see below |
| Database statements per screen | `node qa/app-perf.cjs` with the built-in query counter, 1,805 postings | home 16 statements / 21.5 ms |
| Statements per screen (server code) | read the auth, layout and query modules | table in section 4 |
| Client payload | size of `.next/static`, chunk list | 1.6 MB static, 15 chunks on `/login` |
| OCR payload | size of `public/ocr` | 38 MB, but loaded only when you scan |

Live site, from this machine:

```
/api/health   (7 database calls, one row each)   1.1 s – 2.3 s   checkMs 1.05 s – 1.18 s
/customers    no cookie     (0 database calls)   0.10 s – 0.58 s
/customers    junk cookie   (3 database calls)   0.42 s – 0.80 s
```

The junk-cookie request runs three calls (one schema read, one password check,
one session lookup) and then redirects. It costs about **0.3 s more** than the
same request with no cookie. That gives **about 0.10–0.13 s per database round
trip**. The health endpoint, which does seven calls in a row, takes about
**1.1 s inside the worker** (`checkMs`). Both numbers agree.

So the rule is simple: **each extra database round trip on a page costs the user
about 0.1–0.15 s.**

---

## 3. What is not the cause

I checked these and they are not the reason a tap is slow:

- **Book size.** The home read model takes 21.5 ms for 1,805 postings and 3,610
  journal lines. Reports and lists are 1–6 ms. The SQL is fine.
- **The OCR engine.** `public/ocr` is 38 MB, but it loads only when a person
  scans a document. It is not in the home or navigation payload.
- **The service worker.** `public/sw.js` caches only icons, sounds and the
  manifest. It never touches pages or API responses, so it adds no delay.
- **First-load JavaScript.** 1.6 MB of static files and 15 chunks is normal for
  Next.js, and it is cached after the first visit. It slows the first open, not a
  tap after the app is open.
- **A brand-new worker on every request.** Every health call reported
  `uptimeSeconds: 0`, which may mean a fresh worker instance. But a repeat call
  still took 1.5 s, and `checkMs` alone was 1.1 s. A new instance is therefore
  not the main cost.

---

## 4. Where the time goes on each screen

The number below is the **length of the chain**: how many times the server must
wait for the database before it can send the page. That chain, not the statement
count, sets the delay.

| Screen | Waits in a row | Statements | Delay at 0.1–0.15 s per wait |
| --- | --- | --- | --- |
| Home `/` | 15 | 24 | 1.5 – 2.3 s |
| Reports `/reports` | 17 | ~19 | 1.7 – 2.6 s |
| Activity `/transactions` | 11 | 11 | 1.1 – 1.7 s |
| Add `/intake` | 11 | 12 | 1.1 – 1.7 s |
| People `/customers` | 8 | 8 | 0.8 – 1.2 s |

### The home screen in detail

```
1  ensureBootstrapPasswords → SELECT users with no password      1
2  findSession              → SELECT from sessions               1
3  SELECT the user                                               1
4  SELECT the membership list                                    1
5  SELECT the business row                                       1
6  UPDATE sessions SET last_seen_at (a write, on every tap)      1
7  needsWelcome             → SELECT phone_identities            1
8  getLocale                → SELECT user_languages              1
9  getFinancialSummary      → 5 statements in a row              5
10 dashboard wave 2         → 5 statements, in parallel          1
11 dashboard wave 3         → last 8 postings                    1
```

Two things make this longer than it needs to be:

- **The auth chain is six separate calls.** Session, user, membership, business
  and a session update are all read one after another from the same database.
  One join could return all of it.
- **`getFinancialSummary` is five calls deep.** Its own comment says the home
  screen starts "four independent read models, one round of waiting", but each
  of those models is itself a chain. So wave 1 is not one wait, it is five.

### The session write on every tap

`touchSession()` runs an `UPDATE sessions ...` on every page request. On D1 a
write is queued and serialised against all other writes for the database. So
every tap pays write latency, even when the row does not change (the `WHERE`
clause skips the change, not the statement).

---

## 5. The second cause: nothing tells the person the tap worked

Only one of 33 screens has a `loading.tsx`:

```
src/app/(app)/(overview)/loading.tsx   ← home
```

A Next.js App Router link keeps the **old page on screen** until the new server
render is finished. With no loading state, a 2-second render looks like a dead
tap. People tap again, which starts a second full render, and the wait grows.

This is why the app feels slower than it is. The server work and the missing
feedback multiply each other.

---

## 6. Smaller causes that add to it

1. **Duplicate reads.** `PartyList` calls `listParties()` and then
   `partyTotals()`, and `partyTotals()` calls `listParties()` again. The people
   screen reads the same list twice (2 extra waits, one wasted).
2. **Sequential option lists.** `getFormOptions()` reads accounts, customers,
   suppliers and categories one after another (4 waits). `/transactions` does the
   same for three lists.
3. **The home screen fetches more than it shows.** `getDashboard()` returns
   accounts, top customers, top suppliers, attention groups, advances and more.
   The new home screen reads cash, bank, receivable, payable, counts, profit and
   6 recent rows. A large part of the 16 statements is not used on screen.
4. **The whole shell is a client component.** `AppChrome` wraps every page and
   reads `useSearchParams()`. Every navigation re-renders and hydrates the shell,
   not only the page body.
5. **Three font families on first load.** Instrument Sans, Instrument Serif and
   Mukta (Devanagari, 3 weights) = 328 KB of font files. This affects the first
   open, not later taps.

---

## 7. How to fix it, in order of effect

The goal is one thing: **cut the number of times the server waits for the
database**. Nothing here changes the data model, the money maths or the
phone-only layout.

### Fix 1 — Show a loading state on every screen (cheap, immediate)

Add a `loading.tsx` next to each `page.tsx`, shaped like that screen. The tap then
draws a skeleton in under 100 ms and the data arrives into it. This does not
shorten the server work, but it removes the "dead tap" feeling and the second
tap. **Do this first.**

Also mark the navigation links as `prefetch` so the next screen is often already
warm when the finger lands.

### Fix 2 — Send the independent reads of a screen as one call (the big win)

D1 `batch()` sends many statements in **one** round trip and one transaction.
The home screen's 16 statements mostly do not depend on each other:

- wave 1 (financial summary, accounts, customers, suppliers) = 1 call
- wave 2 (open bills, review count, unapplied, entry count) = 1 call
- wave 3 (recent postings) = 1 call

Home goes from **15 waits to about 10**, and reports from 17 to about 12. With
the auth fix below it drops further. The same trick applies to every screen.

### Fix 3 — Make the workspace one query

Replace the six-call auth chain with one `SELECT` that joins `sessions`, `users`,
`business_members` and `business`, plus one indexed schema read. Six waits become
one. This helps **every** screen, including the first paint after login.

### Fix 4 — Stop writing to the session on every tap

Move `touchSession()` out of the request path, or run it at most once every few
minutes. On Workers this can go to `waitUntil`. You lose nothing: the session
already has a 7-day expiry, and the sliding window does not need 1-minute
accuracy.

### Fix 5 — Delete the duplicate and unused reads

- `partyTotals()` should take the list it is given, not re-read it.
- `/transactions` and `getFormOptions()` should read their option lists with
  `Promise.all`, or one batched call.
- `getDashboard()` should return only the fields the overview draws. The rest
  (top customers, top suppliers, the accounts array, extra attention figures) can
  be read on the screen that shows them.

### Fix 6 — Check the database region against the users

The measured 0.1–0.15 s per call already includes network distance from this
machine. A phone in India may see a different number if the worker or the D1
database serves from another region. Turn on D1 read replication, or place the
worker near the users, and per-call cost falls for everyone. Measure before and
after with `node qa/app-perf.cjs` and the `curl` timings in section 2.

### Expected result

| Change | Home waits | Home server time |
| --- | --- | --- |
| Today | 15 | 1.5 – 2.3 s |
| + loading states (Fix 1) | 15 | same, but the screen answers in <0.1 s |
| + batched reads (Fix 2) | ~10 | ~1.0 – 1.5 s |
| + one-query auth (Fix 3) | ~5 | ~0.5 – 0.8 s |
| + no session write on read (Fix 4) | ~4 | ~0.4 – 0.6 s |

The first two fixes remove most of what the user feels. Fixes 3–5 make it fast.

---

## 8. What I could not check

- **A signed-in tap on the live site.** I do not have the deployed account
  password, so I could not time a real authenticated navigation. The numbers in
  section 4 come from the live `/api/health` and redirect timings plus a count of
  the statements in the code. The shape is certain; the exact seconds for your
  phone are an estimate.
- **Worker cold starts.** Every health call reported `uptimeSeconds: 0`, which
  may mean a new instance each time. I could not tell cold start from warm start,
  because the database calls dominate both.
- **Prefetch behaviour in production.** I did not open the signed-in app in a
  browser to count the background requests that Next.js makes for the five
  navigation links. If those run, they add more server renders while the person
  is still reading the page.

---

## 9. Recommendation

Do Fix 1 first. It is small, it touches only new `loading.tsx` files, and it
changes how the app feels on the next deploy. Then do Fix 2 and Fix 3 together,
because both cut the same currency — round trips to D1 — and both are contained
in the database and auth layers. Fix 4 and Fix 5 are small clean-ups that should
go with them. Take the timings in section 2 before and after, so the gain is
measured, not assumed.

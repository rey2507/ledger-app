# Product upgrade — languages, UPI setup, adaptive forms, performance

Status: implemented on the preview branch, deployed to preview only.
Schema version: **11**. Production remains unpublished.

This document records what was built, what was measured, and what is still not
true. Where a capability does not exist, it says so rather than implying it.

---

## 1. Multilingual onboarding

### What is there

- A separate step at `/onboarding/languages`, reached **after** the welcome
  screen (`welcomeAction` and `skipWelcomeAction` both redirect to it, so a
  person who skips the business details still sees the language step).
- All **22 languages of the Eighth Schedule**, in constitutional order, each
  with its native name and script.
- Selectable rows with a visible tick, a search field, **Select all** and
  **Clear**, and a per-row **Set as primary** control.
- Saving requires at least one language and exactly one primary. The server
  refuses an unknown language code instead of silently dropping it.
- Preferences are per **user**, not per business: two people sharing one set of
  books can read them in different languages.
- The same picker is reachable later at `/settings/languages`, and the quick
  switcher in Settings and the shell now also updates the account's primary
  language, so the cookie and the account cannot disagree.
- On a new device, `getLocale()` resolves in this order: this browser's cookie →
  the account's primary language → the business locale → English.

### What is honestly *not* supported yet

| Claim | Reality |
| --- | --- |
| Interface in all 22 languages | Only **English and Hindi** dictionaries are complete. Assamese, Bodo, Dogri, Kashmiri, Konkani, Maithili, Manipuri, Nepali, Sanskrit, Santali and Sindhi have **no** interface dictionary: the preference is stored, the interface stays in the current locale. Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu and Urdu have partial dictionaries that fall back to English string by string. |
| AI answers in every selected language | Not implemented. Additional languages are stored for future conversational input; assistant replies are unchanged. |
| Transliteration and voice | Not implemented. The schema and selection are designed for them (per-language rows, script metadata), but no transliteration or speech code exists. |
| Language auto-detected from the phone number | Deliberately not done. A number is not evidence of a language. |

The picker labels each language as “Interface ready”, “Interface partly
translated” or “Saved for input”, so the screen never claims more than the
dictionaries deliver.

---

## 2. UPI ID discovery and management

### What can legitimately be read

1. **The merchant's own imported statements.** After explicit, timestamped
   consent, `/upi/setup` groups the `counterparty_vpa` values already present in
   `statement_lines` for that business. These are labelled *observed, not
   verified*: a statement line names the other side, so the person confirms
   which handle is theirs.
2. **Text the person pastes.** A `upi://pay?pa=…` link, an Android `intent://`
   link or a bare `name@bank` handle is parsed **in the browser**
   (`parseVpaCandidates`); only the handle the person confirms is sent to the
   server.
3. **Manual entry.** Always available, presented as a fallback inside a
   collapsed panel, not as the main path.

### What is not possible, and is therefore not offered

- Android has **no public API** that enumerates the UPI IDs saved inside another
  app. The app does not read other apps' data and does not pretend to discover
  them.
- No `READ_SMS`, no notification access, no accessibility service, no
  autofill scraping. No new Android permission is requested by this change.
- No ID is fabricated, inferred from a name, or generated from a number.
- Saving a UPI ID never marks a payment successful. The existing rule is
  unchanged: only an imported statement line makes a payment authoritative.

### Selection and tracking

- `/upi` now leads with the saved IDs as selectable cards: the default is
  marked, every other ID is either **Tracked** or **Reference only**.
- **“Track only my default UPI ID”** is stored in
  `upi_tracking_settings.default_only` (one row per business) and is
  **enforced**:
  - the payment-request form offers only tracked profiles;
  - `createPaymentRequest` refuses a non-default profile with
    `profileNotTracked` even if a crafted request asks for it.
- Changing the default or turning the setting off is available at any time; no
  saved ID is deleted. A request already created keeps its own profile.
- The panel states what is tracked (payment links, QR codes, match
  suggestions for the listed IDs) and what is not (nothing is “verified” by
  saving an ID).

Consent can be withdrawn from the same screen; once withdrawn the discovery
query is not run at all.

---

## 3. Performance

Everything below was measured in this workspace. Numbers are medians, not
best-case picks.

### Statement-handle discovery query (`/upi/setup`)

Synthetic database, 100,000 statement lines, 20,000 distinct UPI handles,
warm cache, 25 runs, same process:

| | Median | Plan |
| --- | --- | --- |
| Without `idx_statement_lines_vpa` | 145.51 ms | scan on `(business_id)` + temp B-tree for `GROUP BY` |
| With the v11 index | **96.00 ms** | range scan on `(business_id, counterparty_vpa)` |

**34.0% faster.** Caveat, stated plainly: at a smaller 20,000-line dataset the
same query measured 13.57 ms without the index and 16.68 ms with it, i.e. the
index was **slower** at that size. The index pays off once a business has tens of
thousands of lines; below that it is noise. It is kept because the discovery
screen is for merchants with real statement history, and the regression at small
sizes is sub-millisecond in absolute terms.

Reproduce: `node qa/perf-benchmark.mjs` (writes `qa/perf-results.json`).

### Client JavaScript

Production build, all `.next/static` JavaScript:

| | Files | Total |
| --- | --- | --- |
| Before this upgrade | 28 | 795.3 KB |
| After this upgrade | 35 | 866.8 KB |

Total static output grew by **71.5 KB** because the upgrade adds seven routes
(language onboarding, language settings, UPI setup, error and loading states)
and their client components. This is a total of every route's chunks, not one
page's first load.

What was done to keep the initial payload down:

- The assistant is now loaded with `next/dynamic({ ssr: false })`. Its code is a
  separate **8 KB** chunk (`1tjchh-cbgugc.js`) that no page downloads until the
  assistant is opened.
- The language picker and the adaptive form are the only new client components;
  every other new surface is a server component.
- No route-wide data caching was added. Private financial responses stay
  per-request; nothing is shared between users or businesses.

Honest limitation: per-route first-load JS was not captured **before** the
change, so the only before/after bundle figure is the total above. The
assistant's 8 KB is a measured on-demand chunk, not an estimate.

### Other changes

- New index on `statement_lines(business_id, counterparty_vpa)` (measured above).
- Skeleton loading (`app/(app)/loading.tsx`) matching the real header, stat strip
  and two-column body, so the layout does not jump when data lands.
- No changes to dashboard queries, financial calculations or authentication
  paths. `qa/financial-tests.cjs` (107 checks) and `qa/upi-tests.cjs` (148
  checks) still pass unchanged apart from the schema-version assertion.

---

## 4. UI/UX

- Consistent light and dark themes are unchanged tokens; the new screens use the
  existing `panel`, `field`, `btn-*` and `state-surface` primitives, so contrast
  and spacing match the rest of the product.
- Skeleton placeholders (`.skeleton`) with a single composited shimmer; the
  existing `prefers-reduced-motion` rule disables it.
- A friendly error boundary (`app/(app)/error.tsx`) that never renders a raw
  exception and offers “try again” and “back to overview”.
- Empty states for “no UPI ID yet”, “no discovered handles”, “nothing tracked”,
  each with the next action attached.
- Touch targets: language rows are `min-h-[44px]`, primary buttons are 44–48 px
  on the new screens, and the existing coarse-pointer rule still applies.
- RTL: the language list is rendered in document order and inherits the global
  `[dir="rtl"]` handling; Urdu is marked RTL in the locale metadata.

---

## 5. Adaptive forms

`src/lib/forms/schema.ts` + `src/components/forms/dynamic-form.tsx`:

- A form is **data** (`DynamicField[]`), so a server page decides which fields
  apply to the chosen action.
- Fields appear only when their `showWhen` condition holds; values live in one
  state object, so hiding a field never loses what was typed and returning to it
  restores the value.
- Smart defaults: choosing a bill on the new payment request fills the amount,
  customer and description **only if those fields are empty**, never overwriting
  typed words.
- Search inside long selects (>10 options), recent descriptions as chips and a
  datalist, `inputMode` per field (decimal for money, numeric for days), inline
  validation on blur with plain-language errors, and correct `aria-invalid` /
  `aria-describedby` wiring.
- A financial action always shows a confirmation summary (amount, customer,
  receiving UPI ID) before submitting; the request is never created on one tap.
- Used by the new payment-request form on `/upi`, which adapts to the selected
  bill and to the tracking scope.

Limitation: the transaction entry form (`transaction-form.tsx`) is still
hand-written. It was not migrated, to avoid changing financial posting
behaviour in this upgrade; the adaptive components are ready for it next.

---

## 6. Data model (v11)

Additive migration, `SCHEMA_VERSION = 11` in both drivers.

- `user_languages` — one row per person per language, `UNIQUE(user_id, locale)`,
  partial unique index `idx_user_languages_primary` enforcing **at most one
  primary** per user.
- `upi_tracking_settings` — one row per business: `default_only` (0/1, CHECKed),
  `discovery_consent_at`, `updated_at`, `updated_by`.
- `idx_statement_lines_vpa` — partial index for discovery.

No existing table, row, amount or posting was rewritten. The v10 → v11
migration was exercised on a copy of the workspace database
(`user_version` 10 → 11, health reports `schemaVersion: 11`).

---

## 7. Test evidence

| Suite | Result | Scope |
| --- | --- | --- |
| `node qa/product-upgrade.mjs` | **55/55** | 22-language set, preference rules, VPA parsing, tracking scope, DB constraints (single primary, unique language, tenant separation, impossible flags), v11 migration, tenant triggers, adaptive-form validation/autofill/confirmation |
| `node qa/upi-tests.cjs` | **148/148** | existing UPI workflow; only the schema-version assertion was updated from v8 to v11 |
| `node qa/financial-tests.cjs` | **107/107** | ledger posting, balances, allocations — unchanged |
| `node qa/truecaller-units.mjs` | **82/82** | Truecaller parsing rules — unchanged |
| `node qa/truecaller-flow.cjs` (against `next start`, temp DB copy) | **75/75** | end-to-end Truecaller state machine, including the choice flow |
| `npx tsc --noEmit` | 0 errors | whole project |
| `npm run build` | success | whole project |
| HTTP render check (session cookie, temp DB) | 200 | `/`, `/upi`, `/upi/setup`, `/settings`, `/settings/languages`, `/onboarding/languages`; expected headings present; no server errors in the log |

The render check also verified the enforcement visually at the HTML level: with
`default_only = 1`, the non-default saved ID appears in the profile list but
**not** in the payment-request select.

---

## 8. Limitations and deliberate deferrals

1. **Only English and Hindi interfaces are complete.** The other 20 languages
   are stored; the UI says so on every row.
2. **No multilingual AI answers yet.** Additional languages do not change
   assistant output.
3. **No transliteration or voice input.** Data model only.
4. **UPI discovery cannot see other apps.** It reads the merchant's own imported
   statements (with consent), pasted text, or manual entry. This is an Android
   platform limit, not a shortcut.
5. **No live UPI status.** A payment is still only verified by an imported
   statement line.
6. **Per-route first-load JS before the change was not captured**; only total
   static JS and the assistant's on-demand chunk are measured.
7. **Transaction entry form not migrated** to the adaptive form renderer yet.
8. **Production is unpublished.** Preview only, as requested.

---

## 9. How to check by hand

1. Sign in with a phone account (new or existing) → welcome → **language step**.
   Select several languages, set a primary, save. The interface switches to the
   primary language when a dictionary exists.
2. Open **Settings → Languages** and change the selection; it persists.
3. Open **UPI → Find my UPI IDs**:
   - read the three allowed sources and the explicit “not possible” note;
   - grant consent, add an observed handle, or paste a `upi://` link;
   - add a second ID manually to have two saved IDs.
4. Back on **UPI**, make one ID the default and turn on **Track only my default
   UPI ID**. The other ID is marked **Reference only** and disappears from the
   payment-request form.
5. Create a payment request: choose a bill to watch the form fill itself,
   confirm the summary, and check that the request is created only after
   confirmation.

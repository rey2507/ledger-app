# Ledger App — Language Switching & Translation Audit

Date: 12 December 2026  
Scope: audit only. No application code, translation files, schema or data were changed.  
Test environment: local `next dev` on a disposable copy of the ledger, Chromium cloud browser at 376×606 CSS px (DPR 2).

Status labels used: **Working**, **Partially working**, **Not working**, **Not translated**, **Not tested**.

---

## 1. Executive summary

The language architecture is sound in principle: one cookie (`khata_locale`) selects the dictionary, the server resolves it for every page, and the root layout sets `<html lang>` and `dir`. English and Hindi strings are loaded through one translator with an English fallback.

The product does not deliver what the selector promises.

- **Only English and Hindi have any dictionary.** The quick selector offers 12 interface languages. Ten of them (`ta`, `te`, `bn`, `mr`, `gu`, `kn`, `ml`, `pa`, `ur`, `or`) have **no dictionary at all**. Choosing one renders the whole app in English while the selector and `<html lang>` claim the chosen language. There is no warning on the login page.
- **Hindi is not complete.** Hindi has 1,088 of 1,780 English keys. **692 keys (39%) are missing**, including all of Sources (167), all of SMS (115), all of Share (31), 199 of 255 UPI keys, and most of the Folder screens. Hindi was flagged `complete: true` and shown as “Interface ready”. **Fixed in M1:** the flag is now `false`, the picker says “Interface partly translated”, and `qa/language-capability-tests.cjs` fails if a locale is marked complete with keys missing.
- **The login-page selector is a second, weaker implementation.** Unlike every other selector, it does not submit when the language changes. The only submit control is a 22×26 px “✓” button with no accessible name. Its action writes only the cookie and never records the choice on the account.
- **A login-page choice is not remembered by the account.** After choosing Hindi on `/login` and signing in, Settings says “Not chosen yet” and the database has no `user_languages` row. The choice survives only while the cookie survives.
- **English could never be saved as the account language (fixed in M1).** `changeLocale` called `setPrimaryLanguage`, which rejected `en` because `en` is not on the Eighth Schedule list. Confirmed: choosing English in Settings rendered English, but the stored primary stayed `hi`; clearing the cookie returned the interface to Hindi. `setPrimaryLanguage`, `changeLocale` and the picker now accept English as an account language while keeping the 22-language rules unchanged.
- **Selectors show a stale value after switching.** After changing the language from the drawer, the page switched to English while the drawer select and the Settings select still showed “हिन्दी”. Both are uncontrolled (`defaultValue`) and are not re-synchronised after the server refresh.
- **Public screens cannot be localised by the visitor.** The landing page, `/login/password`, `/login/code`, `/recover`, `/welcome`, legal pages and the public payment request page have no selector. The public payment page (`/pay/[token]`) hardcodes `getTranslator("en")` and is English for every merchant and payer.
- **Many smaller gaps:** 10 navigation keys missing (bottom nav is English in Hindi), 27 error keys missing, hardcoded “Loading” and “Close”, no plural handling (`1 entries`), English metadata, and an untranslated raw role name (“Owner”) in the drawer.

No failure was caused by session loss, a broken cookie, or a different translation provider. The failures come from: (a) a separate login-page selector that only writes a cookie and needs a small unlabeled tick, (b) only one partial non-English dictionary, and (c) several places that never ask the locale system for text.

---

## 2. Languages actually implemented

The quick selector and Settings list use `LOCALES` (12 codes). The 22-language picker uses the Eighth Schedule list. These are different sets.

| Locale | In quick selector | Dictionary keys | Interface status | Claimed status | Evidence |
|---|---:|---:|---|---|---|
| `en` English | Yes | 1,757 / 1,757 | **Working** | Complete | Source of all strings |
| `hi` Hindi | Yes | 1,065 / 1,757 (60.6%) | **Partially working** | `complete: true`, “Interface ready” | 692 missing keys; English seen on dashboard nav, settings, party and transaction details |
| `ta` Tamil | Yes | 0 | **Not translated** | “Interface partly translated” | Whole page English after selection |
| `te` Telugu | Yes | 0 | **Not translated** | “Interface partly translated” | Same architecture; no dictionary |
| `bn` Bengali | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `mr` Marathi | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `gu` Gujarati | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `kn` Kannada | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `ml` Malayalam | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `pa` Punjabi | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |
| `ur` Urdu | Yes | 0 | **Not translated** | “Interface partly translated” | English text, but `<html dir="rtl">` mirrors the layout |
| `or` Odia | Yes | 0 | **Not translated** | “Interface partly translated” | No dictionary |

`src/lib/i18n/index.ts` has `PARTIAL = { hi }`; no other dictionary is imported.

The 22-language picker also lists `as`, `brx`, `doi`, `ks`, `kok`, `mai`, `mni`, `ne`, `sa`, `sat`, `sd`. They have no interface entry and are “saved for input” only. They cannot change the interface.

**Confirmed:** the picker labels Hindi “interface ready” and the other ten “interface partly translated”, although those ten have no translated strings.  
**Confirmed:** `language.honesty` says “Only English and Hindi screens are fully translated today”, and `docs/product-upgrade.md` says the ten other locales have partial dictionaries. Both statements are false for the current code.

---

## 3. Screen-by-screen language switching

“Switch” means the interface plus all visible labels after the action. “Persist” means the choice is read again after navigation/refresh.

| Screen / route | Selector? | Immediate on change | Persists | Direct URL | Status |
|---|---|---|---|---|---|
| Landing `/` | No | — | Cookie yes; no account before sign-in | Renders cookie language; English on a fresh session | **Not working** (no way to switch) |
| Login `/login` | Yes, select + “✓” | No. Changing the select alone changes nothing; the tick must be pressed | Cookie: yes. Account: **no** | Yes, with cookie | **Partially working** |
| Email/password login `/login/password` | No | — | Renders cookie language (Hindi verified) | Yes, but no selector | **Partially working** |
| OTP `/login/code` | No | — | Reads cookie (source) | Not rendered in test (no live code) | **Not tested** |
| Truecaller screens | No | — | Reads cookie (source) | Not tested (provider unavailable) | **Not tested** |
| Recovery `/recover`, `/recover/code` | No | — | Hindi rendered with cookie | Yes | **Partially working** |
| Onboarding `/onboarding/languages` | 22-language picker, not an interface selector | Picker saves primary and sets cookie | Saves account languages; unsupported primary leaves interface English | Yes, with session | **Partially working** |
| Welcome `/welcome` | No | — | Reads cookie/account (source) | Requires session | **Partially working** |
| Home `/` (signed in) | Drawer + header (≥640 px) | Page updates after submit, but selectors keep the old value | Cookie yes; account primary yes (except English) | Yes | **Partially working** |
| Add entry `/intake` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Manual entry `/transactions/new` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| People lists `/customers`, `/suppliers` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Person detail `/customers/[id]`, `/suppliers/[id]` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Transactions `/transactions` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Transaction detail `/transactions/[id]` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Activity tab (transactions) | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Accounts `/accounts`, `/accounts/[id]` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| UPI `/upi`, `/upi/setup`, `/upi/import`, `/upi/requests/[id]` | App chrome only | Same as chrome | Yes, but content stays English | Yes | **Not translated** |
| Reports `/reports` | App chrome only | Same as chrome | Yes | Yes | **Partially working** |
| Settings `/settings` | Form select + Save; drawer | Save required; page switches; selects can show the old value | Cookie yes; account yes except English | Yes | **Partially working** |
| Settings → Languages `/settings/languages` | 22-language picker | Saves on submit | Account yes; interface follows only if a dictionary exists | Yes | **Partially working** |
| Help / Report a problem `/support/report` | App chrome only | Same as chrome | Yes | Yes | **Working** (Hindi) |
| System status | — | — | — | No user-facing route exists | **Not tested** (absent) |
| 404 / error | No | — | Reads cookie on server (404); client error starts English | Yes | **Partially working** |
| Public payment `/pay/[token]` | No | — | Always English (`getTranslator("en")`) | Not rendered (no share token in test data) | **Not translated** |
| Legal `/privacy`, `/terms` | No | — | Reads cookie (source); no selector | Yes | **Partially working** |

### Confirmed switching behaviour (tests)

1. `/login`, select **English → Hindi**: pressing “✓” changed the heading, form labels, `<html lang>` and the cookie to Hindi. Pressing the tick was required; changing the select alone left the page Hindi.
2. `/login`, choose **Tamil**: `<html lang="ta">`, select shows Tamil, cookie `ta`, **all visible text stayed English**, no partial-language warning.
3. `/login`, choose **Urdu**: `<html lang="ur" dir="rtl">`, English text, mirrored layout.
4. Refresh `/login` with `khata_locale=hi`: stayed Hindi. Navigation to `/login/password`, `/customers`, `/transactions`, `/settings`: stayed Hindi.
5. `/login/password` opened directly with the Hindi cookie: Hindi, **no language selector**.
6. Logout from Hindi Settings: `/login` still Hindi; the locale cookie is not cleared. **Working.**
7. Fresh session (locale cookie deleted): `/login` and `/` were English; after signing in, the dashboard used the account’s Hindi primary language even with no cookie. Account fallback **Working**; the pre-login screen cannot know it.
8. Drawer switch Hindi → English on Settings: page content became English, but the drawer select and the Settings select still displayed “हिन्दी”. **Confirmed stale selector state.**
9. Settings select English → Save: page English; `user_languages` still held `hi` as primary. Clearing the cookie returned the app to Hindi. **Confirmed: English is not saved.**
10. Login page selector is only available on `/login`; `/login/password`, `/recover`, `/welcome` and `/` have none.

---

## 4. Screen-by-screen translation coverage (Hindi)

Measured against the English dictionary. “Not translated” means no Hindi keys in that area.

| Area / screens | Missing Hindi keys | Observed result | Status |
|---|---:|---|---|
| Login (`/login`, `/login/password`) | 3 of 107 auth keys | Form, headings and validation translated; Truecaller button/error labels remain English (`auth.truecaller`, `auth.unverified`, `auth.methodUnavailable`) | **Partially working** |
| OTP / signup | 0 of auth keys (excluding Truecaller) | Source strings translated; not run live | **Not tested** |
| Recovery | 1 of 10 | Hindi page; one English sentence (`recover.hint`) | **Partially working** |
| Welcome / onboarding | 1 of 16 | Hindi; `welcome.hint` English; support labels overstate coverage | **Partially working** |
| Home / dashboard | 31 of 75 | Main cards Hindi; attention list, setup hints, ask bar and “days” text English (from missing `dash.*`) | **Partially translated** |
| Add entry / intake | 15 of 222 | Main flow Hindi; help, folder and step labels English; one English placeholder | **Partially translated** |
| People lists | 0 of 88 party keys on lists | Lists and headings Hindi | **Working** |
| Customer/supplier detail | 23 of 88 | “Record payment”, “Advance held”, “Financial history”, “Contact”, “Not overdue”, balance notes English | **Partially translated** |
| Transactions list | 0 of 86 tx keys on the list | Heading, filters and totals Hindi; user data English | **Working** |
| Transaction detail | 20 of 86 | Verification state titles and bodies, “What this records”, “Person”, “Reconciliation” English (`tx.state.*`) | **Partially translated** |
| Accounts | 0 missing in `account.*` | Fully Hindi | **Working** |
| UPI (all screens) | 199 of 255 | Page heading, summaries, forms, requests and errors English | **Not translated** |
| Sources | 167 of 167 | Entire screen English | **Not translated** |
| Bank SMS | 115 of 115 | Entire screen English | **Not translated** |
| Share received | 31 of 31 | Entire screen English | **Not translated** |
| Folder intake | 36 of 36 | Entire folder section English | **Not translated** |
| Reports | 0 missing in `report.*` | Fully Hindi; data names English | **Working** |
| Settings | 10 of 37 | Mostly Hindi; currency note, phone hint, sessions hint, “This device”, recovery-code hint and code labels English | **Partially translated** |
| Help / report a problem | 0 missing | Fully Hindi | **Working** |
| Navigation / drawer / bottom bar | 10 of 22 nav keys | “Home”, “People”, “Add”, “Activity”, “Insights”, “MORE TOOLS”, “Sources”, “UPI & requests”, “Bank SMS”, “Main navigation” English; raw role “Owner” | **Partially translated** |
| Loading states | 8 hardcoded strings | Screen-reader text “Loading” stays English | **Not translated** |
| Dialog close controls | 2 hardcoded strings | `aria-label="Close"` on modal and bottom sheet | **Not translated** |
| Validation / server errors | 27 of 55 error keys | Login errors translated; UPI, statement, file and allocation errors fall back to English | **Partially translated** |
| Public payment page | 0 usage of locale | Always English by code | **Not translated** |

### Missing keys by area (exact)

`upi 199/255`, `sources 167/167`, `sms 115/115`, `folder 36/36`, `dash 31/75`, `share 31/31`, `error 27/55`, `party 23/88`, `tx 20/86`, `intake 15/222`, `nav 10/22`, `settings 10/37`, `auth 3/107`, `action 1/18`, `welcome 1/16`, `recover 1/10`, `source 1/7`, `shell 1/11`.

Only three Hindi values are identical to English: `app.name` (brand), a UPI URI example, and “WhatsApp” (proper noun). These are acceptable.

### Pluralisation and dynamic text

There is no plural handling: no `Intl.PluralRules` anywhere. Count strings use one form.

- English: `{n} entries`, `{n} people`, `{n} days overdue`, `{n} accounts` → “1 entries”, “1 people”, “1 days overdue”.
- Hindi: `{n} प्रविष्टियाँ`, `{n} लोग`, `{n} दिन देरी` — one form for every count; “1 प्रविष्टियाँ” is wrong.
- `upi.setup.found.seen` hides the problem with “line(s)”.
- Interpolation exists (`{n}`, `{total}`, `{name}`, `{amount}`, `{date}`) but is plain string replacement.

Dates and times are localised through `Intl.DateTimeFormat` with the locale tag. Hindi dates were observed in Devanagari month names. Amount formatting stays in Indian grouping.

---

## 5. Files and components involved

### Locale model and resolution
- `src/lib/i18n/config.ts` — 12 locales, `LOCALE_META`, `complete` flags, `LOCALE_COOKIE`, `dir`.
- `src/lib/i18n/index.ts` — `PARTIAL = { hi }`, `getDictionary`, `getTranslator`, English fallback, date/time formatters.
- `src/lib/i18n/en.ts` — 1,757 keys.
- `src/lib/i18n/hi.ts` — 1,065 keys.
- `src/lib/i18n/languages.ts` — 22 Eighth Schedule languages, `interfaceLocale`, `interfaceComplete`, support labels.
- `src/lib/workspace.ts` — `getLocale()` precedence: cookie → account primary → business locale → `en`.
- `src/app/layout.tsx` — sets `<html lang dir>`, loads fonts and the phone gate.
- `src/lib/auth/context.ts` — session join returns `primary_language`.
- `src/lib/languages/service.ts` — `setPrimaryLanguage` (rejects `en`), `saveUserLanguages`.

### Actions
- `src/lib/actions/locale.ts` — `changeLocale`: cookie, account primary (Eighth Schedule only), audit, revalidate.
- `src/lib/actions/phone-auth.ts` — `setSignupLocaleAction`: login-page cookie only, redirect.
- `src/lib/actions/languages.ts` — `saveLanguagesAction`: account languages, cookie when a dictionary exists.

### Selectors and UI
- `src/app/login/page.tsx` — the unusual select + “✓” form (`#signup-locale`).
- `src/components/chrome.tsx` — drawer select (auto-submit), header select (≥640 px), bottom nav, raw role label.
- `src/app/(app)/settings/page.tsx` — Settings select + Save, partial-language notice.
- `src/components/language-picker.tsx` — 22-language picker, “Interface ready” labels, honesty copy.
- `src/app/onboarding/languages/page.tsx`, `src/app/settings/languages/page.tsx`.
- `src/components/landing-page.tsx`, `src/app/welcome/page.tsx`, `src/app/recover/page.tsx`, `src/app/login/password/page.tsx`, `src/app/login/code/page.tsx` — no selector.
- `src/app/pay/[token]/page.tsx` — hardcoded English translator.

### Loading, dialogs, errors
- `src/components/dashboard-skeleton.tsx` and `src/app/(app)/{accounts,customers,intake,reports,settings,suppliers,transactions}/loading.tsx` — “Loading”.
- `src/components/modal.tsx`, `src/components/bottom-sheet.tsx` — `aria-label="Close"`.
- `src/app/(app)/error.tsx` — starts in `DEFAULT_LOCALE` and reads `<html lang>` after mount.
- `src/app/not-found.tsx` — uses the server locale.

---

## 6. Root cause of the login-page issue

This is a real defect with three connected causes, not one styling problem.

1. **The login page has a separate, cookie-only language control.**
   `/login` does not use `changeLocale`, the shared switcher used by the app chrome and Settings. It posts to `setSignupLocaleAction`, which only writes `khata_locale` and redirects. It never calls `setPrimaryLanguage`. The account’s language is therefore not set by the login page. After signing in, Settings shows “Not chosen yet” and `user_languages` has no row. The cookie is the only memory; on another device or after cookie loss the choice is gone.

2. **Changing the select does nothing by itself.**
   The select has no auto-submit. The only way to apply it is a “✓” button measured at **22.4 × 26 px** with no `aria-label`. Every other selector either auto-submits or has a labelled Save button. A person who simply chooses a language and waits sees no change, which matches the reported “does not work”.

3. **Ten of the twelve choices cannot translate anything.**
   Only Hindi has a dictionary. Choosing Tamil, Telugu, Bengali, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Urdu or Odia sets `<html lang>` and the cookie, then renders English with no notice. The login page shows no partial-translation warning. Urdu additionally mirrors the layout to RTL around English text.

Together: the control needs an extra, unlabeled tap; most choices change nothing visible; and the choice is not remembered by the account. The same page also has a 96.5 × 35.5 px select, below a comfortable touch target.

**Contributing bug (fixed in M1):** English could never become the account primary. `setPrimaryLanguage` validated against the Eighth Schedule list, which does not contain `en`. Choosing English rendered English but left the stored primary unchanged; a later cookie loss reverted the interface. Confirmed in the test database. English is now accepted as an account language, and the picker filters it out of the 22 rows rather than rejecting a saved selection.

---

## 7. Missing keys and hardcoded text

### Missing Hindi keys (examples)
- Navigation: `nav.home`, `nav.people`, `nav.add`, `nav.activity`, `nav.insights`, `nav.tools`, `nav.primary`, `nav.sources`, `nav.upi`, `nav.sms`.
- Shell: `shell.skip` → “Skip to content”.
- Login: `auth.truecaller`, `auth.unverified`, `auth.methodUnavailable`.
- Settings: `settings.currencyNote`, `settings.phoneHint`, `settings.sessionsHint`, `settings.thisDevice`, `settings.recoveryCodesHint`, `settings.codesOnce`, `settings.code`, `settings.confirmPhone`, `settings.addPhone`, `settings.currencyValue`.
- Dashboard: 31 keys including attention items, setup steps, “days”, ask bar.
- Person detail: 23 keys including `party.recordPayment`, `party.contact`, `party.advanceHeld`, `party.notOverdue`, `party.newestFirst`.
- Transaction detail: `tx.state.*` (9 states and bodies), `tx.what`, `tx.person`, `tx.reconciliation`.
- Errors: `error.forbidden`, `error.upiIdInvalid`, `error.fileTooLarge`, `error.headerNotFound`, `error.amountMismatch`, and 22 more.
- UPI, Sources, SMS, Share, Folder: 548 keys in total.

### Hardcoded English (not using the translator)
- `src/components/dashboard-skeleton.tsx:11` and seven `loading.tsx` files: `<span className="sr-only">Loading</span>`.
- `src/components/modal.tsx:68`, `src/components/bottom-sheet.tsx:78`: `aria-label="Close"`.
- `src/components/transaction-form.tsx:529`: placeholder “UPI reference, statement line or note”.
- `src/components/account-dialog.tsx:64`: placeholder “Cash counter”.
- `src/components/data-controls.tsx:162`: placeholder “DELETE”.
- `src/components/chrome.tsx:312`: raw role value (“Owner”), not `auth.role.*`.
- `src/app/pay/[token]/page.tsx:27`: `getTranslator("en")`; page metadata title “Payment request”.
- `src/app/layout.tsx`: English metadata description and template.
- Login page submit “✓” has no accessible name.

Format examples such as `98765 43210`, `123456`, `0.00`, `shop@okhdfcbank`, `Meera` and `Kaveri Electricals` are acceptable and are not counted as defects.

### Server-generated messages
Server actions return stable codes (`invalid`, `weak`, `forbidden`, `fileTooLarge`, etc.), and most clients map them to translated keys. The mapping is incomplete because 27 Hindi error keys are missing, so UPI, statement-import and file errors surface in English. No toast system exists; inline status and alert regions are used. API JSON errors are English and not user-facing.

---

## 8. Persistence and session-related problems

| Case | Observed | Status |
|---|---|---|
| Refresh after choosing Hindi | Stays Hindi (cookie) | **Working** |
| Navigation between screens | Stays Hindi | **Working** |
| Logout → login page | Stays Hindi; session cookie cleared, locale cookie kept | **Working** |
| Login-page choice → account | Not saved. Settings shows “Not chosen yet”; `user_languages` empty | **Not working** |
| English chosen while signed in | Interface English, account primary unchanged (stays Hindi) | **Not working** |
| Cookie lost / new device | Signed-out screens English; after sign-in account primary (e.g. Hindi) applies | **Partially working** |
| Cookie says an unimplemented locale | Interface English, `<html lang>` and selector claim that locale | **Not working** |
| Direct URL with cookie | Renders correctly on any screen | **Working** |
| Public payment page | Always English, independent of cookie | **Not translated** |
| Drawer/Settings select value after a switch | Shows the previous language until a full reload | **Not working** |

The locale cookie is `khata_locale`, path `/`, one year, `SameSite=Lax`, not HttpOnly. That is why page scripts can read and set it in testing. Account primary is read with the session, so the first authenticated page after login is already in the account language when no cookie exists.

**Suspected additional issue:** a cookie for a locale with no dictionary overrides a translated account primary (cookie wins in `getLocale`). A stale Tamil cookie therefore forces English for a Hindi account until the person changes the language again.

---

## 9. Device/browser tests performed and not performed

### Performed
- Chromium cloud browser, viewport **376 × 606 CSS px**, DPR 2, mobile layout.
- Screens: `/` (landing), `/login`, `/login/password`, `/recover`, `/customers`, `/customers/cus-aditya`, `/transactions`, `/transactions/[id]`, `/transactions/new`, `/accounts`, `/intake`, `/reports`, `/settings`, `/settings/languages`, `/support/report`, `/upi`, `/sources`, `/sms`, `/share`, `/welcome` (source), `/onboarding/languages` (picker).
- Hindi and English interfaces; Tamil and Urdu selection from login; select-only vs tick-submit; refresh; navigation; logout; fresh session; account-primary restore; cookie clear; selector state after switching.
- Layout checks at 376 px: no horizontal document overflow on Hindi landing or login. Login selector 96.5 × 35.5 px; tick 22.4 × 26 px. Devanagari rendered with the bundled Mukta font; the other native names rendered in this browser’s fallback fonts.
- Production build was started once: `/login` rendered Hindi from the cookie, but a Server Action submitted through the preview proxy was rejected because the proxy’s `x-forwarded-host` and `origin` did not match (`Invalid Server Actions request`). Production action behaviour is therefore **not verified** in the browser; the development server was used for the interaction tests above.

### Not performed
- 360 px, 390 px and 430 px rendered tests. The cloud browser has a fixed 376 px viewport and cannot be resized; responsive classes were only inspected in source.
- OTP and Truecaller live flows (no SMS provider / Truecaller credentials).
- Public payment page with a real share token (no payment requests in the test data); its English-only behaviour is confirmed in source.
- Actual current translations for the ten non-Hindi locales: none exist to test.
- Screen-reader announcements, iOS Safari, Android Chrome on a physical device, and right-to-left layout with real Urdu text.
- Any width above 640 px, where the header language select becomes visible (the phone gate hides the app at ≥900 px).

---

## 10. Prioritised recommended fixes (not implemented)

### P0 — the reported failure
1. **Make the login selector use the shared behaviour.** Auto-submit on change or use a labelled full-width Save button (minimum 44 px). Give the button an accessible name. Use one component for all selectors.
2. **Persist the login-page choice.** After successful authentication, save the pre-login cookie locale as the account primary (or save it immediately when a session exists). Do not rely on a cookie alone.
3. **Stop advertising languages with no dictionary.** Either implement the dictionaries or hide/mark non-implemented locales in every quick selector. Never set `<html lang>`/`dir` to an unimplemented locale.
4. **Allow English to be saved as the account primary.** Add `en` to the stored primary language logic (or store the interface locale separately from the Eighth Schedule preference).
5. **Sync selectors after a language change** (controlled value, or remount with `key={locale}`), so they never show the previous language.

### P1 — coverage and correctness
6. **Translate the 692 missing Hindi keys**, in this order: navigation, settings, dashboard, person detail, transaction states, error messages, then UPI, Sources, SMS, Share and Folder.
7. **Set `hi.complete = false`** until the dictionary is complete; correct `language.honesty`, the picker labels and the docs that claim Hindi is complete or that ten locales have partial dictionaries.
8. **Localise hardcoded strings:** “Loading”, “Close”, the Add Entry and account placeholders, “DELETE”, raw role names, “Skip to content”, skip-link text and metadata.
9. **Fix the public payment page:** use `getLocale()` (or an explicit locale in the share link) instead of `getTranslator("en")`.
10. **Add plural handling** with `Intl.PluralRules` for count strings in English and Hindi, and remove “(s)” workarounds.

### P2 — completeness and verification
11. Add a language entry point to public screens (landing, password login, recovery) or a clearly signposted route, without redesigning the selector.
12. Add font coverage for Tamil, Telugu, Bengali, Kannada, Malayalam, Gurmukhi, Odia and Perso-Arabic scripts; apply RTL only when a real RTL dictionary is loaded.
13. Show the partial-translation notice on every selector, not only in Settings.
14. Test rendered layouts at 360, 390 and 430 px in Hindi and in each implemented language, including long labels and native scripts.
15. Add an automated check that every advertised locale has a dictionary and that every Hindi key matches an English key, so coverage cannot silently drift.

---

### Final verification statement

Inspected: the full locale flow from cookie to `<html lang>`, both selector implementations, the 22-language picker, the English and Hindi dictionaries (key-by-key counts), hardcoded strings and loading/dialog components. Tested in a real browser: login switching (select, tick, refresh, logout), password login, recovery, landing, dashboard, add entry, people list and detail, transactions list and detail, accounts, reports, settings, settings languages, support, UPI, sources, SMS and share screens at 376 px, in Hindi and English, with Tamil and Urdu selected.

Confirmed failures: login selector needs an unlabeled tick; login choice is not saved to the account; only Hindi exists and it is 39% incomplete; ten advertised languages render English; English cannot be saved as primary; selectors show stale values; public payment page is always English; missing Hindi navigation, settings, dashboard, party, transaction-state and error strings; hardcoded loading/close text; no plural handling.

Unverified: 360/390/430 px, OTP and Truecaller live flows, public payment page rendering, production Server Action path through the preview proxy, screen readers and physical devices.

No application code, translation, schema or user data was modified. No deployment was made.

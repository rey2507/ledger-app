# Ledger AI — implementation notes

Ledger AI is the assistant in the floating button and the header sparkle. It is
voice-first on browsers that support speech, and it answers from this
business's ledger only.

## How a question is answered

1. **Read the question** — `src/lib/ledger-ai/intent.ts` maps the words to an
   intent (received, spent, profit, receivables, payables, balances, biggest
   expenses, compare, pending, summary, verification, party, record) and a
   period (today, week, last week, month, last month, year, all).
2. **Compute the figures** — `src/lib/ledger-ai/facts.ts` calls the existing
   read models (`getFinancialSummary`, `getDashboard`, `openItemsQuery`,
   `partiesQuery`) and one category query, every one filtered on the session's
   `business_id`. Amounts stay in integer paise.
3. **Word the answer** — `src/lib/ledger-ai/answer.ts` sends only those totals,
   a few names and a few bill references to Workers AI. The prompt forbids
   calculation, invention and advice.
4. **Check the reply** — `src/lib/ledger-ai/guard.ts` rejects any reply that
   contains a number the server did not compute, or markup. A rejected reply is
   replaced by the fixed sentence.
5. **Fallback** — no credentials, a timeout, a rate limit, a network error or an
   exhausted daily budget all produce the fixed sentence. The person still gets
   a correct figure.

The model never queries the database, never sees a transaction id, and cannot
write. A write request becomes a link to `/intake?text=…`, where the existing
review screen shows the draft and the person confirms it.

## Typed questions in ten Indian languages (M2)

`src/lib/ledger-ai/lexicon.ts` adds typed-question words for Bengali, Gujarati,
Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu and Urdu. Each
language has words for received, spent, profit, receivables, payables, balances,
pending, compare and record, and words for eight periods.

Three rules keep this honest and safe:

- The new words are read only after every English, Hindi and romanised-Hindi
  rule has said no. A question that already had an intent keeps it.
- A language's words are read only when at least half the letters in the
  question are in its script. "500 செலவு எவ்வளவு?" is Tamil; an English
  question with one Marathi word stays English.
- A write verb (for example "எழுது" or "लिहा") with an amount is a record
  request, checked before any read intent, so the books are never touched by a
  model and a draft is never mistaken for a total.

The capability table still says `partial` for typed understanding: the golden
set proves those words, not the whole language.

## Spend guard

`src/lib/ai/budget.ts` claims one slot from `sms_ai_usage` before a model call.
It uses the same per-business row as the SMS parser, because a trigger on that
table requires the scope id to equal the business id. One ceiling therefore
covers every optional AI call: `KHATA_SMS_AI_DAILY_LIMIT`, 100 a day by
default. When the slot is refused, Ledger AI uses the fixed sentences and still
answers correctly.

## Voice

- Recognition uses `SpeechRecognition`/`webkitSpeechRecognition` in the browser.
  The audio never reaches Ledger App or Cloudflare; only the transcript does.
  The browser's own speech service may still process the audio: Chrome sends it
  to Google by default. The panel says so in its disclaimer.
- The `Permissions-Policy` header allows the microphone to this origin only
  (`microphone=(self)`), plus `on-device-speech-recognition=(self)` for Chrome's
  local mode. Camera and every unused feature stay restricted as before.
- The selector offers ten languages and remembers the choice in this browser.
  The answer is spoken only when a voice for that language is installed; an
  English voice is never used for an Indian language.
- `src/lib/ledger-ai/language.ts` detects script (Devanagari, Tamil, Bengali,
  Telugu, Kannada, Malayalam, Gujarati, Gurmukhi, Odia, Arabic) and romanised
  Hindi by vocabulary, so "kitna paisa aaya is mahine" is Hindi, not English.
- A short or unclear utterance is not sent. The words stay in the text box and
  the panel asks for a repeat, so a wrong language is never assumed.
- Speech synthesis reads the answer when the browser has it, in the detected
  language tag. A stop control cancels it.
- Typing works in every state and is the fallback when speech is unsupported,
  blocked or has no microphone.

## Verified

- `npx tsc --noEmit` and `npm run build` pass.
- `npm run test:ledger-ai` — 40 offline checks (mocked model): request shape,
  token placement, missing credentials, timeout, network failure, HTTP 429,
  number grounding, fabricated figure rejection, period math, language and
  code-switching detection, write-intent proposal, budget stop, empty ledger.
- Live Cloudflare inference is **not** re-run here. The last proven live call is
  recorded in `docs/cloudflare-ai.md` (preview, 2026-12-13).

## Live verification on 2026-12-13

- `node qa/ai-connectivity.cjs --live` → **FAIL (missing_credentials)**. No
  `CLOUDFLARE_ACCOUNT_ID` or `CLOUDFLARE_API_TOKEN` exists in this workspace, so
  no live model call was made. The last proven live call remains 2026-12-13 on
  the preview Worker, recorded in `docs/cloudflare-ai.md`.
- `node qa/live-ledger-check.cjs` → **29 passed, 0 failed**. It opens a
  short-lived session for the seeded owner, asks four month questions and one
  last-month expense question over HTTP, and compares each answer with the
  read models. It also signs in to a second business and proves that none of
  the first business's names or totals appear. Session rows are deleted after
  the run; no ledger row is written.
- Browser, real signed-in session: the panel opened from the dashboard button;
  text questions returned the same figures; microphone permission denial showed
  the help message; with speech recognition removed, the microphone was
  disabled and the panel said speech is unavailable while the text box stayed
  usable. Speech input in Hindi, English and Hinglish, transcript display,
  automatic detection on real audio, spoken output and stop-speaking could not
  be tested: the cloud browser has no microphone and no speech voices
  (`speechSynthesis.getVoices()` returned 0).

## A note on negative figures

A reversal in the selected period can make cash receipts negative. The fixed
sentence carries the minus and says a reversal is included; the model is skipped
for that period, because a model can invert a sign in prose. This was found by
the authenticated check: December 2026 holds one reversal and no receipt.

## Known limits

1. No Cloudflare credentials exist in this workspace, so the model path ran only
   against a mocked `fetch`, and live inference is unverified. The rules path is
   what the local app uses.
2. Speech input and spoken output are unverified on real audio: the cloud
   browser has no microphone and no voices. Permission denial, unsupported
   browsers and the text fallback were verified in a real browser.
3. Speech recognition availability depends on the browser. Chrome and Edge
   expose it; Firefox often does not, and the panel then says so and accepts
   typing.
4. Speech synthesis voices for some Indian languages are missing on many
   desktop systems; the answer is always shown as text.
5. Source maps still need `SENTRY_AUTH_TOKEN` at build time; unrelated to AI.
6. The M2 word lists come from written sources and the golden set, not from a
   native speaker. `qa/ledger-ai-m2-tests.cjs` proves 20 questions and 8 periods
   per language; other phrasings are untested, so typed understanding stays
   `partial` for all ten.
7. Known issue for a later language-hardening milestone: a Devanagari word that
   Hindi and Marathi share is resolved by the Hindi rule first. "मला 500 मिला,
   नफा किती?" is answered as `received`, and "माझा खर्च 500, नफा किती?" as
   `spent`, while the Marathi words say `profit`.
8. Known issue for the same milestone: native stems match inside unrelated
   words. "আয়োজন কেমন?" and "ఆదాయం పన్ను ఎంత?" are read as `received`.
   M2.1 does not change the parser, the lexicon, the precedence rules or the
   script gate, so these are recorded, not fixed.

The interface honesty sentence on the language picker is counted from the
capability table (`languageStatusCounts` in `src/lib/i18n/languages.ts`), so it
cannot claim a translated screen that the table does not record.

## Language preference correctness (M3.1)

English is storable in `user_languages` with no schema change and no migration:
`locale` is `TEXT NOT NULL` with `UNIQUE (user_id, locale)` and no check
constraint on its value. The only rules live in code.

What M3.1 changed:

- `normaliseLanguageSelection` accepts English through `isAccountLanguage`, so
  saving the picker with English primary no longer returns `unknown_language`.
- The selection ceiling counts the 23 pickable languages (22 scheduled plus
  English), so a full selection is accepted.
- `selectionFromRows` keeps a stored `en` row and restores it as primary,
  instead of filtering it away and silently changing the choice on next save.
- The picker lists English as its own row (`PICKER_LANGUAGES`). The honesty
  counts still cover the 22 scheduled languages only.

Not in M3.1, recorded as required work:

- **M3.5 must remove or redesign the phone-only gate.** `src/app/layout.tsx`
  hides the app at `min-[900px]` and shows `PhoneGate`. The final product is a
  responsive web application for mobile, tablet and desktop. M3.1 leaves the
  gate untouched.
- The login-page language choice still writes only the cookie; it does not set
  the account language.

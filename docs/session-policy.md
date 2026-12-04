# Session and credential policy

This document states the invalidation rules the application implements today, so
operators do not have to infer them from code.

## Tokens

- A session is a random 32-byte token in the `khata_session` cookie. The database
  stores only its SHA-256 (`sessions.token_hash`).
- A token is never accepted from a request body, query string or header other
  than the cookie.
- Sessions are server-side rows: deleting the row revokes the session on the next
  request. There is no client-side "logged in" flag.

## Cookie attributes

| Attribute  | Value                            |
|------------|----------------------------------|
| `HttpOnly` | always                           |
| `SameSite` | `Lax`                            |
| `Secure`   | on in production                 |
| `Path`     | `/`                              |
| `Expires`  | 7 days from the last activity    |

`KHATA_COOKIE_SECURE=0` disables `Secure` **only** to allow local HTTP test runs;
outside production the flag is irrelevant, and the server logs a warning when it
is set in production.

## Lifetime and expiry

- Absolute idle lifetime is 7 days (`SESSION_TTL_MS`).
- Expiry slides: `touchSession` extends `expires_at` by 7 days, writing at most
  once a minute per session.
- An expired token is deleted when it is presented and treated as anonymous.

## Invalidation events

| Event | Effect |
|-------|--------|
| Sign out | That session row is deleted; the cookie is expired. |
| Password change | **Every** session for the user is deleted, including the one that made the change; a new session is minted for the current browser. |
| Operator password reset (`qa/set-password.cjs`) | Every session for the user is deleted. |
| Membership removal | The user's memberships are re-read on each request; a session with no membership is deleted. |
| Active business no longer accessible | The session falls back to the user's first membership; if none, the session is deleted. |
| Session expiry | Row is deleted on next use. |
| Database access revoked | Nothing to invalidate: authorisation is re-derived from `business_members` per request. |

## Session fixation

- Sign-in always creates a new token; a token can never be upgraded to an
  authenticated session.
- If a `khata_session` cookie is present when the sign-in form is submitted, that
  session is deleted before the new one is issued.

## Concurrency

- Multiple concurrent requests may share one session; reads do not mutate the
  token.
- Writes are serialised by SQLite (`BEGIN IMMEDIATE`, `busy_timeout = 5000`).
- `touchSession` is idempotent within a minute, so parallel page loads do not
  race on expiry.

## Known limitations

- There is no device/session list or "sign out everywhere" button; the password
  change is the global revocation control.
- Sign-in throttling is an in-process fixed window (10 attempts / 10 minutes per
  email + address). A multi-instance deployment needs a shared store.
- No idle timeout shorter than the 7-day sliding window, and no absolute maximum
  session age.
- Sessions are not bound to a user agent or IP (those values are recorded for
  audit only).

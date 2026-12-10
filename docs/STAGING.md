# Private staging

This is for a private test session with two or three invited testers. Staging is not for real money or customer records.

## Set the variables

Copy `.env.example` to your private deployment settings. Set:

- D1: configure the `ledger` database binding in `wrangler.jsonc`.
- `NODE_ENV=staging`.
- `APP_ACCESS_CODE`: a long private value for the staging gate.
- `PUBLIC_BASE_URL`: the full HTTPS staging address.
- `OTP_RELAY_TOKEN`: a separate private value for the operator OTP relay.
- `TRUST_PROXY=true` only when the host is a trusted proxy that sets `X-Forwarded-Proto`.
- `VITE_APP_ENV=staging` and the matching frontend access-code setting when building the web app.

Never put these values in Git or in this document.

## Deploy

Deploy the Worker with Wrangler. Apply migrations with `wrangler d1 migrations apply ledger --remote --config wrangler.jsonc` before deploying. The hosting platform can call `/api/health`; it returns only a simple status and does not expose database error details.

Use HTTPS. Secure session cookies are enabled when `PUBLIC_BASE_URL` starts with `https://`.

## Give a tester a login code

1. Ask the tester for their Indian mobile number.
2. Ask the tester to request a code in the app.
3. As the operator, call `GET /api/staging/otp?phone=...` with `Authorization: Bearer <your relay token>`.
4. Give the returned code to that tester privately.

The code expires after five minutes and is removed after one successful relay read. The relay is staging-only and does not send SMS.

## Reset test data

Run the operator command only in staging or development:

```text
npm run reset:test-data -- --confirm
```

The command uses the local D1 database configured in `wrangler.jsonc`; set `D1_DATABASE_NAME` only if the binding has a different name.

It refuses production and refuses to run without `--confirm`. It deletes staging test users, sessions, contacts, journal entries, and seeded staging accounts/businesses, then recreates the default staging business and accounts. It does not touch any production database.

## If something breaks

- Check that all required variables are present. Startup prints only missing variable names.
- Check the hosting logs for a startup or migration failure. OTP codes, relay tokens, access codes, and database values must not be logged.
- Check `/api/health` from the hosting platform.
- If a migration failed, stop the deployment and investigate before retrying.
- Do not enter real money or customer data in staging.

SMS delivery, DLT compliance, provider terms, HTTPS behavior on the chosen host, backups, and point-in-time recovery still need separate verification.

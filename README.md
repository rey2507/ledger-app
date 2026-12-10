# Ledger App

Phase 1 includes the minimum core flow for a voice-first business ledger for Indian shopkeepers: contacts, cash/credit sales, customer collections, balances, and reversible journal entries. It includes a React + TypeScript + Vite PWA shell and a Hono Cloudflare Worker using D1 through Drizzle ORM.

## Run locally

Requirements: Node.js 20+, npm, and Wrangler.

1. Configure the `ledger` D1 binding in `wrangler.jsonc`.
2. For non-production deployments, set `APP_ACCESS_CODE` in the Worker environment. Do not log or expose its value.
3. Install dependencies and run the local D1 migration:

   ```powershell
   npm install
   npm run db:d1:migrate:local
   ```

4. Start the Worker and frontend:

   ```powershell
   npm run dev
   ```

5. Open the frontend. In non-production, configure the frontend request environment with the access-code header value through deployment configuration; do not commit it.

## Checks

Run the health endpoint test with `npm test`, or build both parts with `npm run build`.

## Core API

- `POST /api/contacts`
- `GET /api/contacts`
- `GET /api/summary`
- `POST /api/sales` with an `Idempotency-Key` header
- `POST /api/collections` with an `Idempotency-Key` header
- `POST /api/entries/:id/reverse` with an `Idempotency-Key` header
- `GET /api/contacts/:id/balance`
- `POST /api/auth/request-otp`
- `POST /api/auth/verify-otp`
- `GET /api/auth/me`
- `POST /api/auth/logout`

## Phase 0 boundaries

Login/sessions, supplier purchases/payments, partial-settlement allocation screens, reports, GST screens, voice, AI, imports, WhatsApp, and real translations beyond released English are intentionally not implemented. Backup and point-in-time recovery are unverified and not assumed.

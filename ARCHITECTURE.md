# Architecture

- Frontend: React and TypeScript with Vite, configured as a PWA. Large touch targets, minimal screens, fast on budget Android phones. An i18n setup with one resource file per language, and switching without reload.
- Backend: TypeScript Cloudflare Worker using Hono. Modules remain logically separated: auth, contacts, ledger, sales-purchases, payments-settlements, reports, import, ai. No microservices.
- Database: Cloudflare D1 (SQLite) through Drizzle ORM's D1 driver, with versioned Wrangler migrations.
- Scheduled cleanup: Cloudflare Cron Trigger removes expired OTP challenges, sessions, relay codes, and rate-limit buckets.
- Frontend: React and TypeScript with Vite, configured as a PWA and served as Cloudflare Worker assets.
- Approved migration from Fastify + PostgreSQL to Hono + Cloudflare Workers + D1. The financial schema and rules remain unchanged; SQLite-compatible types and enforcement are documented in BUILD_STATUS.md.

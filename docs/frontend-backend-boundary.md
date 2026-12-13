# Frontend / backend boundary

The browser is untrusted. Everything that decides money, identity or tenancy is
server code, and the boundary is checked rather than assumed.

```
browser bundle                     trusted execution
──────────────────────────────     ─────────────────────────────────────────────
components/**  ("use client")  ──▶ server actions (src/lib/actions/**, "use server")
  render, local state, forms        session, role, tenancy, validation
  format server values              ledger engine, paise, double entry
  device APIs (camera, contacts,    provider clients, AI, acquisition storage
  file picker, QR decode)           audit, rate limits, retention

page.tsx (server component)    ──▶ src/lib/queries/**  +  src/lib/auth/context
  compose and render                session-derived business, tenant-scoped SQL
```

A **server action** is a request boundary, not a shared import: the browser gets a
reference to call, never the module. That is why a client component may import
`@/lib/actions/*` but must never reach `@/lib/db`, `@/lib/ledger`,
`@/lib/queries`, the session store, or any acquisition/SMS/UPI service.

## Rules

1. **Tenancy is resolved, never supplied.** `getWorkspace()` reads the session
   cookie, then a membership row. A `businessId` from a form is only a candidate
   (`switchBusinessForSession`), never an authorisation.
2. **Every action authorises itself.** `authorize(permission)` returns `null` and
   nothing is written. `"use server"` does not imply authentication.
3. **The ledger decides money.** The frontend may format paise returned by the
   server; it may not compute a balance, a total, a settlement or a verification.
4. **Privileged modules carry `import "server-only"`.** Adding a module to the
   list in `scripts/architecture.mjs` is part of introducing it.
5. **Secrets live in `process.env` on the server.** There are no `NEXT_PUBLIC_`
   variables; the build check fails if one appears.
6. **Public endpoints prove themselves by other means** — pairing code, signed
   token, or liveness only — and are listed explicitly in the checker.

## Checks

```bash
npm run boundaries      # static boundary check + browser bundle scan
npm run test:boundary   # proves the checker fails on each violation it claims
npm run typecheck
npm run build
node qa/security-tests.cjs          # auth, roles, cross-tenant, forged ids (HTTP)
node qa/security-closure-tests.cjs  # origins, sessions, uploads, read isolation
node qa/tenant-audit.cjs            # row-level ownership of an existing database
```

`npm run boundaries` scans `.next/static` when a build exists, so run it after
`npm run build` in CI. It fails, rather than warns, on:

- a client module reaching a privileged module (directly or through helpers)
- a privileged module without the `server-only` marker
- `process.env` or a `NEXT_PUBLIC_` value in client code
- a privileged server action without `authorize()`/`getWorkspace()`
- an API route with no session, device token or explicit public listing
- a database, SQL or secret marker inside the browser bundle
- a published browser source map

## Deliberately client-side

QR decoding (`jsqr`), on-device OCR (`tesseract.js`), speech recognition, contact
picking, folder listing and file selection run in the browser because they need
the user's device. What they produce is input: every resulting value is re-read,
validated and attributed on the server before it can affect the ledger, and a
permission revoked on the server stops the pipeline regardless of the client.

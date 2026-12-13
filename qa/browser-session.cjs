#!/usr/bin/env node
/**
 * A short-lived local session for browser verification.
 *
 *   node qa/browser-session.cjs create
 *   node qa/browser-session.cjs delete
 *
 * `create` opens a session for the owner of the business that has ledger
 * entries, and writes the token to /tmp/ledger-ai-browser-session.json with
 * mode 600. The token is never printed. `delete` removes the session row.
 *
 * This is local test tooling. It signs in as an existing owner; it does not
 * create a user, a business or any financial record.
 */
require("./lib/ts-hook.cjs");
const fs = require("node:fs");
const { one } = require("../src/lib/db/index.ts");
const { createSession, deleteSessionById } = require("../src/lib/auth/session-store.ts");

const FILE = "/tmp/ledger-ai-browser-session.json";

async function create() {
  const business = await one(
    `SELECT b.id, b.name FROM business b
     WHERE EXISTS (SELECT 1 FROM transactions t WHERE t.business_id = b.id)
     ORDER BY b.created_at LIMIT 1`,
  );
  if (!business) {
    console.log("SKIP  no business with ledger entries exists.");
    process.exit(0);
  }
  const owner = await one(
    "SELECT user_id FROM business_members WHERE business_id = ? AND role = 'owner' LIMIT 1",
    [business.id],
  );
  if (!owner) {
    console.log("SKIP  the business has no owner.");
    process.exit(0);
  }
  const session = await createSession(owner.user_id, business.id, {
    userAgent: "ledger-ai-browser-check",
  });
  fs.writeFileSync(
    FILE,
    JSON.stringify({ token: session.token, sessionId: session.sessionId, expiresAt: session.expiresAt }),
    { mode: 0o600 },
  );
  console.log(`OK  session ready for ${business.name}; expires ${session.expiresAt}`);
}

async function remove() {
  if (!fs.existsSync(FILE)) {
    console.log("OK  no session file to remove");
    return;
  }
  const stored = JSON.parse(fs.readFileSync(FILE, "utf8"));
  if (stored.sessionId) await deleteSessionById(stored.sessionId);
  fs.unlinkSync(FILE);
  console.log("OK  session deleted");
}

const action = process.argv[2] ?? "create";
(action === "delete" ? remove() : create()).catch((error) => {
  console.error(error);
  process.exit(1);
});

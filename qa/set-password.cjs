/**
 * Set or rotate a password, and revoke that account's sessions.
 *
 * Khata has no sign-up or self-service reset, so this is the operator path for
 * the first account and for recovery. It writes the same scrypt record the app
 * verifies, and deletes every session for that user so a rotation signs them out.
 *
 *   node qa/set-password.cjs <email> [new-password]
 *
 * With no password argument a random one is generated and printed once.
 * Honours KHATA_DB_PATH so it can be pointed at a copy.
 */
const path = require("node:path");
const { ROOT } = require("./lib/ts-hook.cjs");

const email = (process.argv[2] || "").trim().toLowerCase();
if (!email) {
  console.error("usage: node qa/set-password.cjs <email> [new-password]");
  process.exit(2);
}

const { one, run } = require(path.join(ROOT, "src/lib/db/index.ts"));
const { hashPassword, generatePassword, validatePassword } = require(
  path.join(ROOT, "src/lib/auth/password.ts"),
);

let password = process.argv[3];
let generated = false;
if (!password) {
  password = generatePassword();
  generated = true;
}

const policy = validatePassword(password);
if (!policy.ok) {
  console.error(`Password does not meet the policy (${policy.reason}).`);
  console.error("Use 8 to 128 characters with uppercase, lowercase, a number and a symbol.");
  process.exit(2);
}

// The query layer is asynchronous on both engines (node:sqlite and D1), so the
// reads and writes below are awaited. Without the awaits `user` is a Promise,
// `user.id` is undefined and the first write binds an undefined parameter.
async function main() {
  const user = await one(`SELECT id, name, email FROM users WHERE lower(email) = ?`, [email]);
  if (!user) {
    console.error(`No account for ${email}.`);
    process.exit(1);
  }

  await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(password), user.id]);
  await run(`DELETE FROM sessions WHERE user_id = ?`, [user.id]);

  console.log(`Password updated for ${user.name} <${user.email}>. Active sessions were revoked.`);
  if (generated) console.log(`Generated password: ${password}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

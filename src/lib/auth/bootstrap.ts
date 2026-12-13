import "server-only";

import fs from "node:fs";
import { credentialsFile } from "../config/paths";
import { PRODUCT_NAME } from "../brand";
import { all, driverKind, run } from "../db";
import { generatePassword, hashPassword, MIN_PASSWORD_LENGTH } from "./password";

/**
 * Accounts that existed before authentication have no password. Rather than
 * inventing a shared default, each one gets a randomly generated password
 * written to a 0600 file beside the database, and the operator is told where to
 * read it.
 *
 * Set KHATA_INITIAL_PASSWORD to choose it yourself (used by the test harness).
 *
 * On D1 there is no filesystem, so the password cannot be written anywhere
 * readable: a Worker has nowhere private to put it. The operator supplies it in
 * advance as KHATA_BOOTSTRAP_PASSWORD (a Sites secret), and if it is absent the
 * account simply stays password-less rather than receiving a password nobody can
 * learn.
 */
let bootstrapDone = false;

interface PendingUser {
  id: string;
  name: string;
  email: string | null;
}

function pendingUsers(): Promise<PendingUser[]> {
  return all<PendingUser>(
    `SELECT id, name, email FROM users WHERE password_hash IS NULL OR password_hash = '' ORDER BY created_at`,
  );
}

export async function ensureBootstrapPasswords(): Promise<void> {
  if (bootstrapDone) return;

  if ((await driverKind()) === "d1") {
    bootstrapDone = true;
    const configured = process.env.KHATA_BOOTSTRAP_PASSWORD?.trim();
    if (!configured || configured.length < MIN_PASSWORD_LENGTH) return;
    const pending = await pendingUsers();
    for (const user of pending) {
      await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [
        hashPassword(configured),
        user.id,
      ]);
    }
    return;
  }

  const pending = await pendingUsers();
  if (pending.length === 0) {
    bootstrapDone = true;
    return;
  }

  const configured = process.env.KHATA_INITIAL_PASSWORD?.trim();
  const lines: string[] = [
    `# ${PRODUCT_NAME} — first-run credentials`,
    `# Generated ${new Date().toISOString()}`,
    "# Sign in, then keep this file private. Delete it once you have your password.",
    "",
  ];

  for (const user of pending) {
    const password =
      configured && configured.length >= MIN_PASSWORD_LENGTH ? configured : generatePassword();
    await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(password), user.id]);
    lines.push(`email:    ${user.email ?? "(no email)"}`);
    lines.push(`name:     ${user.name}`);
    lines.push(`password: ${password}`);
    lines.push("");
  }

  const target = credentialsFile();
  try {
    fs.writeFileSync(target, lines.join("\n"), { mode: 0o600 });
    console.log(`[khata] first-run credentials written to ${target}`);
  } catch (error) {
    console.error("[khata] could not write first-run credentials file", error);
  }

  bootstrapDone = true;
}

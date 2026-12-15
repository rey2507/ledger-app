/**
 * Cookie transport for the Ledger AI context.
 *
 * The value is already sealed and bound by `context.ts`. This module only
 * reads and writes the one HttpOnly cookie. Read failures are silent: a
 * question is still answered, just without a remembered range.
 */

import "server-only";

import { cookies } from "next/headers";
import {
  CONTEXT_COOKIE,
  CONTEXT_HARD_MS,
  openContext,
  sealContext,
  type ContextBinding,
  type ContextState,
} from "./context";

const MAX_AGE_SECONDS = Math.floor(CONTEXT_HARD_MS / 1000);

export async function readAiContext(binding: ContextBinding): Promise<ContextState | null> {
  try {
    const store = await cookies();
    return openContext(store.get(CONTEXT_COOKIE)?.value, binding);
  } catch {
    return null;
  }
}

export async function writeAiContext(state: ContextState): Promise<void> {
  try {
    const store = await cookies();
    store.set(CONTEXT_COOKIE, sealContext(state), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: MAX_AGE_SECONDS,
    });
  } catch {
    // A cookie that cannot be written costs a follow-up, never an answer.
  }
}

export async function clearAiContext(): Promise<void> {
  try {
    const store = await cookies();
    store.set(CONTEXT_COOKIE, "", { maxAge: 0, path: "/" });
  } catch {
    // Nothing to clear.
  }
}

/**
 * Sound feedback for a saved entry.
 *
 * The rule lives in one place so the action that redirects after a save, the
 * page that plays the sound and the tests all agree: only a movement of money
 * makes a sound. A transfer, a bill and a bulk import are silent, because no
 * money moved or one click produced many entries.
 */

import { TX_META, type TxType } from "./domain";

export const SOUND_COOKIE = "khata_sound";

export type SoundDirection = "in" | "out";

/** The only value that turns sound off. Missing or unknown means on. */
export function isSoundOff(value: string | undefined | null): boolean {
  return String(value ?? "").trim().toLowerCase() === "off";
}

export function isSoundDirection(value: string | undefined | null): value is SoundDirection {
  return value === "in" || value === "out";
}

/**
 * The sound a transaction type makes, taken from the direction the posting
 * engine already assigns to it. Nothing is duplicated here.
 */
export function soundFor(type: string): SoundDirection | null {
  const direction = TX_META[type as TxType]?.direction;
  return direction === "in" || direction === "out" ? direction : null;
}

/** One key per saved entry, so a remount cannot play the same sound twice. */
export function savedKey(transactionId: string, direction: SoundDirection): string {
  return `${transactionId}:${direction}`;
}

/**
 * Browser-side playback, kept out of the component that triggers it.
 *
 * Two audio elements are created once and reused, so the second save is not
 * slower than the first. Every call can fail: a browser may refuse playback
 * without a fresh gesture, the file may not be cached yet, or the phone may be
 * on silent. All of that ends in `false`, never in an exception, because the
 * entry is already saved by the time this code runs.
 */

import type { SoundDirection } from "./sound";

const SOURCES: Record<SoundDirection, string> = {
  in: "/sounds/money-in.wav",
  out: "/sounds/money-out.wav",
};

// Quiet enough for an office, loud enough to notice in a pocket.
const LEVEL = 0.35;

const elements: Partial<Record<SoundDirection, HTMLAudioElement>> = {};

function audioFor(direction: SoundDirection): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  const existing = elements[direction];
  if (existing) return existing;

  const audio = new window.Audio(SOURCES[direction]);
  audio.preload = "auto";
  audio.volume = LEVEL;
  elements[direction] = audio;
  return audio;
}

/** Start fetching both files while the person is still reading the page. */
export function loadSounds(): void {
  audioFor("in");
  audioFor("out");
}

/**
 * Best effort only. It tries a real (silent-volume) play inside the first
 * gesture, because that is what some browsers want before they allow sound
 * later. It proves nothing about the next navigation, so callers must not treat
 * a `true` return as permission.
 */
export async function unlockSounds(): Promise<boolean> {
  const directions: SoundDirection[] = ["in", "out"];
  const results = await Promise.all(
    directions.map(async (direction) => {
      const audio = audioFor(direction);
      if (!audio) return false;
      try {
        audio.volume = 0;
        await audio.play();
        audio.pause();
        audio.currentTime = 0;
        return true;
      } catch {
        return false;
      } finally {
        audio.volume = LEVEL;
      }
    }),
  );
  return results.some(Boolean);
}

/** Reports whether playback actually started. A refusal is silent. */
export async function playSound(direction: SoundDirection): Promise<boolean> {
  const audio = audioFor(direction);
  if (!audio) return false;
  try {
    audio.currentTime = 0;
    audio.volume = LEVEL;
    await audio.play();
    return true;
  } catch {
    return false;
  }
}


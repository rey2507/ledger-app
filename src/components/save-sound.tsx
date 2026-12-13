"use client";

import { useEffect } from "react";
import { playSound } from "@/lib/sound-player";
import { savedKey, type SoundDirection } from "@/lib/sound";

/**
 * Plays the saved-entry sound once, then forgets the flag.
 *
 * Two things must be true before anything plays, and both are checked here: the
 * URL no longer carries `saved`, and this entry has not sounded in this tab
 * before.
 *
 * The strip is delayed by one task on purpose. Next.js restores its own history
 * entry while the router hydrates, and that restore can put the query back if we
 * strip during the first effect. So we strip, check, and strip again until the
 * query stays gone. `history.state` is passed through untouched, so the router
 * keeps its own routing data and a later client navigation still works.
 *
 * The effect is deliberately idempotent rather than guarded by a ref: in
 * development React mounts effects twice, and a guard would let the first
 * mount's cleanup cancel the only timer. Stripping twice is harmless, and the
 * session marker is what prevents a second sound.
 *
 * Nothing here can affect the entry, which the server already wrote.
 */
export function SaveSound({
  transactionId,
  direction,
  enabled,
}: {
  transactionId: string;
  direction: SoundDirection;
  enabled: boolean;
}) {
  useEffect(() => {
    const key = savedKey(transactionId, direction);
    let cancelled = false;
    let attempts = 0;
    let played = false;
    const timers = new Set<number>();

    const later = (run: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        if (!cancelled) run();
      }, delay);
      timers.add(timer);
    };

    const clean = () => !new URLSearchParams(window.location.search).has("saved");

    const strip = () => {
      const params = new URLSearchParams(window.location.search);
      params.delete("saved");
      const search = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
      );
    };

    const sounded = () => {
      try {
        return window.sessionStorage.getItem(key) === "1";
      } catch {
        return false;
      }
    };

    const remember = () => {
      try {
        window.sessionStorage.setItem(key, "1");
      } catch {
        // Storage can be unavailable; the URL strip still stands.
      }
    };

    const step = () => {
      strip();

      if (enabled && !played && clean() && !sounded()) {
        played = true;
        remember();
        void playSound(direction);
      }

      // Keep the URL clean for as long as the router might restore it, then
      // stop. A flag that never clears is still guarded by the session marker.
      if (!clean() && attempts < 20) {
        attempts += 1;
        later(step, 75);
      }
    };

    later(step, 0);

    return () => {
      cancelled = true;
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [transactionId, direction, enabled]);

  return null;
}

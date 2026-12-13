"use client";

import { useEffect } from "react";
import { loadSounds, unlockSounds } from "@/lib/sound-player";

/**
 * The first real tap or key press on any screen asks the browser to allow
 * sound. It is best effort: if the browser refuses, nothing changes and the
 * entry still saves. Mounted only when the person has sound switched on.
 */
export function AudioUnlock() {
  useEffect(() => {
    loadSounds();

    const events = ["pointerdown", "touchstart", "keydown"] as const;
    let done = false;

    const remove = () => {
      for (const name of events) window.removeEventListener(name, unlock);
    };

    function unlock() {
      if (done) return;
      done = true;
      remove();
      void unlockSounds();
    }

    for (const name of events) {
      window.addEventListener(name, unlock, { passive: true });
    }
    return remove;
  }, []);

  return null;
}

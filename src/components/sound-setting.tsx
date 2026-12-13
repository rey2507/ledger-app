"use client";

import { useState } from "react";
import { setSound } from "@/lib/actions/sound";
import { getTranslator, type Locale } from "@/lib/i18n";
import { playSound } from "@/lib/sound-player";

/**
 * The switch and a way to hear the sound now. The test button plays from a
 * fresh tap, so it also tells the person whether this browser allows sound at
 * all. It works while the setting is off, so the choice can be made by ear.
 */
export function SoundSetting({ enabled, locale }: { enabled: boolean; locale: Locale }) {
  const t = getTranslator(locale);
  const [testing, setTesting] = useState(false);
  const [blocked, setBlocked] = useState(false);

  async function testSound() {
    setTesting(true);
    setBlocked(false);
    const started = await playSound("in");
    setTesting(false);
    if (!started) setBlocked(true);
  }

  return (
    <div className="space-y-3">
      <p className="text-[12.5px] leading-relaxed text-ink-soft">
        {enabled ? t("sound.onBody") : t("sound.offBody")}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <form action={setSound}>
          <input type="hidden" name="sound" value={enabled ? "off" : "on"} />
          <button type="submit" className="btn-secondary h-9">
            {enabled ? t("sound.turnOff") : t("sound.turnOn")}
          </button>
        </form>
        <button
          type="button"
          onClick={testSound}
          disabled={testing}
          className="btn-ghost h-9"
        >
          {t("sound.test")}
        </button>
      </div>

      {blocked && (
        <p role="status" className="text-[11.5px] leading-relaxed text-negative">
          {t("sound.blocked")}
        </p>
      )}

      <p className="text-[11px] leading-relaxed text-ink-faint">{t("sound.silentNote")}</p>
    </div>
  );
}

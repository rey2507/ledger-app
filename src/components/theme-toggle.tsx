"use client";

import { useEffect, useState } from "react";
import { setTheme } from "@/lib/actions/theme";
import { getTranslator, type Locale } from "@/lib/i18n";
import type { Theme } from "@/lib/theme";
import { Icon } from "./icons";

export function ThemeToggle({ theme, locale }: { theme: Theme; locale: Locale }) {
  const t = getTranslator(locale);
  const [dark, setDark] = useState(theme === "dark");

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const resolve = () => setDark(theme === "dark" || (theme === "system" && media.matches));
    resolve();
    media.addEventListener("change", resolve);
    return () => media.removeEventListener("change", resolve);
  }, [theme]);

  const next: Theme = dark ? "light" : "dark";

  return (
    <form action={setTheme}>
      <input type="hidden" name="theme" value={next} />
      <button
        type="submit"
        aria-label={t("theme.appearance")}
        title={next === "dark" ? t("theme.dark") : t("theme.light")}
        className="grid size-10 place-items-center rounded-field text-ink-soft transition-colors hover:bg-sunken hover:text-ink sm:size-9"
      >
        <Icon name={dark ? "sun" : "moon"} className="size-[17px]" />
      </button>
    </form>
  );
}

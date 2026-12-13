"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icons";
import { DEFAULT_LOCALE, getTranslator, isLocale, type Locale } from "@/lib/i18n";

/**
 * A failed page, in plain language.
 *
 * The error object is deliberately not rendered: a database or provider message
 * can name an internal table or host, and a person cannot act on it. What they
 * can act on is "try again" and "go back to the overview".
 *
 * Most of these screens come from a browser that still holds the files of an
 * older build: a new release replaced the chunks, the old page asked for one
 * that no longer exists, and the page could not render. No record was touched.
 * That case is fixed by loading the page once more, so it happens by itself.
 * The guard in sessionStorage stops a reload loop when the cause is something
 * else, and "try again" falls back to a full reload after one soft retry.
 */
const RELOAD_KEY = "khata.app.errorReload";
const RELOAD_COOLDOWN_MS = 30_000;

function isStaleBuild(error: Error): boolean {
  const text = `${error?.name ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return (
    text.includes("chunkloaderror") ||
    text.includes("loading chunk") ||
    text.includes("dynamically imported module") ||
    text.includes("importing a module script failed") ||
    text.includes("module script failed")
  );
}

export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [retries, setRetries] = useState(0);

  useEffect(() => {
    const lang = document.documentElement.lang;
    if (isLocale(lang)) setLocale(lang);
  }, []);

  useEffect(() => {
    if (!isStaleBuild(error)) return;
    try {
      const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? "0");
      if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
      window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {
      return;
    }
    window.location.reload();
  }, [error]);

  const t = getTranslator(locale);

  return (
    <div className="state-surface mx-auto max-w-[520px] px-6 py-10 text-center">
      <span className="mx-auto grid size-11 place-items-center rounded-full border border-negative/25 bg-negative-soft text-negative">
        <Icon name="alert" className="size-5" />
      </span>
      <h1 className="mt-3 font-display text-[22px] leading-tight text-ink">
        {t("errorPage.title")}
      </h1>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">{t("errorPage.body")}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={() => {
            const next = retries + 1;
            setRetries(next);
            if (next > 1) {
              window.location.reload();
              return;
            }
            reset();
          }}
          className="btn-primary h-10"
        >
          {t("errorPage.retry")}
        </button>
        <Link href="/" className="btn-secondary h-10">
          {t("errorPage.home")}
        </Link>
      </div>
    </div>
  );
}

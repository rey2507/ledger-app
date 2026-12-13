"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CountryCode } from "libphonenumber-js";
import { DEFAULT_PHONE_COUNTRY, phoneCountries } from "@/lib/auth/phone";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

interface CountryOption {
  code: CountryCode;
  dial: string;
  name: string;
  englishName: string;
}

function countryOptions(locale: Locale): CountryOption[] {
  let names: Intl.DisplayNames | null = null;
  let englishNames: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale, "en"], { type: "region", fallback: "code" });
    englishNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
  } catch {
    names = null;
    englishNames = null;
  }
  return phoneCountries()
    .map((entry) => ({
      ...entry,
      name: names?.of(entry.code) ?? entry.code,
      englishName: englishNames?.of(entry.code) ?? entry.code,
    }))
    .sort((left, right) => left.name.localeCompare(right.name, locale));
}

function searchable(value: string): string {
  return value
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "");
}

/**
 * A compact country selector: one trigger in the phone row, and a searchable
 * list of country names and dialling codes. The dialling code is never typed
 * into the number field, so switching countries cannot add `+91` twice.
 */
export function CountryPicker({
  locale,
  value,
  onChange,
}: {
  locale: Locale;
  value: CountryCode;
  onChange: (country: CountryCode) => void;
}) {
  const t = getTranslator(locale);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const options = useMemo(() => countryOptions(locale), [locale]);
  const selected = options.find((entry) => entry.code === value) ?? {
    code: DEFAULT_PHONE_COUNTRY,
    dial: "+91",
    name: "India",
  };
  const filtered = useMemo(() => {
    const needle = searchable(query.trim());
    if (!needle) return options;
    return options.filter((entry) =>
      searchable(`${entry.name} ${entry.englishName} ${entry.code} ${entry.dial}`).includes(needle),
    );
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const activeCode = filtered[active]?.code;
    if (activeCode) {
      document.getElementById(`country-option-${activeCode}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [open, active, filtered]);

  function choose(option: CountryOption) {
    onChange(option.code);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, Math.max(filtered.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = filtered[active];
      if (option) choose(option);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  }

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="country-listbox"
        aria-label={`${t("auth.countryCode")}: ${selected.name} ${selected.dial}`}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="grid h-12 min-w-[4.5rem] place-items-center rounded-field border border-line bg-paper px-3 text-[15px] text-ink-soft transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        {selected.dial}
      </button>

      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-[min(22rem,calc(100vw-2.5rem))] rounded-field border border-line bg-surface p-2 shadow-xl">
          <label htmlFor="country-search" className="sr-only">
            {t("auth.searchCountry")}
          </label>
          <input
            ref={searchRef}
            id="country-search"
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="country-listbox"
            aria-autocomplete="list"
            aria-activedescendant={
              filtered[active] ? `country-option-${filtered[active].code}` : undefined
            }
            autoComplete="off"
            placeholder={t("auth.searchCountry")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onSearchKeyDown}
            className="field h-10 w-full text-[14px]"
          />
          {filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-[12.5px] text-ink-faint">
              {t("auth.noCountry")}
            </p>
          ) : (
            <ul
              id="country-listbox"
              role="listbox"
              aria-label={t("auth.countryCode")}
              className="mt-1 max-h-[15rem] overflow-y-auto overscroll-contain"
            >
              {filtered.map((option, index) => (
                <li
                  key={option.code}
                  id={`country-option-${option.code}`}
                  role="option"
                  aria-selected={option.code === value}
                  className="cursor-pointer rounded-[8px] px-2 py-2 text-[13.5px] data-[active=true]:bg-brand-soft"
                  data-active={index === active}
                  onPointerEnter={() => setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-ink">{option.name}</span>
                    <span className="shrink-0 tabular-nums text-ink-soft">{option.dial}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

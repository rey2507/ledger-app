"use client";

import { useMemo, useState } from "react";
import { useFormStatus } from "react-dom";
import { cn } from "@/lib/format";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import {
  PICKER_LANGUAGES,
  isAccountLanguage,
  languageHonestyVars,
  languageSupportLabel,
  type IndianLanguage,
} from "@/lib/i18n/languages";
import { Icon } from "./icons";

/**
 * The language step.
 *
 * Deliberately not a `<select multiple>`: on a phone a 22-row list of native
 * scripts needs a visible tick per language and a primary that is obvious at a
 * glance. Selection and primary are held in state so hiding a row (by search)
 * never drops a chosen language, and the form posts the full selection.
 */
export function LanguagePicker({
  locale,
  initial,
  action,
  back,
  next,
  submitLabel,
  errorCode,
}: {
  locale: Locale;
  initial: { primary: string; languages: string[] } | null;
  action: (formData: FormData) => void | Promise<void>;
  back: string;
  next: string;
  submitLabel: string;
  errorCode?: string | null;
}) {
  const t = getTranslator(locale);
  // English is a row here like any other, so a stored English selection is shown
  // and resubmitted unchanged instead of being dropped on the next save.
  const chosenInitially = (initial?.languages ?? []).filter((code) => isAccountLanguage(code));
  const [selected, setSelected] = useState<string[]>(chosenInitially);
  const [primary, setPrimary] = useState<string>(
    initial && isAccountLanguage(initial.primary) ? initial.primary : (chosenInitially[0] ?? ""),
  );
  const [query, setQuery] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return PICKER_LANGUAGES;
    return PICKER_LANGUAGES.filter(
      (language) =>
        language.english.toLowerCase().includes(needle) ||
        language.native.includes(query.trim()) ||
        language.script.toLowerCase().includes(needle),
    );
  }, [query]);

  const toggle = (code: string) => {
    setFormError(null);
    setSelected((current) => {
      if (current.includes(code)) {
        const remaining = current.filter((entry) => entry !== code);
        if (primary === code) setPrimary(remaining[0] ?? "");
        return remaining;
      }
      if (!primary) setPrimary(code);
      return [...current, code];
    });
  };

  const selectAll = () => {
    setFormError(null);
    setSelected(PICKER_LANGUAGES.map((language) => language.code));
    setPrimary((current) => current || PICKER_LANGUAGES[0].code);
  };

  const clear = () => {
    setFormError(null);
    setSelected([]);
    setPrimary("");
  };

  const KNOWN_ERRORS = [
    "no_language",
    "no_primary",
    "primary_not_selected",
    "unknown_language",
    "too_many",
    "generic",
  ];
  // The code arrives in a URL; anything else renders as the generic sentence
  // rather than as a raw dictionary key.
  const serverError = errorCode
    ? t(
        KNOWN_ERRORS.includes(errorCode)
          ? (`language.error.${errorCode}` as DictKey)
          : "language.error.generic",
      )
    : null;

  return (
    <form
      action={action}
      className="mt-5"
      onSubmit={(event) => {
        if (selected.length === 0) {
          event.preventDefault();
          setFormError(t("language.requiresAny"));
          return;
        }
        if (!primary || !selected.includes(primary)) {
          event.preventDefault();
          setFormError(t("language.requiresPrimary"));
        }
      }}
    >
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="primary" value={primary} />
      {selected.map((code) => (
        <input key={code} type="hidden" name="languages" value={code} />
      ))}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11.5px] font-medium text-ink-soft" aria-live="polite">
          {t("language.selected", { n: selected.length, total: PICKER_LANGUAGES.length })}
        </p>
        <div className="flex items-center gap-1">
          <button type="button" onClick={selectAll} className="btn-ghost h-8 px-2 text-[11.5px]">
            {t("language.selectAll")}
          </button>
          <span aria-hidden="true" className="text-ink-faint">
            ·
          </span>
          <button
            type="button"
            onClick={clear}
            className="btn-ghost h-8 px-2 text-[11.5px]"
            disabled={selected.length === 0}
          >
            {t("language.clear")}
          </button>
        </div>
      </div>

      <div className="relative mt-3">
        <Icon
          name="search"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("language.search")}
          aria-label={t("language.search")}
          className="field h-10 pl-9 text-[14px]"
          autoComplete="off"
        />
      </div>

      <ul className="mt-3 max-h-[46vh] space-y-1.5 overflow-y-auto overscroll-contain rounded-field border border-line bg-paper/60 p-1.5">
        {visible.map((language) => (
          <LanguageRow
            key={language.code}
            language={language}
            checked={selected.includes(language.code)}
            primary={primary === language.code}
            onToggle={() => toggle(language.code)}
            onPrimary={() => {
              setFormError(null);
              setPrimary(language.code);
            }}
            t={t}
          />
        ))}
        {visible.length === 0 && (
          <li className="px-3 py-6 text-center text-[12.5px] text-ink-faint">
            {t("language.noMatch")}
          </li>
        )}
      </ul>

      {(formError || serverError) && (
        <p
          role="alert"
          className="mt-3 rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {formError ?? serverError}
        </p>
      )}

      {/* Every number in this sentence comes from the capability table. */}
      <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
        {t("language.honesty", languageHonestyVars())}
      </p>

      <div className="mt-4 flex flex-col gap-2">
        <SaveButton label={submitLabel} pending={t("language.saving")} />
        <p className="text-center text-[11px] text-ink-faint">{t("language.skipNote")}</p>
      </div>
    </form>
  );
}

type Translator = ReturnType<typeof getTranslator>;

function LanguageRow({
  language,
  checked,
  primary,
  onToggle,
  onPrimary,
  t,
}: {
  language: IndianLanguage;
  checked: boolean;
  primary: boolean;
  onToggle: () => void;
  onPrimary: () => void;
  t: Translator;
}) {
  return (
    <li
      className={cn(
        "flex items-center gap-2 rounded-field border px-2 py-1.5 transition-colors",
        checked ? "border-brand/30 bg-surface" : "border-transparent hover:bg-surface/70",
      )}
    >
      <label className="flex min-h-[44px] flex-1 cursor-pointer items-center gap-3">
        <input type="checkbox" checked={checked} onChange={onToggle} className="peer sr-only" />
        <span
          aria-hidden="true"
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-[6px] border transition-colors",
            checked
              ? "border-brand bg-brand text-white"
              : "border-line-strong bg-surface text-transparent",
            "peer-focus-visible:ring-2 peer-focus-visible:ring-brand peer-focus-visible:ring-offset-1",
          )}
        >
          <Icon name="check" className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[14px] leading-tight text-ink">{language.native}</span>
            <span className="text-[11.5px] text-ink-faint">{language.english}</span>
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-ink-faint">
            <span>{language.script}</span>
            <span aria-hidden="true">·</span>
            <span
              className={cn(
                language.interfaceComplete && "text-positive",
                language.interfaceLocale && !language.interfaceComplete && "text-accent-ink",
              )}
            >
              {languageSupportLabel(language, t)}
            </span>
          </span>
        </span>
      </label>

      {checked && (
        <button
          type="button"
          onClick={onPrimary}
          aria-pressed={primary}
          className={cn(
            "shrink-0 rounded-full border px-2.5 py-1 text-[10.5px] font-medium transition-colors",
            primary
              ? "border-brand bg-brand-soft text-brand"
              : "border-line-strong text-ink-soft hover:border-brand/40 hover:text-brand",
          )}
        >
          {primary ? t("language.primary") : t("language.setPrimary")}
        </button>
      )}
    </li>
  );
}

function SaveButton({ label, pending }: { label: string; pending: string }) {
  const { pending: isPending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={isPending}
      className="btn-primary h-12 w-full justify-center text-[15px]"
    >
      {isPending ? pending : label}
      {!isPending && <Icon name="arrowRight" className="size-4" />}
    </button>
  );
}

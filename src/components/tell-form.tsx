"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { getTranslator, type Locale } from "@/lib/i18n";

const EXAMPLES = ["dash.tellExample1", "dash.tellExample2"] as const;

/**
 * One place to say what happened.
 *
 * The field takes a sentence, a pasted bank alert or a WhatsApp message. The
 * examples fill the field instead of navigating away, so they are a starting
 * point the person can edit — never a record that looks already saved. Speaking
 * and documents stay one link away, and both land in the same prepared draft.
 */
export function TellForm({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);

  const useExample = (key: (typeof EXAMPLES)[number]) => {
    setText(t(key));
    field.current?.focus();
    field.current?.setSelectionRange(0, 0);
  };

  return (
    <div className="space-y-3">
      <form
        action="/intake"
        method="get"
        onSubmit={(event) => {
          if (!text.trim()) {
            event.preventDefault();
            field.current?.focus();
          }
        }}
      >
        <label htmlFor="tell" className="sr-only">
          {t("dash.tell")}
        </label>
        <textarea
          ref={field}
          id="tell"
          name="text"
          rows={3}
          maxLength={2000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={t("dash.tellPlaceholder")}
          className="field resize-y text-[13.5px] leading-relaxed"
        />
        <div className="mt-2.5 flex justify-end">
          <button type="submit" className="btn-primary shrink-0">
            <Icon name="plus" className="size-3.5" />
            {t("dash.tellSubmit")}
          </button>
        </div>
      </form>

      <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => useExample(key)}
              aria-label={`${t("dash.try")}: ${t(key)}`}
              className="inline-flex min-h-[44px] max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-start text-[11.5px] text-ink-soft underline decoration-line-strong decoration-dotted underline-offset-4 transition-colors hover:border-brand/40 hover:bg-brand-soft hover:text-brand hover:decoration-brand/40"
            >
              <Icon name="plus" className="size-3 shrink-0" />
              <span className="min-w-0">{t(key)}</span>
            </button>
          ))}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3">
        <Link
          href="/intake?source=voice"
          className="inline-flex min-h-[32px] items-center gap-1.5 text-[11.5px] text-ink-soft underline-offset-4 hover:text-brand hover:underline"
        >
          <Icon name="mic" className="size-3.5" />
          {t("dash.speak")}
        </Link>
        <Link
          href="/intake?source=document"
          className="inline-flex min-h-[32px] items-center gap-1.5 text-[11.5px] text-ink-soft underline-offset-4 hover:text-brand hover:underline"
        >
          <Icon name="file" className="size-3.5" />
          {t("dash.scan")}
        </Link>
      </div>
    </div>
  );
}


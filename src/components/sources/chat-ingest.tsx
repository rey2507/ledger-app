"use client";

import { useActionState } from "react";
import { ingestChatAction, type ChatState } from "@/lib/actions/acquisition";
import { Icon } from "@/components/icons";
import { ReasonList } from "@/components/sources/reasons";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

const INITIAL: ChatState = { status: "idle", findings: [], messages: 0, skipped: 0 };

/**
 * A conversation the person chose to share.
 *
 * An export file or pasted text; nothing else. Each message that says something
 * about money becomes a review item with its own wording as evidence, and the
 * one thing this screen never does is turn "I will pay you" into money in.
 */
export function ChatIngest({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, action, pending] = useActionState(ingestChatAction, INITIAL);

  return (
    <div className="space-y-3">
      <form action={action} className="space-y-2.5" encType="multipart/form-data">
        <div>
          <label htmlFor="chat-file" className="label">
            {t("sources.chat.file")}
          </label>
          <input
            id="chat-file"
            name="file"
            type="file"
            accept=".txt,.zip,text/plain,application/zip"
            className="field h-9 py-1.5 text-[12px]"
          />
        </div>
        <div>
          <label htmlFor="chat-text" className="label">
            {t("sources.chat.text")}
          </label>
          <textarea
            id="chat-text"
            name="text"
            rows={3}
            maxLength={20_000}
            className="field text-[12.5px]"
            placeholder={"12/03/2026, 10:24 - Suresh: I will pay ₹4,500 by Friday"}
            autoComplete="off"
          />
        </div>
        <button type="submit" disabled={pending} className="btn-primary h-9 text-[12px]">
          <Icon name="search" className="size-3.5" />
          {pending ? t("sources.chat.reading") : t("sources.chat.submit")}
        </button>
      </form>

      {state.status === "error" && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
          {state.message === "noFindings"
            ? t("sources.chat.none")
            : state.message === "notConnected"
              ? t("sources.connect.needed")
              : t("sources.chat.none")}
        </p>
      )}

      {state.status === "ok" && (
        <div className="space-y-2">
          <p className="text-[11.5px] text-ink-soft">
            {t("sources.chat.messages", { n: state.messages })}{" "}
            {state.skipped > 0 && t("sources.chat.skipped", { n: state.skipped })}
          </p>
          <ul className="divide-y divide-line rounded-field border border-line">
            {state.findings.map((finding) => (
              <li key={finding.itemId} className="px-3 py-2.5">
                <p className="text-[12.5px] leading-relaxed text-ink">{finding.sentence}</p>
                <ReasonList reasons={finding.reasons} locale={locale} className="mt-1.5" />
                <a
                  href={`/intake?${new URLSearchParams({ text: finding.sentence }).toString()}`}
                  className="mt-2 inline-flex items-center gap-1 text-[11.5px] text-brand underline-offset-4 hover:underline"
                >
                  <Icon name="edit" className="size-3" />
                  {t("sources.review.prepare" as DictKey)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantSummary } from "@/lib/assistant";
import type { AssistantReply } from "@/lib/assistant/answers";
import { cn } from "@/lib/format";
import { getTranslator, type Locale } from "@/lib/i18n";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { Icon } from "./icons";

interface Message extends AssistantReply {
  id: number;
  role: "user" | "assistant";
}

const SUGGESTIONS = [
  "assistant.q.receivable",
  "assistant.q.month",
  "assistant.q.verify",
  "assistant.q.balances",
] as const;

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Assistant({
  open,
  drawerOpen,
  onOpenChange,
  ownerName,
  locale,
}: {
  open: boolean;
  drawerOpen: boolean;
  onOpenChange: (open: boolean) => void;
  ownerName: string;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const firstName = ownerName.trim().split(/\s+/)[0] || ownerName;

  const [isDesktop, setIsDesktop] = useState(false);
  const [summary, setSummary] = useState<AssistantSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const messageId = useRef(0);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch("/api/assistant/summary", { cache: "no-store" });
      if (!response.ok) throw new Error(`summary ${response.status}`);
      const data = (await response.json()) as { snapshot?: AssistantSummary };
      if (!data.snapshot) throw new Error("summary missing");
      setSummary(data.snapshot);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // A fresh read every time the panel opens, so an entry recorded a moment
    // ago is already reflected in the first answer.
    if (open) void load();
  }, [open, load]);

  const close = useCallback(() => {
    onOpenChange(false);
    requestAnimationFrame(() => launcherRef.current?.focus());
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
        return;
      }
      if (isDesktop || event.key !== "Tab") return;
      const nodes = panelRef.current?.querySelectorAll<HTMLElement>(TABBABLE);
      if (!nodes || nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    if (!isDesktop) lockPageScroll();
    closeRef.current?.focus();

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (!isDesktop) unlockPageScroll();
    };
  }, [open, isDesktop, close]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, summary, failed, open]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || !summary || pending) return;
    setMessages((previous) => [
      ...previous,
      { id: (messageId.current += 1), role: "user", text },
    ]);
    setDraft("");
    setPending(true);
    try {
      const response = await fetch("/api/assistant/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ question: text }),
      });
      if (!response.ok) throw new Error(`answer ${response.status}`);
      const data = (await response.json()) as { reply?: AssistantReply };
      if (!data.reply?.text) throw new Error("answer missing");
      setMessages((previous) => [
        ...previous,
        { id: (messageId.current += 1), role: "assistant", ...data.reply! },
      ]);
    } catch {
      setMessages((previous) => [
        ...previous,
        {
          id: (messageId.current += 1),
          role: "assistant",
          text: t("assistant.unavailable"),
        },
      ]);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {!open && !drawerOpen && (
        <button
          ref={launcherRef}
          type="button"
          onClick={() => onOpenChange(true)}
          aria-haspopup="dialog"
          title={t("assistant.open")}
          className="fixed end-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-[var(--layer-assistant)] inline-flex h-12 items-center gap-2 rounded-full bg-brand-solid px-4 text-white shadow-lg transition-colors hover:bg-brand-solid-hover sm:end-6 sm:bottom-6"
        >
          <Icon name="sparkle" className="size-[18px]" />
          <span className="text-[13px] font-medium">{t("assistant.open")}</span>
        </button>
      )}

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal={isDesktop ? undefined : true}
          aria-labelledby="assistant-title"
          aria-busy={loading || undefined}
          tabIndex={-1}
          className="fixed inset-0 z-[var(--layer-assistant)] flex h-[100dvh] flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:inset-auto md:end-6 md:bottom-6 md:h-auto md:max-h-[min(34rem,calc(100dvh-3rem))] md:w-[24.5rem] md:rounded-panel md:border md:border-line md:pb-0 md:pt-0 md:shadow-xl"
        >
          <div className="flex items-center gap-3 border-b border-line px-4 py-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
              <Icon name="sparkle" className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <h2
                id="assistant-title"
                className="truncate text-[14px] font-medium text-ink"
              >
                {t("assistant.title")}
              </h2>
              <p className="truncate text-[11.5px] text-ink-faint">
                {loading ? t("assistant.reading") : t("assistant.subtitle")}
              </p>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={close}
              aria-label={t("assistant.close")}
              className="grid size-11 shrink-0 place-items-center rounded-field text-ink-soft transition-colors hover:bg-sunken hover:text-ink"
            >
              <Icon name="close" className="size-[19px]" />
            </button>
          </div>

          <div
            ref={listRef}
            aria-live="polite"
            className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4"
          >
            <Bubble role="assistant">
              <p>{t("assistant.welcome", { name: firstName })}</p>
            </Bubble>

            {messages.map((message) => (
              <Bubble key={message.id} role={message.role}>
                <p>{message.text}</p>
                {message.action && (
                  <Link
                    href={message.action.href}
                    onClick={() => onOpenChange(false)}
                    className="mt-2 inline-flex min-h-[36px] items-center gap-1 text-[12.5px] font-medium text-brand hover:underline"
                  >
                    {message.action.label}
                    <Icon name="arrowRight" className="size-3.5 rtl:-scale-x-100" />
                  </Link>
                )}
              </Bubble>
            ))}

            {pending && (
              <Bubble role="assistant">
                <p className="text-ink-soft">{t("assistant.reading")}</p>
              </Bubble>
            )}

            {failed && !summary && (
              <Bubble role="assistant">
                <p>{t("assistant.unavailable")}</p>
                <button
                  type="button"
                  onClick={() => void load()}
                  className="mt-2 inline-flex min-h-[36px] items-center text-[12.5px] font-medium text-brand underline decoration-brand/40 underline-offset-2"
                >
                  {t("assistant.retry")}
                </button>
              </Bubble>
            )}

            {messages.length === 0 && (
              <div className="pt-1">
                <p className="px-1 pb-2 text-[11px] font-medium text-ink-faint">
                  {t("assistant.suggestions")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      disabled={!summary || pending}
                      onClick={() => void ask(t(key))}
                      className="min-h-[44px] rounded-full border border-line bg-surface px-3 py-1.5 text-start text-[12.5px] leading-snug text-ink-soft transition-colors [unicode-bidi:plaintext] hover:border-line-strong hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t(key)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void ask(draft);
            }}
            className="border-t border-line px-3 pt-3 pb-3"
          >
            <div className="flex items-end gap-2">
              <input
                type="text"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t("assistant.placeholder")}
                aria-label={t("assistant.placeholder")}
                disabled={!summary || pending}
                autoComplete="off"
                className="field min-h-[44px] flex-1 text-[14px]"
              />
              <button
                type="submit"
                disabled={!summary || pending || !draft.trim()}
                aria-label={t("assistant.send")}
                className="grid size-11 shrink-0 place-items-center rounded-field bg-brand-solid text-white transition-colors hover:bg-brand-solid-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon name="arrowRight" className="size-4 rtl:-scale-x-100" />
              </button>
            </div>
            <p className="mt-2 px-1 text-[10.5px] leading-relaxed text-ink-faint">
              {t("assistant.disclaimer")}
            </p>
          </form>
        </div>
      )}
    </>
  );
}

function Bubble({
  role,
  children,
}: {
  role: "user" | "assistant";
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex", role === "user" ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-panel px-3.5 py-2.5 text-[13px] leading-relaxed",
          role === "user"
            ? "bg-brand-solid text-white"
            : "border border-line bg-paper text-ink",
        )}
      >
        {children}
      </div>
    </div>
  );
}

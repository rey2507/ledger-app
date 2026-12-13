"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AssistantSummary } from "@/lib/assistant";
import type { AssistantReply } from "@/lib/assistant/answers";
import { detectQuestionLanguage, speechTagFor, type SpokenLanguage } from "@/lib/ledger-ai/language";
import { cn } from "@/lib/format";
import { getTranslator, type Locale } from "@/lib/i18n";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { Icon } from "./icons";

interface Message extends AssistantReply {
  id: number;
  role: "user" | "assistant";
}

interface RecognitionResult {
  readonly length: number;
  [index: number]: { transcript: string };
  isFinal: boolean;
}

interface RecognitionEvent {
  resultIndex: number;
  results: { readonly length: number; [index: number]: RecognitionResult };
}

interface RecognitionError {
  error?: string;
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionError) => void) | null;
  onend: (() => void) | null;
}

type RecognitionConstructor = new () => Recognition;

/** The states the panel shows. Text input works in every one of them. */
type Phase = "idle" | "listening" | "processing" | "speaking";

type VoiceProblem = "unsupported" | "denied" | "noSpeech" | "network" | "microphone" | "unclear" | "generic";

const PROBLEM_KEY: Record<VoiceProblem, string> = {
  unsupported: "assistant.voice.unsupported",
  denied: "assistant.voice.denied",
  noSpeech: "assistant.voice.noSpeech",
  network: "assistant.voice.network",
  microphone: "assistant.voice.microphone",
  unclear: "assistant.voice.unclear",
  generic: "assistant.voice.error",
};

const SUGGESTIONS = [
  "assistant.q.receivable",
  "assistant.q.month",
  "assistant.q.verify",
  "assistant.q.balances",
] as const;

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function recognitionError(code: string | undefined): VoiceProblem {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "denied";
    case "no-speech":
      return "noSpeech";
    case "network":
      return "network";
    case "audio-capture":
      return "microphone";
    default:
      return "generic";
  }
}

export function Assistant({
  open,
  onOpenChange,
  triggerRef,
  ownerName,
  locale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The header button that opened the panel; focus returns to it on close. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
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

  const [phase, setPhase] = useState<Phase>("idle");
  const [voiceSupported, setVoiceSupported] = useState<boolean | null>(null);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [interim, setInterim] = useState("");
  const [detected, setDetected] = useState<SpokenLanguage | null>(null);
  const [problem, setProblem] = useState<VoiceProblem | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const messageId = useRef(0);
  const recognition = useRef<Recognition | null>(null);
  const heard = useRef("");
  const failedRecognition = useRef(false);
  const lastLanguage = useRef<string>(locale);
  const speaking = useRef(false);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    setVoiceSupported(recognitionConstructor() !== null);
    setSpeechSupported(typeof window !== "undefined" && "speechSynthesis" in window);
    return () => {
      recognition.current?.abort();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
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
    recognition.current?.abort();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    speaking.current = false;
    setPhase("idle");
    onOpenChange(false);
    requestAnimationFrame(() => triggerRef?.current?.focus());
  }, [onOpenChange, triggerRef]);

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
  }, [messages, summary, failed, open, interim, phase]);

  const speak = useCallback((text: string, language: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    // "₹1,240" is read as a currency amount, not as a symbol name.
    const utterance = new SpeechSynthesisUtterance(text.replace(/₹/g, " rupees "));
    utterance.lang = speechTagFor(language);
    utterance.rate = 1;
    utterance.onend = () => {
      speaking.current = false;
      setPhase("idle");
    };
    utterance.onerror = () => {
      speaking.current = false;
      setPhase("idle");
    };
    speaking.current = true;
    setPhase("speaking");
    synth.speak(utterance);
  }, []);

  const ask = useCallback(
    async (question: string, options: { voice?: boolean; language?: string } = {}) => {
      const text = question.trim();
      if (!text || pending) return;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        speaking.current = false;
      }
      setMessages((previous) => [...previous, { id: (messageId.current += 1), role: "user", text }]);
      setDraft("");
      setInterim("");
      setProblem(null);
      setPending(true);
      setPhase("processing");
      try {
        const response = await fetch("/api/ledger-ai/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ question: text, language: options.language }),
        });
        if (!response.ok) throw new Error(`answer ${response.status}`);
        const data = (await response.json()) as { reply?: AssistantReply };
        if (!data.reply?.text) throw new Error("answer missing");
        setMessages((previous) => [
          ...previous,
          { id: (messageId.current += 1), role: "assistant", ...data.reply! },
        ]);
        if (options.voice && speechSupported) {
          speak(data.reply.text, options.language ?? locale);
        } else {
          setPhase("idle");
        }
      } catch {
        setMessages((previous) => [
          ...previous,
          { id: (messageId.current += 1), role: "assistant", text: t("assistant.unavailable") },
        ]);
        setPhase("idle");
      } finally {
        setPending(false);
      }
    },
    [locale, pending, speak, speechSupported, t],
  );

  const stopListening = useCallback(() => {
    recognition.current?.stop();
  }, []);

  const startListening = useCallback(() => {
    const Constructor = recognitionConstructor();
    if (!Constructor) {
      setVoiceSupported(false);
      setProblem("unsupported");
      return;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setProblem(null);
    setDetected(null);
    setInterim("");
    heard.current = "";
    failedRecognition.current = false;

    const instance = new Constructor();
    instance.lang = speechTagFor(lastLanguage.current);
    // One question per press: the recogniser ends by itself on a pause.
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onresult = (event) => {
      let text = "";
      for (let index = 0; index < event.results.length; index += 1) {
        text += event.results[index]?.[0]?.transcript ?? "";
      }
      heard.current = text;
      setInterim(text.trim());
    };
    instance.onerror = (event) => {
      failedRecognition.current = true;
      setProblem(recognitionError(event.error));
      setPhase("idle");
    };
    instance.onend = () => {
      setPhase("idle");
      const text = heard.current.trim();
      if (failedRecognition.current) {
        if (text) setDraft(text);
        return;
      }
      if (!text) {
        setProblem("noSpeech");
        return;
      }
      const language = detectQuestionLanguage(text);
      setDetected(language);
      lastLanguage.current = language.code;
      if (language.uncertain) {
        // Do not guess. Keep the words in the box so typing or a retry is one tap.
        setDraft(text);
        setProblem("unclear");
        return;
      }
      void ask(text, { voice: true, language: language.code });
    };

    recognition.current = instance;
    try {
      instance.start();
      setPhase("listening");
    } catch {
      setProblem("generic");
      setPhase("idle");
    }
  }, [ask]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    speaking.current = false;
    setPhase("idle");
  }, []);

  if (!open) return null;

  const listening = phase === "listening";
  const busy = phase === "processing";
  const speakingNow = phase === "speaking";
  const problemHelp = problem === "denied" || problem === "unsupported";

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal={isDesktop ? undefined : true}
      aria-labelledby="assistant-title"
      aria-busy={loading || busy || undefined}
      tabIndex={-1}
      className="fixed inset-0 z-[var(--layer-assistant)] flex h-[100dvh] flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:inset-auto md:end-6 md:bottom-6 md:h-auto md:max-h-[min(36rem,calc(100dvh-3rem))] md:w-[25rem] md:rounded-panel md:border md:border-line md:pb-0 md:pt-0 md:shadow-xl"
    >
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
          <Icon name="sparkle" className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="assistant-title" className="truncate text-[14px] font-medium text-ink">
            {t("assistant.title")}
          </h2>
          <p className="truncate text-[11.5px] text-ink-faint">
            {loading ? t("assistant.reading") : detected ? t("assistant.voice.detected", { language: detected.label }) : t("assistant.subtitle")}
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
          <p className="mt-1.5 text-[11.5px] text-ink-faint">{t("assistant.voice.hint")}</p>
        </Bubble>

        {messages.map((message) => (
          <Bubble key={message.id} role={message.role}>
            <p className="[unicode-bidi:plaintext]">{message.text}</p>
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

        {(busy || interim) && (
          <Bubble role="assistant">
            <p className="text-ink-soft">{busy ? t("assistant.reading") : interim}</p>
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
                  disabled={pending}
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
          void ask(draft, { language: detected?.code ?? locale });
        }}
        className="border-t border-line px-3 pt-2 pb-3"
      >
        <div className="mb-2 flex min-h-[24px] flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11.5px]">
          {listening && (
            <span className="flex items-center gap-2 text-accent-ink" role="status">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-accent" />
              </span>
              {t("assistant.voice.listening")}
            </span>
          )}
          {speakingNow && (
            <span className="flex flex-wrap items-center gap-2 text-ink-soft" role="status">
              {t("assistant.voice.speaking")}
              <button
                type="button"
                onClick={stopSpeaking}
                className="font-medium text-brand underline decoration-brand/40 underline-offset-2"
              >
                {t("assistant.voice.stopSpeaking")}
              </button>
            </span>
          )}
          {!listening && !speakingNow && !busy && (
            <span className="text-ink-faint">
              {voiceSupported === false ? t("assistant.voice.textOnly") : t("assistant.voice.prompt")}
            </span>
          )}
          {busy && <span className="text-ink-faint">{t("assistant.reading")}</span>}
        </div>

        {problem && (
          <div
            role="alert"
            className="mb-2 rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative"
          >
            {t(PROBLEM_KEY[problem] as Parameters<typeof t>[0])}
            {problemHelp && (
              <span className="mt-1 block text-[11px] text-negative/80">
                {t("assistant.voice.permissionHelp")}
              </span>
            )}
            {problem !== "unsupported" && (
              <button
                type="button"
                onClick={() => {
                  if (draft.trim()) void ask(draft, { language: detected?.code ?? locale });
                  else startListening();
                }}
                className="mt-1.5 block min-h-[32px] font-medium underline underline-offset-2"
              >
                {t("assistant.retry")}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={listening ? stopListening : startListening}
            disabled={voiceSupported === false || busy}
            aria-label={listening ? t("assistant.voice.stop") : t("assistant.voice.start")}
            aria-pressed={listening}
            title={
              voiceSupported === false ? t("assistant.voice.unsupported") : t("assistant.voice.start")
            }
            className={cn(
              "grid size-12 shrink-0 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              listening
                ? "bg-negative-solid text-white"
                : "bg-brand-solid text-white hover:bg-brand-solid-hover",
            )}
          >
            <Icon name={listening ? "close" : "mic"} className="size-[20px]" />
          </button>
          <input
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("assistant.placeholder")}
            aria-label={t("assistant.placeholder")}
            disabled={busy}
            autoComplete="off"
            className="field min-h-[44px] flex-1 text-[14px]"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            aria-label={t("assistant.send")}
            className="grid size-11 shrink-0 place-items-center rounded-field border border-line bg-surface text-ink-soft transition-colors hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icon name="arrowRight" className="size-4 rtl:-scale-x-100" />
          </button>
        </div>
        <p className="mt-2 px-1 text-[10.5px] leading-relaxed text-ink-faint">
          {t("assistant.disclaimer")}
        </p>
      </form>
    </div>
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
            ? "bg-brand-soft text-ink"
            : "border border-line bg-paper text-ink",
        )}
      >
        {children}
      </div>
    </div>
  );
}

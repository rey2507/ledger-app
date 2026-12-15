"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AssistantSummary } from "@/lib/assistant";
import type { AssistantReply } from "@/lib/assistant/answers";
import { detectQuestionLanguage, speechTagFor, type SpokenLanguage } from "@/lib/ledger-ai/language";
import { ledgerMessage, toLedgerLanguage } from "@/lib/ledger-ai/multilingual";
import {
  VOICE_LANGUAGES,
  VOICE_LANGUAGE_KEY,
  matchingVoice,
  preferredVoiceLanguage,
  voiceLanguage,
} from "@/lib/ledger-ai/voice";
import { cn } from "@/lib/format";
import { getTranslator, type Locale } from "@/lib/i18n";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { Icon } from "./icons";

interface Message extends AssistantReply {
  id: number;
  role: "user" | "assistant";
  /** The question a clarification list answers, sent again with a chosen id. */
  clarifyQuestion?: string;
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

/** The name shown for a language code, using the selector's own list. */
function languageLabel(code: string): string {
  return voiceLanguage(code)?.native ?? code;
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
  /** The language the person picked. Saved in this browser. */
  const [language, setLanguage] = useState(() => preferredVoiceLanguage(null, locale).code);
  /** A transcript is waiting for review; it is not sent on its own. */
  const [review, setReview] = useState(false);
  /** The language to answer in. Detection fills it; the selector can change it. */
  const [reviewLanguage, setReviewLanguage] = useState<string | null>(null);
  /** True when speech synthesis has no voice for the requested language. */
  const [voiceMissing, setVoiceMissing] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const messageId = useRef(0);
  const recognition = useRef<Recognition | null>(null);
  const heard = useRef("");
  const failedRecognition = useRef(false);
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

  useEffect(() => {
    // A saved choice is restored only when it is one of the ten languages. A
    // blocked or empty storage silently keeps the interface language.
    try {
      const stored = window.localStorage.getItem(VOICE_LANGUAGE_KEY);
      setLanguage(preferredVoiceLanguage(stored, locale).code);
    } catch {
      // Storage can be blocked; the default from the interface language stands.
    }
  }, [locale]);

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
  }, [messages, summary, failed, open, interim, phase, review]);

  const speak = useCallback((text: string, languageCode: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setVoiceMissing(true);
      setPhase("idle");
      return;
    }
    const synth = window.speechSynthesis;
    synth.cancel();
    const tag = speechTagFor(languageCode);
    // Check the installed voices first. A voice for another language is never
    // used as a substitute, so an Indian-language answer is never read by an
    // English voice without the person knowing.
    const voice = matchingVoice(synth.getVoices(), tag);
    if (!voice) {
      setVoiceMissing(true);
      speaking.current = false;
      setPhase("idle");
      return;
    }
    // "₹1,240" is read as a currency amount, not as a symbol name.
    const utterance = new SpeechSynthesisUtterance(text.replace(/₹/g, " rupees "));
    utterance.lang = tag;
    utterance.voice = voice;
    utterance.rate = 1;
    utterance.onend = () => {
      speaking.current = false;
      setPhase("idle");
    };
    utterance.onerror = () => {
      speaking.current = false;
      setPhase("idle");
    };
    setVoiceMissing(false);
    speaking.current = true;
    setPhase("speaking");
    synth.speak(utterance);
  }, []);

  const ask = useCallback(
    async (
      question: string,
      options: { voice?: boolean; language?: string; partyId?: string; echo?: boolean } = {},
    ) => {
      const text = question.trim();
      if (!text || pending) return;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        speaking.current = false;
      }
      // A clarification choice reuses the original question, so the person's
      // sentence is not shown twice.
      if (options.echo !== false) {
        setMessages((previous) => [...previous, { id: (messageId.current += 1), role: "user", text }]);
      }
      setDraft("");
      setInterim("");
      setProblem(null);
      setReview(false);
      setReviewLanguage(null);
      setVoiceMissing(false);
      setPending(true);
      setPhase("processing");
      try {
        const response = await fetch("/api/ledger-ai/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            question: text,
            language: options.language,
            ...(options.partyId ? { partyId: options.partyId } : {}),
          }),
        });
        if (!response.ok) throw new Error(`answer ${response.status}`);
        const data = (await response.json()) as { reply?: AssistantReply };
        if (!data.reply?.text) throw new Error("answer missing");
        setMessages((previous) => [
          ...previous,
          {
            id: (messageId.current += 1),
            role: "assistant",
            clarifyQuestion: text,
            ...data.reply!,
          },
        ]);
        if (options.voice) {
          // The answer is always on screen. Speech is an extra, and its absence
          // is shown rather than passed over in silence.
          if (speechSupported) speak(data.reply.text, options.language ?? locale);
          else setVoiceMissing(true);
        } else {
          setPhase("idle");
        }
      } catch {
        const languageCode = toLedgerLanguage(options.language) ?? toLedgerLanguage(locale) ?? "en";
        setMessages((previous) => [
          ...previous,
          {
            id: (messageId.current += 1),
            role: "assistant",
            text: ledgerMessage(languageCode, "assistant.unavailable"),
          },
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
    setReview(false);
    setReviewLanguage(null);
    setVoiceMissing(false);
    heard.current = "";
    failedRecognition.current = false;

    const instance = new Constructor();
    instance.lang = speechTagFor(language);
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
        if (text) {
          setDraft(text);
          setReview(true);
          setReviewLanguage(language);
        }
        return;
      }
      if (!text) {
        setProblem("noSpeech");
        return;
      }
      const hint = detectQuestionLanguage(text);
      setDetected(hint);
      setDraft(text);
      setReview(true);
      // Detection is help, not a decision: the person sees it and can change
      // the language in the selector before sending.
      setReviewLanguage(hint.uncertain ? language : hint.code);
      if (hint.uncertain) setProblem("unclear");
    };

    recognition.current = instance;
    try {
      instance.start();
      setPhase("listening");
    } catch {
      setProblem("generic");
      setPhase("idle");
    }
  }, [language]);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    speaking.current = false;
    setPhase("idle");
  }, []);

  const changeLanguage = useCallback((code: string) => {
    const chosen = voiceLanguage(code);
    if (!chosen) return;
    setLanguage(chosen.code);
    setReviewLanguage(chosen.code);
    setDetected(null);
    setProblem(null);
    setVoiceMissing(false);
    try {
      window.localStorage.setItem(VOICE_LANGUAGE_KEY, chosen.code);
    } catch {
      // Remembering the choice is a convenience; it is not required to ask.
    }
  }, []);

  const retryVoice = useCallback(() => {
    setDraft("");
    setReview(false);
    setReviewLanguage(null);
    setProblem(null);
    startListening();
  }, [startListening]);

  const cancelReview = useCallback(() => {
    setDraft("");
    setReview(false);
    setReviewLanguage(null);
    setDetected(null);
    setProblem(null);
  }, []);

  if (!open) return null;

  const listening = phase === "listening";
  const busy = phase === "processing";
  const speakingNow = phase === "speaking";
  const problemHelp = problem === "denied" || problem === "unsupported";
  const answeredLanguage = reviewLanguage ?? language;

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
            {message.clarify && message.clarify.options.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {message.clarify.options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void ask(message.clarifyQuestion ?? message.text, {
                        partyId: option.id,
                        echo: false,
                        language: reviewLanguage ?? language,
                      })
                    }
                    className="min-h-[36px] rounded-full border border-brand/30 bg-surface px-3 text-start text-[12.5px] font-medium text-brand transition-colors hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {option.name}
                  </button>
                ))}
              </div>
            )}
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
                  onClick={() => void ask(t(key), { language })}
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
          void ask(draft, { voice: review, language: reviewLanguage ?? language });
        }}
        className="border-t border-line px-3 pt-2 pb-3"
      >
        <div className="mb-2 flex items-center gap-2 px-1">
          <label htmlFor="assistant-language" className="text-[11.5px] text-ink-faint">
            {t("assistant.voice.language")}
          </label>
          <select
            id="assistant-language"
            value={language}
            onChange={(event) => changeLanguage(event.target.value)}
            disabled={listening || busy}
            className="field min-h-[36px] flex-1 py-1 text-[12.5px]"
          >
            {VOICE_LANGUAGES.map((entry) => (
              <option key={entry.code} value={entry.code}>
                {entry.native} · {entry.english}
              </option>
            ))}
          </select>
        </div>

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
                  if (draft.trim()) void ask(draft, { voice: review, language: reviewLanguage ?? language });
                  else retryVoice();
                }}
                className="mt-1.5 block min-h-[32px] font-medium underline underline-offset-2"
              >
                {t("assistant.retry")}
              </button>
            )}
          </div>
        )}

        {voiceMissing && (
          <p
            role="status"
            className="mb-2 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft"
          >
            {t("assistant.voice.noVoice", { language: languageLabel(answeredLanguage) })}
          </p>
        )}

        {review && (
          <div className="mb-2 rounded-field border border-brand/25 bg-brand-soft px-3 py-2">
            <p className="text-[12px] leading-relaxed text-ink">{t("assistant.voice.review")}</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={pending || !draft.trim()}
                className="min-h-[36px] rounded-field bg-brand-solid px-3 text-[12px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("assistant.voice.send")}
              </button>
              <button
                type="button"
                onClick={retryVoice}
                disabled={busy}
                className="min-h-[36px] rounded-field border border-line bg-surface px-3 text-[12px] font-medium text-ink-soft disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t("assistant.voice.retry")}
              </button>
              <button
                type="button"
                onClick={cancelReview}
                className="min-h-[36px] rounded-field border border-line bg-surface px-3 text-[12px] font-medium text-ink-soft"
              >
                {t("assistant.voice.cancel")}
              </button>
            </div>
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

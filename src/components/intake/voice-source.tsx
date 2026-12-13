"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { languageByCode } from "@/lib/i18n/languages";
import { detectLanguage, speechTag } from "@/lib/intake/language";

/**
 * Speaking an entry.
 *
 * Speech is recognised by the browser or the device, not by a server: the audio
 * is never uploaded to Ledger App and no transcription service is involved.
 *
 * The panel is honest about the three things that commonly go wrong — no
 * recogniser in this browser, microphone permission refused, and a silent
 * microphone — and each has its own message and its own way forward. It also
 * shows how long it has been listening, keeps the person's own corrections, and
 * offers to retry in the language the words actually turned out to be in.
 *
 * The transcript is editable before it is read, because recognition mishears
 * names and amounts and the person is the judge of what they said.
 */

interface SpeechRecognitionResult {
  readonly length: number;
  [index: number]: { transcript: string };
  isFinal: boolean;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: { readonly length: number; [index: number]: SpeechRecognitionResult };
}

interface SpeechRecognitionErrorLike {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
}

type RecognitionConstructor = new () => SpeechRecognitionLike;

type VoiceError = "denied" | "noSpeech" | "network" | "microphone" | "generic";

const ERROR_KEY: Record<VoiceError, string> = {
  denied: "intake.voice.denied",
  noSpeech: "intake.voice.noSpeech",
  network: "intake.voice.networkError",
  microphone: "intake.voice.microphone",
  generic: "intake.voice.error",
};

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function errorOf(code: string | undefined): VoiceError {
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

export function VoiceSource({
  locale,
  languages,
  pending,
  onRead,
}: {
  locale: Locale;
  languages: string[];
  pending: boolean;
  onRead: (text: string) => void;
}) {
  const t = getTranslator(locale);
  const uid = useId();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<VoiceError | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [language, setLanguage] = useState(languages[0] ?? "en");
  const [detected, setDetected] = useState<string | null>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const settled = useRef("");
  const latest = useRef("");

  const choices = [...new Set(languages.length > 0 ? languages : ["en"])];

  useEffect(() => {
    setSupported(recognitionConstructor() !== null);
    return () => recognition.current?.abort();
  }, []);

  useEffect(() => {
    latest.current = transcript;
  }, [transcript]);

  useEffect(() => {
    if (!listening) return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [listening]);

  function finishDetection(value: string) {
    const hint = detectLanguage(value);
    setDetected(hint.code);
  }

  function start(nextLanguage = language) {
    const Constructor = recognitionConstructor();
    if (!Constructor) {
      setSupported(false);
      return;
    }
    setError(null);
    setSeconds(0);
    settled.current = transcript ? `${transcript.trim()} ` : "";

    const instance = new Constructor();
    instance.lang = speechTag(nextLanguage);
    // Continuous keeps a sentence that pauses mid-way in one recording; the
    // person still stops it explicitly.
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onresult = (event) => {
      let interim = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const value = result[0]?.transcript ?? "";
        if (result.isFinal) settled.current += `${value.trim()} `;
        else interim += value;
      }
      const next = `${settled.current}${interim}`.replace(/\s+/g, " ").trim();
      setTranscript(next);
      latest.current = next;
    };
    instance.onerror = (event) => {
      setError(errorOf(event.error));
      setListening(false);
    };
    instance.onend = () => {
      setListening(false);
      finishDetection(latest.current);
    };

    recognition.current = instance;
    try {
      instance.start();
      setListening(true);
    } catch {
      setError("generic");
      setListening(false);
    }
  }

  function stop() {
    recognition.current?.stop();
    setListening(false);
    finishDetection(latest.current);
  }

  const detectedMeta = detected ? languageByCode(detected) : null;
  const canRetry = Boolean(detected && detected !== language && detectedMeta);

  if (supported === false) {
    return (
      <div className="space-y-2">
        <p className="text-[12.5px] leading-relaxed text-ink-soft">{t("intake.voice.unsupported")}</p>
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("intake.voice.privacy")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <div>
          <label htmlFor={`${uid}-language`} className="label">
            {t("intake.voice.language")}
          </label>
          <select
            id={`${uid}-language`}
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            className="field"
            disabled={listening}
          >
            {choices.map((code) => {
              const meta = languageByCode(code);
              return (
                <option key={code} value={code}>
                  {meta ? `${meta.native} · ${meta.english}` : code.toUpperCase()}
                </option>
              );
            })}
          </select>
        </div>
        <button
          type="button"
          onClick={listening ? stop : () => start()}
          className={listening ? "btn-secondary h-10" : "btn-primary h-10"}
          aria-pressed={listening}
        >
          <Icon name={listening ? "close" : "mic"} className="size-4" />
          {listening ? t("intake.voice.stop") : t("intake.voice.start")}
        </button>
      </div>

      {listening && (
        <p className="flex items-center gap-2 text-[12px] text-accent-ink" role="status">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-accent" />
          </span>
          {t("intake.voice.listening")}
          <span className="nums text-ink-soft">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
        </p>
      )}

      <div>
        <label htmlFor={`${uid}-transcript`} className="label">
          {t("intake.voice.transcript")}
        </label>
        <textarea
          id={`${uid}-transcript`}
          value={transcript}
          onChange={(event) => {
            setTranscript(event.target.value);
            latest.current = event.target.value;
          }}
          rows={3}
          maxLength={8000}
          placeholder={t("intake.voice.empty")}
          className="field resize-y text-[13px]"
        />
        <p className="hint">{t("intake.voice.edit")}</p>
      </div>

      {detectedMeta && (
        <p className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-soft">
          <span>{t("intake.voice.detected", { language: detectedMeta.native })}</span>
          {canRetry && (
            <button
              type="button"
              onClick={() => {
                setLanguage(detectedMeta.code);
                start(detectedMeta.code);
              }}
              className="text-brand underline underline-offset-2"
              disabled={listening}
            >
              {t("intake.voice.retryIn", { language: detectedMeta.native })}
            </button>
          )}
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] leading-relaxed text-negative">
          {t(ERROR_KEY[error] as DictKey)}
          {error === "denied" && (
            <span className="mt-1 block text-[11px] text-negative/80">{t("intake.voice.deniedHelp")}</span>
          )}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending || transcript.trim().length < 2}
          onClick={() => onRead(transcript.trim())}
          className="btn-primary h-10"
        >
          <Icon name="search" className="size-4" />
          {pending ? t("intake.capture.reading") : t("intake.voice.read")}
        </button>
        {transcript.trim().length > 0 && !listening && (
          <button
            type="button"
            onClick={() => {
              setTranscript("");
              latest.current = "";
              settled.current = "";
              setDetected(null);
              setError(null);
            }}
            className="btn-secondary h-10"
          >
            <Icon name="close" className="size-4" />
            {t("intake.voice.clear")}
          </button>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-ink-faint">{t("intake.voice.privacy")}</p>
    </div>
  );
}

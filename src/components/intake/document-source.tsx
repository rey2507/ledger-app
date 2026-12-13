"use client";

import { useId, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { getTranslator, type Locale } from "@/lib/i18n";
import { hasOcrPack } from "@/lib/intake/language";
import { OcrFailure, readImageFile, type OcrProgress } from "./ocr-client";

/**
 * Picking a document.
 *
 * A PDF is read on the server, where the text layer is — unless it is a scan,
 * in which case the pages come back as pictures and are read here, on the
 * device. A photo or screenshot is read here too. Only recognised text is
 * submitted; the picture never leaves the phone.
 *
 * The engine, its WASM core and the language packs are all requested on demand.
 * Opening this panel downloads none of them, and a photo in English never
 * downloads a Devanagari or Tamil pack.
 *
 * When the engine cannot start — an old browser, a blocked worker, a missing
 * pack — the panel says which part failed and offers the honest alternatives.
 * It never pretends to have read a picture.
 */

const ERROR_KEYS = {
  engine: "intake.upload.error.engineUnavailable",
  language: "intake.upload.error.languageUnavailable",
  unreadable: "intake.upload.error.imageUnreadable",
  empty: "intake.upload.error.noText",
  failed: "intake.upload.error.ocrFailed",
} as const;

type ErrorKey = keyof typeof ERROR_KEYS;

function errorKeyOf(error: unknown): ErrorKey {
  if (error instanceof OcrFailure) {
    if (error.reason === "engine_unavailable") return "engine";
    if (error.reason === "language_unavailable") return "language";
    if (error.reason === "image_unreadable") return "unreadable";
    if (error.reason === "no_text") return "empty";
  }
  return "failed";
}

export function DocumentSource({
  locale,
  mode,
  pending,
  languages,
  onRead,
}: {
  locale: Locale;
  mode: "document" | "chat";
  pending: boolean;
  languages: string[];
  onRead: (form: FormData) => void;
}) {
  const t = getTranslator(locale);
  const uid = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [busy, setBusy] = useState(false);

  const coversLanguage = languages.some((code) => hasOcrPack(code));

  async function processFile(file: File) {
    setError(null);
    const form = new FormData();
    const isImage =
      mode === "document" && (/^image\//.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name));
    form.set("source", mode === "chat" ? "whatsapp" : isImage ? "image" : "document");
    form.set("file", file);

    if (isImage) {
      setBusy(true);
      setProgress({ phase: "engine", page: 0, pages: 1, percent: 2 });
      try {
        const reading = await readImageFile(file, languages, setProgress);
        if (reading.text.trim().length < 2) {
          setError("empty");
          return;
        }
        form.set("ocrText", reading.text.slice(0, 20_000));
        form.set("ocrConfidence", String(Math.round(reading.confidence)));
        form.set("ocrRotation", String(reading.rotation));
      } catch (caught) {
        setError(errorKeyOf(caught));
        return;
      } finally {
        setBusy(false);
        setProgress(null);
      }
    }

    onRead(form);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = input.current?.files?.[0];
    if (!file) {
      setError("failed");
      return;
    }
    await processFile(file);
  }

  const working = busy || pending;
  const percent = progress?.percent ?? null;
  const caption = progress
    ? progress.phase === "rotate"
      ? t("intake.upload.rotating", { page: String(progress.page), pages: String(progress.pages) })
      : progress.pages > 1 && progress.page
        ? t("intake.upload.readingPage", { page: String(progress.page), pages: String(progress.pages) })
        : t("intake.upload.readingImage")
    : null;

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label htmlFor={`${uid}-file`} className="label">
          {t(mode === "chat" ? "intake.chat.label" : "intake.upload.label")}
        </label>
        <input
          ref={input}
          id={`${uid}-file`}
          name="file"
          type="file"
          required
          accept={
            mode === "chat"
              ? ".txt,.zip,text/plain,application/zip"
              : ".pdf,image/png,image/jpeg,image/webp,text/plain"
          }
          className="field h-auto py-2 text-[12px]"
          onChange={() => setError(null)}
        />
        <p className="hint">{t(mode === "chat" ? "intake.chat.hint" : "intake.upload.hint")}</p>
        {mode === "document" && !coversLanguage && (
          <p className="hint">{t("intake.upload.languageFallback")}</p>
        )}
      </div>

      {progress && (
        <div>
          <div className="flex items-center justify-between text-[11.5px] text-ink-soft">
            <span>{caption}</span>
            {percent !== null && <span className="nums">{percent}%</span>}
          </div>
          <div
            className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken"
            role="progressbar"
            aria-valuenow={percent ?? undefined}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full rounded-full bg-brand transition-[width]"
              style={{ width: `${percent ?? 8}%` }}
            />
          </div>
        </div>
      )}

      {working && !progress && (
        <p className="flex items-center gap-2 text-[11.5px] text-ink-soft">
          <Icon name="search" className="size-3.5 animate-pulse" />
          {t(mode === "chat" ? "intake.chat.reading" : "intake.upload.reading")}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {t(ERROR_KEYS[error])}
        </p>
      )}

      <button type="submit" disabled={working} className="btn-primary h-10">
        <Icon name="upload" className="size-4" />
        {pending
          ? t("intake.upload.reading")
          : t(mode === "chat" ? "intake.chat.submit" : "intake.upload.submit")}
      </button>

      <p className="text-[11px] leading-relaxed text-ink-faint">
        {t(mode === "chat" ? "intake.chat.privacy" : "intake.upload.privacy")}
      </p>
    </form>
  );
}

"use client";

import { useState } from "react";
import Link from "next/link";
import jsQR from "jsqr";
import { Icon } from "@/components/icons";
import { ReasonList } from "@/components/sources/reasons";
import { readImageFile } from "@/components/intake/ocr-client";
import { ingestUpiAction, type UpiIngestState } from "@/lib/actions/acquisition";
import { readIntakeAction, type IntakeReadState } from "@/lib/actions/intake";
import type { ReviewReason } from "@/lib/acquisition/types";
import { formatMoney } from "@/lib/money";
import { getTranslator, type Locale } from "@/lib/i18n";

/**
 * An image shared from another app.
 *
 * It is fetched back from the staged copy with the session cookie, then read on
 * this device: a QR is decoded here (the URI is the only thing sent), and a photo
 * or screenshot is read by the on-device OCR before the text goes to Add. The
 * picture is never posted as evidence of a payment.
 */

const EMPTY_UPI: UpiIngestState = { status: "idle" };
const EMPTY_READ: IntakeReadState = {
  status: "idle",
  text: "",
  drafts: [],
  document: null,
  source: "image",
};

type Result =
  | { kind: "upi"; payee: string | null; vpa: string | null; amount: number | null; reasons: ReviewReason[]; itemId: string }
  | { kind: "doc"; amount: number | null; party: string | null; text: string; drafts: number }
  | { kind: "problem"; message: string };

export function SharedImage({
  locale,
  languages,
  token,
  name,
}: {
  locale: Locale;
  languages: string[];
  token: string;
  name: string;
}) {
  const t = getTranslator(locale);
  const [busy, setBusy] = useState<"qr" | "text" | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const source = `/api/share-file?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
  // One sentence for assistive tech: both readings replace the panel below the
  // buttons, so the outcome has to be announced, not only drawn.
  const announcement = busy
    ? busy === "qr"
      ? t("share.decoding")
      : t("share.reading")
    : result?.kind === "problem"
      ? result.message
      : result?.kind === "upi"
        ? `${result.payee ?? t("share.unknownPayee")}${result.amount !== null ? ` · ${formatMoney(result.amount, locale)}` : ""}`
        : result?.kind === "doc"
          ? `${result.amount !== null ? formatMoney(result.amount, locale) : t("share.noAmount")}${result.party ? ` · ${result.party}` : ""}`
          : "";

  async function fetchFile(): Promise<File> {
    const response = await fetch(source, { cache: "no-store" });
    if (!response.ok) throw new Error("missing");
    const blob = await response.blob();
    return new File([blob], name, { type: blob.type || "image/png" });
  }

  async function decode(): Promise<void> {
    setBusy("qr");
    setResult(null);
    try {
      const file = await fetchFile();
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height, { inversionAttempts: "attemptBoth" });
      if (!found?.data) {
        setResult({ kind: "problem", message: t("share.noQr") });
        return;
      }
      const form = new FormData();
      form.set("kind", "upi_qr");
      form.set("payload", found.data);
      const state = await ingestUpiAction(EMPTY_UPI, form);
      if (state.status !== "ok") {
        setResult({
          kind: "problem",
          message:
            state.message === "notConnected"
              ? t("share.notConnected")
              : state.message === "invalidVpa"
                ? t("sources.error.invalidVpa")
                : t("share.readFailed"),
        });
        return;
      }
      setResult({
        kind: "upi",
        payee: state.payload?.payeeName ?? null,
        vpa: state.payload?.vpa ?? null,
        amount: typeof state.payload?.amountMinor === "number" ? state.payload.amountMinor : null,
        reasons: state.reasons ?? [],
        itemId: state.itemId ?? "",
      });
    } catch {
      setResult({ kind: "problem", message: t("share.readFailed") });
    } finally {
      setBusy(null);
    }
  }

  async function readText(): Promise<void> {
    setBusy("text");
    setResult(null);
    try {
      const file = await fetchFile();
      const reading = await readImageFile(file, languages);
      if (reading.text.trim().length < 2) {
        setResult({ kind: "problem", message: t("intake.upload.error.noText") });
        return;
      }
      const form = new FormData();
      form.set("source", "image");
      form.set("file", file);
      form.set("ocrText", reading.text.slice(0, 20_000));
      form.set("ocrConfidence", String(Math.round(reading.confidence)));
      form.set("ocrRotation", String(reading.rotation));
      const state = await readIntakeAction(EMPTY_READ, form);
      if (state.status === "error" || state.drafts.length === 0) {
        setResult({ kind: "problem", message: t("share.noDrafts") });
        return;
      }
      const draft = state.drafts[0].plan;
      setResult({
        kind: "doc",
        amount: draft.amountMinor,
        party: draft.partyName,
        text: state.text.slice(0, 1900),
        drafts: state.drafts.length,
      });
    } catch {
      setResult({ kind: "problem", message: t("intake.upload.error.ocrFailed") });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3" aria-busy={busy !== null}>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {/* eslint-disable-next-line @next/next/no-img-element -- a private, authenticated blob endpoint */}
      <img
        src={source}
        alt={name}
        className="max-h-64 w-auto rounded-field border border-line object-contain"
      />
      <p className="text-[11px] text-ink-faint">{name}</p>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={decode} disabled={busy !== null} className="btn-primary h-9 text-[12px]">
          <Icon name="moneyIn" className="size-3.5" />
          {busy === "qr" ? t("share.decoding") : t("share.decode")}
        </button>
        <button type="button" onClick={readText} disabled={busy !== null} className="btn-secondary h-9 text-[12px]">
          <Icon name="file" className="size-3.5" />
          {busy === "text" ? t("share.reading") : t("share.readText")}
        </button>
      </div>

      {result?.kind === "problem" && (
        <p className="rounded-field border border-line bg-paper/60 px-3 py-2 text-[12px] text-ink-soft">
          {result.message}
        </p>
      )}

      {result?.kind === "upi" && (
        <div className="rounded-field border border-line bg-paper/60 px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-[0.06em] text-ink-faint">{t("share.upiFound")}</p>
          <p className="mt-1 text-[12.5px] text-ink">
            {result.payee ?? t("share.unknownPayee")}
            {result.amount !== null && ` · ${formatMoney(result.amount, locale)}`}
          </p>
          {result.vpa && <p className="font-mono text-[11px] text-ink-faint">{result.vpa}</p>}
          <ReasonList reasons={result.reasons} locale={locale} className="mt-1.5" />
          <Link href="/sources" className="mt-2 inline-block text-[11.5px] text-accent-ink underline-offset-4 hover:underline">
            {t("share.openReview")}
          </Link>
        </div>
      )}

      {result?.kind === "doc" && (
        <div className="rounded-field border border-line bg-paper/60 px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-[0.06em] text-ink-faint">{t("share.docPrepared")}</p>
          <p className="mt-1 text-[12.5px] text-ink">
            {result.amount !== null ? formatMoney(result.amount, locale) : t("share.noAmount")}
            {result.party ? ` · ${result.party}` : ""}
            {result.drafts > 1 ? ` · ${t("folder.drafts", { n: result.drafts })}` : ""}
          </p>
          <Link
            href={`/intake?${new URLSearchParams({ text: result.text }).toString()}`}
            className="mt-2 inline-block text-[11.5px] text-accent-ink underline-offset-4 hover:underline"
          >
            {t("folder.openAdd")}
          </Link>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-ink-faint">{t("share.imageHint")}</p>
    </div>
  );
}

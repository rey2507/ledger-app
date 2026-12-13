"use client";

import { useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icons";
import { ReasonList } from "@/components/sources/reasons";
import { ingestUpiAction, type UpiIngestState } from "@/lib/actions/acquisition";
import type { ReviewReason } from "@/lib/acquisition/types";
import { formatMoney } from "@/lib/money";
import { getTranslator, type Locale } from "@/lib/i18n";

/**
 * Text shared from another app: a payment link, a payment message, or a note.
 *
 * It is read as a request and stored as evidence. Shared text can never claim a
 * payment succeeded, and this component has no path to the posting engine.
 */

const EMPTY_UPI: UpiIngestState = { status: "idle" };

export function SharedText({ locale, text }: { locale: Locale; text: string }) {
  const t = getTranslator(locale);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{
    payee: string | null;
    vpa: string | null;
    amount: number | null;
    reasons: ReviewReason[];
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const announcement = busy
    ? t("share.reading")
    : problem ??
      (found
        ? `${found.payee ?? t("share.unknownPayee")}${found.amount !== null ? ` · ${formatMoney(found.amount, locale)}` : ""}`
        : "");

  async function read(): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      const form = new FormData();
      form.set("kind", "upi_link");
      form.set("payload", text);
      const state = await ingestUpiAction(EMPTY_UPI, form);
      if (state.status !== "ok") {
        setProblem(
          state.message === "notConnected"
            ? t("share.notConnected")
            : state.message === "invalidVpa"
              ? t("sources.error.invalidVpa")
              : t("share.notUpi"),
        );
        return;
      }
      setFound({
        payee: state.payload?.payeeName ?? null,
        vpa: state.payload?.vpa ?? null,
        amount: typeof state.payload?.amountMinor === "number" ? state.payload.amountMinor : null,
        reasons: state.reasons ?? [],
      });
    } catch {
      setProblem(t("share.readFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3" aria-busy={busy}>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {/* A scrollable region needs to be reachable by keyboard, or a long
          payment message can only be scrolled with a pointer. */}
      <pre
        tabIndex={0}
        aria-label={t("share.text.title")}
        className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-field border border-line bg-paper/60 px-3 py-2 text-[11.5px] leading-relaxed text-ink-soft"
      >
        {text}
      </pre>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={read} disabled={busy} className="btn-primary h-9 text-[12px]">
          <Icon name="moneyIn" className="size-3.5" />
          {busy ? t("share.reading") : t("share.text.read")}
        </button>
        <Link
          href={`/intake?${new URLSearchParams({ text }).toString()}`}
          className="text-[11.5px] text-accent-ink underline-offset-4 hover:underline"
        >
          {t("folder.openAdd")}
        </Link>
      </div>

      {problem && <p className="text-[12px] text-ink-soft">{problem}</p>}

      {found && (
        <div className="rounded-field border border-line bg-paper/60 px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-[0.06em] text-ink-faint">{t("share.upiFound")}</p>
          <p className="mt-1 text-[12.5px] text-ink">
            {found.payee ?? t("share.unknownPayee")}
            {found.amount !== null && ` · ${formatMoney(found.amount, locale)}`}
          </p>
          {found.vpa && <p className="font-mono text-[11px] text-ink-faint">{found.vpa}</p>}
          <ReasonList reasons={found.reasons} locale={locale} className="mt-1.5" />
          <Link href="/sources" className="mt-2 inline-block text-[11.5px] text-accent-ink underline-offset-4 hover:underline">
            {t("share.openReview")}
          </Link>
        </div>
      )}
    </div>
  );
}

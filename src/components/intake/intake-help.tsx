"use client";

import { useState } from "react";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";
import { Icon } from "@/components/icons";
import { BottomSheet } from "@/components/bottom-sheet";

const READ_KEYS = ["records", "messages", "documents", "voice", "upi"] as const;

/**
 * What the add screen can read, and what it refuses to claim.
 *
 * Reference material, not the task: one quiet row with a button, on every
 * screen size. It used to take two cards beside the flow on a desktop, which
 * put a tutorial next to the thing the person came to do.
 */
export function IntakeHelp({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [open, setOpen] = useState(false);

  const sources = (
    <ul className="space-y-1.5 text-[12px] leading-relaxed text-ink-soft">
      {READ_KEYS.map((key) => (
        <li key={key} className="flex gap-2">
          <Icon name="check" className="mt-0.5 size-3.5 shrink-0 text-positive" />
          <span>{t(`intake.sources.${key}` as DictKey)}</span>
        </li>
      ))}
    </ul>
  );

  const privacy = (
    <div>
      <p className="text-[12px] leading-relaxed text-ink-soft">{t("intake.privacy.body")}</p>
      <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">{t("intake.privacy.notVerified")}</p>
    </div>
  );

  return (
    <>
      <section className="panel flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
            <Icon name="lock" className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-ink">{t("intake.help.title")}</p>
            <p className="truncate text-[11px] text-ink-faint">{t("intake.help.hint")}</p>
          </div>
        </div>
        <button type="button" onClick={() => setOpen(true)} className="btn-secondary h-9 shrink-0">
          {t("intake.help.open")}
        </button>
      </section>

      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("intake.help.title")}
        description={t("intake.help.hint")}
      >
        <h3 className="text-[12.5px] font-medium text-ink">{t("intake.sources.title")}</h3>
        <div className="mt-1.5">{sources}</div>
        <h3 className="mt-4 border-t border-line pt-3 text-[12.5px] font-medium text-ink">
          {t("intake.privacy.title")}
        </h3>
        <div className="mt-1.5">{privacy}</div>
      </BottomSheet>
    </>
  );
}

"use client";

import { useActionState } from "react";
import { pairDeviceAction, type PairState } from "@/lib/actions/sms";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

const INITIAL: PairState = { ok: false };

export function PairDevice({ locale }: { locale: Locale }) {
  const t = getTranslator(locale);
  const [state, action, pending] = useActionState<PairState, FormData>(pairDeviceAction, INITIAL);
  const error =
    state.error === "deviceLimit" ? t("sms.error.deviceLimit") : state.error === "forbidden" ? t("sms.error.forbidden") : t("sms.error.generic");

  if (state.ok && state.code) {
    return (
      <div className="rounded-field border border-positive/20 bg-positive-soft px-4 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-positive">
          {t("sms.pair.codeTitle")}
        </p>
        <p className="nums mt-1 text-2xl font-semibold tracking-[0.22em] text-ink">{state.code}</p>
        <p className="mt-1 text-[12px] text-muted">{t("sms.pair.codeHint")}</p>
        <p className="mt-1 text-[11px] text-muted">{t("sms.pair.validity")}</p>
        <form action={action} className="mt-3">
          <input type="hidden" name="label" value={state.label ?? ""} />
          <button type="submit" className="btn-secondary h-8 text-[12px]" disabled={pending}>
            {t("sms.pair.another")}
          </button>
        </form>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-2">
      <label htmlFor="sms-device-label" className="label">
        {t("sms.pair.label")}
      </label>
      <div className="flex gap-2">
        <input
          id="sms-device-label"
          name="label"
          maxLength={60}
          className="field"
          placeholder={t("sms.pair.labelPlaceholder")}
        />
        <button type="submit" className="btn-primary h-9 shrink-0" disabled={pending}>
          {t("sms.pair.submit")}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="text-[12px] text-negative">
          {error}
        </p>
      )}
    </form>
  );
}

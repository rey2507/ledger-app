"use client";

import { useState } from "react";
import { getTranslator, type Locale } from "@/lib/i18n";
import { parseVpaCandidates } from "@/lib/upi/tracking";

/**
 * Paste a UPI link, a message or a bare handle.
 *
 * Extraction happens in the browser so the pasted text never has to be stored
 * to be useful. Only the handle the person then confirms is sent to the server.
 */
export function UpiPasteDetect({
  locale,
  action,
  payeeName,
}: {
  locale: Locale;
  action: (formData: FormData) => void | Promise<void>;
  payeeName: string;
}) {
  const t = getTranslator(locale);
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const candidates = text.trim() ? parseVpaCandidates(text) : [];

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="upi-paste" className="label">
          {t("upi.setup.paste.label")}
        </label>
        <textarea
          id="upi-paste"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setConfirmed(null);
          }}
          rows={2}
          placeholder={t("upi.setup.paste.placeholder")}
          className="field font-mono text-[12.5px]"
          autoComplete="off"
        />
        <p className="hint">{t("upi.setup.paste.body")}</p>
      </div>

      {text.trim() !== "" && candidates.length === 0 && (
        <p className="text-[12px] text-accent-ink">{t("upi.setup.paste.none")}</p>
      )}

      {candidates.length > 0 && (
        <div className="rounded-field border border-line bg-paper px-3 py-2.5">
          <p className="text-[12px] font-medium text-ink">
            {t("upi.setup.paste.found", { n: candidates.length })}
          </p>
          <ul className="mt-2 space-y-2">
            {candidates.map((candidate) => (
              <li key={candidate} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono text-[12.5px] text-ink">
                  {candidate}
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmed(candidate)}
                  className="btn-ghost h-8 px-2 text-[11.5px]"
                >
                  {t("upi.setup.paste.save")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {confirmed && (
        <form action={action} className="space-y-2 rounded-field border border-brand/25 bg-brand-soft/40 px-3 py-2.5">
          <input type="hidden" name="upiId" value={confirmed} />
          <input type="hidden" name="payeeName" value={payeeName} />
          <input type="hidden" name="label" value={t("upi.setup.pastedLabel")} />
          <input type="hidden" name="returnTo" value="setup" />
          <p className="text-[12px] text-ink">
            {t("upi.setup.confirmSave", { upiId: confirmed })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary h-9">
              {t("action.save")}
            </button>
            <button
              type="button"
              className="btn-secondary h-9"
              onClick={() => setConfirmed(null)}
            >
              {t("action.cancel")}
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("upi.setup.notVerified")}</p>
        </form>
      )}
    </div>
  );
}

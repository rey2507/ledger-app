"use client";

import { useState, useTransition } from "react";
import {
  generateRecoveryCodesAction,
  revokeSessionAction,
} from "@/lib/actions/phone-auth";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

export interface DeviceRow {
  id: string;
  userAgent: string | null;
  ip: string | null;
  lastSeenAt: string;
  current: boolean;
}

/** A short, human label. The raw user agent is unreadable on a phone. */
function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  if (/android/i.test(ua)) return "Android";
  if (/iphone|ipad|ios/i.test(ua)) return "iPhone / iPad";
  if (/macintosh|mac os/i.test(ua)) return "Mac";
  if (/windows/i.test(ua)) return "Windows";
  return ua ? "Browser" : "Unknown device";
}

export function SecuritySection({
  locale,
  phone,
  devices,
  recoveryLeft,
}: {
  locale: Locale;
  phone: string | null;
  devices: DeviceRow[];
  recoveryLeft: number;
}) {
  const t = getTranslator(locale);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="space-y-4">
      <div>
        <p className="text-[11px] uppercase tracking-wide text-ink-faint">{t("settings.phone")}</p>
        <p className="mt-1 text-[14px] text-ink nums">{phone ?? "—"}</p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{t("settings.phoneHint")}</p>
      </div>

      <div className="border-t border-line pt-4">
        <p className="text-[11px] uppercase tracking-wide text-ink-faint">{t("settings.sessions")}</p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{t("settings.sessionsHint")}</p>
        <ul className="mt-2 space-y-2">
          {devices.map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-3 rounded-field border border-line bg-paper px-3 py-2">
              <div className="min-w-0">
                <p className="text-[13px] text-ink">
                  {deviceLabel(device.userAgent)}
                  {device.current && (
                    <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-[10px] text-brand">
                      {t("settings.thisDevice")}
                    </span>
                  )}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-ink-faint">
                  {device.ip ? `${device.ip} · ` : ""}
                  {device.lastSeenAt.slice(0, 16).replace("T", " ")}
                </p>
              </div>
              <form action={revokeSessionAction}>
                <input type="hidden" name="sessionId" value={device.id} />
                <button
                  type="submit"
                  className="min-h-9 shrink-0 rounded-field border border-line px-3 text-[12px] text-negative"
                >
                  {t("settings.revoke")}
                </button>
              </form>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-line pt-4">
        <p className="text-[11px] uppercase tracking-wide text-ink-faint">{t("settings.recoveryCodes")}</p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{t("settings.recoveryCodesHint")}</p>
        <p className="mt-1 text-[12px] text-ink-soft">
          {recoveryLeft} / 10
        </p>

        {codes ? (
          <div className="mt-2 rounded-field border border-line bg-paper px-3 py-3">
            <p className="text-[11.5px] text-negative">{t("settings.codesOnce")}</p>
            <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-[13px] text-ink">
              {codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </div>
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => startTransition(async () => setCodes((await generateRecoveryCodesAction()).codes))}
            className="mt-2 min-h-10 rounded-field border border-line px-3 text-[12.5px] text-brand"
          >
            {t("settings.generateCodes")}
          </button>
        )}
      </div>
    </div>
  );
}

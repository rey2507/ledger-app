import Link from "next/link";
import { changeLocale } from "@/lib/actions/locale";
import { logoutAction, switchBusinessAction } from "@/lib/actions/auth";
import { SettingsForm } from "@/components/settings-form";
import { DataControls } from "@/components/data-controls";
import { PasswordForm } from "@/components/password-form";
import { SecuritySection } from "@/components/security-section";
import { SoundSetting } from "@/components/sound-setting";
import { Icon } from "@/components/icons";
import { PageHeader, Panel } from "@/components/ui";
import { listBusinessMembers, requireWorkspace } from "@/lib/auth/context";
import { listSessionsForUser } from "@/lib/auth/session-store";
import { remainingRecoveryCodes } from "@/lib/auth/recovery";
import { one } from "@/lib/db";
import { can } from "@/lib/auth/permissions";
import { LOCALES, LOCALE_META } from "@/lib/i18n/config";
import { PICKER_LANGUAGES } from "@/lib/i18n/languages";
import { getTranslator, isCompleteLocale, type DictKey } from "@/lib/i18n";
import { initials } from "@/lib/format";
import { getLocale, getSound } from "@/lib/workspace";
import { getUserLanguages } from "@/lib/languages/service";

/** A name for any stored code, English included; the raw code otherwise. */
function pickableLanguage(code: string) {
  return PICKER_LANGUAGES.find((language) => language.code === code) ?? null;
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const sound = await getSound();
  const t = getTranslator(locale);
  const context = await requireWorkspace();
  const { business, role, memberships, user } = context;

  // Four independent reads, started together. They used to run one after
  // another, so this screen waited four times before drawing anything.
  const [members, languages, pendingDeletion, phoneRow] = await Promise.all([
    listBusinessMembers(business.id),
    getUserLanguages(user.id),
    // The latest recorded deletion request, if any. It is shown as a receipt;
    // nothing here deletes a record.
    one<{ created_at: string }>(
      `SELECT created_at FROM audit_events
       WHERE business_id = ? AND entity_type = 'data_request' AND action = 'deletion_requested'
       ORDER BY created_at DESC LIMIT 1`,
      [business.id],
    ),
    // Phone identity for the security panel.
    one<{ phone_e164: string }>(
      `SELECT phone_e164 FROM phone_identities WHERE user_id = ? ORDER BY created_at LIMIT 1`,
      [user.id],
    ),
  ]);
  const [devices, recoveryLeft] = await Promise.all([
    listSessionsForUser(user.id, context.sessionId),
    remainingRecoveryCodes(user.id),
  ]);
  const maskedPhone = phoneRow
    ? `${phoneRow.phone_e164.slice(0, 3)} ••••• ${phoneRow.phone_e164.slice(-5)}`
    : null;
  const mayEditBusiness = can(role, "business:write");
  const switchDenied = params.switch === "denied";

  return (
    <div className="space-y-5">
      <PageHeader title={t("settings.title")} />

      {/* Who is signed in, and the way out.
          Sign-out used to sit inside the Security panel, under the password
          form and two paragraphs of explanation. On the one screen a person
          opens when a shop phone changes hands, it was the hardest thing to
          find. It now leads the page. */}
      <section className="panel overflow-hidden">
        <div className="flex items-center gap-3 px-5 py-4">
          <span
            aria-hidden="true"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-brand-solid text-[14px] font-semibold text-white"
          >
            {initials(user.name)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-medium text-ink">{user.name}</p>
            <p className="mt-0.5 truncate text-[11.5px] text-ink-faint">
              {maskedPhone ?? t(`auth.role.${role}` as DictKey)}
            </p>
          </div>
        </div>
        <dl className="flex items-baseline justify-between gap-3 border-t border-line px-5 py-3">
          <dt className="text-[12px] text-ink-faint">{t("auth.workspace")}</dt>
          <dd className="min-w-0 truncate text-[12.5px] text-ink">{business.name}</dd>
        </dl>
        <form action={logoutAction} className="border-t border-line px-5 py-3">
          <button
            type="submit"
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-field border border-negative/30 bg-negative-soft text-[13.5px] font-medium text-negative"
          >
            <Icon name="lock" className="size-4" />
            {t("auth.signOut")}
          </button>
        </form>
      </section>

      <div className="grid gap-5">
        <div className="min-w-0">
          <Panel title={t("settings.business")} hint={t("settings.businessHint")}>
            {mayEditBusiness ? (
              <SettingsForm locale={locale} business={business} />
            ) : (
              <div className="space-y-1.5">
                <p className="text-[13px] font-medium text-ink">{business.name}</p>
                <p className="text-[11.5px] text-ink-faint">
                  {business.legal_name ?? business.name}
                </p>
                <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
                  {t("auth.readOnly")}
                </p>
              </div>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-5">
          <Panel title={t("auth.workspace")} hint={t("auth.switchHint")}>
            {switchDenied && (
              <p className="mb-3 rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative">
                {t("auth.switchDenied")}
              </p>
            )}
            <dl className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[12px] text-ink-faint">{t("auth.workspace")}</dt>
                <dd className="text-[13px] font-medium text-ink">{business.name}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[12px] text-ink-faint">{t("auth.role")}</dt>
                <dd className="text-[13px] text-ink">{t(`auth.role.${role}` as DictKey)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-[12px] text-ink-faint">{t("auth.timezone")}</dt>
                <dd className="text-[13px] text-ink">{business.timezone}</dd>
              </div>
            </dl>

            {memberships.length > 1 && (
              <form action={switchBusinessAction} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
                <div className="min-w-[160px] flex-1">
                  <label htmlFor="businessId" className="sr-only">
                    {t("auth.workspace")}
                  </label>
                  <select
                    id="businessId"
                    name="businessId"
                    defaultValue={business.id}
                    className="field h-9"
                  >
                    {memberships.map((membership) => (
                      <option key={membership.businessId} value={membership.businessId}>
                        {membership.businessName} — {t(`auth.role.${membership.role}` as DictKey)}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="btn-secondary h-9">
                  {t("auth.switch")}
                </button>
              </form>
            )}
            <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
              {t("auth.timezoneHint")}
            </p>
          </Panel>

          <Panel title={t("auth.members")} hint={t("auth.membersHint")}>
            <ul className="space-y-2">
              {members.map((member) => (
                <li key={member.userId} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[12.5px] text-ink">{member.name}</span>
                    <span className="block truncate text-[11px] text-ink-faint">
                      {member.email ?? "—"}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full border border-line bg-paper px-2 py-[2px] text-[10.5px] text-ink-soft">
                    {t(`auth.role.${member.role}` as DictKey)}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title={t("auth.password")} hint={t("auth.changePasswordHint")}>
            <PasswordForm locale={locale} />
          </Panel>

          <Panel title={t("settings.languages")} hint={t("settings.languagesHint")}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10.5px] uppercase tracking-wide text-ink-faint">
                  {t("language.current")}
                </p>
                <p className="mt-0.5 text-[13px] text-ink">
                  {languages
                    ? languages.languages
                        .map((code) => pickableLanguage(code)?.native ?? code)
                        .join(" · ")
                    : t("language.none")}
                </p>
                {languages && (
                  <p className="mt-0.5 text-[11px] text-ink-faint">
                    {t("language.primary")}:{" "}
                    {pickableLanguage(languages.primary)?.english ?? languages.primary}
                  </p>
                )}
              </div>
              <Link href="/settings/languages" className="btn-secondary h-9">
                {t("language.change")}
              </Link>
            </div>
            <form action={changeLocale} className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
              <div className="min-w-[160px] flex-1">
                <label htmlFor="settings-locale" className="sr-only">
                  {t("shell.language")}
                </label>
                <select
                  id="settings-locale"
                  name="locale"
                  defaultValue={locale}
                  className="field h-9"
                >
                  {LOCALES.map((code) => (
                    <option key={code} value={code}>
                      {LOCALE_META[code].native === LOCALE_META[code].english
                      ? LOCALE_META[code].native
                      : `${LOCALE_META[code].native} — ${LOCALE_META[code].english}`}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="btn-secondary h-9">
                {t("action.save")}
              </button>
            </form>
            {!isCompleteLocale(locale) && (
              <p className="mt-2 text-[11px] leading-relaxed text-accent-ink">
                {t("shell.partialLanguage")}
              </p>
            )}
          </Panel>

          <Panel title={t("settings.currency")} hint={t("settings.currencyHint")}>
            <p className="nums text-[15px] text-ink">{t("settings.currencyValue")}</p>
            <p className="mt-1 text-[11.5px] text-ink-faint">{t("settings.currencyNote")}</p>
          </Panel>

          <Panel title={t("sound.title")} hint={t("sound.hint")}>
            <SoundSetting enabled={sound} locale={locale} />
          </Panel>

          <Panel title={t("settings.verification")}>
            <p className="text-[12px] leading-relaxed text-ink-soft">
              {t("settings.verificationHint")}
            </p>
          </Panel>

          <Panel title={t("settings.sessions")}>
            <SecuritySection
              locale={locale}
              phone={maskedPhone}
              recoveryLeft={recoveryLeft}
              devices={devices.map((device) => ({
                id: device.id,
                userAgent: device.userAgent,
                ip: device.ip,
                lastSeenAt: device.lastSeenAt,
                current: device.current,
              }))}
            />
          </Panel>

          <Panel title={t("settings.data")} hint={t("settings.dataHint")}>
            <DataControls
              locale={locale}
              canRequestClosure={role === "owner"}
              pendingRequest={pendingDeletion ? { at: pendingDeletion.created_at } : null}
            />
            <p className="mt-4 border-t border-line pt-3 text-[11px] text-ink-faint">
              {t("settings.workspaceId")}{" "}
              <span className="font-mono">{business.id}</span>
            </p>
          </Panel>

          <Panel title={t("settings.help")} hint={t("settings.helpHint")}>
            <Link href="/support/report?screen=settings" className="btn-secondary inline-flex h-9 items-center">
              {t("problem.link")}
            </Link>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
              {t("problem.linkHint")}
            </p>
          </Panel>

          <Panel title={t("legal.legal")} hint={t("legal.legalHint")}>
            <ul className="space-y-2">
              <li>
                <Link
                  href="/privacy"
                  className="text-[12.5px] text-brand underline-offset-4 hover:underline"
                >
                  {t("legal.privacy")}
                </Link>
              </li>
              <li>
                <Link
                  href="/terms"
                  className="text-[12.5px] text-brand underline-offset-4 hover:underline"
                >
                  {t("legal.terms")}
                </Link>
              </li>
            </ul>
            <p className="mt-3 border-t border-line pt-2.5 text-[11px] leading-relaxed text-ink-faint">
              {t("legal.draftBadge")} · {t("legal.draftShort")}
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}

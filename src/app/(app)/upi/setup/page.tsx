import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui";
import { Icon } from "@/components/icons";
import { UpiPasteDetect } from "@/components/upi/paste-detect";
import { can } from "@/lib/auth/permissions";
import { requireWorkspace } from "@/lib/auth/context";
import { formatDate, getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { accountOptions } from "@/lib/queries/form-options";
import {
  createUpiProfileAction,
  setDiscoveryConsentAction,
} from "@/lib/actions/upi";
import {
  discoverUpiCandidates,
  getUpiTrackingSettings,
  listUpiProfiles,
} from "@/lib/upi/service";
import { upiErrorText } from "@/lib/upi/errors";

export const dynamic = "force-dynamic";

/**
 * UPI discovery.
 *
 * The screen leads with what is and is not possible, because the honest answer
 * is narrower than most fintech onboarding implies: Android exposes no API that
 * lists the UPI IDs saved inside other apps, so the app reads only the merchant's
 * own imported statements (with consent), text they paste, or what they type.
 */
export default async function UpiSetupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const context = await requireWorkspace();
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business, role } = context;
  const canManage = can(role, "business:write");

  const [tracking, discovery, profiles, accounts] = await Promise.all([
    getUpiTrackingSettings(business.id),
    discoverUpiCandidates(business.id),
    listUpiProfiles(business.id),
    accountOptions(business.id),
  ]);

  const saved = typeof params.saved === "string" ? params.saved : null;
  const errorCode = typeof params.error === "string" ? params.error : null;

  const sources = [
    {
      title: t("upi.setup.source.statement.title"),
      body: t("upi.setup.source.statement.body"),
      icon: "upload" as const,
    },
    {
      title: t("upi.setup.source.paste.title"),
      body: t("upi.setup.source.paste.body"),
      icon: "edit" as const,
    },
    {
      title: t("upi.setup.source.manual.title"),
      body: t("upi.setup.source.manual.body"),
      icon: "lock" as const,
    },
  ];

  return (
    <div className="mx-auto max-w-[760px] space-y-5">
      <PageHeader
        title={t("upi.setup.title")}
        subtitle={t("upi.setup.subtitle")}
        actions={
          <Link href="/upi" className="btn-secondary h-9">
            <Icon name="arrowLeft" className="size-4" />
            {t("upi.setup.back")}
          </Link>
        }
      />

      {errorCode && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {upiErrorText(t, errorCode)}
        </p>
      )}
      {!errorCode && saved && (
        <p className="rounded-field border border-positive/20 bg-positive-soft px-3 py-2 text-[12px] text-positive">
          {saved === "consentWithdrawn" ? t("upi.setup.consent.revoked") : t("upi.setup.saved")}
        </p>
      )}

      <Panel title={t("upi.setup.sourcesTitle")} hint={t("upi.setup.sourcesHint")}>
        <ul className="grid gap-3 sm:grid-cols-3">
          {sources.map((source) => (
            <li key={source.title} className="rounded-field border border-line bg-paper px-3 py-3">
              <span className="grid size-8 place-items-center rounded-full border border-line bg-surface text-ink-soft">
                <Icon name={source.icon} className="size-4" />
              </span>
              <p className="mt-2 text-[12.5px] font-medium text-ink">{source.title}</p>
              <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{source.body}</p>
            </li>
          ))}
        </ul>
        <div className="mt-3 rounded-field border border-accent/25 bg-accent-soft px-3 py-2.5">
          <p className="text-[12px] font-medium text-accent-ink">{t("upi.setup.never.title")}</p>
          <p className="mt-1 text-[11.5px] leading-relaxed text-accent-ink/90">
            {t("upi.setup.never.body")}
          </p>
        </div>
      </Panel>

      <Panel title={t("upi.setup.consent.title")} hint={t("upi.setup.consent.body")}>
        {!discovery.consented ? (
          <form action={setDiscoveryConsentAction} className="space-y-3">
            {canManage ? (
              <>
                <label className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-ink">
                  <input
                    type="checkbox"
                    name="consent"
                    required
                    className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
                  />
                  {t("upi.setup.consent.checkbox")}
                </label>
                <button type="submit" className="btn-primary h-9">
                  {t("upi.setup.consent.action")}
                </button>
              </>
            ) : (
              <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
            )}
          </form>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <p className="text-[12px] text-ink-soft">
                {t("upi.setup.consent.granted", {
                  date: formatDate(
                    tracking.discovery_consent_at ?? "",
                    locale,
                    "medium",
                    business.timezone,
                  ),
                })}
              </p>
              {canManage && (
                <form action={setDiscoveryConsentAction}>
                  <input type="hidden" name="consent" value="off" />
                  <button type="submit" className="btn-ghost h-8 px-2 text-[11.5px]">
                    {t("upi.setup.consent.revoke")}
                  </button>
                </form>
              )}
            </div>

            <div>
              <p className="text-[12.5px] font-medium text-ink">{t("upi.setup.found.title")}</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">
                {t("upi.setup.found.hint")}
              </p>

              {discovery.candidates.length === 0 ? (
                <p className="mt-3 text-[12px] leading-relaxed text-ink-faint">
                  {t("upi.setup.found.none")}
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {discovery.candidates.map((candidate) => (
                    <li
                      key={candidate.upiId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-line bg-paper px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono text-[12.5px] text-ink">
                          {candidate.upiId}
                        </p>
                        <p className="mt-0.5 text-[11px] text-ink-faint">
                          {t("upi.setup.found.seen", {
                            n: candidate.seenIn,
                            date: candidate.lastSeen
                              ? formatDate(candidate.lastSeen, locale, "short", business.timezone)
                              : "—",
                          })}
                        </p>
                      </div>
                      {canManage && (
                        <form action={createUpiProfileAction}>
                          <input type="hidden" name="upiId" value={candidate.upiId} />
                          <input type="hidden" name="payeeName" value={business.name} />
                          <input
                            type="hidden"
                            name="label"
                            value={t("upi.setup.statementLabel")}
                          />
                          <input type="hidden" name="returnTo" value="setup" />
                          <button type="submit" className="btn-secondary h-8 px-2.5 text-[11.5px]">
                            {t("upi.setup.found.add")}
                          </button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Panel>

      <Panel title={t("upi.setup.paste.title")} hint={t("upi.setup.paste.hint")}>
        {canManage ? (
          <UpiPasteDetect
            locale={locale}
            action={createUpiProfileAction}
            payeeName={business.name}
          />
        ) : (
          <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
        )}
      </Panel>

      <Panel title={t("upi.setup.manual.title")} hint={t("upi.setup.manual.hint")}>
        {canManage ? (
          <details className="group">
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 text-[12.5px] font-medium text-brand">
              <Icon name="chevronDown" className="size-4 transition-transform group-open:rotate-180" />
              {t("upi.setup.manual.open")}
            </summary>
            <form action={createUpiProfileAction} className="mt-3 space-y-3">
              <input type="hidden" name="returnTo" value="setup" />
              <div>
                <label htmlFor="setup-upi" className="label">
                  {t("upi.profile.upiId")}
                </label>
                <input
                  id="setup-upi"
                  name="upiId"
                  className="field font-mono"
                  placeholder="shop@okhdfcbank"
                  autoComplete="off"
                  required
                />
                <p className="hint">{t("upi.profile.upiIdHint")}</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="setup-payee" className="label">
                    {t("upi.profile.payeeName")}
                  </label>
                  <input
                    id="setup-payee"
                    name="payeeName"
                    className="field"
                    defaultValue={business.name}
                    maxLength={80}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="setup-label" className="label">
                    {t("upi.profile.label")}
                  </label>
                  <input
                    id="setup-label"
                    name="label"
                    className="field"
                    placeholder={t("upi.profile.labelPlaceholder")}
                    maxLength={60}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="setup-account" className="label">
                  {t("upi.profile.account")}
                </label>
                <select id="setup-account" name="accountId" className="field">
                  <option value="">{t("upi.profile.noAccount")}</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-ink-soft">
                <input
                  type="checkbox"
                  name="makeDefault"
                  defaultChecked={profiles.length === 0}
                  className="size-4 accent-[var(--color-brand)]"
                />
                {t("upi.profile.makeDefault")}
              </label>
              <button type="submit" className="btn-primary h-9">
                {t("upi.profile.add")}
              </button>
            </form>
          </details>
        ) : (
          <p className="text-[12px] leading-relaxed text-ink-soft">{t("auth.readOnly")}</p>
        )}
      </Panel>

      {profiles.length > 0 && (
        <Link href="/upi" className="btn-primary h-10 w-full justify-center sm:w-auto">
          {t("upi.setup.continue")}
          <Icon name="arrowRight" className="size-4" />
        </Link>
      )}
    </div>
  );
}

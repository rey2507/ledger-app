import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui";
import { Icon } from "@/components/icons";
import { importPastedSmsAction } from "@/lib/actions/sms";
import { requireWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";
import { smsErrorText } from "@/lib/sms/errors";

/**
 * The fallback path. It exists so the rest of Ledger App never depends on SMS
 * permission: a merchant can paste one or more bank messages and get the same
 * deterministic parsing, matching and review queue as the Android companion.
 */
export default async function SmsImportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  await requireWorkspace("financial:read");
  const errorCode = typeof params.error === "string" ? params.error : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("sms.import.title")}
        subtitle={t("sms.import.subtitle")}
        actions={
          <Link href="/sms" className="btn-secondary h-9">
            <Icon name="arrowLeft" className="size-4" />
            {t("sms.import.back")}
          </Link>
        }
      />

      {errorCode && (
        <p
          role="alert"
          className="rounded-field border border-negative/20 bg-negative-soft px-3 py-2 text-[12px] text-negative"
        >
          {smsErrorText(t, errorCode)}
        </p>
      )}

      <Panel title={t("sms.import.title")} hint={t("sms.import.hint")}>
        <form action={importPastedSmsAction} className="space-y-3">
          <label htmlFor="sms-paste" className="label">
            {t("sms.import.label")}
          </label>
          <textarea
            id="sms-paste"
            name="messages"
            required
            rows={10}
            maxLength={20000}
            className="field min-h-40 py-2 font-mono text-[12px]"
            placeholder={t("sms.import.placeholder")}
          />
          <p className="hint">{t("sms.import.format")}</p>
          <button type="submit" className="btn-primary h-9">
            {t("sms.import.submit")}
          </button>
        </form>
      </Panel>
    </div>
  );
}

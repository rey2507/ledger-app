import Link from "next/link";
import { LanguagePicker } from "@/components/language-picker";
import { PageHeader } from "@/components/ui";
import { saveLanguagesAction } from "@/lib/actions/languages";
import { requireWorkspace } from "@/lib/auth/context";
import { getTranslator } from "@/lib/i18n";
import { getUserLanguages } from "@/lib/languages/service";
import { getLocale } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/** Settings — the same picker as onboarding, so there is one set of rules. */
export default async function LanguageSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const context = await requireWorkspace();
  const locale = await getLocale();
  const t = getTranslator(locale);
  const initial = await getUserLanguages(context.user.id);
  const errorCode = typeof params.error === "string" ? params.error : null;

  return (
    <div className="mx-auto max-w-[640px] space-y-5">
      <PageHeader
        title={t("language.stepTitle")}
        subtitle={t("language.settingsHint")}
        actions={
          <Link href="/settings" className="btn-secondary h-9">
            {t("action.cancel")}
          </Link>
        }
      />

      <div className="panel px-5 py-5 sm:px-6">
        <LanguagePicker
          locale={locale}
          initial={initial}
          action={saveLanguagesAction}
          back="/settings/languages"
          next="/settings"
          submitLabel={t("action.saveChanges")}
          errorCode={errorCode}
        />
      </div>
    </div>
  );
}

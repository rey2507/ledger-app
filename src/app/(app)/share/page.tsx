import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import Link from "next/link";
import { Notice, PageHeader } from "@/components/ui";
import { SharedImage } from "@/components/share/shared-image";
import { SharedText } from "@/components/share/shared-text";
import { requireWorkspace } from "@/lib/auth/context";
import { uploadRoot } from "@/lib/config/paths";
import { getUserLanguages } from "@/lib/languages/service";
import { getTranslator, type DictKey } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

/**
 * What arrived from another app's share sheet.
 *
 * A shared link, a QR screenshot or an invoice is evidence until a person
 * confirms a prepared draft in Add. This page says that plainly and offers the
 * two device-side readings: decode the QR, or read the text on this phone.
 */
export const dynamic = "force-dynamic";

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PROBLEMS: Record<string, DictKey> = {
  form: "share.problem.form",
  empty: "share.problem.empty",
  tooLarge: "share.problem.tooLarge",
  type: "share.problem.type",
  scanned: "share.problem.scanned",
  unreadable: "share.problem.unreadable",
  missing: "share.problem.expired",
};

function firstParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) return value[0] ?? null;
  return null;
}

export default async function SharePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const locale = await getLocale();
  const t = getTranslator(locale);
  const { business, user } = await requireWorkspace();
  const preferences = await getUserLanguages(user.id);
  const languages = preferences?.languages ?? [locale];

  const token = firstParam(params.token);
  const rawName = firstParam(params.name);
  const name = rawName ? basename(rawName).slice(0, 160) : null;
  const text = firstParam(params.text)?.slice(0, 2000) ?? null;
  const problem = firstParam(params.problem);

  // The staged image is only listed when this business staged it. A token from
  // another session behaves exactly like a missing one.
  let staged: string | null = null;
  let expired = false;
  if (token && name && TOKEN.test(token)) {
    try {
      const allowed = readdirSync(join(uploadRoot(), "share", business.id, token));
      staged = allowed.includes(name) ? name : null;
      expired = staged === null;
    } catch {
      expired = true;
    }
  }

  return (
    <div className="mx-auto max-w-[820px] space-y-5">
      <PageHeader
        eyebrow={t("nav.sources")}
        title={t("share.title")}
        subtitle={t("share.subtitle")}
      />

      {problem && (
        <Notice tone="negative" title={t(PROBLEMS[problem] ?? "share.problem.empty")} />
      )}
      {expired && !problem && <Notice tone="negative" title={t("share.problem.expired")} />}

      {text && (
        <section className="panel p-4 sm:p-5">
          <h2 className="text-[14px] font-medium text-ink">{t("share.text.title")}</h2>
          <p className="mt-0.5 text-[11.5px] text-ink-soft">{t("share.text.hint")}</p>
          <div className="mt-3">
            <SharedText locale={locale} text={text} />
          </div>
        </section>
      )}

      {staged && token && (
        <section className="panel p-4 sm:p-5">
          <h2 className="text-[14px] font-medium text-ink">{t("share.image.title")}</h2>
          <p className="mt-0.5 text-[11.5px] text-ink-soft">{t("share.image.hint")}</p>
          <div className="mt-3">
            <SharedImage locale={locale} languages={languages} token={token} name={staged} />
          </div>
        </section>
      )}

      {!text && !staged && !problem && !expired && (
        <section className="panel space-y-2 p-4 text-[12px] leading-relaxed text-ink-soft sm:p-5">
          <p>{t("share.empty.hint")}</p>
          <p>
            <Link href="/sources" className="text-accent-ink underline-offset-4 hover:underline">
              {t("nav.sources")}
            </Link>
            {" · "}
            <Link href="/intake" className="text-accent-ink underline-offset-4 hover:underline">
              {t("nav.add")}
            </Link>
          </p>
        </section>
      )}

      <p className="text-[11px] leading-relaxed text-ink-faint">{t("share.hint")}</p>
    </div>
  );
}

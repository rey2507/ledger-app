"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getWorkspace } from "@/lib/auth/context";
import { dictionaryLocaleFor } from "@/lib/i18n/languages";
import { LOCALE_COOKIE } from "@/lib/i18n/config";
import { saveUserLanguages } from "@/lib/languages/service";
import { safeNextPath } from "@/lib/auth/safe-path";
import { logAudit } from "@/lib/ledger";

/**
 * Saving language preferences.
 *
 * The cookie holds the dictionary to render now; the table holds the account's
 * choice, so a new device gets the same language without anyone setting it
 * again. A language with no dictionary stores its preference and leaves the
 * interface in the current locale instead of falling back to a broken screen.
 */
export async function saveLanguagesAction(formData: FormData): Promise<void> {
  const context = await getWorkspace();
  if (!context) redirect("/login");

  const back = safeNextPath(String(formData.get("back") ?? ""), "/settings/languages");
  const next = safeNextPath(String(formData.get("next") ?? ""), "/");
  const primary = String(formData.get("primary") ?? "");
  const languages = formData.getAll("languages").map((value) => String(value));

  const result = await saveUserLanguages(context.user.id, { primary, languages });
  if (!result.ok) {
    redirect(`${back}?error=${encodeURIComponent(result.reason)}`);
  }

  const locale = dictionaryLocaleFor(result.primary);
  if (locale) {
    (await cookies()).set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: 31_536_000,
      sameSite: "lax",
    });
  }

  await logAudit(
    context.business.id,
    "user",
    context.user.id,
    "languages_updated",
    context.user.id,
    "Language preferences updated",
    { primary: result.primary, languages: result.languages, interfaceLocale: locale },
  );

  revalidatePath("/", "layout");
  redirect(next);
}

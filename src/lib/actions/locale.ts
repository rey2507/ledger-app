"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE } from "@/lib/i18n/config";
import { dictionaryLocaleFor, isAccountLanguage } from "@/lib/i18n/languages";
import { getWorkspace } from "@/lib/auth/context";
import { setPrimaryLanguage } from "@/lib/languages/service";
import { logAudit } from "@/lib/ledger";

/**
 * The quick language switcher.
 *
 * The cookie decides what this browser renders immediately; for a signed-in
 * person the same choice also becomes the account's primary language, so the
 * two can never disagree. An email/password account with no session simply gets
 * the cookie.
 */
export async function changeLocale(formData: FormData): Promise<void> {
  const value = String(formData.get("locale") ?? "");
  if (!isLocale(value) || !isAccountLanguage(value)) {
    (await cookies()).set(LOCALE_COOKIE, DEFAULT_LOCALE, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
    revalidatePath("/", "layout");
    return;
  }

  const store = await cookies();
  store.set(LOCALE_COOKIE, value, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });

  const context = await getWorkspace();
  if (context) {
    const saved = await setPrimaryLanguage(context.user.id, value);
    if (saved) {
      await logAudit(
        context.business.id,
        "user",
        context.user.id,
        "language_primary_changed",
        context.user.id,
        "Interface language changed",
        { primary: value, interfaceLocale: dictionaryLocaleFor(value) },
      );
    }
  }

  revalidatePath("/", "layout");
}

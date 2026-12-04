import { cookies } from "next/headers";
import { getWorkspace } from "./auth/context";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, type Locale } from "./i18n/config";
import { THEME_COOKIE, isTheme, type Theme } from "./theme";

/**
 * Reading preferences.
 *
 * Both are cookie-scoped so each person can read the books in their own language
 * and theme. The business locale is only a fallback, and it is read through the
 * session — never by picking "the first business in the table".
 */
export async function getLocale(): Promise<Locale> {
  const store = await cookies();
  const value = store.get(LOCALE_COOKIE)?.value;
  if (isLocale(value)) return value;

  const context = await getWorkspace();
  if (context && isLocale(context.business.locale)) return context.business.locale;
  return DEFAULT_LOCALE;
}

export async function getTheme(): Promise<Theme> {
  const store = await cookies();
  const value = store.get(THEME_COOKIE)?.value;
  return isTheme(value) ? value : "system";
}

export type { Business, Membership, SessionUser, WorkspaceContext } from "./auth/context";

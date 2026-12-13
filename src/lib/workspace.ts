import { cache } from "react";
import { cookies } from "next/headers";
import { getWorkspace } from "./auth/context";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, type Locale } from "./i18n/config";
import { interfaceLocaleFor } from "./i18n/languages";
import { SOUND_COOKIE, isSoundOff } from "./sound";
import { THEME_COOKIE, isTheme, type Theme } from "./theme";

/**
 * Reading preferences.
 *
 * Both are cookie-scoped so each person can read the books in their own language
 * and theme. Language resolution has three steps, in order: the explicit cookie
 * for this browser, then the language the account declared, then the business
 * locale. That order is what makes a new device open in the language the person
 * chose at sign-up without them setting it twice.
 */
export const getLocale = cache(async (): Promise<Locale> => {
  const store = await cookies();
  const value = store.get(LOCALE_COOKIE)?.value;
  if (isLocale(value)) return value;

  const context = await getWorkspace();
  if (context) {
    // The declared language arrives with the session (one query), so choosing
    // the interface language no longer costs its own round trip per page.
    const primary = context.primaryLanguage;
    const mapped = primary ? interfaceLocaleFor(primary) : null;
    if (mapped) return mapped;
    if (isLocale(primary)) return primary;
  }
  if (context && isLocale(context.business.locale)) return context.business.locale;
  return DEFAULT_LOCALE;
});

export const getTheme = cache(async (): Promise<Theme> => {
  const store = await cookies();
  const value = store.get(THEME_COOKIE)?.value;
  return isTheme(value) ? value : "system";
});

/**
 * Saved-entry sound, on by default. Only the stored word "off" turns it off,
 * so a browser that has never chosen — or has a stale cookie — hears the sound.
 * Like the theme, this is a device preference and costs no database write.
 */
export const getSound = cache(async (): Promise<boolean> => {
  const store = await cookies();
  return !isSoundOff(store.get(SOUND_COOKIE)?.value);
});

export type { Business, Membership, SessionUser, WorkspaceContext } from "./auth/context";

"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { changeLocale } from "@/lib/actions/locale";
import { logoutAction } from "@/lib/actions/auth";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { setTheme } from "@/lib/actions/theme";
import { cn, initials } from "@/lib/format";
import { THEMES, type Theme } from "@/lib/theme";
import { HomeLogo } from "./home-logo";
import { ThemeToggle } from "./theme-toggle";
import { getTranslator } from "@/lib/i18n";
import { LOCALES, LOCALE_META, type Locale } from "@/lib/i18n/config";
import { Icon, type IconName } from "./icons";

// The assistant is a large, interactive surface that is closed on first paint.
// Loading it on demand keeps it out of the initial bundle for every page.
const Assistant = dynamic(() => import("./assistant").then((module) => module.Assistant), {
  ssr: false,
  loading: () => null,
});

interface NavItem {
  href: string;
  labelKey: Parameters<ReturnType<typeof getTranslator>>[0];
  icon: IconName;
  /** Extra paths that belong to this destination without sharing its prefix. */
  also?: string[];
}

/**
 * The five places work happens. They are the same five on a phone and on a
 * desktop, in the same order, so the shape of the product does not change when
 * the window does.
 */
const PRIMARY: NavItem[] = [
  { href: "/", labelKey: "nav.home", icon: "overview" },
  { href: "/customers", labelKey: "nav.people", icon: "customers", also: ["/suppliers"] },
  { href: "/intake", labelKey: "nav.add", icon: "plus" },
  {
    href: "/transactions",
    labelKey: "nav.activity",
    icon: "transactions",
    also: ["/upi", "/sms"],
  },
  { href: "/reports", labelKey: "nav.insights", icon: "reports", also: ["/accounts"] },
];

/** Destinations that matter, but not every day. One step quieter. */
const TOOLS: NavItem[] = [
  { href: "/sources", labelKey: "nav.sources", icon: "sources" },
  { href: "/upi", labelKey: "nav.upi", icon: "moneyIn" },
  { href: "/sms", labelKey: "nav.sms", icon: "bell" },
  { href: "/accounts", labelKey: "nav.accounts", icon: "accounts" },
];

const SETTINGS_ITEM: NavItem = {
  href: "/settings",
  labelKey: "nav.settings",
  icon: "settings",
};

export function AppChrome({
  businessName,
  legalName,
  ownerName,
  ownerRole,
  locale,
  theme,
  children,
}: {
  businessName: string;
  legalName: string;
  ownerName: string;
  ownerRole: string;
  locale: Locale;
  theme: Theme;
  children: React.ReactNode;
}) {
  const t = getTranslator(locale);
  const pathname = usePathname();
  // One search box for the whole app: the header field shows what is currently
  // filtering the activity list, so the list itself no longer repeats it.
  const searchParams = useSearchParams();
  const activeQuery = pathname.startsWith("/transactions") ? (searchParams.get("q") ?? "") : "";
  const [open, setOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const assistantRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
    setAssistantOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    lockPageScroll();
    document.addEventListener("keydown", onKeyDown);
    closeRef.current?.focus();
    return () => {
      unlockPageScroll();
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // The drawer and the assistant never share the screen: opening either one
  // closes the other. Neither is allowed to float over the page, so the
  // assistant is opened from the header and the menu instead of a launcher.
  const openDrawer = () => {
    setAssistantOpen(false);
    setOpen(true);
  };

  const handleAssistantOpenChange = useCallback((next: boolean) => {
    if (next) setOpen(false);
    setAssistantOpen(next);
  }, []);

  const isActive = (item: NavItem) => {
    if (item.href === "/") return pathname === "/";
    return (
      pathname.startsWith(item.href) ||
      (item.also ?? []).some((prefix) => pathname.startsWith(prefix))
    );
  };

  const drawerItem = (item: NavItem) => {
    const active = isActive(item);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-h-[46px] items-center gap-3 rounded-field px-3 text-[14px] transition-colors",
          active
            ? "bg-brand-soft font-medium text-brand"
            : "text-ink-soft hover:bg-sunken/70 hover:text-ink",
        )}
      >
        <Icon name={item.icon} className="size-[19px] shrink-0" />
        <span className="min-w-0 truncate">{t(item.labelKey)}</span>
        {active && <span aria-hidden="true" className="ms-auto size-1.5 rounded-full bg-brand" />}
      </Link>
    );
  };

  const avatar = (size: string) => (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-full bg-brand-solid font-semibold text-white",
        size,
      )}
    >
      {initials(ownerName)}
    </span>
  );

  return (
    <div className="min-h-screen">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-[var(--layer-skip)] focus:rounded-field focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        {t("shell.skip")}
      </a>

      {/* Navigation drawer: the full ledger, settings, appearance and language.
          It is the only navigation on a phone, so it is available at every
          width. */}
      <div
        className={cn(
          "fixed inset-0 z-[var(--layer-drawer)]",
          open ? "pointer-events-auto" : "pointer-events-none",
        )}
        aria-hidden={!open}
        inert={!open}
      >
        <div
          className={cn(
            "absolute inset-0 bg-ink/25 backdrop-blur-[1px] transition-opacity duration-200",
            open ? "opacity-100" : "opacity-0",
          )}
          onClick={() => setOpen(false)}
        />
        <div
          id="mobile-navigation"
          role="dialog"
          aria-modal="true"
          aria-label={t("shell.menu")}
          className={cn(
            "absolute inset-y-0 start-0 flex w-[min(19rem,calc(100vw_-_3.5rem))] flex-col border-e border-line bg-surface shadow-xl transition-transform duration-200 ease-out",
            open ? "translate-x-0" : "-translate-x-full rtl:translate-x-full",
          )}
        >
          <div className="flex items-start gap-2 border-b border-line px-4 pb-3 pt-[calc(0.875rem_+_env(safe-area-inset-top))]">
            <div className="min-w-0 flex-1">
              <HomeLogo
                label={t("nav.goHome")}
                onClick={() => setOpen(false)}
                className="inline-flex min-h-[44px] max-w-full items-center gap-2 py-0.5"
              >
                <span className="truncate font-display text-[23px] leading-none tracking-[-0.01em] text-ink">
                  {t("app.name")}
                </span>
              </HomeLogo>
              <p className="mt-1.5 truncate text-[11.5px] leading-snug text-ink-faint" title={legalName}>
                {businessName}
              </p>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("shell.closeMenu")}
              className="-me-1.5 -mt-1 grid size-11 shrink-0 place-items-center rounded-field text-ink-soft transition-colors hover:bg-sunken hover:text-ink"
            >
              <Icon name="close" className="size-[19px]" />
            </button>
          </div>

          <nav
            aria-label={t("shell.menu")}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 py-3"
          >
            <ul className="space-y-0.5">{PRIMARY.map(drawerItem)}</ul>
            <li aria-hidden="true" className="my-2 h-px bg-line" />
            <p className="eyebrow px-3 pb-1">{t("nav.tools")}</p>
            <ul className="space-y-0.5">
              {TOOLS.map(drawerItem)}
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setAssistantOpen(true);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-field px-3 text-[14px] text-ink-soft transition-colors hover:bg-sunken/70 hover:text-ink"
                >
                  <Icon name="sparkle" className="size-[19px] shrink-0" />
                  <span className="min-w-0 truncate">{t("assistant.open")}</span>
                </button>
              </li>
            </ul>
            <li aria-hidden="true" className="my-2 h-px bg-line" />
            <ul className="space-y-0.5">{drawerItem(SETTINGS_ITEM)}</ul>
          </nav>

          <div className="border-t border-line px-3 pt-3 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))]">
            <p id="drawer-appearance" className="eyebrow px-1 pb-1.5">
              {t("theme.appearance")}
            </p>
            <form
              action={setTheme}
              aria-labelledby="drawer-appearance"
              className="grid grid-cols-3 gap-1 rounded-field bg-sunken p-1"
            >
              {THEMES.map((option) => (
                <button
                  key={option}
                  type="submit"
                  name="theme"
                  value={option}
                  aria-pressed={theme === option}
                  className={cn(
                    "min-h-[42px] rounded-[7px] text-[12.5px] font-medium transition-colors",
                    theme === option ? "bg-surface text-ink shadow-sm" : "text-ink-soft hover:text-ink",
                  )}
                >
                  {t(`theme.${option}`)}
                </button>
              ))}
            </form>

            <form action={changeLocale} className="mt-2">
              <label className="sr-only" htmlFor="drawer-locale">
                {t("shell.language")}
              </label>
              <select
                id="drawer-locale"
                name="locale"
                defaultValue={locale}
                onChange={(event) => event.currentTarget.form?.requestSubmit()}
                className="field h-10 bg-surface text-[12.5px]"
              >
                {LOCALES.map((code) => (
                  <option key={code} value={code}>
                    {LOCALE_META[code].native}
                  </option>
                ))}
              </select>
            </form>

            <Link
              href="/settings"
              onClick={() => setOpen(false)}
              aria-label={`${t("shell.accountSettings")}: ${ownerName}, ${ownerRole}`}
              className="mt-2 flex min-h-[48px] items-center gap-3 rounded-field px-1.5 py-1.5 transition-colors hover:bg-sunken/70"
            >
              {avatar("size-9 text-[11.5px]")}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{ownerName}</span>
                <span className="block truncate text-[11px] text-ink-faint">
                  <span className="capitalize">{ownerRole}</span> · {t("shell.accountSettings")}
                </span>
              </span>
              <Icon name="chevronRight" className="size-4 shrink-0 text-ink-faint rtl:-scale-x-100" />
            </Link>

            {/* The menu is the only navigation on a phone, so the way out of
                the account belongs here too, not only on the settings page. */}
            <form action={logoutAction} className="mt-1">
              <button
                type="submit"
                className="flex min-h-[44px] w-full items-center gap-3 rounded-field px-1.5 text-[13px] text-ink-soft transition-colors hover:bg-sunken/70 hover:text-ink"
              >
                <Icon name="lock" className="size-[17px] shrink-0" />
                {t("auth.signOut")}
              </button>
            </form>
          </div>
        </div>
      </div>

      <div>
        <header className="sticky top-0 z-[var(--layer-header)] border-b border-line bg-paper/85 pt-[env(safe-area-inset-top)] backdrop-blur-md">
          <div className="mx-auto flex h-[60px] w-full max-w-[480px] items-center gap-2.5 px-3">
            <HomeLogo
              label={t("nav.goHome")}
              className="-m-2 grid size-11 shrink-0 place-items-center"
            />

            <form action="/transactions" className="relative min-w-0 flex-1 sm:max-w-[400px]">
              <Icon
                name="search"
                className="pointer-events-none absolute start-3 top-1/2 size-[15px] -translate-y-1/2 text-ink-faint"
              />
              <input
                key={activeQuery}
                type="search"
                name="q"
                defaultValue={activeQuery}
                placeholder={t("shell.search")}
                aria-label={t("shell.search")}
                className="h-9 w-full rounded-full border border-line bg-surface ps-9 pe-3 text-[13px] text-ink placeholder:text-ink-faint focus:border-brand focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand/10"
              />
            </form>

            <div className="ms-auto flex items-center gap-1">
              <button
                ref={assistantRef}
                type="button"
                onClick={() => {
                  setOpen(false);
                  setAssistantOpen(true);
                }}
                aria-haspopup="dialog"
                aria-label={t("assistant.open")}
                title={t("assistant.open")}
                className="grid size-10 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-sunken hover:text-ink"
              >
                <Icon name="sparkle" className="size-[18px]" />
              </button>
              <div className="hidden sm:block">
                <ThemeToggle theme={theme} locale={locale} />
              </div>
              <form action={changeLocale} className="hidden sm:block">
                <label className="sr-only" htmlFor="locale-select">
                  {t("shell.language")}
                </label>
                <select
                  id="locale-select"
                  name="locale"
                  defaultValue={locale}
                  onChange={(event) => event.currentTarget.form?.requestSubmit()}
                  className="h-9 cursor-pointer rounded-field border border-transparent bg-transparent pe-1 ps-2 text-[12.5px] text-ink-soft hover:border-line hover:bg-surface focus:border-brand focus:outline-none"
                  title={t("shell.language")}
                >
                  {LOCALES.map((code) => (
                    <option key={code} value={code}>
                      {LOCALE_META[code].native}
                    </option>
                  ))}
                </select>
              </form>
              <button
                type="button"
                onClick={openDrawer}
                className="grid size-10 place-items-center rounded-full text-ink-soft transition-colors hover:bg-sunken"
                aria-label={t("shell.openMenu")}
                aria-expanded={open}
                aria-controls="mobile-navigation"
              >
                <Icon name="menu" className="size-5" />
              </button>
            </div>
          </div>
        </header>

        <main
          id="content"
          className="mx-auto w-full max-w-[480px] px-4 pt-5 pb-[calc(var(--nav-bottom)_+_1.5rem_+_env(safe-area-inset-bottom))]"
        >
          {children}
        </main>

        <footer className="mx-auto w-full max-w-[480px] px-4 pb-[calc(var(--nav-bottom)_+_1.25rem_+_env(safe-area-inset-bottom))]">
          <div className="flex flex-col gap-2 border-t border-line pt-4 text-[11px] leading-relaxed text-ink-faint">
            <p>{t("legal.footer")}</p>
            <div className="flex items-center gap-3">
              <Link href="/privacy" className="underline-offset-4 hover:text-ink hover:underline">
                {t("legal.privacy")}
              </Link>
              <span aria-hidden="true">·</span>
              <Link href="/terms" className="underline-offset-4 hover:text-ink hover:underline">
                {t("legal.terms")}
              </Link>
            </div>
          </div>
        </footer>
      </div>

      {/* Bottom navigation: five destinations, thumb-sized targets, one raised
          action. Page content reserves its height, so nothing is hidden behind
          the bar. */}
      <nav
        aria-label={t("nav.primary")}
        className="bottom-nav fixed inset-x-0 bottom-0 z-[var(--layer-rail)] border-t border-line"
      >
        <div className="mx-auto grid w-full max-w-[480px] grid-cols-5">
        {PRIMARY.map((item) => {
          const active = isActive(item);
          if (item.href === "/intake") {
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="group flex min-h-[58px] flex-col items-center justify-center gap-1 pt-1.5"
              >
                <span
                  className={cn(
                    "grid size-11 place-items-center rounded-full text-white shadow-[0_6px_16px_-6px_rgb(55_48_163/0.7)] transition-transform group-active:scale-95",
                    active ? "bg-brand-solid-hover" : "bg-brand-solid",
                  )}
                >
                  <Icon name="plus" className="size-5" strokeWidth={2} />
                </span>
                <span className="text-[10px] font-medium text-brand">{t("nav.add")}</span>
              </Link>
            );
          }
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-[58px] flex-col items-center justify-center gap-1 px-1 pt-1.5 transition-colors",
                active ? "text-brand" : "text-ink-faint",
              )}
            >
              <Icon name={item.icon} className={cn("size-[21px]", active && "stroke-[1.8]")} />
              <span className={cn("text-[10px]", active ? "font-medium" : "font-normal")}>
                {t(item.labelKey)}
              </span>
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-[2px] w-7 rounded-full bg-brand"
                />
              )}
            </Link>
          );
        })}
        </div>
      </nav>

      {pathname === "/" && !assistantOpen && (
        <button
          type="button"
          onClick={() => setAssistantOpen(true)}
          aria-haspopup="dialog"
          aria-label={t("assistant.voice.start")}
          className="fixed end-4 bottom-[calc(76px+env(safe-area-inset-bottom))] z-[var(--layer-header)] flex min-h-[52px] items-center gap-2 rounded-full bg-brand-solid ps-4 pe-5 text-[13px] font-medium text-white shadow-[0_10px_28px_-10px_rgb(55_48_163/0.8)] transition-transform active:scale-95 md:bottom-6"
        >
          <Icon name="mic" className="size-[18px]" />
          {t("assistant.voice.start")}
        </button>
      )}

      <Assistant
        open={assistantOpen}
        onOpenChange={handleAssistantOpenChange}
        triggerRef={assistantRef}
        ownerName={ownerName}
        locale={locale}
      />
    </div>
  );
}

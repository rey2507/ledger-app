"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { changeLocale } from "@/lib/actions/locale";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { setTheme } from "@/lib/actions/theme";
import { cn, initials } from "@/lib/format";
import { THEMES, type Theme } from "@/lib/theme";
import { ThemeToggle } from "./theme-toggle";
import { getTranslator } from "@/lib/i18n";
import { LOCALES, LOCALE_META, type Locale } from "@/lib/i18n/config";
import { Icon, type IconName } from "./icons";
import { Assistant } from "./assistant";

interface NavItem {
  href: string;
  labelKey: Parameters<ReturnType<typeof getTranslator>>[0];
  icon: IconName;
}

const SECTIONS: { titleKey: NavItem["labelKey"]; items: NavItem[] }[] = [
  {
    titleKey: "nav.section.book",
    items: [
      { href: "/", labelKey: "nav.dashboard", icon: "overview" },
      { href: "/transactions", labelKey: "nav.transactions", icon: "transactions" },
      { href: "/upi", labelKey: "nav.upi", icon: "moneyIn" },
      { href: "/sms", labelKey: "nav.sms", icon: "transactions" },
    ],
  },
  {
    titleKey: "nav.section.people",
    items: [
      { href: "/customers", labelKey: "nav.customers", icon: "customers" },
      { href: "/suppliers", labelKey: "nav.suppliers", icon: "suppliers" },
    ],
  },
  {
    titleKey: "nav.section.insight",
    items: [
      { href: "/accounts", labelKey: "nav.accounts", icon: "accounts" },
      { href: "/reports", labelKey: "nav.reports", icon: "reports" },
    ],
  },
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
  const [open, setOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [railExpanded, setRailExpanded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
    setAssistantOpen(false);
  }, [pathname]);

  // Narrow desktop (768–1023px) keeps the icon-only rail but slides its labels
  // open on hover or keyboard focus. It floats above the page instead of
  // reflowing the content, so nothing shifts as the pointer passes through.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)");
    const collapse = () => {
      if (wide.matches) setRailExpanded(false);
    };
    collapse();
    wide.addEventListener("change", collapse);
    return () => wide.removeEventListener("change", collapse);
  }, []);

  const railCanExpand = () =>
    window.matchMedia("(min-width: 768px) and (max-width: 1023.98px)").matches;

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
  // closes the other, and the launcher is removed while the drawer is up.
  const openDrawer = () => {
    setAssistantOpen(false);
    setOpen(true);
  };

  const handleAssistantOpenChange = useCallback((next: boolean) => {
    if (next) setOpen(false);
    setAssistantOpen(next);
  }, []);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  const navItem = (item: NavItem, drawer: boolean) => {
    const active = isActive(item.href);
    return (
      <Link
        href={item.href}
        title={drawer ? undefined : t(item.labelKey)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex items-center rounded-field transition-colors",
          drawer
            ? "min-h-[44px] gap-3 px-3 text-[14px]"
            : cn(
                "min-h-[44px] gap-2.5 px-2.5 py-2 text-[13.5px] md:min-h-0",
                railExpanded ? "justify-start" : "justify-center lg:justify-start",
              ),
          active
            ? "bg-brand-soft font-medium text-brand"
            : "text-ink-soft hover:bg-sunken/70 hover:text-ink",
        )}
      >
        {active && (
          <span className="absolute inset-y-1.5 start-0 w-[2px] rounded-full bg-accent" />
        )}
        <Icon
          name={item.icon}
          className={drawer ? "size-[19px] shrink-0" : "size-[18px] shrink-0 lg:size-[17px]"}
        />
        <span
          className={cn(
            "truncate",
            drawer || railExpanded ? "min-w-0" : "hidden lg:inline",
          )}
        >
          {t(item.labelKey)}
        </span>
      </Link>
    );
  };

  const nav = (
    <nav
      aria-label={t("nav.section.book")}
      className={cn(
        "flex flex-1 flex-col px-2.5 py-5 lg:px-3 lg:py-6",
        railExpanded ? "gap-7" : "gap-1.5 lg:gap-7",
      )}
    >
      {SECTIONS.map((section) => (
        <div key={section.titleKey}>
          <p
            className={cn(
              "px-2.5 pb-2 text-[11px] font-medium tracking-wide text-ink-faint",
              railExpanded ? "" : "hidden lg:block",
            )}
          >
            {t(section.titleKey)}
          </p>
          <ul className="space-y-0.5">
            {section.items.map((item) => (
              <li key={item.href}>{navItem(item, false)}</li>
            ))}
          </ul>
        </div>
      ))}

      <div className="mt-auto">
        {navItem(SETTINGS_ITEM, false)}
      </div>
    </nav>
  );

  const brand = (
    <div
      className={cn(
        "flex flex-col pt-5 pb-4 lg:block lg:px-5",
        railExpanded ? "items-stretch px-5" : "items-center px-2",
      )}
    >
      <Link
        href="/"
        className={cn(
          "items-baseline gap-1.5 py-0.5",
          railExpanded ? "inline-flex" : "hidden lg:inline-flex",
        )}
      >
        <span className="font-display text-[27px] leading-none tracking-[-0.01em] text-ink">
          {t("app.name")}
        </span>
        <span className="size-1.5 translate-y-[-1px] rounded-full bg-accent" />
      </Link>
      <Link
        href="/"
        aria-label={t("app.name")}
        className={cn(
          "items-baseline py-0.5 font-display text-[24px] leading-none tracking-[-0.01em] text-ink",
          railExpanded ? "hidden" : "inline-flex lg:hidden",
        )}
      >
        {t("app.name").slice(0, 1)}
        <span className="size-1.5 rounded-full bg-accent" />
      </Link>
      <p
        className={cn(
          "mt-1.5 truncate text-[12px] leading-snug text-ink-faint",
          railExpanded ? "" : "hidden lg:block",
        )}
        title={legalName}
      >
        {businessName}
      </p>
    </div>
  );

  const footer = (
    <div className="border-t border-line px-2 py-4 lg:px-4">
      <div
        className={cn(
          "flex items-center gap-2.5",
          railExpanded ? "justify-start" : "justify-center lg:justify-start",
        )}
      >
        <span
          title={ownerName}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-solid text-[11px] font-semibold text-white"
        >
          {initials(ownerName)}
        </span>
        <div className={cn("min-w-0", railExpanded ? "" : "hidden lg:block")}>
          <p className="truncate text-[13px] font-medium text-ink">{ownerName}</p>
          <p className="text-[11px] capitalize text-ink-faint">{ownerRole}</p>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-[var(--layer-skip)] focus:rounded-field focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        {t("nav.dashboard")}
      </a>

      {/* Desktop rail: icons at 768–1023px, labelled from 1024px. In the
          narrower range it slides open on hover or focus and floats over the
          content, so the reading column keeps its width. */}
      <aside
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse" && railCanExpand()) {
            setRailExpanded(true);
          }
        }}
        onPointerLeave={() => setRailExpanded(false)}
        onFocus={() => {
          if (railCanExpand()) setRailExpanded(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setRailExpanded(false);
          }
        }}
        className={cn(
          "fixed inset-y-0 start-0 z-[var(--layer-rail)] hidden flex-col overflow-hidden border-e border-line bg-surface pt-[env(safe-area-inset-top)] transition-[width,box-shadow] duration-200 ease-out motion-reduce:transition-none md:flex",
          railExpanded
            ? "md:w-[240px] md:shadow-[0_18px_50px_-24px_rgb(21_33_29/0.38)] lg:shadow-none"
            : "md:w-[76px]",
          "lg:w-[240px]",
        )}
      >
        {brand}
        {nav}
        {footer}
      </aside>

      {/* Mobile drawer */}
      <div
        className={cn(
          "fixed inset-0 z-[var(--layer-drawer)] md:hidden",
          open ? "pointer-events-auto" : "pointer-events-none",
        )}
        aria-hidden={!open}
        inert={!open}
      >
        <div
          className={cn(
            "absolute inset-0 bg-ink/15 backdrop-blur-[1px] transition-opacity duration-200",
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
            "absolute inset-y-0 start-0 flex w-[min(18rem,calc(100vw_-_3.5rem))] flex-col border-e border-line bg-surface shadow-xl transition-transform duration-200 ease-out",
            open ? "translate-x-0" : "-translate-x-full rtl:translate-x-full",
          )}
        >
          <div className="flex items-start gap-2 border-b border-line px-4 pb-2.5 pt-[calc(0.75rem_+_env(safe-area-inset-top))]">
            <div className="min-w-0 flex-1">
              <Link
                href="/"
                onClick={() => setOpen(false)}
                aria-label={t("app.name")}
                className="inline-flex max-w-full items-baseline gap-1.5 py-0.5"
              >
                <span className="truncate font-display text-[24px] leading-none tracking-[-0.01em] text-ink">
                  {t("app.name")}
                </span>
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-accent"
                />
              </Link>
              <p
                className="mt-1.5 truncate text-[11.5px] leading-snug text-ink-faint"
                title={legalName}
              >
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
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 py-2"
          >
            <ul>
              {SECTIONS.flatMap((section) => section.items).map((item) => (
                <li key={item.href}>{navItem(item, true)}</li>
              ))}
              <li aria-hidden="true" className="my-1">
                <div className="h-px bg-line" />
              </li>
              <li>{navItem(SETTINGS_ITEM, true)}</li>
            </ul>
          </nav>

          <div className="border-t border-line px-3 pt-2.5 pb-[calc(0.625rem_+_env(safe-area-inset-bottom))]">
            <p
              id="drawer-appearance"
              className="px-1 pb-1 text-[11px] font-medium text-ink-faint"
            >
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
                    "min-h-[44px] rounded-[6px] text-[12.5px] font-medium transition-colors",
                    theme === option
                      ? "bg-surface text-ink shadow-sm"
                      : "text-ink-soft hover:text-ink",
                  )}
                >
                  {t(`theme.${option}`)}
                </button>
              ))}
            </form>

            <div className="mt-1.5 border-t border-line pt-1.5">
              <Link
                href="/settings"
                onClick={() => setOpen(false)}
                aria-label={`${t("shell.accountSettings")}: ${ownerName}, ${ownerRole}`}
                className="flex min-h-[52px] items-center gap-3 rounded-field px-2 py-1.5 transition-colors hover:bg-sunken/70"
              >
                <span
                  aria-hidden="true"
                  className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-solid text-[12px] font-semibold text-white"
                >
                  {initials(ownerName)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium text-ink">
                    {ownerName}
                  </span>
                  <span className="block truncate text-[11.5px] text-ink-faint">
                    <span className="capitalize">{ownerRole}</span> · {t("shell.accountSettings")}
                  </span>
                </span>
                <Icon
                  name="chevronRight"
                  className="size-4 shrink-0 text-ink-faint rtl:-scale-x-100"
                />
              </Link>
            </div>
          </div>
        </div>
      </div>

      <div className="md:ps-[76px] lg:ps-[240px]">
        <header className="sticky top-0 z-[var(--layer-header)] border-b border-line bg-paper/90 pt-[env(safe-area-inset-top)] backdrop-blur-sm">
          <div className="flex h-[62px] items-center gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={openDrawer}
              className="grid size-11 place-items-center rounded-field text-ink-soft hover:bg-sunken md:hidden"
              aria-label={t("shell.openMenu")}
              aria-expanded={open}
              aria-controls="mobile-navigation"
            >
              <Icon name="menu" className="size-5" />
            </button>

            <form action="/transactions" className="relative min-w-0 flex-1 sm:max-w-[420px]">
              <Icon
                name="search"
                className="pointer-events-none absolute start-3 top-1/2 size-[16px] -translate-y-1/2 text-ink-faint"
              />
              <input
                type="search"
                name="q"
                placeholder={t("shell.search")}
                aria-label={t("shell.search")}
                className="h-9 w-full rounded-field border border-line bg-surface/80 ps-9 pe-3 text-[13.5px] text-ink placeholder:text-ink-faint/80 focus:border-brand focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand/10"
              />
            </form>

            <div className="ms-auto flex items-center gap-1.5 sm:gap-2">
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
                  className="h-9 cursor-pointer rounded-field border border-transparent bg-transparent pe-1 ps-2 text-[13px] text-ink-soft hover:border-line hover:bg-surface focus:border-brand focus:outline-none"
                  title={t("shell.language")}
                >
                  {LOCALES.map((code) => (
                    <option key={code} value={code}>
                      {LOCALE_META[code].native}
                    </option>
                  ))}
                </select>
              </form>

              <Link href="/transactions/new" className="btn-primary size-10 justify-center px-0 sm:h-9 sm:w-auto sm:px-3">
                <Icon name="plus" className="size-4" />
                <span className="hidden sm:inline">{t("shell.record")}</span>
              </Link>
            </div>
          </div>
        </header>

        <main id="content" className="mx-auto w-full max-w-[1220px] px-4 pt-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-6 lg:px-8 lg:py-8">
          {children}
        </main>

        <footer className="mx-auto w-full max-w-[1220px] px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
          <div className="flex flex-col gap-2 border-t border-line pt-4 text-[11px] leading-relaxed text-ink-faint sm:flex-row sm:items-center sm:justify-between">
            <p>{t("legal.footer")}</p>
            <div className="flex items-center gap-3">
              <Link
                href="/privacy"
                className="underline-offset-4 hover:text-ink hover:underline"
              >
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

      <Assistant
        open={assistantOpen}
        drawerOpen={open}
        onOpenChange={handleAssistantOpenChange}
        ownerName={ownerName}
        locale={locale}
      />
    </div>
  );
}

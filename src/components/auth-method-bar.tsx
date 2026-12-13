import Link from "next/link";
import { cn } from "@/lib/format";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n/config";

/**
 * The choice between email and phone, above the sign-in form.
 *
 * Two real links, not tabs: each method has its own address, so the choice
 * survives a refresh, a bookmark and Back. The active method is marked with
 * `aria-current`, and both targets are 44 px tall.
 *
 * Phone is the way a new account starts; email signs an existing account in.
 * The email page says so in one line instead of offering a sign-up that could
 * not be verified.
 */
export function AuthMethodBar({
  locale,
  active,
  next,
}: {
  locale: Locale;
  active: "phone" | "email";
  next: string;
}) {
  const t = getTranslator(locale);
  const query = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  const items = [
    { key: "phone" as const, href: `/login${query}`, label: t("auth.method.phone") },
    { key: "email" as const, href: `/login/password${query}`, label: t("auth.method.email") },
  ];

  return (
    <nav
      aria-label={t("auth.method.label")}
      className="grid grid-cols-2 gap-1 rounded-field border border-line bg-paper p-1"
    >
      {items.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          aria-current={active === item.key ? "page" : undefined}
          className={cn(
            "grid h-10 place-items-center rounded-[10px] text-[13px] font-medium transition-colors",
            active === item.key
              ? "bg-brand-soft text-brand"
              : "text-ink-soft hover:text-ink",
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

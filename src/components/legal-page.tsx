import Link from "next/link";
import { Icon } from "@/components/icons";
import { ThemeToggle } from "@/components/theme-toggle";
import { PRODUCT_NAME } from "@/lib/brand";
import { formatDate, getTranslator } from "@/lib/i18n";
import { legalDocument, type LegalBlock, type LegalDocument, type LegalKind } from "@/lib/legal";
import { getLocale, getTheme } from "@/lib/workspace";

/**
 * Public legal page.
 *
 * Deliberately outside the authenticated `(app)` layout: these pages must be
 * readable before sign-in, and they read no business record. The only database
 * work behind them is the locale fallback, which never exposes a ledger row.
 */
export async function LegalPage({ kind }: { kind: LegalKind }) {
  const locale = await getLocale();
  const theme = await getTheme();
  const t = getTranslator(locale);
  const { document, translated } = legalDocument(kind, locale);
  const year = new Date().getFullYear();

  return (
    <div className="min-h-dvh bg-paper">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-[var(--layer-skip)] focus:rounded-field focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        {t("legal.skip")}
      </a>

      <header className="sticky top-0 z-[var(--layer-header)] border-b border-line bg-paper/90 pt-[env(safe-area-inset-top)] backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1120px] items-center gap-2 px-4 py-2.5 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="flex min-w-0 items-center gap-2.5 rounded-field py-1"
            aria-label={`${PRODUCT_NAME} — ${t("legal.openApp")}`}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-field border border-line bg-surface text-brand">
              <Icon name="overview" className="size-4" />
            </span>
            <span className="truncate font-display text-[18px] leading-none text-ink">
              {PRODUCT_NAME}
            </span>
          </Link>

          <nav aria-label={t("legal.legal")} className="ms-auto hidden items-center gap-1 sm:flex">
            <LegalNavLink href="/privacy" active={kind === "privacy"} label={t("legal.privacy")} />
            <LegalNavLink href="/terms" active={kind === "terms"} label={t("legal.terms")} />
          </nav>

          <div className="ms-auto flex shrink-0 items-center gap-1 sm:ms-1">
            <ThemeToggle theme={theme} locale={locale} />
            <Link href="/" className="btn-secondary hidden h-9 px-2.5 text-[12.5px] sm:inline-flex">
              <Icon name="chevronRight" className="size-3.5 rtl:-scale-x-100" />
              {t("legal.openApp")}
            </Link>
          </div>
        </div>

        <nav
          aria-label={t("legal.legal")}
          className="mx-auto flex max-w-[1120px] gap-1 border-t border-line px-4 py-1.5 sm:hidden"
        >
          <LegalNavLink href="/privacy" active={kind === "privacy"} label={t("legal.privacy")} />
          <LegalNavLink href="/terms" active={kind === "terms"} label={t("legal.terms")} />
        </nav>
      </header>

      <main
        id="content"
        className="mx-auto w-full max-w-[1120px] px-4 pb-16 pt-7 sm:px-6 sm:pt-9 lg:px-8"
      >
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_232px] lg:items-start lg:gap-14">
          <article className="min-w-0 max-w-[68ch]">
            <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-faint">
              {t("legal.eyebrow")}
            </p>
            <h1 className="mt-1.5 font-display text-[34px] leading-[1.05] tracking-[-0.01em] text-ink sm:text-[42px]">
              {document.title}
            </h1>
            <p className="mt-3 text-[15px] leading-[1.7] text-ink-soft">{document.intro}</p>

            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px] text-ink-faint">
              <span>
                {t("legal.updated", { date: formatDate(document.updated, locale, "long") })}
              </span>
              <span aria-hidden="true">·</span>
              <span>{t("legal.version", { version: document.version })}</span>
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/25 bg-accent-soft px-2 py-[2px] text-[10.5px] font-medium text-accent-ink">
                <Icon name="alert" className="size-3" />
                {t("legal.draftBadge")}
              </span>
            </div>

            <div className="mt-5 rounded-panel border border-accent/25 bg-accent-soft px-4 py-3.5">
              <p className="flex items-start gap-2 text-[13px] font-medium leading-relaxed text-pretty text-accent-ink">
                <Icon name="alert" className="mt-[2px] size-4 shrink-0" />
                <span className="min-w-0 text-balance">{t("legal.draftTitle")}</span>
              </p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-accent-ink/90">
                {t("legal.draftBody")}
              </p>
            </div>

            {!translated && (
              <p
                lang="en"
                className="mt-3 rounded-field border border-line bg-surface px-3.5 py-2.5 text-[12px] leading-relaxed text-ink-soft"
              >
                {t("legal.englishOnly")}
              </p>
            )}

            <Toc sections={document.sections} label={t("legal.contents")} mobile />

            <div className="mt-8">
              {document.sections.map((section, index) => (
                <section
                  key={section.id}
                  id={section.id}
                  aria-labelledby={`${section.id}-heading`}
                  className="mt-9 scroll-mt-28 border-t border-line pt-7 first:mt-0 first:border-0 first:pt-0"
                >
                  <h2
                    id={`${section.id}-heading`}
                    className="flex items-baseline gap-2.5 font-display text-[22px] leading-snug text-ink sm:text-[24px]"
                  >
                    <span
                      aria-hidden="true"
                      className="text-[13px] font-sans font-medium tabular-nums text-ink-faint"
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span>{section.heading}</span>
                  </h2>
                  <div className="mt-2">
                    {section.blocks.map((block, blockIndex) => (
                      <LegalBlockView
                        key={`${section.id}-${blockIndex}`}
                        block={block}
                        reviewLabel={t("legal.reviewFlag")}
                      />
                    ))}
                  </div>
                  <p className="mt-4">
                    <a
                      href="#content"
                      className="inline-flex items-center gap-1 text-[11.5px] text-ink-faint underline-offset-4 hover:text-ink hover:underline"
                    >
                      <Icon name="chevronRight" className="size-3 -rotate-90" />
                      {t("legal.top")}
                    </a>
                  </p>
                </section>
              ))}
            </div>

            <div className="mt-10 flex flex-col gap-2 border-t border-line pt-5 text-[12.5px] sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
              <Link href="/privacy" className="text-brand underline-offset-4 hover:underline">
                {t("legal.privacy")}
              </Link>
              <Link href="/terms" className="text-brand underline-offset-4 hover:underline">
                {t("legal.terms")}
              </Link>
              <Link href="/" className="text-ink-soft underline-offset-4 hover:underline">
                {t("legal.openApp")}
              </Link>
            </div>
          </article>

          <aside className="hidden lg:block">
            <div className="sticky top-24">
              <Toc sections={document.sections} label={t("legal.contents")} />
              <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-ink-faint">
                {t("legal.placeholderNote")}
              </p>
            </div>
          </aside>
        </div>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1120px] flex-col gap-2 px-4 py-6 text-[11.5px] leading-relaxed text-ink-faint sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>
            © {year} {PRODUCT_NAME} · {t("legal.footer")}
          </p>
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
  );
}

function LegalNavLink({
  href,
  label,
  active,
}: {
  href: string;
  label: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`rounded-field px-2.5 py-1.5 text-[12.5px] transition-colors ${
        active ? "bg-brand-soft font-medium text-brand" : "text-ink-soft hover:bg-sunken hover:text-ink"
      }`}
    >
      {label}
    </Link>
  );
}

function Toc({
  sections,
  label,
  mobile,
}: {
  sections: LegalDocument["sections"];
  label: string;
  mobile?: boolean;
}) {
  const list = (
    <ol className="space-y-1.5">
      {sections.map((section, index) => (
        <li key={section.id} className="flex gap-2 text-[12px] leading-snug">
          <span aria-hidden="true" className="tabular-nums text-ink-faint">
            {String(index + 1).padStart(2, "0")}
          </span>
          <a
            href={`#${section.id}`}
            className="text-ink-soft underline-offset-4 hover:text-ink hover:underline"
          >
            {section.heading}
          </a>
        </li>
      ))}
    </ol>
  );

  if (mobile) {
    return (
      <details className="mt-4 rounded-panel border border-line bg-surface px-4 py-3 lg:hidden">
        <summary className="cursor-pointer select-none text-[12.5px] font-medium text-ink-soft">
          {label}
        </summary>
        <nav aria-label={label} className="mt-3">
          {list}
        </nav>
      </details>
    );
  }

  return (
    <nav aria-label={label}>
      <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-faint">{label}</p>
      <div className="mt-2.5">{list}</div>
    </nav>
  );
}

/** A [bracketed] span is a business detail we do not have yet, not a fact. */
const PLACEHOLDER = /(\[[^\]\n]+\])/g;

function Text({ value }: { value: string }) {
  const parts = value.split(PLACEHOLDER);
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("[") && part.endsWith("]") ? (
          <span
            key={index}
            className="rounded-[3px] bg-accent-soft px-1 py-[1px] font-medium text-accent-ink"
          >
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function LegalBlockView({ block, reviewLabel }: { block: LegalBlock; reviewLabel: string }) {
  if (block.kind === "subheading") {
    return <h3 className="mt-5 text-[15px] font-medium leading-snug text-ink">{block.text}</h3>;
  }

  if (block.kind === "paragraph") {
    return (
      <p className="mt-2.5 text-[14px] leading-[1.75] text-ink-soft">
        <Text value={block.text} />
      </p>
    );
  }

  if (block.kind === "list") {
    return (
      <ul className="mt-3 list-disc space-y-2 ps-5 marker:text-line-strong">
        {block.items.map((item, index) => (
          <li key={index} className="ps-0.5 text-[14px] leading-[1.7] text-ink-soft">
            <Text value={item} />
          </li>
        ))}
      </ul>
    );
  }

  const warning = block.tone === "warning";
  return (
    <div
      className={`mt-4 rounded-field border px-4 py-3 ${
        warning
          ? "border-accent/30 bg-accent-soft text-accent-ink"
          : "border-line bg-paper text-ink-soft"
      }`}
    >
      {block.title && (
        <p
          className={`flex items-start gap-1.5 text-[12.5px] font-semibold ${
            warning ? "text-accent-ink" : "text-ink"
          }`}
        >
          <Icon name="alert" className="mt-[2px] size-3.5 shrink-0" />
          <span className="min-w-0">{block.title}</span>
        </p>
      )}
      <p className={`text-[12.5px] leading-[1.65] ${block.title ? "mt-1" : ""}`}>
        <Text value={block.text} />
      </p>
      {warning && (
        <p className="mt-1.5 text-[10.5px] font-medium uppercase tracking-wide text-accent-ink/80">
          {reviewLabel}
        </p>
      )}
    </div>
  );
}

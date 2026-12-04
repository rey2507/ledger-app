import Link from "next/link";
import { cn, TONE_STYLES } from "@/lib/format";
import { VERIFICATION_META, TX_META, type Tone, type TxType, type VerificationStatus } from "@/lib/domain";
import { formatMoney } from "@/lib/money";
import { getTranslator, type Locale } from "@/lib/i18n";
import { Icon, type IconName } from "./icons";

export function PageHeader({
  title,
  subtitle,
  actions,
  meta,
}: {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="font-display text-[32px] leading-[1.08] tracking-[-0.005em] text-ink sm:text-[36px]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-ink-soft">{subtitle}</p>
        )}
        {meta && <div className="mt-3">{meta}</div>}
      </div>
      {actions && <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  hint,
  actions,
  children,
  className,
  flush,
}: {
  title?: React.ReactNode;
  hint?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={cn("panel min-w-0 overflow-hidden", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0 flex-1">
            {title && <h2 className="text-[14px] font-medium text-ink">{title}</h2>}
            {hint && <p className="mt-0.5 text-[12px] leading-relaxed text-ink-faint">{hint}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("min-w-0", flush ? "" : "px-5 py-4")}>{children}</div>
    </section>
  );
}

export function Badge({
  tone = "neutral",
  children,
  dot,
  className,
}: {
  tone?: Tone;
  children: React.ReactNode;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-[2px] text-[11px] font-medium leading-[1.5]",
        TONE_STYLES[tone],
        className,
      )}
    >
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function VerificationBadge({
  status,
  locale,
}: {
  status: VerificationStatus;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  const meta = VERIFICATION_META[status] ?? VERIFICATION_META.unverified;
  return (
    <Badge tone={meta.tone} dot>
      {t(`verify.${status}`)}
    </Badge>
  );
}

const TYPE_TONE: Record<TxType, string> = {
  money_in: "bg-positive",
  income: "bg-positive/60",
  money_out: "bg-negative",
  expense: "bg-negative/60",
  credit_sale: "bg-accent",
  credit_purchase: "bg-accent/60",
  transfer: "bg-ink-faint",
  reversal: "bg-ink-faint",
};

export function TypeTag({ type, locale }: { type: TxType; locale: Locale }) {
  const t = getTranslator(locale);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] text-ink-soft">
      <span className={cn("size-1.5 shrink-0 rounded-full", TYPE_TONE[type])} />
      {t(`type.${type}`)}
    </span>
  );
}

export function DirectionalAmount({
  minor,
  type,
  locale,
  className,
}: {
  minor: number;
  type: TxType;
  locale: Locale;
  className?: string;
}) {
  const direction = TX_META[type]?.direction ?? "neutral";
  const prefix = direction === "in" ? "+" : direction === "out" ? "−" : "";
  return (
    <span
      className={cn(
        "nums tabular-nums",
        direction === "in" && "text-positive",
        direction === "out" && "text-negative",
        direction === "neutral" && "text-ink-soft",
        className,
      )}
    >
      {prefix}
      {formatMoney(minor, locale)}
    </span>
  );
}

export function Money({
  minor,
  locale,
  className,
  compact,
}: {
  minor: number;
  locale: Locale;
  className?: string;
  compact?: boolean;
}) {
  return <span className={cn("nums", className)}>{formatMoney(minor, locale, { decimals: !compact })}</span>;
}

export function EmptyState({
  icon = "transactions",
  title,
  body,
  action,
}: {
  icon?: IconName;
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <span className="grid size-11 place-items-center rounded-full border border-line bg-paper text-ink-faint">
        <Icon name={icon} className="size-5" />
      </span>
      <p className="mt-3 text-[14px] font-medium text-ink">{title}</p>
      {body && <p className="mt-1 max-w-[42ch] text-[12.5px] leading-relaxed text-ink-faint">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function StatStrip({
  items,
}: {
  items: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: Tone }[];
}) {
  return (
    <div className="panel grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="bg-surface px-5 py-4">
          <p className="text-[12px] text-ink-faint">{item.label}</p>
          <p
            className={cn(
              "mt-1 truncate font-display text-[22px] leading-[1.15] nums sm:text-[26px] lg:text-[28px]",
              item.tone === "positive" && "text-positive",
              item.tone === "negative" && "text-negative",
              (!item.tone || item.tone === "neutral") && "text-ink",
            )}
          >
            {item.value}
          </p>
          {item.note && <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{item.note}</p>}
        </div>
      ))}
    </div>
  );
}

export function KeyValue({
  items,
}: {
  items: { label: string; value: React.ReactNode; href?: string }[];
}) {
  return (
    <dl className="divide-y divide-line">
      {items.map((item) => (
        <div key={item.label} className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-3 py-2.5">
          <dt className="text-[12.5px] text-ink-faint">{item.label}</dt>
          <dd className="min-w-0 text-[13px] text-ink">
            {item.href ? (
              <Link href={item.href} className="underline decoration-line-strong underline-offset-2 hover:decoration-brand">
                {item.value}
              </Link>
            ) : (
              item.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function LinkButton({
  href,
  children,
  variant = "secondary",
  icon,
}: {
  href: string;
  children: React.ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  icon?: IconName;
}) {
  return (
    <Link href={href} className={cn(variant === "primary" ? "btn-primary" : variant === "ghost" ? "btn-ghost" : "btn-secondary")}>
      {icon && <Icon name={icon} className="size-4" />}
      {children}
    </Link>
  );
}

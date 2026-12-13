import Link from "next/link";
import { cn, TONE_STYLES } from "@/lib/format";
import {
  VERIFICATION_META,
  TX_META,
  type Tone,
  type TxType,
  type VerificationStatus,
} from "@/lib/domain";
import { formatMoney } from "@/lib/money";
import { getTranslator, type Locale } from "@/lib/i18n";
import { Icon, type IconName } from "./icons";

export function PageHeader({
  title,
  subtitle,
  actions,
  meta,
  eyebrow,
}: {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
  eyebrow?: string;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-1.5">{eyebrow}</p>}
        <h1 className="font-display text-[29px] leading-[1.1] tracking-[-0.01em] text-ink sm:text-[34px]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1.5 max-w-[62ch] text-[13px] leading-relaxed text-ink-soft">{subtitle}</p>
        )}
        {meta && <div className="mt-3">{meta}</div>}
      </div>
      {actions && (
        <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">{actions}</div>
      )}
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
            {title && <h2 className="text-[13.5px] font-medium tracking-[-0.005em] text-ink">{title}</h2>}
            {hint && <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">{hint}</p>}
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
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-[2px] text-[10.5px] font-medium leading-[1.6]",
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
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink-soft">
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
        "money",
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
  return (
    <span className={cn("money", className)}>
      {formatMoney(minor, locale, { decimals: !compact })}
    </span>
  );
}

/**
 * One figure with a name, an amount and — when the number could be mistaken for
 * another kind of money — a line that says exactly what it is.
 */
export function SummaryFigure({
  label,
  value,
  note,
  tone,
  size = "md",
  className,
}: {
  label: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  tone?: Tone;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-[11.5px] font-medium text-ink-faint">{label}</p>
      <p
        className={cn(
          "money mt-1 leading-[1.1]",
          size === "xl" && "text-[30px] sm:text-[36px]",
          size === "lg" && "text-[24px] sm:text-[27px]",
          size === "md" && "text-[19px]",
          size === "sm" && "text-[15px]",
          (!tone || tone === "neutral" || tone === "info") && "text-ink",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-negative",
          tone === "warning" && "text-accent-ink",
        )}
      >
        {value}
      </p>
      {note && <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">{note}</p>}
    </div>
  );
}

const NOTICE_TONE: Record<Tone, { frame: string; icon: string; iconName: IconName }> = {
  neutral: { frame: "border-line bg-paper/70 text-ink-soft", icon: "text-ink-faint", iconName: "alert" },
  info: { frame: "border-brand/20 bg-brand-soft text-brand", icon: "text-brand", iconName: "spark" },
  positive: {
    frame: "border-positive/25 bg-positive-soft text-positive",
    icon: "text-positive",
    iconName: "check",
  },
  negative: {
    frame: "border-negative/25 bg-negative-soft text-negative",
    icon: "text-negative",
    iconName: "alert",
  },
  warning: {
    frame: "border-accent/30 bg-accent-soft text-accent-ink",
    icon: "text-accent-ink",
    iconName: "alert",
  },
};

/** A sentence the reader must not miss: a state, a warning, or a result. */
export function Notice({
  tone = "neutral",
  title,
  children,
  icon,
  className,
}: {
  tone?: Tone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  icon?: IconName;
  className?: string;
}) {
  const meta = NOTICE_TONE[tone];
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-field border px-3.5 py-3 text-[12px] leading-relaxed",
        meta.frame,
        className,
      )}
    >
      <Icon name={icon ?? meta.iconName} className={cn("mt-[1px] size-4 shrink-0", meta.icon)} />
      <div className="min-w-0">
        {title && <p className="font-medium">{title}</p>}
        {children && (
          <div className={cn(title ? "mt-0.5" : undefined, "text-[11.5px] leading-relaxed")}>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The state of a recorded entry, in words a shopkeeper would use.
 *
 * The ledger distinguishes a claim from a confirmed movement. This component
 * keeps that distinction visible: an unverified entry is never dressed as a
 * payment that happened.
 */
export function TransactionState({
  status,
  verification,
  locale,
}: {
  status: string;
  verification: VerificationStatus;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  if (status === "reversed" || verification === "reversed") {
    return (
      <Badge tone="negative" dot>
        {t("status.reversed")}
      </Badge>
    );
  }
  return <VerificationBadge status={verification} locale={locale} />;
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
      <span className="grid size-12 place-items-center rounded-2xl border border-line bg-brand-soft/60 text-brand">
        <Icon name={icon} className="size-5" />
      </span>
      <p className="mt-3.5 text-[14px] font-medium text-ink">{title}</p>
      {body && (
        <p className="mt-1 max-w-[42ch] text-[12px] leading-relaxed text-ink-faint">{body}</p>
      )}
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
    <div className="panel grid grid-cols-2 gap-px overflow-hidden bg-line">
      {items.map((item) => (
        <div key={item.label} className="bg-surface px-5 py-4">
          <p className="text-[11.5px] font-medium text-ink-faint">{item.label}</p>
          <p
            className={cn(
              "money mt-1 truncate text-[22px] leading-[1.15] sm:text-[25px]",
              item.tone === "positive" && "text-positive",
              item.tone === "negative" && "text-negative",
              item.tone === "warning" && "text-accent-ink",
              (!item.tone || item.tone === "neutral" || item.tone === "info") && "text-ink",
            )}
          >
            {item.value}
          </p>
          {item.note && (
            <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">{item.note}</p>
          )}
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
        <div key={item.label} className="grid grid-cols-[minmax(0,132px)_minmax(0,1fr)] gap-3 py-2.5">
          <dt className="text-[12px] text-ink-faint">{item.label}</dt>
          <dd className="min-w-0 break-words text-[12.5px] text-ink">
            {item.href ? (
              <Link
                href={item.href}
                className="underline decoration-line-strong underline-offset-2 hover:decoration-brand"
              >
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
    <Link
      href={href}
      className={cn(
        variant === "primary" ? "btn-primary" : variant === "ghost" ? "btn-ghost" : "btn-secondary",
      )}
    >
      {icon && <Icon name={icon} className="size-4" />}
      {children}
    </Link>
  );
}

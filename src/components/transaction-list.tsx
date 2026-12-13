import Link from "next/link";
import { cn } from "@/lib/format";
import { formatDate, getTranslator, type Locale } from "@/lib/i18n";
import { METHOD_LABELS, TX_META, isCreditType, type PaymentMethod, type TxType } from "@/lib/domain";
import { formatMoney } from "@/lib/money";
import type { TxListRow } from "@/lib/queries/transactions";
import { Icon, type IconName } from "./icons";
import { TransactionState } from "./ui";

function directionOf(type: TxType) {
  return TX_META[type]?.direction ?? "neutral";
}

function amountText(row: TxListRow, locale: Locale) {
  const direction = directionOf(row.type);
  return `${direction === "in" ? "+" : direction === "out" ? "−" : ""}${formatMoney(row.amount_minor, locale)}`;
}

function directionIcon(type: TxType): IconName {
  const direction = directionOf(type);
  if (direction === "in") return "moneyIn";
  if (direction === "out") return "moneyOut";
  return type === "transfer" ? "transfer" : "reverse";
}

/**
 * One movement in a list.
 *
 * A tap-sized row with the amount on the reading edge, the person and date
 * underneath, and the evidence state visible without opening anything. The
 * state badge is the same component everywhere, so an unverified entry can
 * never look like a confirmed payment on one screen and not another.
 */
export function TransactionRow({
  row,
  locale,
}: {
  row: TxListRow;
  locale: Locale;
  showType?: boolean;
  showAccount?: boolean;
}) {
  const t = getTranslator(locale);
  const direction = directionOf(row.type);
  const method = row.method ? (METHOD_LABELS[row.method as PaymentMethod] ?? row.method) : null;
  const due = isCreditType(row.type) && row.due_date ? row.due_date : null;

  return (
    <Link
      href={`/transactions/${row.id}`}
      className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-paper/50 active:bg-paper/70 sm:px-5"
    >
      <span
        className={cn(
          "mt-0.5 grid size-9 shrink-0 place-items-center rounded-full",
          direction === "in" && "bg-positive-soft text-positive",
          direction === "out" && "bg-negative-soft text-negative",
          direction === "neutral" && "bg-sunken text-ink-soft",
        )}
      >
        <Icon name={directionIcon(row.type)} className="size-[17px]" />
      </span>

      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "truncate text-[13.5px] font-medium leading-snug text-ink",
            row.status === "reversed" && "text-ink-faint line-through decoration-line-strong",
          )}
        >
          {row.description}
        </p>
        <p className="mt-0.5 truncate text-[11.5px] text-ink-faint">
          {row.party_name ?? row.category_name ?? t(`type.${row.type}`)}
          <span aria-hidden="true"> · </span>
          {formatDate(row.business_date, locale, "short")}
          {method ? ` · ${method}` : ""}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <TransactionState
            status={row.status}
            verification={row.verification_status}
            locale={locale}
          />
          {row.status === "reversed" && (
            <span className="rounded-full border border-line bg-surface px-2 py-[2px] text-[10.5px] text-ink-soft">
              {t(`type.${row.type}`)}
            </span>
          )}
        </div>
      </div>

      <div className="shrink-0 text-end">
        <p
          className={cn(
            "money whitespace-nowrap text-[13.5px] font-medium",
            direction === "in" && "text-positive",
            direction === "out" && "text-negative",
            direction === "neutral" && "text-ink-soft",
            row.status === "reversed" && "text-ink-faint",
          )}
        >
          {amountText(row, locale)}
        </p>
        {due ? (
          <p className="mt-0.5 whitespace-nowrap text-[10.5px] text-accent-ink">
            {t("tx.dueShort", { date: formatDate(due, locale, "short") })}
          </p>
        ) : row.account_name ? (
          <p className="mt-0.5 truncate text-[10.5px] text-ink-faint">{row.account_name}</p>
        ) : null}
      </div>
    </Link>
  );
}

/**
 * Rows, one under the other, at every width. The account name and the evidence
 * state travel with each row, so nothing needs a wider screen to be read.
 */
export function TransactionList({
  rows,
  locale,
  showType = true,
  showAccount = true,
}: {
  rows: TxListRow[];
  locale: Locale;
  showType?: boolean;
  showAccount?: boolean;
}) {
  return (
    <ul className="divide-y divide-line">
      {rows.map((row) => (
        <li key={row.id}>
          <TransactionRow row={row} locale={locale} showType={showType} showAccount={showAccount} />
        </li>
      ))}
    </ul>
  );
}

import Link from "next/link";
import { cn } from "@/lib/format";
import { formatDate, getTranslator, type Locale } from "@/lib/i18n";
import { METHOD_LABELS, TX_META, type PaymentMethod, type TxType } from "@/lib/domain";
import { formatMoney } from "@/lib/money";
import type { TxListRow } from "@/lib/queries/transactions";
import { Icon } from "./icons";
import { TypeTag, VerificationBadge } from "./ui";

function directionOf(type: TxType) {
  return TX_META[type]?.direction ?? "neutral";
}

function amountText(row: TxListRow, locale: Locale) {
  const direction = directionOf(row.type);
  return `${direction === "in" ? "+" : direction === "out" ? "−" : ""}${formatMoney(row.amount_minor, locale)}`;
}

/**
 * Phone: stacked cards, one movement per line, amount aligned right.
 * Tablet: compact table (date, details, amount, verification).
 * Desktop: full ledger table with type and account.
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
  const t = getTranslator(locale);

  return (
    <>
      <ul className="divide-y divide-line md:hidden">
        {rows.map((row) => {
          const direction = directionOf(row.type);
          const method = row.method ? (METHOD_LABELS[row.method as PaymentMethod] ?? row.method) : null;
          return (
            <li key={row.id} className="relative">
              <Link
                href={`/transactions/${row.id}`}
                className="flex items-start gap-3 px-4 py-3 transition-colors active:bg-paper"
              >
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      "truncate text-[13.5px] font-medium text-ink",
                      row.status === "reversed" && "text-ink-faint",
                    )}
                  >
                    {row.description}
                  </p>
                  <p className="mt-0.5 truncate text-[11.5px] text-ink-faint">
                    {formatDate(row.business_date, locale, "short")}
                    {row.party_name ? `, ${row.party_name}` : row.category_name ? `, ${row.category_name}` : ""}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {showType && <TypeTag type={row.type} locale={locale} />}
                    <VerificationBadge status={row.verification_status} locale={locale} />
                  </div>
                </div>
                <div className="shrink-0 text-end">
                  <p
                    className={cn(
                      "nums whitespace-nowrap text-[13.5px] font-medium",
                      direction === "in" && "text-positive",
                      direction === "out" && "text-negative",
                      direction === "neutral" && "text-ink-soft",
                    )}
                  >
                    {amountText(row, locale)}
                  </p>
                  <p className="mt-0.5 truncate text-[10.5px] text-ink-faint">
                    {method ?? row.account_name ?? "INR"}
                  </p>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>

      <div className="@container hidden w-full overflow-x-auto md:block">
        <table className="rule-table w-full min-w-[440px] table-fixed">
          <thead>
            <tr>
              <th scope="col" className="w-[92px]">
                {t("tx.column.date")}
              </th>
              <th scope="col">{t("tx.column.details")}</th>
              {showType && (
                <th scope="col" className="hidden w-[140px] @4xl:table-cell">
                  {t("tx.column.type")}
                </th>
              )}
              {showAccount && (
                <th scope="col" className="hidden w-[150px] @4xl:table-cell">
                  {t("tx.column.account")}
                </th>
              )}
              <th scope="col" className="w-[124px] text-end">
                {t("tx.column.amount")}
              </th>
                              <th scope="col" className="w-[118px]">
                  {t("tx.column.status")}
                </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const meta = TX_META[row.type];
              const direction = directionOf(row.type);
              const method = row.method
                ? (METHOD_LABELS[row.method as PaymentMethod] ?? row.method)
                : null;
              return (
                <tr key={row.id} className="relative">
                  <td className="align-top">
                    <span className="block whitespace-nowrap text-[12.5px] text-ink-soft">
                      {formatDate(row.business_date, locale, "short")}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-ink-faint">
                      {row.occurred_at.slice(11, 16)}
                    </span>
                  </td>
                  <td className="min-w-0">
                    <Link
                      href={`/transactions/${row.id}`}
                      className={cn(
                        "block truncate text-[13.5px] font-medium text-ink after:absolute after:inset-0 after:content-['']",
                        row.status === "reversed" && "text-ink-faint",
                      )}
                    >
                      {row.description}
                    </Link>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-faint">
                      {row.party_name ? (
                        <span className="truncate">{row.party_name}</span>
                      ) : row.category_name ? (
                        <span className="truncate">{row.category_name}</span>
                      ) : null}
                      {row.reference_no && (
                        <span className="border-s border-line ps-2 font-mono text-[10.5px] tracking-tight">
                          {row.reference_no}
                        </span>
                      )}
                    </span>
                  </td>
                  {showType && (
                    <td className="hidden whitespace-nowrap text-[12.5px] text-ink-soft @4xl:table-cell">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            direction === "in" && "bg-positive",
                            direction === "out" && "bg-negative",
                            direction === "neutral" && "bg-accent",
                          )}
                        />
                        {meta ? t(`type.${row.type}`) : row.type}
                      </span>
                    </td>
                  )}
                  {showAccount && (
                    <td className="hidden text-[12.5px] text-ink-soft @4xl:table-cell">
                      <span className="block truncate">
                        {row.type === "transfer"
                          ? `${row.account_name ?? ""} → ${row.counter_account_name ?? ""}`
                          : (row.account_name ?? "—")}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-ink-faint">{method ?? ""}</span>
                    </td>
                  )}
                  <td className="text-end align-top">
                    <span
                      className={cn(
                        "nums whitespace-nowrap text-[13px] font-medium",
                        direction === "in" && "text-positive",
                        direction === "out" && "text-negative",
                        direction === "neutral" && "text-ink-soft",
                      )}
                    >
                      {amountText(row, locale)}
                    </span>
                    <span className="mt-0.5 block text-[10.5px] text-ink-faint">
                      {method ?? "INR"}
                    </span>
                  </td>
                  <td>
                    <div className="flex flex-col items-start gap-1">
                      <VerificationBadge status={row.verification_status} locale={locale} />
                      {row.status === "reversed" && (
                        <span className="text-[10.5px] text-ink-faint">{t("status.reversed")}</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

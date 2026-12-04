import Link from "next/link";
import { getTranslator, formatDate, type Locale } from "@/lib/i18n";
import { METHOD_LABELS, TX_META, type PaymentMethod } from "@/lib/domain";
import type { TxListRow } from "@/lib/queries/transactions";
import { cn } from "@/lib/format";
import { VerificationBadge } from "./ui";

export function TransactionTable({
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
    <div className="w-full overflow-x-auto">
      <table className="rule-table min-w-[640px]">
        <thead>
          <tr>
            <th scope="col" className="w-[104px]">
              {t("tx.column.date")}
            </th>
            <th scope="col">{t("tx.column.details")}</th>
            {showType && (
              <th scope="col" className="w-[150px]">
                {t("tx.column.type")}
              </th>
            )}
            {showAccount && (
              <th scope="col" className="hidden w-[160px] md:table-cell">
                {t("tx.column.account")}
              </th>
            )}
            <th scope="col" className="w-[136px] text-end">
              {t("tx.column.amount")}
            </th>
            <th scope="col" className="hidden w-[132px] lg:table-cell">
              {t("tx.column.status")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const meta = TX_META[row.type];
            const direction = meta?.direction ?? "neutral";
            const method = row.method ? (METHOD_LABELS[row.method as PaymentMethod] ?? row.method) : null;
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
                    {row.party_name && <span className="truncate">{row.party_name}</span>}
                    {!row.party_name && row.category_name && <span>{row.category_name}</span>}
                    {row.reference_no && (
                      <span className="border-s border-line ps-2 font-mono text-[10.5px] tracking-tight">
                        {row.reference_no}
                      </span>
                    )}
                  </span>
                </td>
                {showType && (
                  <td className="whitespace-nowrap text-[12.5px] text-ink-soft">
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
                    <span className="mt-0.5 block text-[11px] text-ink-faint md:hidden">
                      {method ?? ""}
                    </span>
                  </td>
                )}
                {showAccount && (
                  <td className="hidden text-[12.5px] text-ink-soft md:table-cell">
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
                      "nums whitespace-nowrap text-[13.5px] font-medium",
                      direction === "in" && "text-positive",
                      direction === "out" && "text-negative",
                      direction === "neutral" && "text-ink-soft",
                    )}
                  >
                    {direction === "in" ? "+" : direction === "out" ? "−" : ""}
                    {new Intl.NumberFormat("en-IN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    }).format(row.amount_minor / 100)}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-ink-faint">INR</span>
                </td>
                <td className="hidden lg:table-cell">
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
  );
}

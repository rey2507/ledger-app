import type { ReviewReason } from "@/lib/acquisition/types";
import { cn } from "@/lib/format";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

/**
 * What the engine was unsure about, in plain words.
 *
 * The codes come from the stored item, so a review card always shows why it is
 * there — even months later, when the person who fetched it has forgotten.
 */
export function ReasonList({
  reasons,
  locale,
  className,
}: {
  reasons: ReviewReason[];
  locale: Locale;
  className?: string;
}) {
  const t = getTranslator(locale);
  if (reasons.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-1.5", className)}>
      {reasons.map((reason) => (
        <li
          key={reason}
          className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10.5px] text-ink-soft"
        >
          {t(`sources.reason.${reason}` as DictKey)}
        </li>
      ))}
    </ul>
  );
}

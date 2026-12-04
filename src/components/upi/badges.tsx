import { Badge } from "@/components/ui";
import { getTranslator, type Locale } from "@/lib/i18n";
import type { PaymentRequestStatus, RequestEvidence } from "@/lib/upi/types";

const STATUS_TONE: Record<PaymentRequestStatus, "neutral" | "positive" | "warning" | "info"> = {
  awaiting: "warning",
  partially_paid: "info",
  paid: "positive",
  cancelled: "neutral",
  expired: "neutral",
};

const EVIDENCE_TONE: Record<RequestEvidence, "neutral" | "positive" | "warning"> = {
  awaiting: "neutral",
  recorded_unverified: "warning",
  verified: "positive",
  mixed: "warning",
};

export function RequestStatusBadge({
  status,
  locale,
}: {
  status: PaymentRequestStatus;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  return (
    <Badge tone={STATUS_TONE[status] ?? "neutral"} dot>
      {t(`upi.status.${status}`)}
    </Badge>
  );
}

export function RequestEvidenceBadge({
  evidence,
  locale,
}: {
  evidence: RequestEvidence;
  locale: Locale;
}) {
  const t = getTranslator(locale);
  return (
    <span title={t("upi.evidence.hint")}>
      <Badge tone={EVIDENCE_TONE[evidence] ?? "neutral"}>
        {t(`upi.evidence.${evidence}`)}
      </Badge>
    </span>
  );
}

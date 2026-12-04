import { notFound } from "next/navigation";
import { QrCode } from "@/components/upi/qr-code";
import { formatDate, getTranslator } from "@/lib/i18n";
import { formatMoney } from "@/lib/money";
import { publicPaymentRequest } from "@/lib/upi/service";
import { UPI_APPS, buildUpiIntent, buildUpiUri } from "@/lib/upi/upi";

/**
 * A public, unauthenticated payment request page.
 *
 * It is reachable only with the request's random share token and shows only
 * what a payer needs. There is no session, no account data, no ledger data and
 * nothing to submit: the customer pays in their own UPI app.
 */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Payment request",
  robots: { index: false, follow: false },
};

export default async function PayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const request = await publicPaymentRequest(token);
  if (!request) notFound();

  const t = getTranslator("en");
  const outstanding = Math.max(Number(request.amount_minor) - Number(request.settled_minor), 0);
  const payable =
    outstanding > 0 &&
    request.status !== "paid" &&
    request.status !== "cancelled" &&
    request.status !== "expired";

  const target = {
    vpa: request.upi_id,
    payeeName: request.payee_name,
    amountMinor: payable ? outstanding : undefined,
    reference: request.ref,
    note: request.description,
  };
  const upiUri = buildUpiUri(target);
  const apps = UPI_APPS.map((app) => ({ app, href: buildUpiIntent(target, app.packageName) })).filter(
    (entry): entry is { app: (typeof UPI_APPS)[number]; href: string } => Boolean(entry.href),
  );

  return (
    <main className="min-h-screen bg-paper px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-[430px] space-y-3">
        <div className="panel overflow-hidden">
          <div className="border-b border-line px-5 py-4 text-center">
            <p className="text-[10.5px] uppercase tracking-[0.14em] text-ink-faint">
              {t("upi.pay.requestFrom")}
            </p>
            <h1 className="mt-1 font-display text-[24px] leading-tight text-ink">
              {request.business_name}
            </h1>
            <p className="mt-1 text-[11.5px] text-ink-faint">
              {request.payee_name} · <span className="font-mono">{request.upi_id}</span>
            </p>
          </div>

          <div className="px-5 py-5 text-center">
            <p className="nums font-display text-[34px] leading-none text-ink">
              {formatMoney(outstanding > 0 ? outstanding : Number(request.amount_minor))}
            </p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
              {request.description}
            </p>
            <p className="mt-1 font-mono text-[11px] text-ink-faint">{request.ref}</p>

            {payable ? (
              <>
                <div className="mx-auto mt-4 w-full max-w-[240px] rounded-field border border-line bg-white p-2">
                  <QrCode value={upiUri} label={t("upi.pay.qrLabel")} className="w-full" />
                </div>
                <p className="mt-2 text-[11px] text-ink-faint">{t("upi.pay.scanHint")}</p>

                <div className="mt-4 grid gap-1.5 text-start">
                  {apps.map(({ app, href }) => (
                    <a key={app.id} href={href} className="btn-secondary h-10 justify-center">
                      {t("upi.pay.openApp", { app: app.label })}
                    </a>
                  ))}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
                  {t("upi.pay.appsHint")}
                </p>
              </>
            ) : (
              <p className="mt-4 rounded-field border border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
                {request.status === "paid"
                  ? t("upi.pay.paid")
                  : request.status === "cancelled"
                    ? t("upi.pay.cancelled")
                    : t("upi.pay.expired")}
              </p>
            )}

            {request.note && (
              <p className="mt-3 text-[11.5px] leading-relaxed text-ink-soft">{request.note}</p>
            )}

            <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-ink-faint">
              {t("upi.pay.notGateway")}
            </p>
          </div>
        </div>

        <p className="text-center text-[10.5px] leading-relaxed text-ink-faint">
          {t("upi.pay.validUntil", {
            date: formatDate(request.expires_at, "en", "medium"),
          })}
        </p>
      </div>
    </main>
  );
}

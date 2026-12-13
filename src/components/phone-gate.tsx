import { headers } from "next/headers";
import { HomeLogo } from "./home-logo";
import { QrCode } from "./upi/qr-code";
import { PRODUCT_NAME } from "@/lib/brand";
import { getTranslator } from "@/lib/i18n";
import { getLocale } from "@/lib/workspace";

/**
 * Phone-only gate.
 *
 * The product is built for phones only for now, so a wide screen gets one calm
 * page that says so and offers a code to open the same address on a phone.
 * It is CSS-only: the app below is hidden at the same width, so there is no
 * flash of the app and no client JavaScript on this page.
 *
 * TEMPORARY. When the computer version ships, delete this file and the two
 * lines in src/app/layout.tsx that use it. The breakpoint lives here and
 * nowhere else.
 */
export async function PhoneGate() {
  const t = getTranslator(await getLocale());
  const requestHeaders = await headers();
  // Behind the preview proxy the request carries the public hostname here; the
  // plain Host header is the proxy's own address and a phone cannot reach it.
  const forwardedHost = requestHeaders.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || requestHeaders.get("host") || "";
  const hostname = host.replace(/:\d+$/, "");
  const isPrivate = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
    hostname,
  );
  // A private address has no certificate, so the phone needs plain HTTP; a
  // public one is always served over HTTPS.
  const proto =
    requestHeaders.get("x-forwarded-proto")?.split(",")[0]?.trim() || (isPrivate ? "http" : "https");
  const address = host ? `${proto}://${host}` : "";

  return (
    <div
      className="hidden min-[900px]:grid min-h-dvh place-items-center bg-paper px-6 py-10"
    >
      <main className="w-full max-w-[420px] text-center">
        <HomeLogo
          label={t("nav.goHome")}
          className="inline-flex items-center justify-center gap-2.5"
          markClassName="size-9"
        >
          <p className="font-display text-[20px] leading-tight text-ink">{PRODUCT_NAME}</p>
        </HomeLogo>

        <h1 className="mt-6 font-display text-[26px] leading-tight tracking-[-0.01em] text-ink">
          This app is for phones
        </h1>
        <p className="mx-auto mt-2 max-w-[36ch] text-[13px] leading-relaxed text-ink-soft">
          Open {PRODUCT_NAME} on your phone to see and record your ledger.
        </p>

        {address && (
          <div className="panel mx-auto mt-6 w-[212px] p-3">
            <QrCode
              value={address}
              label={`Code to open ${PRODUCT_NAME} on a phone: ${address}`}
              className="block h-auto w-full"
            />
          </div>
        )}

        <p className="mt-4 text-[12px] leading-relaxed text-ink-faint">
          Scan the code with your phone camera.
        </p>
        {address && (
          <p className="mt-1 break-all text-[11.5px] text-ink-faint">{address}</p>
        )}

        <p className="mx-auto mt-8 max-w-[34ch] text-[11.5px] leading-relaxed text-ink-faint">
          The computer version is not ready yet.
        </p>
      </main>
    </div>
  );
}

import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Instrument_Serif, Mukta } from "next/font/google";
import "./globals.css";
import { getLocale, getTheme } from "@/lib/workspace";
import { localeDir } from "@/lib/i18n/config";
import { PRODUCT_NAME } from "@/lib/brand";
import { RegisterServiceWorker } from "@/components/pwa-register";
import { PhoneGate } from "@/components/phone-gate";

const sans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-instrument",
  display: "swap",
});

const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-editorial",
  display: "swap",
});

const mukta = Mukta({
  subsets: ["devanagari", "latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mukta",
  display: "swap",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f5f0" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1512" },
  ],
};

export const metadata: Metadata = {
  title: {
    default: `${PRODUCT_NAME} — Business ledger`,
    template: `%s · ${PRODUCT_NAME}`,
  },
  description:
    "A business ledger that understands you: record, verify and understand every rupee that moves.",
  // The installable app shell. /manifest.webmanifest itself comes from
  // src/app/manifest.ts, which Next.js links automatically.
  applicationName: PRODUCT_NAME,
  icons: {
    icon: [
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/favicon-48.png", sizes: "48x48", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "Ledger",
    statusBarStyle: "default",
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const theme = await getTheme();
  return (
    <html
      lang={locale}
      dir={localeDir(locale)}
      data-theme={theme}
      className={`${sans.variable} ${serif.variable} ${mukta.variable}`}
    >
      <body>
        <RegisterServiceWorker />
        {/* Phone-only for now: a wide screen hides the app and shows the gate.
            Remove this wrapper and <PhoneGate /> when the computer version ships. */}
        <div className="min-[900px]:hidden">{children}</div>
        <PhoneGate />
      </body>
    </html>
  );
}

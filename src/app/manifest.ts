import type { MetadataRoute } from "next";
import { PRODUCT_NAME } from "@/lib/brand";

/**
 * Served by Next.js at /manifest.webmanifest with the correct
 * `application/manifest+json` content type, and linked from every page by the
 * file convention.
 *
 * Colours mirror the app shell in globals.css: --color-paper is the page
 * background and the same value the light `themeColor` in the root viewport
 * already uses, so the splash screen and the first painted frame match.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: PRODUCT_NAME,
    short_name: "Ledger",
    description:
      "A business ledger that understands you: record, verify and understand every rupee that moves.",
    lang: "en",
    dir: "ltr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f3f5f0",
    theme_color: "#f3f5f0",
    prefer_related_applications: false,
    // Android's share sheet can send a payment link, a QR image, a PDF invoice or
    // a receipt straight to Ledger. The POST is read by /share, which authenticates
    // the session first; a share never posts a transaction on its own.
    share_target: {
      action: "/share/receive",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          { name: "shared", accept: ["image/*", "application/pdf", "text/plain"] },
        ],
      },
    },
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

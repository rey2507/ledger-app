"use client";

import { useEffect } from "react";

/**
 * Registers /sw.js once the page has loaded.
 *
 * Registration is skipped outside a secure context (HTTPS or localhost), which
 * is exactly when browsers refuse to register at all, so a plain-HTTP LAN test
 * degrades to a normal website instead of logging an avoidable error.
 */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;

    const register = () => {
      // `updateViaCache: "none"` makes the browser fetch /sw.js from the network
      // on every update check. Without it an existing installation can keep the
      // old worker (and its old cache list) long after a release.
      void navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .catch((error: unknown) => {
          console.warn("[pwa] service worker registration failed", error);
        });
    };

    if (document.readyState === "complete") {
      register();
      return;
    }

    window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);

  return null;
}

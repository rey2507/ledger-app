/**
 * Browser feature checks for the Sources page.
 *
 * The registry says what this build ships. It cannot say what this phone or this
 * browser supports, so these questions are answered here, from the browser's own
 * features, and never from a constant.
 *
 * This file has no React and no dictionary: the page decides what to show, and
 * the answer can be checked without a browser by setting the globals.
 */

export type GatedSource = "folder" | "contacts" | "sms" | "upi_qr";

const ANDROID = /android/i;

interface DeviceGlobals {
  showDirectoryPicker?: unknown;
  BarcodeDetector?: unknown;
  navigator?: {
    userAgent?: string;
    contacts?: { select?: unknown };
    mediaDevices?: { getUserMedia?: unknown };
  };
}

export function browserSupports(source: GatedSource): boolean {
  const scope = globalThis as DeviceGlobals;
  const nav = scope.navigator;
  const android = ANDROID.test(nav?.userAgent ?? "");

  switch (source) {
    case "folder":
      return typeof scope.showDirectoryPicker === "function";
    case "contacts":
      return typeof nav?.contacts?.select === "function" && android;
    case "sms":
      // The web app never reads SMS; only the paired Android app does. Pasting a
      // message works in any browser, so this answer limits one path.
      return android;
    case "upi_qr":
      // A QR image decodes in any browser. Only the live camera needs a detector.
      return (
        typeof scope.BarcodeDetector === "function" &&
        typeof nav?.mediaDevices?.getUserMedia === "function"
      );
  }
}

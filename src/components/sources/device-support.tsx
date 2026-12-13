"use client";

import { useEffect, useState } from "react";
import { browserSupports, type GatedSource } from "@/lib/acquisition/device";
import type { AcquisitionSourceType } from "@/lib/acquisition/types";
import { getTranslator, type DictKey, type Locale } from "@/lib/i18n";

/**
 * What this browser can actually do.
 *
 * The registry says what this build ships; it cannot say what this phone or this
 * browser supports. So a source that needs a browser feature is checked in the
 * browser (see `browserSupports`), and its row says in words what the device
 * needs when the check fails.
 *
 * Nothing is claimed before the check runs. The server renders no requirement
 * line and no action, and the browser adds them after mount, so a capability is
 * never painted and then withdrawn.
 */

interface Gate {
  /** True when a failed check means the source cannot be used here at all. */
  blocking: boolean;
  /** What the device needs, in words. */
  needs: DictKey;
}

const GATES: Record<GatedSource, Gate> = {
  folder: {
    blocking: true,
    needs: "sources.device.folder",
  },
  contacts: {
    blocking: true,
    needs: "sources.device.contacts",
  },
  sms: {
    blocking: false,
    needs: "sources.device.sms",
  },
  upi_qr: {
    blocking: false,
    needs: "sources.device.qr",
  },
};

function gateOf(type: AcquisitionSourceType): Gate | null {
  return (GATES as Partial<Record<AcquisitionSourceType, Gate>>)[type] ?? null;
}

export type DeviceSupport = "unknown" | "works" | "limited" | "blocked";

export function useDeviceSupport(type: AcquisitionSourceType): DeviceSupport {
  const gate = gateOf(type);
  const [support, setSupport] = useState<DeviceSupport>(gate ? "unknown" : "works");

  useEffect(() => {
    if (!gate) {
      setSupport("works");
      return;
    }
    let runs = false;
    try {
      runs = browserSupports(type as GatedSource);
    } catch {
      runs = false;
    }
    setSupport(runs ? "works" : gate.blocking ? "blocked" : "limited");
  }, [gate, type]);

  return support;
}

/**
 * Shows the action only when the browser can use the source. A blocking source
 * shows the fallback instead; nothing is shown until the check has run.
 */
export function DeviceGate({
  type,
  children,
  fallback = null,
}: {
  type: AcquisitionSourceType;
  children?: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const support = useDeviceSupport(type);
  if (support === "unknown") return null;
  if (support === "blocked") return <>{fallback}</>;
  return <>{children}</>;
}

/**
 * One quiet sentence about what this device needs. It states a requirement, not
 * a failure, and it disappears on a device that meets it.
 */
export function DeviceRequirement({
  type,
  locale,
  className,
}: {
  type: AcquisitionSourceType;
  locale: Locale;
  className?: string;
}) {
  const support = useDeviceSupport(type);
  const gate = gateOf(type);
  if (!gate || support === "unknown" || support === "works") return null;
  const t = getTranslator(locale);
  return (
    <span
      className={["block text-[11.5px] leading-[1.5] text-ink-soft", className]
        .filter(Boolean)
        .join(" ")}
    >
      {t(gate.needs)}
    </span>
  );
}

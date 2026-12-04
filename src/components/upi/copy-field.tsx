"use client";

import { useState } from "react";

/** A read-only value with a copy button, for links and UPI URIs. */
export function CopyField({
  label,
  value,
  hint,
  copyLabel,
  copiedLabel,
}: {
  label: string;
  value: string;
  hint?: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="min-w-0">
      <label className="label">{label}</label>
      <div className="flex items-center gap-2">
        <input
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="field nums min-w-0 text-[12px]"
        />
        <button type="button" onClick={copy} className="btn-secondary h-9 shrink-0">
          {copied ? copiedLabel : copyLabel}
        </button>
      </div>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

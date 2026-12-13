"use client";

import { useState } from "react";
import { cn } from "@/lib/format";

/**
 * A password input with an accessible show/hide control.
 *
 * The control is a real button with a visible label, so it works with a screen
 * reader, a keyboard and a touch screen. It never changes the field's name or
 * value, so the form submits exactly what was typed.
 */
export function PasswordInput({
  id,
  name,
  autoComplete,
  required,
  defaultValue,
  describedBy,
  invalid,
  showLabel,
  hideLabel,
  inputClassName,
}: {
  id: string;
  name: string;
  autoComplete: "current-password" | "new-password";
  required?: boolean;
  defaultValue?: string;
  describedBy?: string;
  invalid?: boolean;
  showLabel: string;
  hideLabel: string;
  inputClassName?: string;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input
        id={id}
        name={name}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        required={required}
        defaultValue={defaultValue}
        aria-describedby={describedBy}
        aria-invalid={invalid ? "true" : undefined}
        className={cn("field pr-[4.25rem]", inputClassName)}
      />
      <button
        type="button"
        onClick={() => setVisible((current) => !current)}
        aria-controls={id}
        aria-pressed={visible}
        className="absolute inset-y-0 right-0 flex items-center rounded-field px-2.5 text-[11px] font-medium text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-paper hover:text-ink"
      >
        {visible ? hideLabel : showLabel}
      </button>
    </div>
  );
}

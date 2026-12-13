"use client";

import { useEffect, useRef } from "react";
import { lockPageScroll, unlockPageScroll } from "@/lib/overlay";
import { Icon } from "./icons";

/**
 * A dialog that rises from the bottom edge on a phone.
 *
 * It is the same surface as a modal, placed where a thumb can reach it. Escape
 * closes it, focus starts inside it and returns to where it came from, and the
 * page behind does not scroll. It is centred over the column, so it works at
 * every width and is only mounted when it is used.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  description,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    lockPageScroll();
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      unlockPageScroll();
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[var(--layer-dialog)] flex items-end justify-center bg-ink/30 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sheet-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="sheet-panel max-h-[85vh] w-full overflow-y-auto px-5 pt-2"
        style={{ animation: "sheet-rise 220ms cubic-bezier(0.16,1,0.3,1)" }}
      >
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-line-strong" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="sheet-title" className="font-display text-[21px] leading-tight text-ink">
              {title}
            </h2>
            {description && (
              <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{description}</p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-me-1.5 grid size-10 shrink-0 place-items-center rounded-full text-ink-faint hover:bg-sunken hover:text-ink"
          >
            <Icon name="close" className="size-4" />
          </button>
        </div>
        <div className="mt-4 pb-2">{children}</div>
      </div>
    </div>
  );
}

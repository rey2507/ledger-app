import { cn } from "@/lib/format";

/**
 * The product's mark.
 *
 * It is the same PNG the web manifest installs, so the in-app mark, the
 * home-screen icon and the favicon can never drift apart. `icon-192.png`
 * already carries its own rounded corners and transparency, which is why it is
 * drawn as-is instead of inside a bordered tile.
 *
 * Decorative by default: every surface that shows it also shows, or is labelled
 * with, the product name.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src="/icons/icon-192.png"
      alt=""
      width={192}
      height={192}
      decoding="async"
      className={cn("shrink-0", className)}
    />
  );
}

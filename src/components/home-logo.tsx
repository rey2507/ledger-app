import Link from "next/link";
import { cn } from "@/lib/format";
import { BrandMark } from "./brand-mark";

/**
 * The one way the product mark goes home.
 *
 * The destination is always `/`. That page resolves the existing session on the
 * server and renders the dashboard for a signed-in person, or the public landing
 * page for everyone else. One destination therefore covers both states without
 * a client-side auth check, a redirect through login, or a stale decision made
 * on a screen rendered before the session ended.
 *
 * The caller supplies the layout classes so the mark keeps its exact size and
 * spacing on every surface.
 */
export function HomeLogo({
  label,
  className,
  markClassName = "size-7",
  onClick,
  children,
}: {
  label: string;
  className?: string;
  markClassName?: string;
  onClick?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <Link
      href="/"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "rounded-field focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-paper",
        className,
      )}
    >
      <BrandMark className={markClassName} />
      {children}
    </Link>
  );
}

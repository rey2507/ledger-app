import type { SVGProps } from "react";

const paths: Record<string, React.ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="7.5" height="9" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="5" rx="1.5" />
      <rect x="13.5" y="11.5" width="7.5" height="9.5" rx="1.5" />
      <rect x="3" y="15.5" width="7.5" height="5.5" rx="1.5" />
    </>
  ),
  transactions: (
    <>
      <path d="M6 3.5h12a1 1 0 0 1 1 1v16l-3.5-2-3.5 2-3.5-2-3.5 2v-16a1 1 0 0 1 1-1Z" />
      <path d="M9.5 8.5h5M9.5 12.5h5" />
    </>
  ),
  customers: (
    <>
      <circle cx="9.2" cy="8" r="3.2" />
      <path d="M3.6 20a5.6 5.6 0 0 1 11.2 0" />
      <path d="M16 5.3a3.2 3.2 0 0 1 0 5.4" />
      <path d="M17.6 14.6A5.6 5.6 0 0 1 20.5 20" />
    </>
  ),
  suppliers: (
    <>
      <path d="M2.8 6.8h10.8v9.4H2.8z" />
      <path d="M13.6 10h3.9l2.9 3v3.2h-6.8z" />
      <circle cx="6.6" cy="18.3" r="1.5" />
      <circle cx="16.9" cy="18.3" r="1.5" />
    </>
  ),
  accounts: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2.2" />
      <path d="M3 10.2h18" />
      <path d="M7 15.2h3.5" />
    </>
  ),
  reports: (
    <>
      <path d="M4 20V10.5M10 20V4M16 20v-6.5M21 20H3" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7.2h8.2M17.4 7.2H20M4 16.8h2.6M11.4 16.8H20" />
      <circle cx="14.8" cy="7.2" r="2.1" />
      <circle cx="9" cy="16.8" r="2.1" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.6" />
      <path d="m15.8 15.8 4.2 4.2" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  chevronDown: <path d="m6 9.5 6 6 6-6" />,
  chevronRight: <path d="m9.5 6 6 6-6 6" />,
  arrowRight: <path d="M4 12h15m-5.5-5.5L19 12l-5.5 5.5" />,
  arrowLeft: <path d="M20 12H5m5.5 5.5L5 12l5.5-5.5" />,
  moneyIn: <path d="M17 7 7 17M7 9.2V17h7.8" />,
  moneyOut: <path d="M7 17 17 7M9.2 7H17v7.8" />,
  transfer: <path d="M4 8h13.5l-3.2-3.2M20 16H6.5l3.2 3.2" />,
  check: <path d="m5 12.8 4.4 4.4L19 7" />,
  alert: (
    <>
      <path d="M10.3 4.4 3.6 17a2 2 0 0 0 1.7 3h13.4a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4.2" />
      <circle cx="12" cy="16.6" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  paperclip: (
    <path d="M20 11.6 11.8 19.8a4.9 4.9 0 0 1-6.9-6.9l8.4-8.4a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6" />
  ),
  file: (
    <>
      <path d="M14 3.2H7.2a2 2 0 0 0-2 2v13.6a2 2 0 0 0 2 2h9.6a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3.2V8h5.4" />
    </>
  ),
  folder: (
    <path d="M3.2 7.4a1.8 1.8 0 0 1 1.8-1.8h3.9l1.9 2.4h7.4a1.8 1.8 0 0 1 1.8 1.8v7.8a1.8 1.8 0 0 1-1.8 1.8H5a1.8 1.8 0 0 1-1.8-1.8Z" />
  ),
  qr: (
    <>
      <rect x="3.5" y="3.5" width="6" height="6" rx="1.2" />
      <rect x="14.5" y="3.5" width="6" height="6" rx="1.2" />
      <rect x="3.5" y="14.5" width="6" height="6" rx="1.2" />
      <path d="M14.5 14.5h2.6v2.6h-2.6M20.5 14.5v2.6M17.1 20.5h3.4" />
    </>
  ),
  mail: (
    <>
      <rect x="2.8" y="5.2" width="18.4" height="13.6" rx="2" />
      <path d="m3.8 6.6 8.2 5.9 8.2-5.9" />
    </>
  ),
  bank: (
    <>
      <path d="M3.2 10 12 4l8.8 6" />
      <path d="M5.4 10.4v7.8M9.8 10.4v7.8M14.2 10.4v7.8M18.6 10.4v7.8M3.2 21h17.6" />
    </>
  ),
  reverse: (
    <>
      <path d="M9 4.8 4.4 9.4 9 14" />
      <path d="M4.4 9.4h9.9a5 5 0 0 1 5 5v4.4" />
    </>
  ),
  bell: (
    <>
      <path d="M18 8.4a6 6 0 0 0-12 0c0 5.2-2 6.6-2 6.6h16s-2-1.4-2-6.6" />
      <path d="M10.2 19a2 2 0 0 0 3.6 0" />
    </>
  ),
  phone: (
    <path d="M7.2 3.5h2.6l1.4 3.6-1.9 1.2a10.5 10.5 0 0 0 5.4 5.4l1.2-1.9 3.6 1.4v2.6a2.3 2.3 0 0 1-2.5 2.3A15.8 15.8 0 0 1 4.9 6a2.3 2.3 0 0 1 2.3-2.5Z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.4" />
      <path d="M12 7.4V12l3.2 2" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4.4m0 0L7.4 9M12 4.4 16.6 9" />
      <path d="M4.4 15.6v3a2 2 0 0 0 2 2h11.2a2 2 0 0 0 2-2v-3" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4l10.4-10.4a2.4 2.4 0 0 0-3.4-3.4L4.6 16.6Z" />
      <path d="M13.6 7.4 16.6 10.4" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.8v2.2M12 19v2.2M2.8 12H5M19 12h2.2M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6" />
    </>
  ),
  moon: <path d="M20.5 14.3A8.6 8.6 0 0 1 9.7 3.5 8.6 8.6 0 1 0 20.5 14.3Z" />,
  lock: (
    <>
      <rect x="4.5" y="10" width="15" height="10.5" rx="2.5" />
      <path d="M8 10V7.5a4 4 0 0 1 8 0V10M12 14v3" />
    </>
  ),
  spark: (
    <path d="M12 3.5v3M12 17.5v3M4.2 12h3M16.8 12h3M6.5 6.5l2 2M15.5 15.5l2 2M17.5 6.5l-2 2M8.5 15.5l-2 2" />
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
    </>
  ),
  sparkle: (
    <>
      <path d="M10.6 3.8 12.3 8.3l4.5 1.7-4.5 1.7-1.7 4.5-1.7-4.5L4.4 10l4.5-1.7Z" />
      <path d="m18.2 14.6.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" />
    </>
  ),
  whatsapp: (
    <>
      <path d="M20.2 11.7a8.2 8.2 0 0 1-12.2 7.2L3.8 20.2l1.3-4a8.2 8.2 0 1 1 15.1-4.5Z" />
      <path d="M8.9 9.2c.3 2.6 2.6 4.9 5.2 5.2l1.1-1.3-1.9-.9-.8.8c-.8-.4-1.6-1.2-2-2l.8-.8-.9-1.9Z" />
    </>
  ),
  sources: (
    <>
      <path d="M9 3v4.5M15 3v4.5" />
      <path d="M6.5 7.5h11v3.2a5.5 5.5 0 0 1-11 0V7.5Z" />
      <path d="M12 16.2V21" />
    </>
  ),
};

export type IconName = keyof typeof paths;

export function Icon({
  name,
  className = "size-[18px]",
  ...props
}: { name: IconName; className?: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}

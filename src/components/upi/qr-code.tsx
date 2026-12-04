import qrcode from "qrcode-generator";

/**
 * A QR code rendered as an SVG on the server.
 *
 * No image service and no network call: the matrix is generated in-process from
 * the same UPI URI the buttons use, so a printed code and the link can never
 * disagree. A white quiet zone is drawn deliberately — a transparent QR on a
 * dark panel stops scanning.
 */
export function QrCode({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  const qr = qrcode(0, "M");
  qr.addData(value, "Byte");
  qr.make();

  const count = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (qr.isDark(row, column)) path += `M${column} ${row}h1v1h-1z`;
    }
  }

  return (
    <svg
      viewBox={`0 0 ${count} ${count}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={count} height={count} fill="#ffffff" />
      <path d={path} fill="#0b1f18" />
    </svg>
  );
}

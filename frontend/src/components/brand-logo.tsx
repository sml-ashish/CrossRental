import { useState } from "react";
import { cn } from "@/lib/cn";

/** The Sanghvi logo file. Until it is in public/images, the vector redraw below stands in. */
const LOGO_FILE = "/crossrental/images/sanghvi-logo.png";

/** The Sanghvi logo: the supplied file, or the vector redraw if the file is missing. */
export function SanghviMark({ className }: { className?: string }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <SanghviMarkVector className={className} />;
  return (
    <img
      src={LOGO_FILE}
      alt=""
      aria-hidden
      draggable={false}
      onError={() => setMissing(true)}
      className={cn("shrink-0 object-contain select-none", className)}
    />
  );
}

/** A flat redraw of the "S" mark: a rounded square frame around the S, in brand red. */
function SanghviMarkVector({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={cn("shrink-0", className)} aria-hidden focusable="false">
      <rect x="9" y="9" width="82" height="82" rx="13" fill="none" stroke="#F1221C" strokeWidth="8" />
      <path
        fill="#F1221C"
        d="M50.5 18.5 L64 32 C59.5 36 56.5 39.5 57.5 44 C58.5 48.5 64.5 51.5 64 58.5 C63.5 64.5 57 69.5 50.5 75 L36.5 61.5 C41 57.5 44 54 43 49.5 C42 45 36 42 36.5 35 C37 29.5 44 24.5 50.5 18.5 Z"
      />
    </svg>
  );
}

/** The mark with the product name beside it, as the signed-out pages show it. */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <SanghviMark className="size-8" />
      <span className="text-2xl font-bold tracking-tighter" style={{ fontFamily: "'Playfair Display', serif" }}>
        crossrental.
      </span>
    </span>
  );
}

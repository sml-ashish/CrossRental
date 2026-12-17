import { useId } from "react";
import { cn } from "@/lib/cn";

/**
 * An all-terrain mobile crane, side on, lifting a vessel: a five-axle carrier on
 * outriggers, the slewing superstructure with its counterweight and operator
 * cab, and a four-section telescopic boom. Unbranded, because the portal is
 * shared with rental vendors; the shapes follow real cranes in the field.
 *
 * With `animate`, the hook lowers its load once and lets it settle in a few
 * shrinking swings, all over in under five seconds so nothing keeps moving next
 * to the sign-in form. The keyframes live in index.css under
 * `prefers-reduced-motion: no-preference`, so anyone who asked for stillness
 * gets the finished picture.
 *
 * Geometry: the boom pivots at (180, 270), 30° above level; the head sheave the
 * rope hangs from is at (667.7, -9.3).
 */
export function CraneArt({ animate = false, className }: { animate?: boolean; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const id = (name: string) => `${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;

  const axles = [170, 250, 330, 470, 550];

  return (
    <svg
      viewBox="40 -40 720 480"
      className={cn("crane-art", animate && "crane-art--animate", className)}
      aria-hidden
      focusable="false"
    >
      <defs>
        <linearGradient id={id("steel")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e4e4e7" />
          <stop offset="0.45" stopColor="#a1a1aa" />
          <stop offset="1" stopColor="#52525b" />
        </linearGradient>
        <linearGradient id={id("body")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6b6b74" />
          <stop offset="1" stopColor="#27272a" />
        </linearGradient>
        <linearGradient id={id("dark")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3f3f46" />
          <stop offset="1" stopColor="#18181b" />
        </linearGradient>
        <linearGradient id={id("glass")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#94a3b8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#1e293b" stopOpacity="0.9" />
        </linearGradient>
        <linearGradient id={id("accent")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ff6a33" />
          <stop offset="1" stopColor="#c2410c" />
        </linearGradient>
        <radialGradient id={id("rim")}>
          <stop offset="0" stopColor="#71717a" />
          <stop offset="1" stopColor="#3f3f46" />
        </radialGradient>
        <pattern id={id("hazard")} width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="12" height="12" fill="#f4f4f5" />
          <rect width="6" height="12" fill="#FF4500" />
        </pattern>
      </defs>

      {/* ground and shadow */}
      <ellipse cx="380" cy="430" rx="340" ry="9" fill="#000" opacity="0.55" />
      <line x1="40" y1="430" x2="760" y2="430" stroke="#fff" strokeOpacity="0.12" />

      {/* outriggers: jacks and pads on timber mats */}
      {[110, 405].map((x) => (
        <g key={x}>
          <rect x={x - 26} y={424} width={52} height={6} rx={1} fill="#57351f" />
          <rect x={x - 18} y={418} width={36} height={7} rx={2} fill="#27272a" />
          <rect x={x - 7} y={362} width={14} height={58} fill="#52525b" stroke="#fff" strokeOpacity="0.15" />
        </g>
      ))}

      {/* carrier */}
      <path d="M 95 368 V 336 L 104 328 H 560 V 368 Z" fill={url("body")} stroke="#fff" strokeOpacity="0.12" />
      <path d="M 104 334 H 556" stroke="#fff" strokeOpacity="0.2" />
      {/* side lockers */}
      <path d="M 200 338 V 366 M 290 338 V 366 M 380 338 V 366 M 500 338 V 366" stroke="#000" strokeOpacity="0.35" />
      <line x1="100" y1="352" x2="556" y2="352" stroke="#FF4500" strokeWidth="3" strokeDasharray="14 10" opacity="0.85" />
      {/* driver's cab */}
      <path d="M 560 368 V 312 L 578 294 H 630 L 654 320 V 368 Z" fill={url("body")} stroke="#fff" strokeOpacity="0.15" />
      <path d="M 604 300 H 627 L 646 321 H 604 Z" fill={url("glass")} />
      <path d="M 569 314 L 582 301 H 597 V 324 H 569 Z" fill={url("glass")} />
      <rect x="560" y="356" width="94" height="12" fill="#18181b" />
      <rect x="646" y="340" width="10" height="8" rx="2" fill="#fbbf24" opacity="0.8" />

      {/* wheels */}
      {axles.map((cx) => (
        <g key={cx}>
          <path d={`M ${cx - 38} 372 A 38 38 0 0 1 ${cx + 38} 372`} fill="#18181b" />
          <circle cx={cx} cy={398} r={31} fill="#0c0c0e" />
          <circle cx={cx} cy={398} r={31} fill="none" stroke="#fff" strokeOpacity="0.08" />
          <circle cx={cx} cy={398} r={17} fill={url("rim")} />
          <circle cx={cx} cy={398} r={6} fill="#27272a" />
        </g>
      ))}

      {/* superstructure: slewing ring, house and counterweight */}
      <rect x="160" y="324" width="150" height="8" fill="#18181b" />
      <path d="M 130 326 V 292 L 142 280 H 300 L 332 302 V 326 Z" fill={url("body")} stroke="#fff" strokeOpacity="0.15" />
      <path d="M 150 296 H 260 M 150 306 H 260 M 150 316 H 260" stroke="#000" strokeOpacity="0.35" />
      <rect x="96" y="262" width="52" height="62" rx="3" fill={url("dark")} stroke="#fff" strokeOpacity="0.12" />
      <rect x="96" y="262" width="14" height="62" fill={url("hazard")} opacity="0.9" />
      <path d="M 110 277 H 148 M 110 292 H 148 M 110 307 H 148" stroke="#000" strokeOpacity="0.4" />

      {/* luffing cylinder, behind the operator's cab */}
      <line x1="250" y1="316" x2="300" y2="252" stroke="#3f3f46" strokeWidth="18" strokeLinecap="round" />
      <line x1="290" y1="265" x2="336" y2="206" stroke="#d4d4d8" strokeWidth="8" strokeLinecap="round" />

      {/* telescopic boom */}
      <g transform="translate(180 270) rotate(-30)">
        <path d="M -36 -24 H 270 L 280 -20 V 20 L 270 24 H -36 Q -50 0 -36 -24 Z" fill={url("steel")} />
        <path d="M 262 -19 H 400 L 408 -16 V 16 L 400 19 H 262 Z" fill={url("steel")} />
        <path d="M 392 -15 H 495 L 502 -12 V 12 L 495 15 H 392 Z" fill={url("steel")} />
        <path d="M 488 -11 H 548 V 11 H 488 Z" fill={url("steel")} />
        <path d="M -30 -21 H 268 M 268 -16 H 398 M 398 -12 H 492" stroke="#fff" strokeOpacity="0.6" />
        <path d="M 40 -6 H 250" stroke="#000" strokeOpacity="0.18" strokeWidth="2" />
        <rect x="200" y="-8" width="40" height="5" rx="1" fill="#FF4500" opacity="0.9" />
        <path d="M 538 -17 H 566 Q 580 -17 580 -3 V 9 Q 580 21 566 21 H 538 Z" fill={url("dark")} stroke="#fff" strokeOpacity="0.2" />
        <circle cx="562" cy="2" r="13" fill="#27272a" stroke="#a1a1aa" strokeWidth="2" />
        <circle cx="562" cy="2" r="4" fill="#a1a1aa" />
        <circle cx="0" cy="0" r="10" fill="#27272a" stroke="#a1a1aa" strokeWidth="2" />
      </g>

      {/* operator's cab, on the near side of the boom foot */}
      <path d="M 296 300 V 246 H 340 L 358 272 V 300 Z" fill={url("body")} stroke="#fff" strokeOpacity="0.18" />
      <path d="M 302 252 H 336 L 350 272 H 302 Z" fill={url("glass")} />

      {/* rope falls, hook block and load: lowered and settled when animated */}
      <g className="crane-art__swing">
        <g className="crane-art__rope" stroke="#d4d4d8" strokeWidth="1.4">
          {[659, 664, 671, 676].map((x) => (
            <line key={x} x1={x} y1="-6" x2={x} y2="110" vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        <g className="crane-art__load">
          <rect x="648" y="106" width="40" height="44" rx="5" fill={url("accent")} />
          <rect x="648" y="132" width="40" height="18" rx="3" fill={url("hazard")} opacity="0.9" />
          <circle cx="668" cy="118" r="6" fill="#27272a" />
          <path d="M 668 150 V 160 C 668 176 652 178 650 166" fill="none" stroke="#a1a1aa" strokeWidth="5" strokeLinecap="round" />
          <path d="M 667 166 L 612 206 M 669 166 L 724 206" stroke="#d4d4d8" strokeWidth="1.6" />
          <path d="M 604 204 H 732 Q 746 222 732 240 H 604 Q 590 222 604 204 Z" fill={url("steel")} />
          <path d="M 632 204 V 240 M 704 204 V 240" stroke="#000" strokeOpacity="0.25" strokeWidth="2" />
          <path d="M 604 209 H 732" stroke="#fff" strokeOpacity="0.5" />
        </g>
      </g>
    </svg>
  );
}

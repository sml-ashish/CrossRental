import { cn } from "@/lib/cn";

/**
 * The crane mascot: a small, friendly mobile crane in a hard hat, boom raised to
 * hand over an envelope. Used on the "Registration submitted" screen.
 *
 * Fixed colours rather than theme tokens, so the character looks the same in the
 * light and dark themes. It is decoration, so it is hidden from screen readers.
 */
export function CraneMascot({ className }: { className?: string }) {
  const line = "#6b7280";
  const ink = "#1f2937";
  const red = "#dc2626";
  return (
    <svg viewBox="0 0 260 210" className={cn("h-auto w-full", className)} aria-hidden>
      {/* speed streaks behind the boom */}
      <g stroke="#bfdbfe" strokeWidth="5" strokeLinecap="round">
        <path d="M168 34 H200" />
        <path d="M156 50 H182" />
        <path d="M214 56 H238" />
      </g>

      {/* ground shadow */}
      <ellipse cx="120" cy="188" rx="84" ry="8" fill="#9ca3af" opacity="0.28" />

      {/* tracks */}
      <rect x="36" y="146" width="150" height="38" rx="19" fill="#374151" stroke={ink} strokeWidth="3" />
      <g fill="#9ca3af" stroke={ink} strokeWidth="2.5">
        <circle cx="58" cy="165" r="9" />
        <circle cx="93" cy="165" r="9" />
        <circle cx="128" cy="165" r="9" />
        <circle cx="163" cy="165" r="9" />
      </g>

      {/* counterweight and body */}
      <rect x="132" y="104" width="46" height="44" rx="8" fill={red} stroke={ink} strokeWidth="3" />
      <rect x="52" y="92" width="104" height="58" rx="16" fill="#ffffff" stroke={ink} strokeWidth="3" />

      {/* face */}
      <rect x="66" y="102" width="62" height="36" rx="12" fill="#e5e7eb" stroke={line} strokeWidth="2.5" />
      <path d="M78 119 q6 -8 12 0" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
      <path d="M104 119 q6 -8 12 0" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
      <path d="M88 126 q9 9 18 0" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="75" cy="127" r="4" fill={red} opacity="0.35" />
      <circle cx="119" cy="127" r="4" fill={red} opacity="0.35" />

      {/* hard hat */}
      <path d="M74 92 a24 18 0 0 1 48 0 z" fill="#fbbf24" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      <rect x="68" y="90" width="60" height="7" rx="3.5" fill="#f59e0b" stroke={ink} strokeWidth="2.5" />
      <path d="M98 74 v8" stroke={ink} strokeWidth="2.5" strokeLinecap="round" />

      {/* hydraulic cylinder and boom */}
      <path d="M150 112 L190 70" stroke={line} strokeWidth="6" strokeLinecap="round" />
      <path d="M150 104 L214 36" stroke={ink} strokeWidth="15" strokeLinecap="round" />
      <path d="M150 104 L214 36" stroke={red} strokeWidth="9" strokeLinecap="round" />
      <circle cx="150" cy="104" r="7" fill="#ffffff" stroke={ink} strokeWidth="3" />

      {/* cable, hook and envelope */}
      <path d="M214 36 V66" stroke={line} strokeWidth="3" strokeLinecap="round" />
      <path d="M214 66 q-7 0 -7 7 q0 7 7 7" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
      <g transform="rotate(-6 214 96)">
        <rect x="194" y="82" width="40" height="28" rx="4" fill="#ffffff" stroke={ink} strokeWidth="3" />
        <path d="M194 85 L214 100 L234 85" fill="none" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      </g>

      {/* a tick the envelope carries */}
      <circle cx="236" cy="82" r="10" fill="#10b981" stroke={ink} strokeWidth="2.5" />
      <path d="M231 82 l4 4 l7 -8" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

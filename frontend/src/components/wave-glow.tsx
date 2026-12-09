/**
 * A red glow along the bottom of a page, with two soft waves drifting through it.
 *
 * The base is a wide radial glow. Each wave is one gradient-filled strip, twice the
 * page wide and drawn so its right half repeats its left, slid sideways forever
 * for a seamless flow, while its holder rises and falls slowly. The two waves move
 * in opposite directions at different speeds. The strips are blurred so no edge is
 * hard, and they reach below the screen so the blur does not thin the bottom edge.
 * Only `transform` animates, and the global reduced-motion rule stops them.
 */
const RED = "236 66 36";

const BASE = `radial-gradient(ellipse 150% 100% at 50% 100%, rgb(${RED}) 0%, rgb(${RED} / 0.55) 32%, rgb(${RED} / 0.12) 62%, transparent 80%)`;

function Wave({
  id,
  path,
  driftClass,
  bobClass,
  heightClass,
  opacity,
  blur,
}: {
  id: string;
  path: string;
  driftClass: string;
  bobClass: string;
  heightClass: string;
  opacity: number;
  blur: number;
}) {
  return (
    <div className={`absolute -bottom-8 left-0 w-[200%] ${heightClass} ${bobClass}`} style={{ opacity }}>
      <svg
        viewBox="0 0 1200 200"
        preserveAspectRatio="none"
        className={`h-full w-full ${driftClass}`}
        style={{ filter: `blur(${blur}px)`, willChange: "transform" }}
      >
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={`rgb(${RED})`} stopOpacity="0" />
            <stop offset="0.3" stopColor={`rgb(${RED})`} stopOpacity="0.18" />
            <stop offset="0.6" stopColor={`rgb(${RED})`} stopOpacity="0.55" />
            <stop offset="1" stopColor={`rgb(${RED})`} stopOpacity="0.95" />
          </linearGradient>
        </defs>
        <path d={path} fill={`url(#${id})`} />
      </svg>
    </div>
  );
}

export function WaveGlow({ dim = false }: { dim?: boolean }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 bottom-0 h-[75dvh] overflow-hidden"
      style={{ opacity: dim ? 0.7 : 1 }}
    >
      <div className="absolute inset-0" style={{ background: BASE }} />
      <Wave
        id="wave-glow-a"
        path="M0 90 C150 30 350 150 600 90 C850 30 1050 150 1200 90 V200 H0 Z"
        driftClass="wave-drift-slow"
        bobClass="wave-bob-slow"
        heightClass="h-[72%]"
        opacity={0.85}
        blur={18}
      />
      <Wave
        id="wave-glow-b"
        path="M0 110 C200 150 400 50 600 110 C800 150 1000 50 1200 110 V200 H0 Z"
        driftClass="wave-drift-fast"
        bobClass="wave-bob-fast"
        heightClass="h-[54%]"
        opacity={0.6}
        blur={14}
      />
    </div>
  );
}

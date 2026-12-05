import { useEffect, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  Check,
  Inbox,
  MapPinned,
  Route,
  ShieldCheck,
  Trophy,
  Users,
} from "lucide-react";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { JourneySection } from "@/components/landing/journey";
import { CRANE_PATH } from "@/components/crane-glyph";
import { ROLE_HOME, useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";

/**
 * Public landing page for crossrental.
 *
 * What the product does, in the order the work happens: vendors are
 * onboarded, an enquiry is logged, RFQs go out, quotes are compared and a
 * crane is awarded, then the crane is found and tracked on the map. Every
 * illustration is inline SVG drawn from the app's own tokens, so the page
 * follows light and dark mode like the rest of the portal.
 */

// ---------------------------------------------------------------------------
// motion preference
// ---------------------------------------------------------------------------

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

// ---------------------------------------------------------------------------
// crane artwork
// ---------------------------------------------------------------------------

/** Zig-zag bracing between two vertical chords: a lattice mast. */
function mastLattice(x: number, yTop: number, yBottom: number, width: number, step: number): string {
  const parts = [`M${x} ${yTop} V${yBottom}`, `M${x + width} ${yTop} V${yBottom}`];
  let left = true;
  for (let y = yBottom; y > yTop; y -= step) {
    const next = Math.max(yTop, y - step);
    parts.push(left ? `M${x} ${y} L${x + width} ${next}` : `M${x + width} ${y} L${x} ${next}`);
    parts.push(`M${x} ${y} H${x + width}`);
    left = !left;
  }
  return parts.join(" ");
}

/** Zig-zag bracing between two horizontal chords: a lattice jib. */
function jibLattice(x1: number, x2: number, yTop: number, depth: number, step: number): string {
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  const parts = [`M${lo} ${yTop} H${hi}`, `M${lo} ${yTop + depth} H${hi}`];
  let up = true;
  for (let x = lo; x < hi; x += step) {
    const next = Math.min(hi, x + step);
    parts.push(up ? `M${x} ${yTop + depth} L${next} ${yTop}` : `M${x} ${yTop} L${next} ${yTop + depth}`);
    up = !up;
  }
  return parts.join(" ");
}

/**
 * A tower crane. `reach` is the jib length; a negative reach points it left.
 * The trolley, cable and load sit in their own groups so CSS can move them.
 */
function TowerCrane({
  x,
  ground,
  height,
  reach,
  counter,
  load,
  className,
  trolleyClass,
  cableClass,
}: {
  x: number;
  ground: number;
  height: number;
  reach: number;
  counter: number;
  load?: boolean;
  className?: string;
  trolleyClass?: string;
  cableClass?: string;
}) {
  const mastW = 16;
  const top = ground - height;
  const jibY = top;
  const dir = Math.sign(reach) || 1;
  const pivot = x + mastW / 2;
  const jibEnd = pivot + reach;
  const counterEnd = pivot - dir * counter;
  const peakY = top - 34;
  const trolleyX = pivot + dir * Math.abs(reach) * 0.42;

  return (
    <g className={className}>
      {/* mast */}
      <path d={mastLattice(x, top + 10, ground, mastW, 18)} className="stroke-white/80" strokeWidth={1.4} fill="none" />
      {/* base */}
      <rect x={x - 10} y={ground - 6} width={mastW + 20} height={6} rx={1.5} className="fill-white/80" />
      {/* slewing unit and cab */}
      <rect x={x - 3} y={top - 2} width={mastW + 6} height={12} rx={2} className="fill-white/85" />
      <rect
        x={dir > 0 ? x + mastW + 2 : x - 16}
        y={top + 4}
        width={14}
        height={12}
        rx={2.5}
        className="fill-accent-500"
      />
      {/* tower head and ties */}
      <path d={`M${pivot - 5} ${top} L${pivot} ${peakY} L${pivot + 5} ${top}`} className="stroke-white/80" strokeWidth={1.6} fill="none" />
      <path d={`M${pivot} ${peakY} L${jibEnd} ${jibY}`} className="stroke-white/50" strokeWidth={1} fill="none" />
      <path d={`M${pivot} ${peakY} L${counterEnd} ${jibY}`} className="stroke-white/50" strokeWidth={1} fill="none" />
      {/* jib and counter-jib */}
      <path d={jibLattice(pivot, jibEnd, jibY, 9, 14)} className="stroke-accent-500" strokeWidth={1.6} fill="none" />
      <path d={jibLattice(counterEnd, pivot, jibY, 7, 12)} className="stroke-accent-500" strokeWidth={1.4} fill="none" />
      <rect
        x={dir > 0 ? counterEnd : counterEnd - 22}
        y={jibY + 7}
        width={22}
        height={16}
        rx={2}
        className="fill-white/70"
      />
      {/* trolley, cable, hook and load */}
      <g className={trolleyClass}>
        <rect x={trolleyX - 6} y={jibY + 9} width={12} height={5} rx={1.5} className="fill-white" />
        <g className={cableClass} style={{ transformOrigin: `${trolleyX}px ${jibY + 14}px` }}>
          <path d={`M${trolleyX - 1.5} ${jibY + 14} V${jibY + 120} M${trolleyX + 1.5} ${jibY + 14} V${jibY + 120}`} className="stroke-white/70" strokeWidth={0.9} />
        </g>
        <g className={cableClass ? `${cableClass}-hook` : undefined}>
          <path
            d={`M${trolleyX - 5} ${jibY + 120} H${trolleyX + 5} L${trolleyX + 2} ${jibY + 128} Q${trolleyX} ${jibY + 133} ${trolleyX - 3} ${jibY + 129}`}
            className="stroke-white"
            strokeWidth={1.6}
            fill="none"
          />
          {load ? (
            <>
              <path d={`M${trolleyX} ${jibY + 131} L${trolleyX - 26} ${jibY + 146} M${trolleyX} ${jibY + 131} L${trolleyX + 26} ${jibY + 146}`} className="stroke-white/60" strokeWidth={0.9} />
              <rect x={trolleyX - 34} y={jibY + 146} width={68} height={9} rx={1.5} className="fill-accent-500" />
              <path d={`M${trolleyX - 34} ${jibY + 150.5} H${trolleyX + 34}`} className="stroke-ink-950/40" strokeWidth={1} />
            </>
          ) : null}
        </g>
      </g>
    </g>
  );
}

/** The app's crawler crane silhouette, placed on the ground line. */
function CrawlerCrane({ x, ground, scale, className }: { x: number; ground: number; scale: number; className?: string }) {
  return (
    <g transform={`translate(${x} ${ground - 38 * scale}) scale(${scale})`} className={className}>
      <path d={CRANE_PATH} />
    </g>
  );
}

/** A building part-way up: finished floors below, an open frame on top. */
function Building({ x, ground, width, floors, frame }: { x: number; ground: number; width: number; floors: number; frame: number }) {
  const floorH = 22;
  const done = Array.from({ length: floors }, (_, index) => index);
  const open = Array.from({ length: frame }, (_, index) => index);
  const bays = Math.floor(width / 26);
  return (
    <g>
      {done.map((floor) => {
        const y = ground - (floor + 1) * floorH;
        return (
          <g key={`f${floor}`}>
            <rect x={x} y={y} width={width} height={floorH} className="fill-ink-850 stroke-ink-700" strokeWidth={1} />
            {Array.from({ length: bays }, (_, bay) => (
              <rect
                key={bay}
                x={x + 8 + bay * 26}
                y={y + 6}
                width={14}
                height={10}
                rx={1.5}
                className={(floor * 7 + bay * 3) % 5 === 0 ? "fill-accent-500/30" : "fill-ink-800"}
              />
            ))}
          </g>
        );
      })}
      {open.map((level) => {
        const y = ground - (floors + level + 1) * floorH;
        return (
          <g key={`o${level}`} className="stroke-white/40" strokeWidth={1.2}>
            <path d={`M${x} ${y} H${x + width}`} />
            {Array.from({ length: bays + 1 }, (_, bay) => (
              <path key={bay} d={`M${x + Math.min(width, bay * 26 + 2)} ${y} V${y + floorH}`} />
            ))}
          </g>
        );
      })}
    </g>
  );
}

function HeroScene() {
  const ground = 380;
  return (
    <svg viewBox="0 0 1200 420" className="h-full w-full" role="img" aria-label="Cranes lifting steel at a construction site">
      <defs>
        <pattern id="lp-grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0 H0 V40" fill="none" className="stroke-ink-800" strokeWidth={1} />
        </pattern>
        <linearGradient id="lp-fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="white" stopOpacity="0" />
          <stop offset="100%" stopColor="white" stopOpacity="1" />
        </linearGradient>
        <mask id="lp-grid-mask">
          <rect width="1200" height="420" fill="url(#lp-fade)" />
        </mask>
      </defs>
      <rect width="1200" height="420" fill="url(#lp-grid)" mask="url(#lp-grid-mask)" />

      {/* sun */}
      <circle cx="1010" cy="120" r="54" className="fill-accent-500/10" />
      <circle cx="1010" cy="120" r="30" className="fill-accent-500/20" />

      {/* distant skyline */}
      <g className="fill-ink-850">
        <rect x="40" y="300" width="70" height="80" />
        <rect x="120" y="270" width="46" height="110" />
        <rect x="900" y="260" width="60" height="120" />
        <rect x="970" y="300" width="90" height="80" />
        <rect x="1070" y="240" width="56" height="140" />
      </g>

      <Building x={560} ground={ground} width={210} floors={5} frame={3} />
      <Building x={790} ground={ground} width={110} floors={3} frame={1} />

      {/* back crane */}
      <TowerCrane
        x={1040}
        ground={ground}
        height={250}
        reach={-230}
        counter={70}
        className="opacity-45"
        trolleyClass="lp-trolley-b"
        cableClass="lp-cable-b"
      />
      {/* hero crane */}
      <TowerCrane
        x={470}
        ground={ground}
        height={300}
        reach={360}
        counter={110}
        load
        trolleyClass="lp-trolley"
        cableClass="lp-cable"
      />

      {/* crawler crane on the left, from the app's own glyph */}
      <CrawlerCrane x={210} ground={ground} scale={3.4} className="fill-white/85" />

      {/* ground */}
      <path d={`M0 ${ground} H1200`} className="stroke-white/70" strokeWidth={1.5} />
      <path d={`M0 ${ground + 12} H1200`} className="stroke-ink-800" strokeWidth={1} strokeDasharray="2 10" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// small UI mocks
// ---------------------------------------------------------------------------

function MockCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-ink-800 bg-ink-900/95 p-4 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.25)] backdrop-blur",
        className,
      )}
    >
      {children}
    </div>
  );
}

function Pill({ tone, children }: { tone: "green" | "amber" | "red" | "neutral"; children: ReactNode }) {
  const tones = {
    green: "bg-emerald-500/12 text-emerald-600",
    amber: "bg-amber-500/15 text-amber-600",
    red: "bg-accent-500/12 text-accent-400",
    neutral: "bg-ink-850 text-slate-600",
  } as const;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium", tones[tone])}>
      {children}
    </span>
  );
}

function CapacityPin({ label, active }: { label: string; active?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[12px] font-semibold shadow-sm",
        active ? "border-white bg-white text-ink-950" : "border-ink-800 bg-ink-900 text-white",
      )}
    >
      <span className={cn("size-2 rounded-full", active ? "bg-accent-500" : "bg-emerald-500")} aria-hidden />
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// map section
// ---------------------------------------------------------------------------

const ROUTE_PATH = "M120 330 C 190 300, 210 250, 270 236 S 380 210, 410 170 S 470 110, 520 96";

function MapScene({ animate }: { animate: boolean }) {
  return (
    <svg viewBox="0 0 640 420" className="h-full w-full" role="img" aria-label="Map with crane pins and the road route from a vendor yard to the site">
      <rect width="640" height="420" className="fill-ink-850" />
      {/* blocks */}
      <g className="fill-ink-900">
        {Array.from({ length: 48 }, (_, index) => {
          const col = index % 8;
          const row = Math.floor(index / 8);
          return <rect key={index} x={14 + col * 80} y={14 + row * 70} width={62} height={52} rx={6} />;
        })}
      </g>
      {/* river */}
      <path d="M-10 60 C 120 90, 160 40, 260 70 S 420 150, 650 120" className="stroke-sky-400/30" strokeWidth={22} fill="none" />
      {/* roads */}
      <g className="stroke-ink-700" fill="none">
        <path d="M0 230 C 160 220, 300 260, 640 210" strokeWidth={8} />
        <path d="M330 0 C 320 150, 380 260, 350 420" strokeWidth={8} />
        <path d="M0 360 C 200 350, 420 380, 640 330" strokeWidth={5} />
      </g>
      {/* service radius around the site */}
      <circle cx="520" cy="96" r="120" className="fill-accent-500/5 stroke-accent-500/30" strokeDasharray="4 6" />
      {/* route */}
      <path d={ROUTE_PATH} className="stroke-ink-950" strokeWidth={9} fill="none" strokeLinecap="round" opacity={0.25} />
      <path d={ROUTE_PATH} className={cn("stroke-accent-500", animate && "lp-route")} strokeWidth={4} fill="none" strokeLinecap="round" strokeDasharray="10 8" />
      {animate ? (
        <g>
          <circle r="7" className="fill-white stroke-accent-500" strokeWidth={3}>
            <animateMotion dur="7s" repeatCount="indefinite" path={ROUTE_PATH} />
          </circle>
        </g>
      ) : (
        <circle cx="270" cy="236" r="7" className="fill-white stroke-accent-500" strokeWidth={3} />
      )}
      {/* yard */}
      <g transform="translate(120 330)">
        <circle r="16" className="fill-ink-900 stroke-white" strokeWidth={2} />
        <path d="M-6 5 V-3 L0 -7 L6 -3 V5 Z" className="fill-white" />
      </g>
      {/* site */}
      <g transform="translate(520 96)">
        <circle r="22" className={cn("fill-accent-500/20", animate && "lp-ping")} />
        <circle r="11" className="fill-accent-500 stroke-white" strokeWidth={3} />
      </g>
    </svg>
  );
}

function MapSection({ animate }: { animate: boolean }) {
  return (
    <section id="map" className="scroll-mt-24">
      <div className="grid items-center gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
        <div>
          <SectionHeading
            align="left"
            eyebrow="Find cranes"
            title="Every crane, on the map, with the road to your site"
            body="Pick an enquiry and the map opens around its site. You see which cranes match the capacity, which are free on the dates, and the road route and distance from each vendor's yard."
          />
          <ul className="mt-8 space-y-4">
            {[
              [MapPinned, "Matching cranes around the site", "Filtered by capacity, type and availability for the enquiry's dates."],
              [Route, "Route and distance from the yard", "Road route, kilometres and travel time for each option, before you send an RFQ."],
              [CalendarClock, "Booked, free or on the way", "Bookings and dispatch status keep the map current after the award."],
            ].map(([Icon, title, body]) => {
              const I = Icon as ComponentType<{ className?: string }>;
              return (
                <li key={String(title)} className="flex gap-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-ink-800 bg-ink-900 text-accent-500">
                    <I className="size-[18px]" aria-hidden />
                  </span>
                  <span>
                    <span className="block text-[16px] font-semibold text-white">{String(title)}</span>
                    <span className="mt-0.5 block text-[15px] leading-6 text-slate-600">{String(body)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="relative">
          <div className="overflow-hidden rounded-3xl border border-ink-800 bg-ink-900 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.35)]">
            <div className="flex items-center justify-between gap-3 border-b border-ink-800 px-5 py-3">
              <div className="flex items-center gap-2 text-[13px]">
                <span className="font-mono font-semibold text-white">ENQ-0412</span>
                <span className="text-slate-500">· 100t crawler · Chakan</span>
              </div>
              <Pill tone="green">6 cranes in range</Pill>
            </div>
            <div className="relative aspect-[640/420]">
              <MapScene animate={animate} />
              {/* capacity pins, the same pill the app draws */}
              <div className="absolute top-[52%] left-[14%]"><CapacityPin label="100t" active /></div>
              <div className="absolute top-[30%] left-[30%]"><CapacityPin label="120t" /></div>
              <div className="absolute top-[64%] left-[52%]"><CapacityPin label="110t" /></div>
              <div className="absolute top-[42%] left-[70%]"><CapacityPin label="150t" /></div>
              <div className="absolute top-[10%] left-[8%]"><CapacityPin label="100t" /></div>
            </div>
          </div>
          <MockCard className="absolute -bottom-8 left-4 w-[250px] sm:-left-8">
            <p className="text-[12px] font-medium tracking-wide text-slate-500 uppercase">Selected crane</p>
            <p className="mt-1 text-[15px] font-semibold text-white">100t crawler · Chakan yard</p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <p className="font-mono text-[18px] font-semibold text-white tabular-nums">38 km</p>
                <p className="text-[12px] text-slate-500">by road</p>
              </div>
              <div>
                <p className="font-mono text-[18px] font-semibold text-white tabular-nums">1h 10m</p>
                <p className="text-[12px] text-slate-500">travel</p>
              </div>
            </div>
          </MockCard>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// shared layout bits
// ---------------------------------------------------------------------------

function SectionHeading({
  eyebrow,
  title,
  body,
  align = "center",
}: {
  eyebrow: string;
  title: string;
  body?: string;
  align?: "center" | "left";
}) {
  return (
    <div className={cn(align === "center" ? "mx-auto max-w-2xl text-center" : "max-w-xl")}>
      <p className="inline-flex items-center gap-2 font-mono text-[13px] font-medium tracking-[0.12em] text-accent-500 uppercase">
        {eyebrow}
      </p>
      <h2 className="enq-serif mt-3 text-[34px] leading-[1.1] font-medium tracking-tight text-white sm:text-[44px]">
        {title}
      </h2>
      {body ? <p className="mt-4 text-[17px] leading-7 text-slate-600">{body}</p> : null}
    </div>
  );
}

function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-white" />
        <g transform="translate(5 0) skewX(-18)">
          <rect x="11" y="8" width="4" height="16" rx="2" className="fill-accent-500" />
          <rect x="18" y="8" width="4" height="16" rx="2" className="fill-accent-500" opacity="0.6" />
        </g>
      </svg>
      <span className="text-[18px] font-semibold tracking-tight text-white">crossrental</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export function LandingPage() {
  const { user, isAuthenticated } = useAuth();
  const reduced = useReducedMotion();
  const animate = !reduced;
  const appHome = user ? ROLE_HOME[user.role] : "/app";

  const primaryCta = isAuthenticated ? (
    <a href={appHome} className="btn-primary !px-5 !py-2.5 !text-[15px]">
      Open crossrental
      <ArrowRight className="size-4" aria-hidden />
    </a>
  ) : (
    <Link to="/auth/login" className="btn-primary !px-5 !py-2.5 !text-[15px]">
      Sign in
      <ArrowRight className="size-4" aria-hidden />
    </Link>
  );

  return (
    <div className="min-h-screen overflow-x-clip bg-ink-950 font-[450] text-slate-700">
      {/* ------------------------------------------------------------ nav */}
      <header className="sticky top-0 z-40 px-4 pt-4 sm:px-8 lg:px-10">
        <nav
          aria-label="Main"
          className="mx-auto flex h-14 max-w-6xl items-center gap-3 rounded-full border border-ink-800 bg-ink-900/85 pr-2 pl-4 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.18)] backdrop-blur sm:pl-5"
        >
          <a href="#top" aria-label="crossrental home">
            <Logo />
          </a>
          <div className="mx-auto hidden items-center gap-1 md:flex">
            {[
              ["#how", "How it works"],
              ["#map", "Find cranes"],
              ["#vendors", "For vendors"],
            ].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="rounded-full px-3.5 py-1.5 text-[14px] font-medium text-slate-600 transition-colors hover:bg-ink-850 hover:text-white"
              >
                {label}
              </a>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1.5 md:ml-0">
            <ThemeToggle className="size-10 rounded-full" />
            {isAuthenticated ? (
              <a href={appHome} className="btn-primary !rounded-full !px-4 !py-2 !text-[14px]">
                Open app
              </a>
            ) : (
              <Link to="/auth/login" className="btn-primary !rounded-full !px-4 !py-2 !text-[14px]">
                Sign in
              </Link>
            )}
          </div>
        </nav>
      </header>

      <main id="top">
        {/* ----------------------------------------------------------- hero */}
        <section className="relative px-4 pt-16 sm:px-8 sm:pt-24 lg:px-10">
          <div className="relative mx-auto max-w-4xl text-center">
            <p className="lp-rise inline-flex items-center gap-2 rounded-full border border-ink-800 bg-ink-900 px-3 py-1 text-[13px] font-medium text-slate-600 shadow-sm">
                            Crane rental sourcing for Sanghvi Movers
            </p>
            <h1 className="lp-rise enq-serif mt-6 text-[44px] leading-[1.02] font-medium tracking-tight text-white sm:text-[64px] lg:text-[76px]" style={{ animationDelay: "60ms" }}>
              Source the right crane,
              <br className="hidden sm:block" /> <span className="text-accent-500">from every vendor</span>, in one place.
            </h1>
            <p className="lp-rise mx-auto mt-6 max-w-2xl text-[18px] leading-8 text-slate-600 sm:text-[19px]" style={{ animationDelay: "120ms" }}>
              crossrental brings onboarded vendors, enquiries, RFQs, awards and live crane tracking into a single
              workspace, so the team can find a crane near the site and lock it in before the job starts.
            </p>
            <div className="lp-rise mt-9 flex flex-wrap items-center justify-center gap-3" style={{ animationDelay: "180ms" }}>
              {primaryCta}
              <a href="#how" className="btn-secondary !px-5 !py-2.5 !text-[15px]">
                See how it works
              </a>
            </div>
          </div>

          {/* scene */}
          <div className="lp-rise relative mx-auto mt-14 max-w-6xl sm:mt-16" style={{ animationDelay: "240ms" }}>
            <div className="overflow-hidden rounded-[28px] border border-ink-800 bg-ink-900 shadow-[0_30px_100px_-30px_rgba(0,0,0,0.35)]">
              <div className="aspect-[1200/420] min-h-[240px]">
                <HeroScene />
              </div>
            </div>

            <MockCard className="absolute top-[10%] left-[3%] hidden w-[230px] md:block">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[12px] font-semibold text-white">RFQ-2041</span>
                <Pill tone="green">3 quotes in</Pill>
              </div>
              <p className="mt-2 text-[13px] text-slate-600">100t crawler · Chakan site</p>
              <div className="mt-3 flex -space-x-1.5">
                {["P", "C", "N"].map((letter) => (
                  <span
                    key={letter}
                    className="grid size-7 place-items-center rounded-full border-2 border-ink-900 bg-ink-850 text-[11px] font-semibold text-white"
                  >
                    {letter}
                  </span>
                ))}
              </div>
            </MockCard>

            <MockCard className="absolute right-[3%] bottom-[12%] hidden w-[220px] md:block">
              <p className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-600">
                <Trophy className="size-3.5" aria-hidden />
                Awarded
              </p>
              <p className="mt-1 text-[14px] font-semibold text-white">250t all-terrain</p>
              <p className="text-[13px] text-slate-500">Saved ₹ 38,000 on the first quote</p>
            </MockCard>

            <div className="absolute top-[38%] right-[30%] hidden lg:block">
              <CapacityPin label="220t" active />
            </div>
          </div>

          {/* capability strip */}
          <ul className="mx-auto mt-14 grid max-w-5xl grid-cols-2 gap-px overflow-hidden rounded-2xl border border-ink-800 bg-ink-800 sm:grid-cols-4">
            {[
              [Users, "Vendor network", "Onboarded and approved"],
              [Inbox, "One RFQ inbox", "Quotes, counters, replies"],
              [MapPinned, "Live crane map", "Routes from every yard"],
              [BarChart3, "Analytics", "Conversion, TAT, savings"],
            ].map(([Icon, title, body]) => {
              const I = Icon as ComponentType<{ className?: string }>;
              return (
                <li key={String(title)} className="flex items-start gap-3 bg-ink-900 p-5">
                  <I className="mt-0.5 size-5 shrink-0 text-accent-500" aria-hidden />
                  <span>
                    <span className="block text-[15px] font-semibold text-white">{String(title)}</span>
                    <span className="block text-[14px] text-slate-500">{String(body)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="mx-auto max-w-6xl space-y-28 px-4 py-28 sm:px-8 sm:space-y-36 sm:py-36 lg:px-10">
          <JourneySection
            heading={
              <SectionHeading
                eyebrow="How it works"
                title="From the first call to the crane on site"
                body="Scroll through one job, start to finish. Every step happens on the same enquiry, so nothing is retyped and nothing is lost in email."
              />
            }
          />
          <MapSection animate={animate} />

          {/* ------------------------------------------------- two audiences */}
          <section id="vendors" className="scroll-mt-24">
            <SectionHeading
              eyebrow="Built for both sides"
              title="One workspace for the team and its vendors"
              body="Sales and admin run the sourcing. Vendors get a clean inbox for the requests meant for them, and nothing else."
            />
            <div className="mt-12 grid gap-5 md:grid-cols-2">
              {[
                {
                  icon: ShieldCheck,
                  title: "For Sanghvi teams",
                  lead: "Admin and sales",
                  points: [
                    "Log enquiries by hand or from Excel",
                    "Send RFQs to the vendors who can actually supply",
                    "Compare quotes, counter and award in one view",
                    "Find cranes on the map with road routes to site",
                    "Approvals, bookings calendar and analytics",
                  ],
                },
                {
                  icon: Inbox,
                  title: "For rental vendors",
                  lead: "Invited partners",
                  points: [
                    "Onboard once with documents and fleet",
                    "Keep cranes, yards and availability current",
                    "Receive RFQs that match your fleet",
                    "Quote, answer questions and revise in the thread",
                    "See your own response and win analytics",
                  ],
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <div key={card.title} className="rounded-3xl border border-ink-800 bg-ink-900 p-7 shadow-sm sm:p-8">
                    <div className="flex items-center gap-3">
                      <span className="grid size-11 place-items-center rounded-xl bg-accent-500/10 text-accent-500">
                        <Icon className="size-5" aria-hidden />
                      </span>
                      <div>
                        <p className="text-[19px] font-semibold text-white">{card.title}</p>
                        <p className="text-[14px] text-slate-500">{card.lead}</p>
                      </div>
                    </div>
                    <ul className="mt-6 space-y-3">
                      {card.points.map((point) => (
                        <li key={point} className="flex items-start gap-3 text-[16px] leading-6 text-slate-700">
                          <Check className="mt-0.5 size-[18px] shrink-0 text-accent-500" aria-hidden />
                          {point}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>

          {/* --------------------------------------------------------- CTA */}
          <section className="relative overflow-hidden rounded-[32px] border border-ink-800 bg-ink-900 px-6 py-16 text-center shadow-sm sm:px-12 sm:py-20">
            <svg
              viewBox="0 0 1200 300"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[70%] w-full opacity-[0.12]"
              preserveAspectRatio="xMidYMax slice"
              aria-hidden
            >
              <TowerCrane x={120} ground={300} height={230} reach={300} counter={80} />
              <TowerCrane x={1020} ground={300} height={200} reach={-260} counter={70} />
            </svg>
            <div className="relative">
              <h2 className="enq-serif mx-auto max-w-3xl text-[36px] leading-[1.08] font-medium tracking-tight text-white sm:text-[52px]">
                The next lift starts with an enquiry.
              </h2>
              <p className="mx-auto mt-4 max-w-xl text-[17px] leading-7 text-slate-600">
                Sign in to log it, send the RFQs and watch the quotes come in. Vendors join by invitation.
              </p>
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                {primaryCta}
                <a href="#map" className="btn-secondary !px-5 !py-2.5 !text-[15px]">
                  Explore the crane map
                </a>
              </div>
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-ink-800 px-4 py-10 sm:px-8 lg:px-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 sm:flex-row">
          <Logo />
          <p className="text-[14px] text-slate-500">Sanghvi Movers Limited · authorised users and invited vendors only</p>
        </div>
      </footer>
    </div>
  );
}

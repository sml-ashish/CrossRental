import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  motion,
  motionValue,
  useMotionValueEvent,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import { CRANE_PATH } from "@/components/crane-glyph";
import { cn } from "@/lib/cn";

/**
 * "From the first call to the crane on site" as one drawing.
 *
 * A single line-art panorama: the sales desk, the enquiry sheet, three vendor
 * yards, the road, and the viaduct site. The section pins while you scroll
 * and the camera pans along the drawing. A red thread (the enquiry) runs from
 * the phone to the site and draws itself as you go; the awarded crane is
 * carried down the road on a low-bed and stood up on site.
 *
 * Everything is in drawing units (W × H); the SVG is scaled to the viewport
 * height and translated, so text and strokes stay crisp at any size.
 */

const W = 4300;
const H = 540;
const GROUND = 430;
const ROAD = 452;

const STEPS = [
  { n: "01", label: "Call" },
  { n: "02", label: "Enquiry" },
  { n: "03", label: "RFQs" },
  { n: "04", label: "Award" },
  { n: "05", label: "On site" },
];
const STEP_AT = [0, 0.18, 0.36, 0.52, 0.7];

/** Camera centre (drawing x) at each point of the scroll. */
const CAMERA_P = [0, 0.16, 0.36, 0.52, 0.62, 0.86, 1];
const CAMERA_X = [380, 1000, 1720, 2180, 2350, 3620, 3900];

/** A motion value fixed at 1: the finished drawing, for reduced motion. */
const FINISHED = motionValue(1);

const TRUCK_FROM = 2260;
const TRUCK_TO = 3640;
const DRIVE = [0.6, 0.86] as const;

// ---------------------------------------------------------------------------
// drawing helpers
// ---------------------------------------------------------------------------

function Callout({
  x,
  y,
  n,
  title,
  lines,
  to,
}: {
  x: number;
  y: number;
  n: string;
  title: string;
  lines: string[];
  /** Leader line end, in drawing units. */
  to?: [number, number];
}) {
  return (
    <g>
      {to ? (
        <>
          <path d={`M${x} ${y + 22 + lines.length * 22} L${to[0]} ${to[1]}`} className="stroke-white/35" strokeWidth={1} fill="none" />
          <circle cx={to[0]} cy={to[1]} r={3} className="fill-white" />
        </>
      ) : null}
      <text x={x} y={y} fontSize={14} fontFamily="var(--font-mono)" fontWeight={500} letterSpacing="0.08em" className="fill-accent-500">
        {n}
      </text>
      <text x={x + 30} y={y} fontSize={20} fontWeight={600} className="fill-white">
        {title}
      </text>
      {lines.map((line, index) => (
        <text key={line} x={x} y={y + 26 + index * 22} fontSize={15} className="fill-slate-600">
          {line}
        </text>
      ))}
    </g>
  );
}

function Fence({ x1, x2 }: { x1: number; x2: number }) {
  const posts: number[] = [];
  for (let x = x1; x <= x2; x += 18) posts.push(x);
  return (
    <g className="stroke-white/45" strokeWidth={1.2}>
      <path d={`M${x1} ${GROUND - 24} H${x2} M${x1} ${GROUND - 12} H${x2}`} />
      {posts.map((x) => (
        <path key={x} d={`M${x} ${GROUND - 28} V${GROUND}`} />
      ))}
    </g>
  );
}

/** Truck-mounted telescopic crane, boom stowed. */
function MobileCrane({ x }: { x: number }) {
  return (
    <g className="stroke-white" strokeWidth={1.5} fill="none">
      <path d={`M${x} ${GROUND - 14} H${x + 120} V${GROUND - 34} H${x + 96} L${x + 88} ${GROUND - 48} H${x + 70} V${GROUND - 34} H${x} Z`} className="fill-ink-900" />
      <path d={`M${x + 12} ${GROUND - 40} L${x + 108} ${GROUND - 64} L${x + 112} ${GROUND - 58} L${x + 16} ${GROUND - 34}`} className="fill-ink-850" />
      {[18, 44, 84, 106].map((dx) => (
        <circle key={dx} cx={x + dx} cy={GROUND - 7} r={7} className="fill-ink-950" />
      ))}
    </g>
  );
}

function BoomSections({ x }: { x: number }) {
  return (
    <g className="fill-ink-850 stroke-white/70" strokeWidth={1.2}>
      {[0, 1, 2].map((row) => (
        <rect key={row} x={x + row * 6} y={GROUND - 12 - row * 12} width={110 - row * 12} height={12} />
      ))}
    </g>
  );
}

function Yard({ x1, x2, name, crane = true }: { x1: number; x2: number; name: string; crane?: boolean }) {
  return (
    <g>
      <text x={x1} y={GROUND - 156} fontSize={16} fontWeight={600} className="fill-white">
        {name}
      </text>
      <text x={x1} y={GROUND - 136} fontSize={13} fontFamily="var(--font-mono)" className="fill-slate-500">
        vendor yard
      </text>
      <path d={`M${x1} ${GROUND - 128} H${x1 + 60}`} className="stroke-white/40" />
      {crane ? (
        <g transform={`translate(${x1 + 20} ${GROUND - 38 * 2.4}) scale(2.4)`} className="fill-white/80">
          <path d={CRANE_PATH} />
        </g>
      ) : null}
      <MobileCrane x={x2 - 140} />
      <BoomSections x={x1 + (crane ? 110 : 20)} />
      <Fence x1={x1 - 10} x2={x2 + 10} />
    </g>
  );
}

/** Low-bed trailer and tractor, carrying a crawler crane. Origin at the rear wheels. */
function Lowbed() {
  return (
    <g>
      <g transform="translate(-100 -98) scale(2.2)" className="fill-accent-500">
        <path d={CRANE_PATH} />
      </g>
      <path d="M-120 -16 H70 V-8 H-120 Z" className="fill-white" />
      <path d="M70 -14 L86 -14 V-46 H118 L132 -30 V-8 H70 Z" className="fill-ink-900 stroke-white" strokeWidth={1.6} />
      <path d="M92 -42 H114 L124 -30 H92 Z" className="fill-ink-800" />
      {[-104, -84, -64, 94, 120].map((dx) => (
        <circle key={dx} cx={dx} cy={-2} r={8} className="fill-ink-950 stroke-white" strokeWidth={1.6} />
      ))}
    </g>
  );
}

function Tree({ x }: { x: number }) {
  return (
    <g className="stroke-white/40" strokeWidth={1.2} fill="none">
      <path d={`M${x} ${GROUND} V${GROUND - 34}`} />
      <circle cx={x} cy={GROUND - 48} r={16} className="fill-ink-900" />
    </g>
  );
}

// ---------------------------------------------------------------------------
// the panorama
// ---------------------------------------------------------------------------

function Panorama({ p }: { p: MotionValue<number> }) {
  // red thread, in pieces so each draws during its own step
  const thread1 = useTransform(p, [0.04, 0.16], [0, 1], { clamp: true });
  const arcs = useTransform(p, [0.22, 0.34], [0, 1], { clamp: true });
  const quote1 = useTransform(p, [0.36, 0.39], [0, 1], { clamp: true });
  const quote2 = useTransform(p, [0.4, 0.43], [0, 1], { clamp: true });
  const quote3 = useTransform(p, [0.44, 0.47], [0, 1], { clamp: true });
  const quotes = [quote1, quote2, quote3];
  const award = useTransform(p, [0.5, 0.54], [0, 1], { clamp: true });
  const drive = useTransform(p, [...DRIVE], [0, 1], { clamp: true });
  const truckX = useTransform(drive, [0, 1], [TRUCK_FROM, TRUCK_TO]);
  const erect = useTransform(p, [0.87, 0.95], [0, 1], { clamp: true });
  const truckFade = useTransform(p, [0.88, 0.94], [1, 0.25], { clamp: true });
  const lower = useTransform(p, [0.95, 1], [0, 44], { clamp: true });

  const sheetX = 820;
  const sheetOut: [number, number] = [sheetX + 280, 250];
  const yards = [
    { name: "Pune", x1: 1360, x2: 1640, quote: "₹ 4.35L", tat: "5 h" },
    { name: "Nashik", x1: 1740, x2: 2020, quote: "₹ 4.62L", tat: "1 d" },
    { name: "Chakan", x1: 2120, x2: 2420, quote: "₹ 4.10L", tat: "2 h" },
  ];
  const arc = (to: number) => `M${sheetOut[0]} ${sheetOut[1]} Q${(sheetOut[0] + to) / 2} 40 ${to} ${GROUND - 176}`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-full w-auto" role="img" aria-label="A crane job drawn from the sales desk call, through the enquiry and vendor yards, to the crane lifting on site">
      {/* ground and road */}
      <path d={`M0 ${GROUND} H${W}`} className="stroke-white" strokeWidth={1.5} />
      <path d={`M1280 ${ROAD + 16} H${W}`} className="stroke-white/50" strokeWidth={1.2} />
      <path d={`M1280 ${ROAD - 4} H${W}`} className="stroke-white/30" strokeWidth={1} strokeDasharray="14 12" />
      {/* distance ruler under the drive */}
      <g className="fill-slate-500" fontSize={12} fontFamily="var(--font-mono)">
        {Array.from({ length: 8 }, (_, index) => {
          const x = TRUCK_FROM + (index * (TRUCK_TO - TRUCK_FROM)) / 7;
          const km = Math.round((index * 38) / 7);
          return (
            <g key={index}>
              <path d={`M${x} ${ROAD + 22} V${ROAD + 30}`} className="stroke-white/40" />
              <text x={x} y={ROAD + 46} textAnchor="middle">
                {km} km
              </text>
            </g>
          );
        })}
      </g>

      {/* 01 · sales desk */}
      <g>
        <rect x={70} y={180} width={230} height={GROUND - 180} className="fill-ink-900 stroke-white" strokeWidth={1.5} />
        {Array.from({ length: 15 }, (_, index) => (
          <rect key={index} x={92 + (index % 3) * 70} y={204 + Math.floor(index / 3) * 40} width={46} height={24} className="fill-ink-850 stroke-white/30" />
        ))}
        <text x={185} y={170} textAnchor="middle" fontSize={13} fontFamily="var(--font-mono)" letterSpacing="0.1em" className="fill-slate-500">
          SALES DESK
        </text>
        {/* desk and phone */}
        <path d={`M360 360 H580 M372 360 V${GROUND} M568 360 V${GROUND}`} className="stroke-white" strokeWidth={1.5} />
        <path d="M402 360 L414 334 H470 L482 360 Z" className="fill-ink-900 stroke-white" strokeWidth={1.5} />
        <path d="M404 326 Q442 304 480 326 L476 334 Q442 318 408 334 Z" className="fill-white" />
        <path d="M498 316 q10 10 0 20 M510 306 q18 20 0 40 M522 296 q26 30 0 60" className="stroke-accent-500" strokeWidth={1.6} fill="none" />
        <Callout x={360} y={120} n="01" title="The call" lines={["A site needs 2 × 100t crawlers", "at Chakan, from 12 Jan."]} />
      </g>

      {/* 02 · enquiry sheet */}
      <g transform={`rotate(-2 ${sheetX + 140} 250)`}>
        <rect x={sheetX} y={96} width={280} height={300} className="fill-ink-900 stroke-white" strokeWidth={1.5} />
        <text x={sheetX + 24} y={134} fontSize={18} fontFamily="var(--font-mono)" fontWeight={600} className="fill-white">
          ENQ-0412
        </text>
        <text x={sheetX + 24} y={156} fontSize={13} className="fill-slate-500">
          Chakan · Metro viaduct
        </text>
        <path d={`M${sheetX + 24} 172 H${sheetX + 256}`} className="stroke-white/30" />
        {[
          ["First start", "12 Jan"],
          ["Raised by", "Sales"],
        ].map(([k, v], index) => (
          <g key={k}>
            <text x={sheetX + 24} y={198 + index * 24} fontSize={13} className="fill-slate-500">{k}</text>
            <text x={sheetX + 256} y={198 + index * 24} fontSize={13} textAnchor="end" className="fill-white">{v}</text>
          </g>
        ))}
        {["2 × 100t crawler", "1 × 250t all-terrain"].map((line, index) => (
          <g key={line}>
            <rect x={sheetX + 24} y={260 + index * 44} width={232} height={34} className="fill-ink-850 stroke-white/30" />
            <text x={sheetX + 36} y={282 + index * 44} fontSize={14} fontWeight={600} className="fill-white">{line}</text>
          </g>
        ))}
        <path d={`M${sheetX + 140} 396 V${GROUND}`} className="stroke-white/40" strokeDasharray="3 5" />
      </g>
      <Callout x={1140} y={120} n="02" title="Logged once" lines={["Site, dates and every crane line", "in one record the team shares."]} />

      {/* 03 · yards, RFQs out, quotes back */}
      {yards.map((yard) => (
        <g key={yard.name}>
          <Yard x1={yard.x1} x2={yard.x2} name={`${yard.name}`} />
          <motion.path
            d={arc(yard.x1 + 70)}
            className="stroke-white/45"
            strokeWidth={1.4}
            strokeDasharray="5 7"
            fill="none"
            style={{ pathLength: arcs }}
          />
        </g>
      ))}
      <Callout x={1400} y={66} n="03" title="RFQs out, quotes back" lines={["Every vendor with a match, asked at once.", "Prices return to the same thread."]} />

      {yards.map((yard, index) => {
        const tagX = yard.x1 + 150;
        const tagY = GROUND - 214;
        const awarded = yard.name === "Chakan";
        return (
          <motion.g key={`q${yard.name}`} style={{ opacity: quotes[index] }}>
            <path d={`M${tagX} ${tagY + 40} V${tagY + 60}`} className="stroke-white/40" />
            <rect x={tagX - 56} y={tagY} width={112} height={40} className="fill-ink-900 stroke-white" strokeWidth={1.3} />
            {awarded ? <motion.rect x={tagX - 56} y={tagY} width={112} height={40} className="fill-accent-500" style={{ opacity: award }} /> : null}
            <text x={tagX - 44} y={tagY + 25} fontSize={15} fontFamily="var(--font-mono)" fontWeight={600} className="fill-white">
              {yard.quote}
            </text>
            <text x={tagX + 44} y={tagY + 25} fontSize={12} textAnchor="end" className="fill-slate-500">
              {yard.tat}
            </text>
          </motion.g>
        );
      })}

      {/* 04 · award */}
      <motion.g style={{ opacity: award }}>
        <Callout
          x={2160}
          y={66}
          n="04"
          title="Awarded to Chakan"
          lines={["Lowest price, quickest reply.", "₹ 38,000 negotiated off the first quote."]}
        />
      </motion.g>

      {/* road side */}
      {[2560, 2780, 3010, 3240, 3420].map((x) => (
        <Tree key={x} x={x} />
      ))}
      <Callout x={2820} y={150} n="05" title="Tracked to site" lines={["Followed along the road route,", "38 km from the yard to the viaduct."]} />

      {/* 05 · the viaduct */}
      <g>
        {[3740, 3920, 4100, 4280].map((x) => (
          <rect key={x} x={x - 14} y={248} width={28} height={GROUND - 248} className="fill-ink-900 stroke-white" strokeWidth={1.5} />
        ))}
        <path d={`M3700 230 H3920 M4100 230 H${W}`} className="stroke-white" strokeWidth={1.5} />
        <rect x={3700} y={230} width={220} height={18} className="fill-ink-850 stroke-white" strokeWidth={1.5} />
        <rect x={4100} y={230} width={W - 4100} height={18} className="fill-ink-850 stroke-white" strokeWidth={1.5} />
        <text x={3700} y={210} fontSize={13} fontFamily="var(--font-mono)" letterSpacing="0.1em" className="fill-slate-500">
          SITE · METRO VIADUCT
        </text>
      </g>

      {/* the crane, stood up on site */}
      <motion.g style={{ opacity: erect }}>
        <g className="stroke-white" strokeWidth={1.6}>
          <path d={`M3870 ${GROUND - 14} H3990 V${GROUND} H3870 Z`} className="fill-ink-900" />
          <path d={`M3884 ${GROUND - 14} V${GROUND - 54} H3966 V${GROUND - 14}`} className="fill-ink-900" />
          <path d={`M3900 ${GROUND - 54} V${GROUND - 78} H3936 V${GROUND - 54}`} className="fill-ink-850" />
        </g>
        <motion.path
          d={`M3940 ${GROUND - 60} L4010 120`}
          className="stroke-accent-500"
          strokeWidth={6}
          strokeLinecap="round"
          style={{ pathLength: erect }}
        />
        <motion.path
          d={`M3940 ${GROUND - 60} L4010 120`}
          className="stroke-ink-950"
          strokeWidth={1.5}
          strokeDasharray="6 6"
          style={{ pathLength: erect }}
        />
        <motion.g style={{ y: lower }}>
          <path d="M4010 120 V170" className="stroke-white/80" strokeWidth={1} />
          <rect x={3930} y={170} width={160} height={16} className="fill-accent-500" />
        </motion.g>
      </motion.g>

      {/* red thread: phone → sheet */}
      <motion.path
        d={`M520 330 C 640 330, 700 250, ${sheetX + 8} 252`}
        className="stroke-accent-500"
        strokeWidth={2.4}
        fill="none"
        style={{ pathLength: thread1 }}
      />
      {/* sheet → Chakan */}
      <motion.path d={arc(2190)} className="stroke-accent-500" strokeWidth={2.4} fill="none" style={{ pathLength: arcs }} />
      {/* along the road, behind the truck */}
      <motion.path
        d={`M${TRUCK_FROM} ${ROAD - 4} H${TRUCK_TO}`}
        className="stroke-accent-500"
        strokeWidth={3}
        fill="none"
        style={{ pathLength: drive }}
      />

      {/* the low-bed: parked at Chakan, then down the road */}
      <motion.g style={{ x: truckX, opacity: truckFade }}>
        <g transform={`translate(0 ${ROAD + 6})`}>
          <Lowbed />
        </g>
      </motion.g>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// the section
// ---------------------------------------------------------------------------

export function JourneySection({ heading }: { heading: ReactNode }) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const size = useRef({ scale: 1, viewW: 0, drawW: 0 });
  const reduced = useReducedMotion();

  const { scrollYProgress } = useScroll({ target: trackRef, offset: ["start start", "end end"] });
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 28, mass: 0.5 });
  const [active, setActive] = useState(0);

  useLayoutEffect(() => {
    const element = viewRef.current;
    if (!element) return;
    const measure = () => {
      const scale = element.clientHeight / H;
      size.current = { scale, viewW: element.clientWidth, drawW: W * scale };
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const centre = useTransform(progress, CAMERA_P, CAMERA_X);
  const cameraX = useTransform(centre, (x) => {
    const { scale, viewW, drawW } = size.current;
    if (!drawW) return 0;
    return Math.min(0, Math.max(viewW - drawW, viewW / 2 - x * scale));
  });

  useMotionValueEvent(scrollYProgress, "change", (value) => {
    let next = 0;
    STEP_AT.forEach((at, index) => {
      if (value >= at) next = index;
    });
    setActive((current) => (current === next ? current : next));
  });

  const bar = useTransform(progress, [0, 1], [0, 1]);

  // Reduced motion: no pinning, the finished drawing scrolls sideways.
  if (reduced) {
    return (
      <section id="how" className="scroll-mt-24">
        {heading}
        <div className="mt-10 h-[70vh] min-h-[420px] overflow-x-auto border-y border-ink-800">
          <Panorama p={FINISHED} />
        </div>
      </section>
    );
  }

  return (
    <section id="how" className="scroll-mt-24">
      {heading}
      <div ref={trackRef} className="relative mt-10" style={{ height: "420vh" }}>
        <div className="sticky top-20 h-[calc(100svh-5rem)]">
          {/* full bleed, so the drawing runs edge to edge */}
          <div className="relative left-1/2 flex h-full w-screen -translate-x-1/2 flex-col border-y border-ink-800">
            <div ref={viewRef} className="relative min-h-0 flex-1 overflow-hidden">
              <motion.div className="h-full w-max" style={{ x: cameraX }}>
                <Panorama p={progress} />
              </motion.div>
            </div>

            <div className="border-t border-ink-800 px-4 py-3 sm:px-8 lg:px-10">
              <div className="mx-auto flex max-w-6xl items-center gap-6">
                <ol className="flex flex-1 items-center justify-between gap-3 font-mono text-[13px] sm:justify-start sm:gap-8">
                  {STEPS.map((step, index) => (
                    <li
                      key={step.n}
                      className={cn(
                        "transition-colors duration-300",
                        index === active ? "text-white" : index < active ? "text-slate-600" : "text-slate-500/70",
                      )}
                    >
                      <span className={cn(index === active && "text-accent-500")}>{step.n}</span>
                      <span className="ml-1.5 hidden sm:inline">{step.label}</span>
                    </li>
                  ))}
                </ol>
                <div className="hidden h-px w-40 bg-ink-800 md:block">
                  <motion.div className="h-px origin-left bg-white" style={{ scaleX: bar }} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

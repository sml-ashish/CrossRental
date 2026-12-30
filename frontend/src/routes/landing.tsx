import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { BorderBeam } from "border-beam";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import {
  ArrowRight,
  CalendarCheck,
  FileText,
  MapPin,
  Scale,
  ShieldCheck,
  Send,
  Check,
  X,
} from "lucide-react";
import { homeOf, useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { formatCapacityT, formatInr } from "@/lib/format";
import { BrandLogo } from "@/components/brand-logo";
import { SignInCard } from "@/components/sign-in-card";
import { FullPageSpinner } from "@/components/ui/spinner";

/**
 * The public home page: light, with a floating pill menu, a centred hero with
 * the Sanghvi crane in a card, a stats strip and a features grid.
 *
 * Sign-in is the existing sign-in card in a panel over the page. Links that
 * used to land on the sign-in card (`?as=staff`, and activation's
 * `?identifier=…&activated=…`) open the panel straight away.
 *
 * Motion: the hero comes in once, in order; sections fade up the first time
 * they scroll into view. Nothing moves for anyone who asked for reduced motion.
 */

const BRAND = "#F1221C";

/**
 * The stats strip. These are fixed text on a public page, so they must be
 * real figures supplied by SML; a value of "" hides that stat.
 */
const STATS: Array<{ value: string; label: string }> = [
  { value: "", label: "cranes listed" },
  { value: "", label: "approved vendors" },
  { value: "", label: "states served" },
];

/** Where "Contact" points. Empty hides the link until SML gives an address. */
const CONTACT_EMAIL = "";

/** Illustration only: example Pune areas pinned on the map. Not live data. */
const MAP_PINS: Array<{
  city: string;
  left: string;
  top: string;
  desktopOnly?: boolean;
}> = [
  // Beside the matching labels on the supplied Pune map, as laid out at 1440 wide.
  { city: "Baner", left: "-4.8%", top: "-0.7%", desktopOnly: true },
  { city: "Kothrud", left: "0.9%", top: "87.8%", desktopOnly: true },
  { city: "Viman Nagar", left: "100.2%", top: "-3.8%", desktopOnly: true },
  { city: "Hadapsar", left: "103.1%", top: "81.6%", desktopOnly: true },
];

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

/** Fades and lifts its content in the first time it scrolls into view. */
function Reveal({
  children,
  delay = 0,
  className,
  reduced,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  reduced: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (reduced) return;
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.1, rootMargin: "0px 0px -50px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [reduced]);
  const visible = reduced || shown;
  return (
    <div
      ref={ref}
      className={cn(
        "transition-[opacity,transform,filter] duration-500 ease-out",
        visible
          ? "translate-y-0 opacity-100 blur-none"
          : "translate-y-3 opacity-0 blur-[4px]",
        className,
      )}
      style={{ transitionDelay: visible ? `${delay}ms` : "0ms" }}
    >
      {children}
    </div>
  );
}

function RedButton({
  children,
  onClick,
  href,
}: {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const className =
    "inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-[#fff] shadow-[0_8px_20px_-8px_rgba(241,34,28,0.7)] transition-[background-color,scale] duration-150 ease-out hover:brightness-95 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F1221C]";
  return href ? (
    <a href={href} className={className} style={{ backgroundColor: BRAND }}>
      {children}
    </a>
  ) : (
    <button
      type="button"
      onClick={onClick}
      className={className}
      style={{ backgroundColor: BRAND }}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ bento
   Each tile pairs a short line with a small preview of that part of the
   product. The previews are illustrations with example values, not live data. */

function Tile({
  icon: Icon,
  title,
  body,
  dark = false,
  className,
  children,
  reduced,
  delay,
}: {
  icon: typeof MapPin;
  title: string;
  body: string;
  dark?: boolean;
  className?: string;
  children: ReactNode;
  reduced: boolean;
  delay: number;
}) {
  return (
    <Reveal
      reduced={reduced}
      delay={delay}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-[28px] border p-2",
        dark
          ? "border-slate-800 bg-slate-950 text-[#fff]"
          : "border-slate-200/80 bg-[#fff] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-20px_rgba(15,23,42,0.25)]",
        className,
      )}
    >
      <div
        className={cn(
          "relative min-h-[260px] flex-1 overflow-hidden rounded-[22px]",
          dark
            ? "bg-[#fff]/[0.04] ring-1 ring-[#fff]/10"
            : "bg-slate-50 ring-1 ring-slate-200/70",
        )}
      >
        {children}
      </div>
      <div className="px-4 pt-5 pb-4">
        <p
          className={cn(
            "inline-flex items-center gap-2 text-xs font-semibold tracking-wide uppercase",
            dark ? "text-[#fff]/50" : "text-[#F1221C]",
          )}
        >
          <Icon className="size-3.5" aria-hidden />
          {title}
        </p>
        <p
          className={cn(
            "mt-2 text-[17px] leading-snug font-medium text-pretty",
            dark ? "text-[#fff]/90" : "text-slate-900",
          )}
        >
          {body}
        </p>
      </div>
    </Reveal>
  );
}

const MINI_CARD =
  "rounded-2xl border border-slate-200/80 bg-[#fff] shadow-[0_8px_24px_-14px_rgba(15,23,42,0.35)]";

function FindPreview() {
  // Same fields as a row in Find cranes; "Best fit" lists exact capacity first, then nearest.
  const rows = [
    {
      t: 60,
      code: "SGC-000124",
      type: "All terrain crane",
      area: "Chakan",
      km: "12 km",
    },
    {
      t: 60,
      code: "OTC-000063",
      type: "Crawler crane",
      area: "Talegaon",
      km: "31 km",
    },
    {
      t: 75,
      code: "MKC-000210",
      type: "Truck mounted crane",
      area: "Hinjewadi",
      km: "18 km",
    },
  ];
  return (
    <div aria-hidden className="absolute inset-0">
      <img
        src="/crossrental/images/landing-map.webp"
        alt=""
        className="absolute inset-0 size-full object-cover opacity-70 select-none"
        draggable={false}
      />
      <div className="absolute inset-0 bg-gradient-to-r from-slate-50 via-slate-50/70 to-transparent" />
      <div
        className={cn(
          MINI_CARD,
          "absolute top-5 left-5 w-[min(320px,calc(100%-2.5rem))] p-2",
        )}
      >
        <div className="flex items-center justify-between px-2 pt-1 pb-2">
          <span className="text-[11px] font-medium text-slate-500">
            Cranes for {formatCapacityT(60)}
          </span>
          <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-[#fff]">
            Best fit
          </span>
        </div>
        {rows.map((row, i) => (
          <div
            key={row.code}
            className={cn(
              "flex items-center gap-3 rounded-xl px-2 py-2",
              i === 0 && "bg-[#fff1f0]",
            )}
          >
            <span className="flex size-10 shrink-0 flex-col items-center justify-center rounded-lg border border-slate-200 bg-[#fff]">
              <span className="text-[13px] leading-none font-semibold text-slate-900 tabular-nums">
                {row.t}
              </span>
              <span className="mt-0.5 text-[8px] font-semibold tracking-[0.12em] text-slate-400">
                T
              </span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-[12px] font-medium text-slate-800">
                {row.code}
              </span>
              <span className="block truncate text-[11px] text-slate-500">
                {row.type} · {row.area}
              </span>
            </span>
            <span className="text-right">
              <span className="block text-[12px] font-semibold text-slate-900 tabular-nums">
                {row.km}
              </span>
              <span className="block text-[10px] text-slate-400">road</span>
            </span>
          </div>
        ))}
      </div>
      <span className="absolute right-[22%] bottom-[22%] flex size-9 items-center justify-center rounded-full bg-[#F1221C] text-[#fff] shadow-lg ring-4 ring-[#fff] max-md:hidden">
        <MapPin className="size-4" />
      </span>
      <span className="absolute right-[22%] bottom-[22%] size-9 animate-ping rounded-full bg-[#F1221C]/30 motion-reduce:hidden max-md:hidden" />
    </div>
  );
}

function QuotesPreview() {
  // The comparison's own columns: vendor, current total and the thread's status.
  const quotes = [
    {
      vendor: "Vendor A",
      amount: formatInr(480_000),
      status: "Quoted",
      chip: "bg-amber-50 text-amber-700",
    },
    {
      vendor: "Vendor B",
      amount: formatInr(435_000),
      status: "Accepted",
      chip: "bg-sky-50 text-sky-700",
    },
    {
      vendor: "Vendor C",
      amount: formatInr(510_000),
      status: "Awaiting quote",
      chip: "bg-slate-100 text-slate-600",
    },
  ];
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex flex-col justify-center gap-2 px-5"
    >
      <p className="flex justify-between px-1 text-[11px] font-medium text-slate-500">
        <span>Vendor · status</span>
        <span>Current total</span>
      </p>
      {quotes.map((q) => (
        <div
          key={q.vendor}
          className={cn(
            MINI_CARD,
            "flex items-center justify-between gap-2 px-3 py-2.5",
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="text-[13px] font-medium whitespace-nowrap text-slate-800">
              {q.vendor}
            </span>
            <span
              className={cn(
                "truncate rounded-full px-2 py-0.5 text-[10px] font-semibold",
                q.chip,
              )}
            >
              {q.status}
            </span>
          </span>
          <span className="text-[13px] font-semibold whitespace-nowrap text-slate-900 tabular-nums">
            {q.amount}
          </span>
        </div>
      ))}
    </div>
  );
}

function RfqPreview() {
  const vendors = ["SG", "OT", "MK", "RJ", "AP"];
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex flex-col items-center justify-center gap-4"
    >
      <div className={cn(MINI_CARD, "flex items-center gap-3 px-4 py-3")}>
        <span className="inline-flex size-8 items-center justify-center rounded-xl bg-[#F1221C] text-[#fff]">
          <Send className="size-4" />
        </span>
        <span>
          <span className="block text-[13px] font-semibold text-slate-900">
            RFQ sent
          </span>
          <span className="block text-[11px] text-slate-500">
            to 5 vendors · 2 min ago
          </span>
        </span>
      </div>
      <div className="flex -space-x-2">
        {vendors.map((v, i) => (
          <span
            key={v}
            className="inline-flex size-9 items-center justify-center rounded-full border-2 border-[#fff] text-[11px] font-semibold text-slate-700"
            style={{
              backgroundColor: [
                "#fde2e1",
                "#e0ecff",
                "#def7ec",
                "#fef3c7",
                "#ede9fe",
              ][i],
            }}
          >
            {v}
          </span>
        ))}
      </div>
    </div>
  );
}

function AvailabilityPreview() {
  const rows = [
    {
      label: "Available",
      dot: "bg-emerald-500",
      chip: "bg-emerald-50 text-emerald-700",
      when: "Now",
    },
    {
      label: "Booked",
      dot: "bg-amber-500",
      chip: "bg-amber-50 text-amber-700",
      when: "Free 22 Dec",
    },
    {
      label: "On hire",
      dot: "bg-sky-500",
      chip: "bg-sky-50 text-sky-700",
      when: "Free 9 Jan",
    },
    {
      label: "Under maintenance",
      dot: "bg-slate-400",
      chip: "bg-slate-100 text-slate-600",
      when: "Ready 3 Jan",
    },
  ];
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex flex-col justify-center gap-2 px-5"
    >
      {rows.map((r) => (
        <div
          key={r.label}
          className={cn(
            MINI_CARD,
            "flex items-center justify-between px-3 py-2.5",
          )}
        >
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold",
              r.chip,
            )}
          >
            <span className={cn("size-1.5 rounded-full", r.dot)} />
            {r.label}
          </span>
          <span className="text-[11px] text-slate-500 tabular-nums">
            {r.when}
          </span>
        </div>
      ))}
    </div>
  );
}

function VendorsPreview() {
  // A vendor's onboarding as the app tracks it: invited, under review, approved.
  const steps = ["Invited", "Under review", "Approved"];
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex flex-col justify-center gap-3 px-5"
    >
      <div className={cn(MINI_CARD, "p-3")}>
        <div className="flex items-center gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#fde2e1] text-[12px] font-semibold text-[#b4120e]">
            VA
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-slate-900">
              Vendor A
            </span>
            <span className="block font-mono text-[11px] text-slate-500">
              VN-000128
            </span>
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
            <ShieldCheck className="size-3" />
            Approved
          </span>
        </div>
        <div className="mt-3 flex items-center">
          {steps.map((step, i) => (
            <span
              key={step}
              className="flex flex-1 items-center last:flex-none"
            >
              <span className="flex flex-col items-center gap-1">
                <span className="inline-flex size-5 items-center justify-center rounded-full bg-emerald-500 text-[#fff]">
                  <Check className="size-3" />
                </span>
                <span className="text-[10px] whitespace-nowrap text-slate-500">
                  {step}
                </span>
              </span>
              {i < steps.length - 1 ? (
                <span className="mx-1 mb-4 h-px flex-1 bg-emerald-300" />
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <span
          className={cn(
            MINI_CARD,
            "flex flex-1 items-center gap-2 px-3 py-2 text-[11px] font-medium text-slate-700",
          )}
        >
          <FileText className="size-3.5 text-[#F1221C]" />
          Load chart on file
        </span>
        <span
          className={cn(
            MINI_CARD,
            "flex flex-1 items-center gap-2 px-3 py-2 text-[11px] font-medium text-slate-700",
          )}
        >
          <CalendarCheck className="size-3.5 text-[#F1221C]" />
          Audit trail
        </span>
      </div>
    </div>
  );
}

export function LandingPage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as {
    identifier?: string;
    activated?: boolean;
    as?: string;
  };
  const reduced = useReducedMotion();

  // Links that used to land on the sign-in card open the panel straight away.
  const deepLinked = Boolean(
    search.identifier || search.activated || search.as,
  );
  const [signInOpen, setSignInOpen] = useState(deepLinked && !isAuthenticated);
  useEffect(() => {
    if (deepLinked && !isAuthenticated) setSignInOpen(true);
  }, [deepLinked, isAuthenticated]);

  // A signed-in user opening the site root goes straight to their home page,
  // not the marketing landing and its sign-in card.
  useEffect(() => {
    if (!isLoading && isAuthenticated && user) {
      void navigate({ to: homeOf(user), replace: true });
    }
  }, [isLoading, isAuthenticated, user, navigate]);

  useEffect(() => {
    if (reduced) return;
    const root = document.documentElement;
    const before = root.style.scrollBehavior;
    root.style.scrollBehavior = "smooth";
    return () => {
      root.style.scrollBehavior = before;
    };
  }, [reduced]);

  // Pulling past the top or bottom must not show a white page behind this one:
  // match the page colour and turn off the bounce while the home page is open.
  useEffect(() => {
    const { documentElement: html, body } = document;
    const before = [
      html.style.backgroundColor,
      body.style.backgroundColor,
      html.style.overscrollBehavior,
      body.style.overscrollBehavior,
    ];
    html.style.backgroundColor = "#f6f7f9";
    body.style.backgroundColor = "#f6f7f9";
    html.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    return () => {
      [
        html.style.backgroundColor,
        body.style.backgroundColor,
        html.style.overscrollBehavior,
        body.style.overscrollBehavior,
      ] = before as [string, string, string, string];
    };
  }, []);

  // Render gates live below every hook so the hook order never changes when
  // authentication state flips (the #300 hook-order crash on /#sign-in).
  if (!isLoading && isAuthenticated && user) {
    return <FullPageSpinner label="Opening your page" />;
  }

  const stats = STATS.filter((stat) => stat.value.trim() !== "");
  const openSignIn = () => setSignInOpen(true);
  const primaryAction =
    isAuthenticated && user ? (
      <RedButton href={homeOf(user)}>
        Open crossrental <ArrowRight className="size-4" aria-hidden />
      </RedButton>
    ) : (
      <RedButton onClick={openSignIn}>Sign in</RedButton>
    );

  return (
    <div
      className="theme-light min-h-screen overflow-x-clip bg-[#f6f7f9] text-slate-900"
      style={{ colorScheme: "light" }}
    >
      {/* ------------------------------------------------------------ menu */}
      <header className="fixed inset-x-0 top-0 z-40 px-4 pt-4">
        <nav
          aria-label="Main"
          className="mx-auto flex max-w-5xl items-center justify-between gap-2 rounded-full bg-[#fff] p-2 pl-5 shadow-[0_10px_30px_-12px_rgba(15,23,42,0.25)] ring-1 ring-slate-200/70"
        >
          <a
            href="#top"
            aria-label="crossrental home"
            className="shrink-0 text-slate-900"
          >
            <BrandLogo className="[&_span]:text-[22px] [&_svg]:size-8 [&_img]:size-8" />
          </a>
          <div className="hidden items-center gap-1 md:flex">
            {CONTACT_EMAIL ? (
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="rounded-full px-6 py-2.5 text-sm font-semibold text-slate-700 transition-colors duration-150 hover:text-slate-950"
              >
                Contact
              </a>
            ) : null}
          </div>
          {primaryAction}
        </nav>
      </header>

      <main id="top">
        {/* ------------------------------------------------------------ hero */}
        <section className="relative flex flex-col overflow-hidden pt-24 pb-10 md:min-h-svh md:pt-28">
          {/* The Pune map backdrop SML supplied; it carries its own fade at the top. */}
          <div aria-hidden className="pointer-events-none absolute inset-0">
            <img
              src="/crossrental/images/landing-map.webp"
              alt=""
              className="size-full object-cover select-none"
              draggable={false}
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  "linear-gradient(180deg, transparent 0%, transparent 90%, #f6f7f9 100%)",
              }}
            />
          </div>

          <div className="relative mx-auto max-w-6xl px-6 text-center">
            {/* The chip with the Libraries.dev border beam riding round it (sunset, colours held still). */}
            <div
              className="hero-in inline-flex"
              style={{ "--i": 0 } as CSSProperties}
            >
              <BorderBeam
                size="sm"
                colorVariant="sunset"
                staticColors
                theme="light"
                strength={0.8}
                className="rounded-full"
              >
                <p className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-[#fff] px-3 py-1 text-xs font-medium text-slate-600">
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: BRAND }}
                    aria-hidden
                  />
                  Sanghvi Movers · crane cross-rental
                </p>
              </BorderBeam>
            </div>
            <h1
              className="hero-in mt-6 text-[2.5rem] leading-[1.12] font-semibold tracking-[-0.01em] text-balance text-slate-950 md:text-[clamp(2.5rem,min(4.4vw,7.5svh),4.25rem)] lg:whitespace-nowrap"
              style={{ "--i": 1 } as CSSProperties}
            >
              The right crane, on site, sooner.
            </h1>
            <p
              className="hero-in mx-auto mt-6 max-w-2xl text-base leading-relaxed text-pretty text-slate-600 md:text-lg"
              style={{ "--i": 2 } as CSSProperties}
            >
              Source, quote and award cranes with approved vendors, all in one
              place.
            </p>
            <div
              className="hero-in mt-9 flex flex-wrap items-center justify-center gap-3"
              style={{ "--i": 3 } as CSSProperties}
            >
              {primaryAction}
              <a
                href="#features"
                className="inline-flex items-center gap-2 rounded-full border border-slate-300 bg-[#fff] px-5 py-2.5 text-sm font-semibold text-slate-800 transition-[background-color,scale] duration-150 ease-out hover:bg-slate-50 active:scale-[0.97]"
              >
                See what it does
              </a>
            </div>
          </div>

          {/* Example cranes pinned on the map, and one opened up as a card. */}
          <div
            className="hero-in relative mx-auto mt-8 w-full max-w-6xl min-h-[460px] flex-1 px-6 md:min-h-[380px]"
            style={{ "--i": 4 } as CSSProperties}
          >
            {MAP_PINS.map((pin) => (
              <span
                key={pin.city}
                aria-hidden
                className={cn(
                  "absolute inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-[#fff] py-1 pr-3 pl-1 text-xs font-medium text-slate-700 shadow-[0_6px_16px_-8px_rgba(15,23,42,0.35)]",
                  pin.desktopOnly && "max-md:hidden",
                )}
                style={{ left: pin.left, top: pin.top }}
              >
                <span
                  className="inline-flex size-5 items-center justify-center rounded-full text-[#fff]"
                  style={{ backgroundColor: BRAND }}
                >
                  <MapPin className="size-3" aria-hidden />
                </span>
                {pin.city}
              </span>
            ))}

            <figure className="absolute top-0 left-1/2 w-[min(320px,calc(100%-3rem))] -translate-x-1/2">
              <div className="rounded-3xl border border-slate-200 bg-[#fff] p-3 shadow-[0_30px_60px_-24px_rgba(15,23,42,0.45)]">
                <div className="relative overflow-hidden rounded-2xl bg-slate-100">
                  <img
                    src="/crossrental/images/sanghvi-crane-photo.jpg"
                    alt="A Sanghvi all-terrain crane"
                    width={1000}
                    height={341}
                    className="aspect-[1000/341] w-full object-cover select-none"
                    draggable={false}
                  />
                  <span className="absolute top-2 right-2 rounded-full bg-[#fff] px-2 py-0.5 text-[11px] font-medium text-slate-500 ring-1 ring-slate-200">
                    Example
                  </span>
                </div>
                <figcaption className="px-1.5 pt-3 pb-1 text-left">
                  <p className="text-[15px] font-semibold text-slate-950">
                    All terrain crane · {formatCapacityT(60)}
                  </p>
                  <p className="mt-1 inline-flex items-center gap-1 text-xs text-slate-500">
                    <MapPin className="size-3.5" aria-hidden />
                    Pune, Maharashtra · 18 km from site
                  </p>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                      <span
                        className="size-1.5 rounded-full bg-emerald-500"
                        aria-hidden
                      />
                      Available
                    </span>
                    <span className="text-xs font-medium text-slate-700">
                      Boom 40 m
                    </span>
                  </div>
                </figcaption>
              </div>
              <span
                aria-hidden
                className="mx-auto mt-3 flex size-9 items-center justify-center rounded-full text-[#fff] ring-4 ring-[#fff] shadow-md"
                style={{ backgroundColor: BRAND }}
              >
                <MapPin className="size-4" />
              </span>
            </figure>
          </div>
        </section>

        {/* ----------------------------------------------------------- stats */}
        {stats.length > 0 ? (
          <section aria-label="crossrental in numbers" className="px-6">
            <Reveal reduced={reduced} className="mx-auto max-w-5xl">
              <dl
                className={cn(
                  "mx-auto grid divide-slate-200 rounded-3xl border border-slate-200 bg-[#fff] max-md:divide-y md:divide-x",
                  stats.length >= 4
                    ? "md:grid-cols-4"
                    : stats.length === 3
                      ? "md:grid-cols-3"
                      : stats.length === 2
                        ? "max-w-xl md:grid-cols-2"
                        : "max-w-xs",
                )}
              >
                {stats.map((stat) => (
                  <div
                    key={stat.label}
                    className="flex flex-col px-6 py-6 text-center"
                  >
                    <dt className="text-sm text-slate-500">{stat.label}</dt>
                    <dd className="order-first text-4xl font-semibold tracking-tight text-slate-950 tabular-nums">
                      {stat.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          </section>
        ) : null}

        {/* -------------------------------------------------------- features */}
        <section id="features" className="scroll-mt-24 px-6 py-24">
          <div className="mx-auto max-w-6xl">
            <Reveal reduced={reduced} className="mx-auto max-w-2xl text-center">
              <h2 className="text-4xl font-semibold tracking-tight text-slate-950 md:text-5xl">
                Everything a crane hire needs
              </h2>
              <p className="mt-4 text-base text-slate-600 md:text-lg">
                From the enquiry to the award, SML and its vendors work in the
                same place.
              </p>
            </Reveal>

            <div className="mt-14 grid gap-4 md:grid-cols-6 md:auto-rows-[minmax(360px,auto)]">
              <Tile
                reduced={reduced}
                delay={0}
                className="md:col-span-4"
                icon={MapPin}
                title="Match cranes"
                body="Approved vendor cranes, ranked by fit and by road distance from their yard to your site."
              >
                <FindPreview />
              </Tile>
              <Tile
                reduced={reduced}
                delay={60}
                className="md:col-span-2"
                icon={Scale}
                title="Compare quotes"
                body="Each vendor’s offer in its own thread, with the current totals side by side."
              >
                <QuotesPreview />
              </Tile>
              <Tile
                reduced={reduced}
                delay={120}
                className="md:col-span-2"
                icon={FileText}
                title="Send RFQs"
                body="Pick the cranes, and every vendor gets the job details at once."
              >
                <RfqPreview />
              </Tile>
              <Tile
                reduced={reduced}
                delay={180}
                className="md:col-span-2"
                icon={CalendarCheck}
                title="Live availability"
                body="Crane statuses with the date each busy crane is free again."
              >
                <AvailabilityPreview />
              </Tile>
              <Tile
                reduced={reduced}
                delay={240}
                className="md:col-span-2"
                icon={ShieldCheck}
                title="Verified vendors"
                body="Vendors join by invitation, and SML approves each one."
              >
                <VendorsPreview />
              </Tile>
            </div>
          </div>
        </section>
      </main>

      {/* ---------------------------------------------------------- footer */}
      <footer className="border-t border-slate-200 bg-[#fff] px-6 py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-3 text-sm text-slate-500 md:flex-row md:items-center">
          <p>
            © {new Date().getFullYear()} Sanghvi Movers Limited · authorised
            users and invited vendors only
          </p>
          {CONTACT_EMAIL ? (
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="font-medium text-slate-700 hover:text-slate-950"
            >
              {CONTACT_EMAIL}
            </a>
          ) : null}
        </div>
      </footer>

      {/* ------------------------------------------------- sign-in panel */}
      <BaseDialog.Root open={signInOpen} onOpenChange={setSignInOpen}>
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className="fixed inset-0 z-[80] bg-slate-950/50 backdrop-blur-sm transition-opacity duration-200 ease-out data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
          <BaseDialog.Viewport className="fixed inset-0 z-[81] flex items-center justify-center overflow-y-auto p-4">
            <BaseDialog.Popup className="auth-shell theme-dark relative w-full max-w-[440px] text-[#fff] outline-none transition-[opacity,scale] duration-200 ease-out data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0">
              <BaseDialog.Title className="sr-only">
                Sign in to crossrental
              </BaseDialog.Title>
              <BaseDialog.Close
                aria-label="Close sign-in"
                className="absolute top-4 right-4 z-10 inline-flex size-8 items-center justify-center rounded-full text-[#fff]/60 hover:bg-[#fff]/10 hover:text-[#fff]"
              >
                <X className="size-4" aria-hidden />
              </BaseDialog.Close>
              <SignInCard
                identifier={search.identifier}
                activated={search.activated}
                initialTab={search.as === "staff" ? "staff" : "vendor"}
              />
            </BaseDialog.Popup>
          </BaseDialog.Viewport>
        </BaseDialog.Portal>
      </BaseDialog.Root>
    </div>
  );
}

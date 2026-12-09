import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Star } from "lucide-react";
import { ROLE_HOME, useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";

/**
 * Public landing page for crossrental.
 *
 * The layout follows the supplied design: a hero with a drifting atmosphere, a
 * mission statement over a row of labels, two large cards and a wordmark footer.
 * The words are ours. The page is dark whichever theme the portal is set to, with
 * fixed colours, so it keeps its look. Motion (reveals, drift, parallax) is skipped
 * for anyone who has asked for reduced motion.
 *
 * The three pictures in the hero are hosted by the designer's site; copy them
 * into /public and point these URLs there before relying on the page long-term.
 */

const ATMOSPHERE = "https://framerusercontent.com/images/9zvwRJAavKKacVyhFCwHyXW1U.png?width=1536&height=1024";
const HAND_LEFT = "https://framerusercontent.com/images/KNhiA5A2ykNYqNkj04Hk6BVg5A.png?width=1540&height=1320";
const HAND_RIGHT = "https://framerusercontent.com/images/X89VFCABCEjjZ4oLGa3PjbOmsA.png?width=1542&height=1002";

const NOISE =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

const GLOW: CSSProperties = { textShadow: "0 0 12px rgba(255,255,255,0.71)" };
const SERIF: CSSProperties = { fontFamily: "'Playfair Display', serif" };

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
        "transition-[opacity,transform] duration-[800ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        visible ? "translate-y-0 opacity-100" : "translate-y-[30px] opacity-0",
        className,
      )}
      style={{ transitionDelay: visible ? `${delay}ms` : "0ms" }}
    >
      {children}
    </div>
  );
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

export function LandingPage() {
  const { user, isAuthenticated } = useAuth();
  const reduced = useReducedMotion();
  const appHome = user ? ROLE_HOME[user.role] : "/app";

  const [scrolled, setScrolled] = useState(false);
  const [clock, setClock] = useState(() => formatClock(new Date()));
  const heroRef = useRef<HTMLDivElement>(null);
  const upRef = useRef<HTMLDivElement>(null);
  const downRef = useRef<HTMLDivElement>(null);

  // Pulling the page past its edge (a trackpad or touch bounce) shows whatever is behind
  // it, so the page and the document both go dark while this screen is open, and the
  // bounce is switched off. Both are put back on the way out.
  useEffect(() => {
    const { documentElement: html, body } = document;
    const before = [html.style.backgroundColor, body.style.backgroundColor, html.style.overscrollBehavior, body.style.overscrollBehavior];
    html.style.backgroundColor = "#050505";
    body.style.backgroundColor = "#050505";
    html.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    return () => {
      [html.style.backgroundColor, body.style.backgroundColor, html.style.overscrollBehavior, body.style.overscrollBehavior] = before as [
        string,
        string,
        string,
        string,
      ];
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(formatClock(new Date())), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Smooth in-page jumps, and the scroll-driven bits, one frame at a time.
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.scrollBehavior;
    if (!reduced) root.style.scrollBehavior = "smooth";
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      setScrolled(y > 50);
      if (reduced) return;
      if (heroRef.current && y < 1000) {
        heroRef.current.style.transform = `translateY(${y * 0.4}px)`;
        heroRef.current.style.opacity = String(Math.max(0, 1 - y / 600));
      }
      if (upRef.current) upRef.current.style.transform = `translateY(${y * -0.05}px)`;
      if (downRef.current) downRef.current.style.transform = `translateY(${y * 0.05}px)`;
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      root.style.scrollBehavior = before;
    };
  }, [reduced]);

  const signIn = (className: string, label: ReactNode) =>
    isAuthenticated ? (
      <a href={appHome} className={className}>
        {label}
      </a>
    ) : (
      <Link to="/auth/login" className={className}>
        {label}
      </Link>
    );

  return (
    <div
      className="theme-dark min-h-screen overflow-x-clip bg-[#050505] text-white selection:bg-[#FF4500] selection:text-white"
      style={{ fontFamily: "'Inter', sans-serif" }}
    >
      {/* grain over the whole page */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 z-50 opacity-[0.05] mix-blend-overlay"
        style={{ backgroundImage: NOISE }}
      />

      {/* ------------------------------------------------------------ nav */}
      <header
        className={cn(
          "fixed inset-x-0 top-0 z-40 transition-all duration-500",
          scrolled ? "border-b border-white/5 bg-[#050505]/80 py-4 backdrop-blur-md" : "py-8",
        )}
      >
        <nav aria-label="Main" className="container mx-auto flex items-center justify-between px-6">
          <a href="#top" className="text-2xl font-bold tracking-tighter" style={SERIF} aria-label="crossrental home">
            crossrental.
          </a>
          <div className="hidden items-center space-x-8 md:flex">
            <a href="#expertise" className="text-sm text-gray-400 transition-colors duration-300 hover:text-white">
              Overview
            </a>
            <a href="#works" className="text-sm text-gray-400 transition-colors duration-300 hover:text-white">
              Who it is for
            </a>
          </div>
          {signIn(
            "inline-flex items-center justify-center rounded-full bg-white px-6 py-3 text-sm font-medium text-black transition-all duration-300 hover:scale-105 hover:bg-gray-100",
            isAuthenticated ? "Open app" : "Sign in",
          )}
        </nav>
      </header>

      <main id="top">
        {/* ---------------------------------------------------------- hero */}
        <section className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#050505] pt-32 pb-20">
          <div aria-hidden className="pointer-events-none absolute inset-0 z-0 select-none">
            <div className="absolute top-0 left-0 h-full w-full opacity-60 mix-blend-screen">
              <img src={ATMOSPHERE} alt="" className="h-full w-full object-cover object-center opacity-80" />
            </div>
            <div className="absolute inset-0 z-10 bg-gradient-to-b from-transparent via-transparent to-[#050505]" />
          </div>

          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute -left-[10%] top-[-10%] z-10 w-[50vw] max-w-[800px] opacity-80 mix-blend-hard-light md:top-[-15%] md:left-[-5%] md:w-[40vw]",
              !reduced && "landing-float-a",
            )}
          >
            <img src={HAND_LEFT} alt="" className="h-auto w-full object-contain" />
          </div>

          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute -right-[10%] bottom-[-10%] z-10 w-[45vw] max-w-[700px] opacity-80 mix-blend-hard-light md:right-[-5%] md:bottom-[-5%] md:w-[35vw]",
              !reduced && "landing-float-b",
            )}
          >
            <img src={HAND_RIGHT} alt="" className="h-auto w-full object-contain" />
          </div>

          <div className="container relative z-20 mx-auto flex h-full flex-col items-center justify-center px-6 text-center">
            <div ref={heroRef} className="mx-auto max-w-4xl">
              <Reveal reduced={reduced}>
                <h1
                  className="mb-6 text-5xl leading-[1.1] font-medium tracking-tight text-[#ffe0e0] mix-blend-overlay md:text-7xl"
                  style={{ ...SERIF, ...GLOW }}
                >
                  crossrental. <br />
                  <span className="font-light text-[#ffe0e0] italic">Crane sourcing, in one place.</span>
                </h1>
              </Reveal>

              <Reveal reduced={reduced} delay={200}>
                <p
                  className="mx-auto mb-16 max-w-lg text-base leading-relaxed font-light tracking-wide text-[#ffe0e0]/90 mix-blend-overlay md:text-lg"
                  style={GLOW}
                >
                  From the first enquiry to the crane on site. One workspace for the Sanghvi team and the vendors who supply its
                  cranes.
                </p>
              </Reveal>

              <Reveal reduced={reduced} delay={400} className="flex flex-col items-center gap-6">
                <div className="group relative">
                  <div className="absolute inset-0 rounded-full bg-[#FF4500]/20 opacity-0 blur-xl transition-opacity duration-500 group-hover:opacity-50" />
                  {signIn(
                    "relative flex items-center gap-3 rounded-full border border-white/20 bg-white/5 px-6 py-2 text-xs tracking-widest text-white/80 uppercase backdrop-blur-sm transition-colors duration-300 hover:bg-white/10 md:text-sm",
                    <>
                      <span>{isAuthenticated ? "Open crossrental" : "Sign in"}</span>
                      <ArrowRight className="size-4" aria-hidden />
                    </>,
                  )}
                </div>

                <div className="mt-8 flex items-center gap-4 font-mono text-[10px] tracking-widest text-white/40 uppercase md:text-xs">
                  <span>{clock}</span>
                  <span className="h-3 w-px bg-white/20" aria-hidden />
                  <span>Sanghvi Movers Limited</span>
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        {/* -------------------------------------------------------- mission */}
        <section id="expertise" className="relative py-32">
          <div className="container mx-auto px-6">
            <Reveal reduced={reduced} className="mx-auto max-w-4xl text-center">
              <h2 className="mb-12 text-3xl leading-tight text-white/90 md:text-5xl lg:text-6xl" style={SERIF}>
                We bring every enquiry, vendor and quote into one place.
              </h2>
              <p className="text-xl leading-relaxed font-light text-gray-500 md:text-2xl">
                No more email threads and spreadsheets. The team and its vendors work the same job from the same screen.
              </p>
            </Reveal>

            <ul className="mt-32 grid grid-cols-2 items-center justify-items-center gap-8 opacity-40 grayscale transition-all duration-500 hover:grayscale-0 md:grid-cols-4">
              {["Vendor network", "RFQ inbox", "Crane map", "Quotes"].map((label, index) => (
                <li key={label}>
                  <Reveal reduced={reduced} delay={index * 100} className="text-xl font-bold tracking-widest uppercase">
                    {label}
                  </Reveal>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ----------------------------------------------------------- cards */}
        <section id="works" className="relative overflow-hidden py-40">
          <div className="relative z-10 container mx-auto px-6">
            <Reveal reduced={reduced} className="mb-32">
              <h2 className="text-center text-5xl md:text-7xl" style={SERIF}>
                Built for both <br />
                <span className="italic">sides of the job</span>
              </h2>
            </Reveal>

            <div className="mx-auto grid max-w-5xl grid-cols-1 gap-8 md:grid-cols-2">
              <div ref={downRef}>
                <Reveal
                  reduced={reduced}
                  className="group flex aspect-[4/5] flex-col justify-between rounded-3xl bg-[#FF4500] p-8 shadow-2xl hover:shadow-[0_20px_50px_rgba(255,69,0,0.3)] md:p-12"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/10 transition-transform duration-500 group-hover:rotate-45">
                      <Star className="size-6 text-black" aria-hidden />
                    </div>
                    <span className="rounded-full border border-black/20 px-3 py-1 text-sm font-medium text-black">01</span>
                  </div>

                  <div>
                    <h3 className="mb-4 text-4xl leading-none tracking-tight text-black md:text-5xl" style={SERIF}>
                      The Sanghvi <br />
                      team
                    </h3>
                    <p className="text-lg leading-snug text-black/70">
                      Log the enquiry, send RFQs to the vendors who can supply, compare quotes and award the job. Find cranes on the
                      map, with the road from each yard to site.
                    </p>
                  </div>

                  <div className="mt-8 h-px w-full bg-black/10" />
                </Reveal>
              </div>

              <div ref={upRef} className="md:mt-24">
                <Reveal
                  reduced={reduced}
                  delay={150}
                  className="group flex aspect-[4/5] flex-col justify-between rounded-3xl border border-white/10 bg-[#111] p-8 shadow-2xl hover:border-[#FF4500]/50 md:p-12"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/5 transition-transform duration-500 group-hover:scale-110">
                      <ArrowRight className="size-6 -rotate-45 text-white" aria-hidden />
                    </div>
                    <span className="rounded-full border border-white/10 px-3 py-1 text-sm font-medium text-white/50">02</span>
                  </div>

                  <div>
                    <h3 className="mb-4 text-4xl leading-none tracking-tight text-white md:text-5xl" style={SERIF}>
                      Rental <br />
                      vendors
                    </h3>
                    <p className="text-lg leading-snug text-gray-400">
                      Answer the requests that match your fleet, quote and reply in the thread, and keep your cranes current. Vendors
                      join by invitation.
                    </p>
                  </div>

                  <div className="mt-8 h-px w-full bg-white/10" />
                </Reveal>
              </div>
            </div>
          </div>

          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-1/2 h-[120%] w-[120%] -translate-x-1/2 -translate-y-1/2 opacity-10"
            style={{ backgroundImage: "radial-gradient(circle, #333 1px, transparent 1px)", backgroundSize: "40px 40px" }}
          />
        </section>
      </main>

      {/* --------------------------------------------------------- footer */}
      <footer className="relative overflow-hidden border-t border-white/5 bg-[#050505] py-20">
        <div className="relative z-10 container mx-auto px-6">
          <div className="flex flex-col items-start justify-between gap-12 md:flex-row md:items-end">
            <div className="w-full md:w-auto">
              <p
                aria-hidden
                className="pointer-events-none text-[10vw] leading-[0.8] font-bold tracking-tighter text-white/10 select-none"
              >
                CROSSRENTAL.
              </p>
            </div>

            <div className="flex flex-col gap-8 text-right">
              <div className="flex flex-col gap-4 text-gray-400">
                {signIn("transition-colors hover:text-white", isAuthenticated ? "Open crossrental" : "Sign in")}
              </div>
              <p className="text-sm text-gray-600">Sanghvi Movers Limited · authorised users and invited vendors only</p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

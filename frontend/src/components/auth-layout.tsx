import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { BrandLogo } from "@/components/brand-logo";

/**
 * The look of the signed-out pages (home, activation, password reset), taken
 * from the home page: near-black, a film grain, a serif wordmark and an orange
 * glow. Always dark, whatever theme the app is set to.
 */

export const SERIF: React.CSSProperties = { fontFamily: "'Playfair Display', serif" };

const NOISE =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

/** Grain over the whole page. */
export function Grain() {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-50 opacity-[0.05] mix-blend-overlay"
      style={{ backgroundImage: NOISE }}
    />
  );
}

/**
 * Pulling the page past its edge (a trackpad or touch bounce) shows whatever is
 * behind it, so the document goes dark too while a signed-out page is open, and
 * the bounce is switched off. Both are put back on the way out.
 */
export function useDarkDocument() {
  useEffect(() => {
    const { documentElement: html, body } = document;
    const before = [html.style.backgroundColor, body.style.backgroundColor, html.style.overscrollBehavior, body.style.overscrollBehavior];
    html.style.backgroundColor = "#050505";
    body.style.backgroundColor = "#050505";
    html.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    return () => {
      [html.style.backgroundColor, body.style.backgroundColor, html.style.overscrollBehavior, body.style.overscrollBehavior] =
        before as [string, string, string, string];
    };
  }, []);
}

export function AuthLayout({ children }: { children: React.ReactNode }) {
  useDarkDocument();
  return (
    <div className="auth-shell theme-dark relative flex min-h-screen flex-col overflow-hidden bg-[#050505] text-white">
      <Grain />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[60vh] bg-[radial-gradient(ellipse_at_top,rgba(255,69,0,0.16),transparent_65%)]"
      />

      <header className="relative z-10">
        <div className="mx-auto flex h-20 max-w-6xl items-center px-6">
          <Link to="/" aria-label="crossrental home">
            <BrandLogo />
          </Link>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-10">{children}</main>

      <footer className="relative z-10 py-6">
        <p className="text-center text-xs text-white/40">Sanghvi Movers Limited &middot; authorised users and invited vendors only</p>
      </footer>
    </div>
  );
}

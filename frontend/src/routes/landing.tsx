import { Link } from "@tanstack/react-router";
import { ArrowRight, Inbox, ShieldCheck } from "lucide-react";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { ROLE_HOME, useAuth } from "@/lib/auth";

/**
 * Public landing page for crossrental.
 *
 * Most visitors are Sanghvi staff or invited vendors who want to sign in, so
 * the sign-in card is the first thing on the page and the rest stays short:
 * one line per step of a job. No artwork and no entrance motion, the page
 * should be ready the moment it loads.
 */

const STEPS = [
  { title: "Enquiry", body: "Log it by hand or import it from Excel." },
  { title: "RFQs", body: "Send the request to vendors whose fleet matches." },
  { title: "Quotes", body: "Compare, counter and reply in one thread." },
  { title: "Award", body: "Pick the quote and book the crane." },
  { title: "On site", body: "Follow the crane on the map, with the road from the yard." },
];

const ROLES = [
  {
    icon: ShieldCheck,
    title: "Sanghvi team",
    body: "Admin and sales. Enquiries, RFQs, quote comparison, awards and approvals.",
  },
  {
    icon: Inbox,
    title: "Rental vendors",
    body: "Requests that match your fleet, your quotes and your own response analytics.",
  },
];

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

export function LandingPage() {
  const { user, isAuthenticated } = useAuth();
  const appHome = user ? ROLE_HOME[user.role] : "/app";

  const signIn = (className: string) =>
    isAuthenticated ? (
      <a href={appHome} className={className}>
        Open crossrental
        <ArrowRight className="size-4" aria-hidden />
      </a>
    ) : (
      <Link to="/auth/login" className={className}>
        Sign in
        <ArrowRight className="size-4" aria-hidden />
      </Link>
    );

  return (
    <div className="flex min-h-screen flex-col bg-ink-950 font-[450] text-slate-700">
      <header className="sticky top-0 z-40 border-b border-ink-800 bg-ink-950/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-8">
          <a href="#top" aria-label="crossrental home">
            <Logo />
          </a>
          <div className="flex items-center gap-2">
            <ThemeToggle className="size-10 rounded-full" />
            {signIn("btn-secondary !py-2 !text-[14px]")}
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* ------------------------------------------------------------ hero */}
        <section className="px-4 pt-14 pb-16 sm:px-8 sm:pt-24 sm:pb-24">
          <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.1fr_0.9fr] lg:gap-20">
            <div>
              <p className="font-mono text-[13px] tracking-[0.12em] text-slate-500 uppercase">
                Sanghvi Movers Limited · Crane rental sourcing
              </p>
              <h1 className="enq-serif mt-4 text-balance text-[40px] leading-[1.08] font-medium tracking-tight text-white sm:text-[56px]">
                Crane sourcing, from enquiry to award.
              </h1>
              <p className="mt-5 max-w-lg text-pretty text-[18px] leading-8 text-slate-600">
                Log the enquiry, send RFQs to the vendors who can supply, compare quotes and award the job. Vendors
                answer requests and keep their fleet current in the same place.
              </p>
            </div>

            <div className="enq-card rounded-2xl border border-ink-800 bg-ink-900 p-6 sm:p-8">
              <h2 className="enq-serif text-[26px] leading-tight font-medium text-white">
                {isAuthenticated ? "Welcome back" : "Sign in"}
              </h2>
              <p className="mt-1.5 text-[15px] text-slate-500">
                {isAuthenticated ? "Pick up where you left off." : "One sign-in for the Sanghvi team and invited vendors."}
              </p>
              {signIn("btn-primary mt-5 w-full !py-2.5 !text-[15px]")}

              <ul className="mt-6 space-y-4 border-t border-ink-800 pt-6">
                {ROLES.map(({ icon: Icon, title, body }) => (
                  <li key={title} className="flex items-start gap-3">
                    <Icon className="mt-0.5 size-[18px] shrink-0 text-accent-500" aria-hidden />
                    <span>
                      <span className="block text-[15px] font-semibold text-white">{title}</span>
                      <span className="block text-[14px] leading-6 text-slate-500">{body}</span>
                    </span>
                  </li>
                ))}
              </ul>

              <p className="mt-6 text-[14px] leading-6 text-slate-500">
                <span className="font-medium text-neutral-300">New vendor?</span> Registration starts from the
                invitation email we send you. Ask your Sanghvi contact if you have not received one.
              </p>
            </div>
          </div>
        </section>

        {/* ----------------------------------------------------------- steps */}
        <section aria-labelledby="how" className="border-t border-ink-800 px-4 py-16 sm:px-8 sm:py-20">
          <div className="mx-auto max-w-6xl">
            <p className="font-mono text-[13px] tracking-[0.12em] text-slate-500 uppercase">How a job runs</p>
            <h2 id="how" className="enq-serif mt-3 max-w-xl text-balance text-[30px] leading-tight font-medium tracking-tight text-white sm:text-[36px]">
              One enquiry, start to finish. Nothing retyped, nothing lost in email.
            </h2>
            <ol className="mt-10 grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-5">
              {STEPS.map((step, index) => (
                <li key={step.title} className="border-t border-ink-800 pt-4">
                  <span className="font-mono text-[13px] text-accent-400 tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                  <p className="mt-2 text-[17px] font-semibold text-white">{step.title}</p>
                  <p className="mt-1 text-pretty text-[15px] leading-6 text-slate-500">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </main>

      <footer className="border-t border-ink-800 px-4 py-8 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 sm:flex-row">
          <Logo />
          <p className="text-[14px] text-slate-500">Sanghvi Movers Limited · authorised users and invited vendors only</p>
        </div>
      </footer>
    </div>
  );
}

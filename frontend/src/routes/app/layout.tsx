import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SanghviMark } from "@/components/brand-logo";
import {Agentation} from "agentation"
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeftRight,
  BarChart3,
  Building2,
  CalendarDays,
  ChevronDown,
  Compass,
  FileText,
  Inbox,
  KeyRound,
  LogOut,
  Menu,
  ShieldCheck,
  TrendingUp,
  Truck,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { homeOf, ROLE_HOME, roleLabel, useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { clearHistory, markBrowserHistoryPop, recordVisit } from "@/lib/navigationHistory";
import { ThemeToggle } from "@/components/ui/theme-toggle";

/**
 * The application shell.
 *
 * Navigation is a single top bar — the same one the discovery workspace wears —
 * so moving between screens never moves the way back. It scrolls horizontally
 * rather than wrapping, because a second row of links pushes every page down and
 * a bar that changes height between roles looks broken.
 *
 * Entries are declared per role and filtered by the signed-in user's role. This
 * is presentation only: hiding a link is a courtesy to the person using the
 * portal; the backend still refuses the request if it is made by hand.
 */
export interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  roles: readonly string[];
  exact?: boolean;
  /** Grouped under the "Admin" dropdown so the bar fits laptop widths. */
  admin?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { to: "/app/enquiries", label: "Enquiries", icon: Inbox, roles: ["sales_user", "admin_user"] },
  { to: "/app/discovery", label: "Match cranes", icon: Compass, roles: ["sales_user", "admin_user"] },
  { to: "/app/cranes", label: "All cranes", icon: Truck, roles: ["sales_user", "admin_user"] },
  {
    to: "/app/rfqs",
    label: "RFQs",
    icon: FileText,
    roles: ["vendor_user", "sales_user", "admin_user"],
  },
  {
    to: "/app/bookings",
    // The page is the crane-schedule calendar, not a list of bookings.
    label: "Crane schedule",
    icon: CalendarDays,
    roles: ["sales_user", "admin_user"],
  },
  { to: "/app/calendar", label: "Crane schedule", icon: CalendarDays, roles: ["vendor_user"] },
  { to: "/app/fleet", label: "My fleet", icon: Truck, roles: ["vendor_user"] },
  { to: "/app/profile", label: "Company profile", icon: Building2, roles: ["vendor_user"] },
  {
    to: "/app/vendor-analytics",
    label: "My performance",
    icon: TrendingUp,
    roles: ["vendor_user"],
  },
  {
    to: "/app/approvals",
    label: "Vendors",
    icon: Building2,
    roles: ["admin_user", "sales_user"],
  },
  {
    to: "/app/reports",
    label: "Reports",
    icon: BarChart3,
    roles: ["admin_user", "sales_user"],
  },
  {
    to: "/app/analytics",
    label: "Analytics",
    icon: TrendingUp,
    roles: ["admin_user", "sales_user"],
  },
  { to: "/app/users", label: "Users", icon: Users, roles: ["admin_user"], admin: true },
  { to: "/app/settings", label: "Settings", icon: ShieldCheck, roles: ["admin_user"], admin: true },
  { to: "/app/vendor-invitations", label: "Vendor invites", icon: UserPlus, roles: ["spoc", "admin_user"] },
  { to: "/app/admin", label: "Admin panel", icon: ShieldCheck, roles: ["admin_user"] },
  { to: "/app/developer", label: "Developer", icon: KeyRound, roles: ["admin_user", "sales_user"] },
];

export function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const adminButtonRef = useRef<HTMLButtonElement>(null);
  const [adminMenuPos, setAdminMenuPos] = useState<{ top: number; right: number } | null>(null);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const href = useRouterState({ select: (state) => state.location.href });

  // Remember every internal page as it opens. Browser Back/Forward and our own
  // Back button are both "restores": they trim the memory to the page reached
  // instead of appending it a second time.
  useEffect(() => {
    if (user) recordVisit(href);
  }, [href, user]);

  useEffect(() => {
    const onPopState = () => markBrowserHistoryPop();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // A drawer that survives a navigation is a drawer covering the thing the
  // person just asked for, so close it whenever the route changes.
  useEffect(() => {
    setOpen(false);
    setMenuOpen(false);
    setAdminOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open && !menuOpen && !adminOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setMenuOpen(false);
        setAdminOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, menuOpen, adminOpen]);

  if (!user) return null;

  const isDeveloper = Boolean(user.isDeveloper);
  const hasCr = Boolean(user.crAccess);
  const hasVp = Boolean(user.vpAccess);
  const items = NAV_ITEMS.filter((item) => {
    if (!item.roles.includes(user.role)) return false;
    if (item.to === "/app/admin") return user.role === "admin_user" && hasVp;
    if (item.to === "/app/vendor-invitations") return hasVp && (user.role === "spoc" || user.role === "admin_user");
    if (item.to === "/app/developer") return isDeveloper;
    // Internal CR pages require CR access.
    if (user.role !== "vendor_user" && item.to !== "/app/developer") return hasCr;
    // Vendor pages require CR access (this app is the CrossRental portal).
    if (user.role === "vendor_user") return hasCr;
    return true;
  });
  const mainItems = items.filter((item) => !item.admin);
  const adminItems = items.filter((item) => item.admin);
  const adminActive = adminItems.some((item) => pathname.startsWith(item.to));
  const vpUrl = (import.meta.env.VITE_VP_APP_URL as string | undefined)?.replace(/\/+$/, "");

  function onSignOut() {
    clearHistory();
    logout();
    void navigate({ to: "/auth/login" });
  }

  const initials = (user.fullName ?? user.email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  // The account chip shows the user's name and role; an email-only account
  // shows its address rather than a name fragment.
  const identity = (
    <div className="min-w-0">
      <p className="truncate text-sm font-medium text-slate-900">{user.fullName ?? user.email}</p>
      <p className="truncate text-xs text-slate-500">
        {roleLabel(user.role)}
        {user.vendorName ? ` · ${user.vendorName}` : ""}
      </p>
    </div>
  );

  return (
    <div className="app-shell min-h-screen">
      {/* Floating pill navigation: logo left, links centred, account right. Its
          outer height is --app-header-h, which full-height pages subtract. */}
      <header className="sticky top-0 z-30 h-[var(--app-header-h)] px-4 pt-4 sm:px-8 lg:px-10 print:hidden">
        <div className="flex h-14 w-full items-center gap-3 app-shell-bar rounded-full border pr-2 pl-3 shadow-[0_10px_30px_-14px_rgba(16,24,40,0.28)] sm:pl-5">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-ink-850 hover:text-white lg:hidden"
            aria-label="Open navigation"
            aria-expanded={open}
          >
            <Menu className="size-5" aria-hidden />
          </button>

          <Link to={homeOf(user)} className="flex shrink-0 items-center gap-2.5">
            <SanghviMark className="size-7" />
            <span className="text-[18px] font-semibold tracking-tight text-white">
              {!hasCr && hasVp ? "SConnect" : "crossrental"}
            </span>
          </Link>

          <nav
            aria-label="Main navigation"
            className="hidden min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto lg:flex"
          >
            {mainItems.map((item) => (
              <Link
                key={`${item.to}:${item.label}`}
                to={item.to}
                activeOptions={{ exact: item.exact ?? false }}
                className="shrink-0 rounded-full px-3.5 py-2 text-[15px] font-medium text-slate-600 transition-colors hover:text-white 2xl:px-4 2xl:text-[16px]"
                activeProps={{ className: "bg-ink-850 text-white ring-1 ring-ink-800" }}
              >
                {item.label}
              </Link>
            ))}
            {adminItems.length > 0 ? (
              <div className="relative shrink-0">
                <button
                  ref={adminButtonRef}
                  type="button"
                  onClick={() => {
                    if (!adminOpen && adminButtonRef.current) {
                      const rect = adminButtonRef.current.getBoundingClientRect();
                      setAdminMenuPos({ top: rect.bottom + 8, right: window.innerWidth - rect.right });
                    }
                    setAdminOpen((open) => !open);
                  }}
                  aria-expanded={adminOpen}
                  className={cn(
                    "flex shrink-0 items-center gap-1 rounded-full px-3.5 py-2 text-[15px] font-medium transition-colors hover:text-white 2xl:px-4 2xl:text-[16px]",
                    adminActive ? "bg-ink-850 text-white ring-1 ring-ink-800" : "text-slate-600",
                  )}
                >
                  Admin
                  <ChevronDown
                    className={cn("size-3.5 transition-transform duration-150", adminOpen && "rotate-180")}
                    aria-hidden
                  />
                </button>
                {adminOpen && adminMenuPos
                  ? createPortal(
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setAdminOpen(false)} aria-hidden />
                        <div
                          className="fixed z-50 flex w-44 flex-col rounded-xl border border-ink-800 bg-ink-900 py-1.5 shadow-xl"
                          style={{ top: adminMenuPos.top, right: adminMenuPos.right }}
                        >
                          {adminItems.map((item) => (
                            <Link
                              key={item.to}
                              to={item.to}
                              onClick={() => setAdminOpen(false)}
                              className="flex items-center gap-2.5 px-3.5 py-2 text-[15px] font-medium text-slate-600 transition-colors hover:bg-ink-850 hover:text-white"
                            >
                              <item.icon className="size-4" aria-hidden />
                              {item.label}
                            </Link>
                          ))}
                        </div>
                      </>,
                      document.body,
                    )
                  : null}
              </div>
            ) : null}
          </nav>

          <div className="relative ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
            <ThemeToggle className="size-10 rounded-full" />
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="Account"
              // bg-white / text-ink-950 flip with the theme: a black pill on the
              // light page, a white pill on the dark one.
              className="flex h-10 items-center gap-2 rounded-full bg-white pr-4 pl-1.5 text-[15px] font-medium text-ink-950 shadow-[0_6px_16px_-6px_rgba(0,0,0,0.45)] transition-opacity hover:opacity-90"
            >
              <span className="grid size-7 place-items-center rounded-full bg-ink-950/15 text-[12px] font-semibold tracking-wide">
                {initials || "U"}
              </span>
              <span className="hidden min-w-0 text-left sm:block">
                <span className="block max-w-[160px] truncate text-[13px] font-medium">
                  {user.fullName ?? user.email}
                </span>
                <span className="block text-[11px] font-normal text-slate-500">
                  {roleLabel(user.role)}
                </span>
              </span>
            </button>

            {menuOpen ? (
              <>
                <button
                  type="button"
                  aria-label="Close account menu"
                  className="fixed inset-0 z-[60] cursor-default"
                  onClick={() => setMenuOpen(false)}
                />
                <div
                  role="menu"
                  className="absolute top-12 right-0 z-[70] w-60 rounded-2xl border border-ink-800 bg-ink-900 p-2 shadow-2xl"
                >
                  <div className="px-2 py-2">{identity}</div>
                  {hasCr && hasVp && vpUrl ? (
                    <>
                      <div className="my-1 h-px bg-ink-800" />
                      <a
                        href={vpUrl}
                        role="menuitem"
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm text-slate-600 transition-colors hover:bg-ink-850 hover:text-white"
                      >
                        <ArrowLeftRight className="size-4" aria-hidden />
                        Switch to VP admin
                      </a>
                    </>
                  ) : null}
                  <div className="my-1 h-px bg-ink-800" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={onSignOut}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm text-slate-600 transition-colors hover:bg-ink-850 hover:text-white"
                  >
                    <LogOut className="size-4" aria-hidden />
                    Sign out
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <div className="px-4 py-6 sm:px-8 sm:py-8 lg:px-10 print:p-0">
        <main className="min-w-0">
          <Outlet />
          {process.env.NODE_ENV === "development" && <Agentation />}
        </main>
      </div>

      {/* Navigation drawer, below `lg`. */}
      {open ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-black/60 backdrop-blur-[1px]"
            aria-label="Close navigation"
            onClick={() => setOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85%] flex-col border-r border-ink-800 bg-ink-900 shadow-xl"
          >
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-ink-800 px-4">
              <span className="text-sm font-semibold text-white">Menu</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-ink-850 hover:text-white"
                aria-label="Close navigation"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              <ul className="space-y-0.5">
                {items.map((item) => (
                  <li key={`${item.to}:${item.label}`}>
                    <Link
                      to={item.to}
                      activeOptions={{ exact: item.exact ?? false }}
                      className={cn(
                        "group flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-slate-600",
                        "hover:bg-ink-850 hover:text-white",
                      )}
                      activeProps={{ className: "bg-ink-850 font-medium text-white" }}
                    >
                      <item.icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="shrink-0 border-t border-ink-800 p-3">
              <div className="flex items-center gap-2 px-1 pb-2.5">{identity}</div>
              {hasCr && hasVp && vpUrl ? (
                <a href={vpUrl} className="btn-secondary mb-2 w-full">
                  <ArrowLeftRight className="size-4" aria-hidden />
                  Switch to VP admin
                </a>
              ) : null}
              <button type="button" onClick={onSignOut} className="btn-secondary w-full">
                <LogOut className="size-4" aria-hidden />
                Sign out
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export { ROLE_HOME };

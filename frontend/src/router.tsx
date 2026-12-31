import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { homeOf, useAuth } from "@/lib/auth";
import { RFQ_STATUS_LABELS, type RfqStatus } from "@/lib/rfqs";
import { RequireAuth } from "@/components/guards";
import { FullPageSpinner } from "@/components/ui/spinner";
import { SsoCallbackPage } from "@/routes/auth/sso";
import { ActivatePage } from "@/routes/auth/activate";
import { ResetPasswordPage } from "@/routes/auth/reset-password";
import { AppLayout, VendorProfilePage } from "@/routes/app/placeholders";
import { OnboardingPage, RetiredRegistrationLinkPage } from "@/routes/onboarding/start";
import { LandingPage } from "@/routes/landing";
import { ApprovalQueuePage } from "@/routes/app/approvals";
import { FleetPage } from "@/routes/app/fleet";
import { CraneFormPage } from "@/routes/app/crane-form";
import { VendorDetailPage } from "@/routes/app/vendor-detail";
import { SettingsPage } from "@/routes/app/settings";
import { ReplyQueuePage } from "@/routes/app/replies";
import { RfqIndexPage } from "@/routes/app/rfqs";
import { RfqNewPage } from "@/routes/app/rfq-new";
import { RfqEditRedirectPage } from "@/routes/app/rfq-form";
import { RfqDetailPage } from "@/routes/app/rfq-detail";
import { EnquiryIndexPage } from "@/routes/app/enquiries";
import {
  EnquiryFormPage,
  EnquiryLineEditorPage,
} from "@/routes/app/enquiry-form";
import { EnquiryDetailPage } from "@/routes/app/enquiry-detail";
import { BookingCalendarPage } from "@/routes/app/booking-calendar";
import { VendorBookingCalendarPage } from "@/routes/app/vendor-calendar";
import { DiscoveryPage } from "@/routes/app/discovery";
import { CraneDetailPage } from "@/routes/app/crane-detail";
import { CranesPage } from "@/routes/app/cranes";
import { UsersPage } from "@/routes/app/users";
import { VpAdminPage } from "@/routes/app/vp-admin";
import { VpAssistedOnboardingPage, VpInvitesPage } from "@/routes/app/vp-invites";
import { DeveloperPage } from "@/routes/app/developer";
import { VendorCraneDetailPage } from "@/routes/app/vendor-crane-detail";
import { CommunicationHistoryPage } from "@/routes/app/communications";
import { EnquiryHistoryPage } from "@/routes/app/enquiry-history";
import { ReportsPage } from "@/routes/app/reports";
import { AnalyticsPage } from "@/routes/app/analytics";
import { VendorAnalyticsPage } from "@/routes/app/vendor-analytics";

/**
 * Route map.
 *
 * Access rules live in exactly two places: `beforeLoad` here, which keeps a
 * user off a route that is not theirs, and the backend, which is what actually
 * enforces it. Both are needed — the first is for a sane UI, the second is
 * because a browser can be told to do anything.
 */

function NotFound() {
  const { user, isAuthenticated } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="card p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
        <p className="mt-2 text-sm text-slate-500">
          That address does not match anything in the portal.
        </p>
        {isAuthenticated && user ? (
          <Link to={homeOf(user)} className="btn-secondary mt-5">
            Back to {user.role === "vendor_user" ? "My RFQs" : "Enquiries"}
          </Link>
        ) : (
          <a href="/sconnect/" className="btn-secondary mt-5">
            Go to sign in
          </a>
        )}
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
    </>
  ),
  notFoundComponent: NotFound,
});

// --- Signed-out ------------------------------------------------------------

interface SignInSearch {
  identifier?: string;
  activated?: boolean;
  /** "staff" opens the SML staff tab of the sign-in card. */
  as?: "staff";
}

function signInSearch(search: Record<string, unknown>): SignInSearch {
  return {
    identifier: typeof search.identifier === "string" && search.identifier.trim() ? search.identifier : undefined,
    activated: search.activated === true || search.activated === "true" ? true : undefined,
    as: search.as === "staff" ? "staff" : undefined,
  };
}

/** The home page, which is also where everyone signs in. */
const landingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: signInSearch,
  component: LandingPage,
});

/**
 * The old sign-in addresses, still in emails people have and in the app's own
 * links: both open the home page's sign-in card, with the details they carried.
 */
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/login",
  validateSearch: signInSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search, hash: "sign-in", replace: true });
  },
});

const otpLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/otp",
  beforeLoad: () => {
    throw redirect({ to: "/", search: { as: "staff" }, hash: "sign-in", replace: true });
  },
});

const ssoCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/sso",
  component: SsoCallbackPage,
});

const activateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/activate",
  component: ActivatePage,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/reset-password",
  // The sign-in page sends the code first and passes the vendor code or email
  // along, so the reset page can open on the step where the code is entered.
  validateSearch: (search: Record<string, unknown>): { identifier?: string } => ({
    identifier: typeof search.identifier === "string" && search.identifier.trim() ? search.identifier : undefined,
  }),
  component: ResetPasswordPage,
});

/**
 * The registration form (brief 7.2), for a signed-in vendor. Outside the app
 * layout: a vendor who is not approved yet has no portal navigation, and the
 * backend refuses them everything else.
 */
const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/onboarding",
  component: () => (
    <RequireAuth roles={["vendor_user"]} allowPendingVendor>
      <OnboardingPage />
    </RequireAuth>
  ),
});

/** Old registration links, which worked without an account, now say to ask for a new invitation. */
const retiredOnboardingLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/onboarding/start",
  component: RetiredRegistrationLinkPage,
});

// --- Signed-in -------------------------------------------------------------

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app",
  component: () => (
    <RequireAuth>
      <AppLayout />
    </RequireAuth>
  ),
});

/**
 * Vendors land on their RFQ inbox; admin and sales users land on the enquiry
 * list. ROLE_HOME is the single place that decides, so nothing else has to
 * branch per role. A component rather than a `beforeLoad` redirect, because
 * the signed-in user lives in React context, not in router state.
 */
const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: function IndexRedirect() {
    const { user } = useAuth();
    const navigate = useNavigate();

    useEffect(() => {
      if (user) void navigate({ to: homeOf(user), replace: true });
    }, [user, navigate]);

    return <FullPageSpinner label="Opening your portal" />;
  },
});

/**
 * The vendor dashboard is gone. Keep the old address as a redirect so a saved
 * link lands on the RFQ inbox instead of a dead page.
 */
const legacyDashboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/dashboard",
  beforeLoad: () => {
    throw redirect({ to: "/app/rfqs" });
  },
});

const profileRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/profile",
  component: () => (
    <RequireAuth roles={["vendor_user"]}>
      <VendorProfilePage />
    </RequireAuth>
  ),
});

const fleetRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/fleet",
  // The vendor fleet view keeps its filters and sort in the URL so a filtered
  // list survives a refresh and can be shared. Values are validated on read;
  // the page drops anything invalid.
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    status?: string;
    type?: string;
    state?: string;
    q?: string;
    todo?: "missing-chart" | "needs-check" | "no-pin";
    quotes?: "quoted" | "countered" | "clash";
    sort?: string;
    dir?: "asc" | "desc";
    deactivated?: "1";
  } => ({
    status: typeof search.status === "string" ? search.status : undefined,
    type: typeof search.type === "string" ? search.type : undefined,
    state: typeof search.state === "string" ? search.state : undefined,
    q: typeof search.q === "string" ? search.q : undefined,
    todo:
      search.todo === "missing-chart" || search.todo === "needs-check" || search.todo === "no-pin"
        ? search.todo
        : undefined,
    quotes:
      search.quotes === "quoted" || search.quotes === "countered" || search.quotes === "clash"
        ? search.quotes
        : undefined,
    sort: typeof search.sort === "string" ? search.sort : undefined,
    dir: search.dir === "asc" || search.dir === "desc" ? search.dir : undefined,
    deactivated: search.deactivated === "1" ? ("1" as const) : undefined,
  }),
  component: () => (
    <RequireAuth roles={["vendor_user"]}>
      <FleetPage />
    </RequireAuth>
  ),
});

/**
 * Add and edit share a screen. `?duplicate=<craneId>` prefills from an existing
 * crane so the copy still goes through the same review and submit path.
 */
const fleetNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/fleet/new",
  validateSearch: (search: Record<string, unknown>) => ({
    duplicate: typeof search.duplicate === "string" ? search.duplicate : undefined,
    // Brief D1: an SML user adds a crane to a chosen vendor's fleet.
    vendorId: typeof search.vendorId === "string" ? search.vendorId : undefined,
  }),
  component: () => (
    <RequireAuth roles={["vendor_user", "sales_user", "admin_user"]} requireCrAccess>
      <CraneFormPage />
    </RequireAuth>
  ),
});

const fleetEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/fleet/$craneId/edit",
  component: () => (
    <RequireAuth roles={["vendor_user", "sales_user", "admin_user"]} requireCrAccess>
      <CraneFormPage />
    </RequireAuth>
  ),
});

/**
 * A dedicated quotations screen is not in the brief: a vendor's quotation
 * history lives inside their RFQ detail (M5), and the sales-side comparison
 * screens are out of scope (brief 2). The route stays so old links and
 * expectations land somewhere honest rather than 404.
 */
function QuotationsNote() {
  return (
    <div className="card p-8 text-center">
      <h1 className="text-lg font-semibold text-slate-900">Quotations</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
        There is no separate quotation screen. Vendors find their quotes — every
        version of them — inside each RFQ in <strong>My RFQs</strong>; SML works
        quotations from the same RFQ detail screens.
      </p>
    </div>
  );
}

const quotesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/quotes",
  component: QuotationsNote,
});

/**
 * Internal RFQ work (brief 7.9).
 *
 * `/rfqs` is shared by both audiences and decides internally: a vendor gets the
 * placeholder for their own inbox (M5), an internal user gets the tracking list.
 * The vendor inbox is a separate entity — their recipient row, scoped by their
 * token — so it does not belong on a route that also serves staff.
 *
 * Admins can view, track, extend and cancel. The backend holds `rfq:create` for
 * them too; the create affordance is pointed at sales because that is who the
 * brief has creating RFQs.
 */
const rfqsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/rfqs",
  // The admin dashboard links here with ?delivery=FAILED to land on the rows
  // whose dispatch failed.
  //
  // `status` and `q` are the vendor inbox's view state. Keeping them in the URL
  // is what makes Back from an RFQ return to the same filtered view, and lets a
  // filter be bookmarked. Internal users never set them; the tracking screen
  // ignores them.
  validateSearch: (
    search: Record<string, unknown>,
  ): { delivery?: "FAILED"; status?: RfqStatus; q?: string; sort?: string } => ({
    delivery: search.delivery === "FAILED" ? ("FAILED" as const) : undefined,
    // The vendor inbox's status filter names the RFQ's own status, the same
    // words the SML tracking screen uses. Anything else is dropped.
    status:
      typeof search.status === "string" && search.status in RFQ_STATUS_LABELS
        ? (search.status as RfqStatus)
        : undefined,
    q: typeof search.q === "string" ? search.q : undefined,
    // The vendor inbox's sort. Validated against the known keys on read; an
    // invalid value is dropped from the URL by the page.
    sort: typeof search.sort === "string" ? search.sort : undefined,
  }),
  component: RfqIndexPage,
});

const rfqNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/rfqs/new",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <RfqNewPage />
    </RequireAuth>
  ),
});

/**
 * Shared by both audiences: `RfqDetailPage` branches to the vendor view for a
 * vendor user and to the internal view otherwise. The route therefore admits
 * vendors too — the backend still scopes the vendor read to their own recipient
 * row, so a guessed id is a 404 rather than another vendor's RFQ.
 */
const rfqDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/rfqs/$rfqId",
  // The detail screen's sections are tabs; keeping the open one in the URL
  // makes a quote link shareable. `vendor` preselects a vendor in the picker;
  // `thread` opens one quote thread straight from a notification email.
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: string; vendor?: string; thread?: string; edit?: "fields" } => ({
    tab: typeof search.tab === "string" ? search.tab : undefined,
    vendor: typeof search.vendor === "string" ? search.vendor : undefined,
    thread: typeof search.thread === "string" ? search.thread : undefined,
    edit: search.edit === "fields" ? ("fields" as const) : undefined,
  }),
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user", "vendor_user"]} requireCrAccess>
      <RfqDetailPage />
    </RequireAuth>
  ),
});

/**
 * The old standalone edit screen is gone. Keep the address as a redirect to the
 * detail workspace with the same field window the raise flow uses opened.
 */
const rfqEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/rfqs/$rfqId/edit",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <RfqEditRedirectPage />
    </RequireAuth>
  ),
});

/**
 * Native enquiry intake and sourcing (P1). Internal only: `enquiry:*` is held by
 * admin and the CR team, and the backend re-checks every call, so the vendor
 * role is kept off the routes altogether.
 */
const enquiriesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryIndexPage />
    </RequireAuth>
  ),
});

const enquiryNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/new",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryFormPage />
    </RequireAuth>
  ),
});

const enquiryDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/$enquiryId",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryDetailPage />
    </RequireAuth>
  ),
});

const enquiryEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/$enquiryId/edit",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryFormPage />
    </RequireAuth>
  ),
});

const enquiryLineNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/$enquiryId/lines/new",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryLineEditorPage />
    </RequireAuth>
  ),
});

const enquiryLineEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/lines/$lineId/edit",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryLineEditorPage />
    </RequireAuth>
  ),
});

/**
 * Manual vendor discovery (P4, BPD 6.8 / 5.9): a browse across every approved
 * vendor's fleet with no enquiry in view. Internal only — vendors read their own
 * fleet through /api/cranes.
 */
const discoveryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/discovery",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <DiscoveryPage />
    </RequireAuth>
  ),
});

/**
 * Fleet (SML): every approved vendor's crane with live-quote and job counts.
 * Vendors keep their own fleet at /app/fleet.
 */
const cranesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/cranes",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <CranesPage />
    </RequireAuth>
  ),
});

/** Crane detail (P4, BPD 6.11): the calendar, flags and transport assumption. */
const craneDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/cranes/$craneId",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <CraneDetailPage />
    </RequireAuth>
  ),
});

/**
 * Communication history (P4, BPD 6.21), scoped by whichever id the caller opened
 * it from. Internal only.
 */
const communicationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/communications",
  validateSearch: (
    search: Record<string, unknown>,
  ): { enquiryId?: string; lineId?: string; rfqId?: string; quotationId?: string } => ({
    enquiryId: typeof search.enquiryId === "string" ? search.enquiryId : undefined,
    lineId: typeof search.lineId === "string" ? search.lineId : undefined,
    rfqId: typeof search.rfqId === "string" ? search.rfqId : undefined,
    quotationId: typeof search.quotationId === "string" ? search.quotationId : undefined,
  }),
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <CommunicationHistoryPage />
    </RequireAuth>
  ),
});

/** The audit trail viewer for one enquiry (P4, BPD 5.14). Internal only. */
const enquiryHistoryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/enquiries/$enquiryId/history",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <EnquiryHistoryPage />
    </RequireAuth>
  ),
});

/**
 * The booking calendar is an internal planning surface: it shows every crane,
 * SML's and vendors' alike, so it sits behind the internal roles. The backend
 * enforces `rfq:track` on the endpoint itself; this guard is the first door.
 */
const bookingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/bookings",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <BookingCalendarPage />
    </RequireAuth>
  ),
});

/**
 * The vendor's own calendar. Same day states as the internal screen, but the
 * backend scopes it to the caller's vendor from the token — there is no vendor
 * filter on this route to widen. Vendors only, for the same reason.
 */
const vendorBookingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/calendar",
  // The vendor calendar keeps its date range and filters in the URL so a view
  // survives a refresh and can be shared. Dates and values are validated on
  // read; the page drops anything invalid.
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    from?: string;
    to?: string;
    available?: "1";
    group?: "whole" | "part" | "none";
    type?: string;
    min?: string;
  } => ({
    from: typeof search.from === "string" ? search.from : undefined,
    to: typeof search.to === "string" ? search.to : undefined,
    available: search.available === "1" ? ("1" as const) : undefined,
    group:
      search.group === "whole" || search.group === "part" || search.group === "none"
        ? search.group
        : undefined,
    type: typeof search.type === "string" ? search.type : undefined,
    min: typeof search.min === "string" ? search.min : undefined,
  }),
  component: () => (
    <RequireAuth roles={["vendor_user"]}>
      <VendorBookingCalendarPage />
    </RequireAuth>
  ),
});

/** P5: reports. Sales are narrowed to their own enquiries by the API. */
const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/reports",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <ReportsPage />
    </RequireAuth>
  ),
});

/** P5: analytics. Admin and Sales only; the API also scopes sales to their RFQs. */
const analyticsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/analytics",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <AnalyticsPage />
    </RequireAuth>
  ),
});

/** Vendor analytics. Vendors only; the API scopes every number to the caller. */
const vendorAnalyticsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/vendor-analytics",
  component: () => (
    <RequireAuth roles={["vendor_user"]}>
      <VendorAnalyticsPage />
    </RequireAuth>
  ),
});

const approvalsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/approvals",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <ApprovalQueuePage />
    </RequireAuth>
  ),
});

const vendorsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/vendors",
  beforeLoad: () => {
    throw redirect({ to: "/app/approvals" });  },
});

/** The registration behind a queue row, and where decisions are made. */
const vendorDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/vendors/$vendorId",
  component: () => (
    <RequireAuth roles={["admin_user", "sales_user"]} requireCrAccess>
      <VendorDetailPage />
    </RequireAuth>
  ),
});

/** A vendor's own crane: its facts and the live RFQs it is quoted on. */
const vendorCraneDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/fleet/$craneId",
  component: () => (
    <RequireAuth roles={["vendor_user"]}>
      <VendorCraneDetailPage />
    </RequireAuth>
  ),
});

/** Users (admin): SML staff accounts. */
const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/users",
  component: () => (
    <RequireAuth roles={["admin_user"]} requireCrAccess>
      <UsersPage />
    </RequireAuth>
  ),
});

const developerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/developer",
  component: () => (
    <RequireAuth requireDeveloper>
      <DeveloperPage />
    </RequireAuth>
  ),
});

const vpAdminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin",
  component: () => (
    <RequireAuth requireVpAdmin>
      <VpAdminPage />
    </RequireAuth>
  ),
});

const vpInvitesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/vendor-invitations",
  component: () => (
    <RequireAuth requireVpInviteStaff>
      <VpInvitesPage />
    </RequireAuth>
  ),
});

/** Assisted onboarding uses the form's own full-screen shell, without AppLayout's bar. */
const vpAssistedOnboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/app/vendor-invitations/$vendorId/form",
  component: () => (
    <RequireAuth requireVpInviteStaff>
      <VpAssistedOnboardingPage />
    </RequireAuth>
  ),
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  component: () => (
    <RequireAuth roles={["admin_user"]} requireCrAccess>
      <SettingsPage />
    </RequireAuth>
  ),
});

/** P6: email/WhatsApp replies that need an admin to complete the match. */
const adminRepliesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/admin/replies",
  component: () => (
    <RequireAuth roles={["admin_user"]} requireCrAccess>
      <ReplyQueuePage />
    </RequireAuth>
  ),
});

const routeTree = rootRoute.addChildren([
  landingRoute,
  loginRoute,
  otpLoginRoute,
  ssoCallbackRoute,
  activateRoute,
  resetPasswordRoute,
  onboardingRoute,
  retiredOnboardingLinkRoute,
  vpAssistedOnboardingRoute,
  appRoute.addChildren([
    indexRoute,
    legacyDashboardRoute,
    profileRoute,
    fleetRoute,
    fleetNewRoute,
    fleetEditRoute,
    quotesRoute,
    rfqsRoute,
    rfqNewRoute,
    rfqDetailRoute,
    rfqEditRoute,
    enquiriesRoute,
    enquiryNewRoute,
    enquiryDetailRoute,
    enquiryEditRoute,
    enquiryLineNewRoute,
    enquiryLineEditRoute,
    enquiryHistoryRoute,
    discoveryRoute,
    cranesRoute,
    craneDetailRoute,
    communicationsRoute,
    bookingsRoute,
    vendorBookingsRoute,
    approvalsRoute,
    reportsRoute,
    analyticsRoute,
    vendorAnalyticsRoute,
    vendorsRoute,
    vendorDetailRoute,
    vendorCraneDetailRoute,
    usersRoute,
    vpAdminRoute,
    vpInvitesRoute,
    developerRoute,
    settingsRoute,
    adminRepliesRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  basepath: "/sconnect",
  defaultPreload: "intent",
  defaultPendingComponent: FullPageSpinner,
  defaultErrorComponent: function DefaultErrorComponent({ error }) {
    const { user, isAuthenticated } = useAuth();
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="card max-w-md p-8 text-center">
          <h1 className="text-lg font-semibold text-slate-900">Something went wrong</h1>
          <p className="mt-2 text-sm text-slate-500">
            {error instanceof Error ? error.message : "An unexpected error occurred."}
          </p>
          {isAuthenticated && user ? (
            <Link to={homeOf(user)} className="btn-secondary mt-5">
              Back to {user.role === "vendor_user" ? "My RFQs" : user.isDeveloper && !user.crAccess ? "Developer portal" : user.role === "admin_user" && user.vpAccess && !user.crAccess ? "Admin panel" : "Enquiries"}
            </Link>
          ) : (
            <a href="/sconnect/" className="btn-secondary mt-5">
              Back to sign in
            </a>
          )}
        </div>
      </div>
    );
  },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
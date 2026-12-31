import type { ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Alert } from "@/components/ui/alert";
import { FullPageSpinner } from "@/components/ui/spinner";
import { homeOf, isPendingVendor, useAuth, type UserRole } from "@/lib/auth";

/**
 * Guards a route on authentication and on role.
 *
 * Two rules this follows deliberately:
 *
 * 1. While the stored token is still being checked, nothing is rendered. A
 *    flash of the signed-out screen then the portal — or the reverse — reads as
 *    a bug and, on a shared device, briefly exposes the wrong shell.
 * 2. A signed-in user who lands on a route for the wrong role is sent to their
 *    own home rather than shown a 403. They did nothing wrong; the link was
 *    simply not theirs to follow.
 *
 * Neither is a security control. The backend is.
 */
export function RequireAuth({
  roles,
  allowPendingVendor = false,
  requireDeveloper = false,
  requireCrAccess = false,
  requireVpAdmin = false,
  requireVpInviteStaff = false,
  children,
}: {
  roles?: UserRole[];
  /** Lets in a vendor whose registration is not approved yet (the registration page). */
  allowPendingVendor?: boolean;
  /** Only the configured developer account(s). */
  requireDeveloper?: boolean;
  /** Requires CrossRental portal access flag. */
  requireCrAccess?: boolean;
  /** Vendor Portal admin panel: requires the admin role and VP access. */
  requireVpAdmin?: boolean;
  /** Vendor Portal SPOC (or VP admin) who invites and onboards vendors. */
  requireVpInviteStaff?: boolean;
  children: ReactNode;
}) {
  const { user, isLoading, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  if (isLoading) return <FullPageSpinner label="Checking your session" />;

  if (!isAuthenticated || !user) {
    // Replace rather than push: the sign-in screen should not become a step
    // someone has to go back through.
    void navigate({ to: "/auth/login", replace: true });
    return <FullPageSpinner label="Redirecting to sign in" />;
  }

  if (requireDeveloper && !user.isDeveloper) {
    return <ForbiddenNotice>This page is only available to the developer account.</ForbiddenNotice>;
  }

  if (requireVpAdmin && (user.role !== "admin_user" || !user.vpAccess)) {
    return <ForbiddenNotice>This admin panel is only available to Vendor Portal administrators.</ForbiddenNotice>;
  }

  if (
    requireVpInviteStaff &&
    !(user.vpAccess && (user.role === "spoc" || user.role === "admin_user"))
  ) {
    return <ForbiddenNotice>Vendor invitations are only available to Vendor Portal SPOCs and administrators.</ForbiddenNotice>;
  }

  if (requireCrAccess && !user.crAccess) {
    const vpUrl = (import.meta.env.VITE_VP_APP_URL as string | undefined)?.trim();
    if (user.vpAccess && vpUrl) {
      // VP-only admin landed on a CR route; send them to VP.
      window.location.replace(vpUrl);
      return <FullPageSpinner label="Opening Vendor Portal" />;
    }
    return <ForbiddenNotice>You do not have access to the CrossRental portal.</ForbiddenNotice>;
  }

  if (roles && !roles.includes(user.role)) {
    // A signed-in user who lands on a route for the wrong role gets an honest
    // access-denied page with a way back, not a silent redirect.
    return <ForbiddenNotice />;
  }

  if (!allowPendingVendor && isPendingVendor(user)) {
    void navigate({ to: "/onboarding", replace: true });
    return <FullPageSpinner label="Opening your registration" />;
  }

  return <>{children}</>;
}

/** Shown when the backend refuses something the UI thought was allowed. */
export function ForbiddenNotice({ children }: { children?: ReactNode }) {
  const { logout, user } = useAuth();
  return (
    <div className="mx-auto max-w-md py-10 text-center">
      <Alert title="You don't have access to this page">
        {children ?? "Your account is not permitted to view this page."}
      </Alert>
      {user ? (
        <Link to={homeOf(user)} className="btn-secondary mt-4 inline-block">
          Back to my page
        </Link>
      ) : null}
      <button type="button" onClick={logout} className="btn-secondary ml-2 mt-4">
        Sign in with a different account
      </button>
    </div>
  );
}
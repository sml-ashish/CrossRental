/**
 * Session shape and role rules.
 *
 * Kept free of any API or storage import so this module can be imported by
 * components that only need to know "who is this and where do they go".
 */

import { createContext, use } from "react";

export type UserRole =
  | "vendor_user"
  | "sales_user"
  | "admin_user";

export interface AuthUser {
  id: string;
  email: string;
  fullName: string | null;
  role: UserRole;
  vendorId: string | null;
  vendorName?: string;
  /** A vendor's own record: their code and where their registration stands. */
  vendor?: {
    id: string;
    name: string | null;
    vendorCode: string | null;
    onboardingStatus: string;
  } | null;
  capabilities?: string[];
  /** True only for the configured developer account (DEVELOPER_EMAIL). */
  isDeveloper?: boolean;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

/** Where each role lands after signing in. Mirrors the backend's RBAC map. */
export const ROLE_HOME: Record<UserRole, string> = {
  vendor_user: "/app/rfqs",
  sales_user: "/app/enquiries",
  admin_user: "/app/enquiries",
};

/**
 * A vendor signs in from activation, before SML approves them. Until then the
 * registration form is the only page open to them; the backend enforces it.
 */
export function isPendingVendor(user: AuthUser | null | undefined): boolean {
  return user?.role === "vendor_user" && Boolean(user.vendor) && user.vendor?.onboardingStatus !== "APPROVED";
}

/** Where this user lands after signing in. */
export function homeOf(user: AuthUser): string {
  return isPendingVendor(user) ? "/onboarding" : ROLE_HOME[user.role];
}

export function isVendor(role: UserRole | undefined): boolean {
  return role === "vendor_user";
}

export function isInternal(role: UserRole | undefined): boolean {
  return role === "sales_user" || role === "admin_user";
}

export function roleLabel(role: UserRole): string {
  switch (role) {
    case "admin_user":
      return "Administrator";
    case "sales_user":
      return "SML Sales";
    default:
      return "Vendor";
  }
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  /** False until a stored token has been checked against the backend. */
  isLoading: boolean;
  /** `identifier` is a vendor code (VN-000001) or an email address. */
  login(identifier: string, password: string): Promise<AuthUser>;
  loginWithOtp(email: string, code: string): Promise<AuthUser>;
  logout(): void;
  setSession(auth: AuthResponse): void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const context = use(AuthContext);
  if (!context) throw new Error("useAuth must be used inside <AuthProvider>");
  return context;
}
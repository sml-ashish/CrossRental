import jwt from "jsonwebtoken";
import { env } from "../config/env";

/**
 * Vendors authenticate with email + password and receive a JWT. Internal
 * users (admin_user / sales_user) never get a JWT from a password — they
 * exchange a one-time code for one (see services/auth.service.ts).
 *
 * The payload deliberately carries the vendorId so the server can scope every
 * vendor query without a second lookup, and the role so requireRole() does not
 * need one either.
 */

export type PortalRole =
  | "vendor_user"
  | "admin_user"
  | "sales_user"
  | "spoc"
  | "procurement_team"
  | "gst_team"
  | "ap_team";

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: PortalRole;
  vendorId: string | null;
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, env.auth.jwtSecret, {
    expiresIn: env.auth.jwtExpiresIn as jwt.SignOptions["expiresIn"],
  });
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, env.auth.jwtSecret);
  if (typeof decoded === "string") {
    throw new Error("Malformed token payload");
  }
  return decoded as AuthTokenPayload;
}

/** Deep link into the portal, e.g. used in every invitation or RFQ email. */
export function portalUrl(path: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  // The SPA is served under /sconnect (router basepath); links without it 404.
  const withBase =
    clean === "/sconnect" || clean.startsWith("/sconnect/") ? clean : `/sconnect${clean}`;
  return `${env.appUrl.replace(/\/+$/, "")}${withBase}`;
}
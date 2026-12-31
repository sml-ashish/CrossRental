import bcrypt from "bcryptjs";
import { randomInt } from "crypto";
import { OtpPurpose, UserRole } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";
import { AuthTokenPayload, portalUrl, signAuthToken } from "../utils/jwt";
import { randomToken } from "../utils/crypto";
import { sendTemplate } from "./email.service";
import { recordAudit } from "./audit.service";
import { ACCOUNT_LOCKED_MESSAGE } from "../middleware/auth";
import { isVendorCode, MAX_FAILED_LOGINS } from "./vendorAccount.service";

/**
 * Authentication for both audiences in the portal:
 *
 * - vendor_user: vendor code (VN-000001) or email, + password. The invitation
 *   emails a temporary password and an activation link, where the vendor
 *   chooses their own password. 5 wrong passwords in a row lock the account
 *   until a password reset.
 * - admin_user / sales_user: email, then a 6-digit
 *   one-time code sent by email. 10-minute expiry, single use, rate limited.
 *   These accounts never hold a password hash at all.
 *
 * Every failure path returns the same generic message so the login screen
 * cannot be used to discover which email addresses are registered.
 */

const GENERIC_LOGIN_FAILURE = "Invalid vendor code, email or password";
const GENERIC_OTP_FAILURE = "That code is not valid. Please request a new one.";
const GENERIC_RESET_SENT =
  "If that email address belongs to a vendor account, a password reset link has been sent.";
const GENERIC_OTP_SENT =
  "If that email address belongs to an SML user account, a sign-in code has been sent.";

const BCRYPT_ROUNDS = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

/** The vendor password rule. The activation page shows the same list as a checklist. */
export const PASSWORD_MIN_LENGTH = 8;

export function passwordRuleProblems(password: string): string[] {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) problems.push(`at least ${PASSWORD_MIN_LENGTH} characters`);
  if (!/[A-Z]/.test(password)) problems.push("an upper-case letter");
  if (!/\d/.test(password)) problems.push("a number");
  if (!/[^A-Za-z0-9]/.test(password)) problems.push("a special character");
  return problems;
}

/**
 * Shared password policy: 8+ characters with an upper-case letter, a number
 * and a special character, and not a common word with digits on the end.
 */
export function assertPasswordStrength(password: string): void {
  const problems = passwordRuleProblems(password);
  if (problems.length > 0) {
    const message = `Password needs ${problems.join(", ")}.`;
    throw new AppError(message, 400, "WEAK_PASSWORD", [{ path: "password", message }]);
  }
  if (isTooCommon(password)) {
    const message = "That password is too common. Please choose another.";
    throw new AppError(message, 400, "WEAK_PASSWORD", [{ path: "password", message }]);
  }
}

/** Words that, alone or followed only by digits and symbols, make a password easy to guess. */
const COMMON_PASSWORD_BASES = new Set([
  "password", "passw0rd", "welcome", "qwerty", "qwertyuiop", "admin", "administrator",
  "letmein", "iloveyou", "changeme", "abc", "monkey", "dragon", "login",
  "crane", "cranes", "sanghvi", "sml", "vendor", "portal", "test", "user",
]);

function isTooCommon(password: string): boolean {
  if (/^\d+$/.test(password)) return true;
  // "Password123", "Welcome@2026", "Qwerty12345!" all reduce to a common word.
  const base = password.toLowerCase().replace(/[\d!@#$%^&*._+=\-]+$/, "");
  return COMMON_PASSWORD_BASES.has(base);
}

export interface AuthResult {
  token: string;
  user: {
    id: string;
    email: string;
    fullName: string | null;
    role: UserRole;
    vendorId: string | null;
    crAccess: boolean;
    vpAccess: boolean;
    vendorName?: string;
  };
}

function toAuthResult(user: {
  id: string;
  email: string;
  fullName: string | null;
  role: UserRole;
  vendorId: string | null;
  crAccess: boolean;
  vpAccess: boolean;
}, vendorName?: string | null): AuthResult {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    vendorId: user.vendorId,
  };
  return {
    token: signAuthToken(payload),
    user: { ...user, ...(vendorName ? { vendorName } : {}) },
  };
}

async function touchLogin(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date(), failedLoginCount: 0 } });
}

// ---------------------------------------------------------------------------
// Vendor: vendor code or email + password
// ---------------------------------------------------------------------------

const DUMMY_HASH = "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv";

/**
 * The account a sign-in name points at: a vendor code finds that vendor's
 * login, anything else is read as an email address.
 */
function signInWhere(identifier: string) {
  const value = identifier.trim();
  return isVendorCode(value)
    ? { role: "vendor_user" as const, vendor: { vendorCode: value.toUpperCase() } }
    : { email: value.toLowerCase() };
}

/**
 * Counts a wrong password against a vendor login, and locks it on the fifth in
 * a row. Returns true when the account is now locked.
 */
async function recordWrongPassword(userId: string, ipAddress?: string): Promise<boolean> {
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true, lockedAt: true, email: true, vendorId: true },
  });
  if (updated.failedLoginCount < MAX_FAILED_LOGINS || updated.lockedAt) return Boolean(updated.lockedAt);

  await prisma.user.update({ where: { id: userId }, data: { lockedAt: new Date() } });
  await recordAudit({
    entity: "User",
    entityId: userId,
    action: "ACCOUNT_LOCKED",
    newValue: { failedAttempts: updated.failedLoginCount },
    ipAddress,
  });
  return true;
}

function lockedError(): AppError {
  return new AppError(ACCOUNT_LOCKED_MESSAGE, 423, "ACCOUNT_LOCKED");
}

export async function loginWithPassword(
  identifier: string,
  password: string,
  ipAddress?: string,
): Promise<AuthResult> {
  const user = await prisma.user.findFirst({
    where: signInWhere(identifier),
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      vendorId: true,
      crAccess: true,
      vpAccess: true,
      passwordHash: true,
      isActive: true,
      activationToken: true,
      activatedAt: true,
      lockedAt: true,
      vendor: { select: { name: true } },
    },
  });

  // Compare against a dummy hash when the user is missing so the response
  // time does not reveal whether the address is registered.
  const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);

  // Internal users are OTP-only, and an inactive account cannot sign in. Saying
  // so would confirm the address exists, so the generic failure stands.
  if (!user || !user.passwordHash || user.role !== "vendor_user" || !user.isActive) {
    throw new AppError(GENERIC_LOGIN_FAILURE, 401, "INVALID_CREDENTIALS");
  }

  if (user.lockedAt) throw lockedError();

  if (!passwordOk) {
    if (await recordWrongPassword(user.id, ipAddress)) throw lockedError();
    throw new AppError(GENERIC_LOGIN_FAILURE, 401, "INVALID_CREDENTIALS");
  }

  if (user.activationToken && !user.activatedAt) {
    throw new AppError(
      "Your account is not activated yet. Use the activation link in your invitation email to set your password.",
      403,
      "NOT_ACTIVATED",
    );
  }

  await touchLogin(user.id);
  return toAuthResult(user, user.vendor?.name);
}

/** How long the reset page may stay open after the code is accepted. */
const RESET_AFTER_CODE_MINUTES = 15;

/**
 * Step 1 of a forgotten password: email a one-time code to the account's
 * address. The vendor names the account by vendor code or email. This is also
 * how a locked account is unlocked.
 *
 * Always reports success to the caller, so the endpoint cannot be used to find
 * out which addresses have a vendor account. Only the newest code works.
 */
export async function requestPasswordReset(identifier: string, ipAddress?: string): Promise<void> {
  const user = await prisma.user.findFirst({
    where: { ...signInWhere(identifier), role: "vendor_user", isActive: true },
    select: { id: true, email: true },
  });
  if (!user) return;

  const code = generateOtpCode();
  await prisma.loginOtp.updateMany({
    where: { userId: user.id, purpose: OtpPurpose.PASSWORD_RESET, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  await prisma.loginOtp.create({
    data: {
      userId: user.id,
      purpose: OtpPurpose.PASSWORD_RESET,
      codeHash: await hashPassword(code),
      expiresAt: new Date(Date.now() + env.auth.loginOtpTtlMinutes * 60 * 1000),
      ipAddress: ipAddress ?? null,
    },
  });

  await sendTemplate({
    to: user.email,
    template: "password_reset",
    vars: { otpCode: code, otpTtlMinutes: env.auth.loginOtpTtlMinutes },
    entity: "User",
    entityId: user.id,
  });
}

/**
 * Step 2: check the code. On success it is used up and a short-lived reset token
 * is returned, which step 3 (`resetPassword`) then needs to set the new password.
 */
export async function verifyPasswordResetCode(identifier: string, code: string): Promise<string> {
  const user = await prisma.user.findFirst({
    where: { ...signInWhere(identifier), role: "vendor_user", isActive: true },
    select: {
      id: true,
      otps: {
        where: { purpose: OtpPurpose.PASSWORD_RESET, consumedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, codeHash: true, expiresAt: true, attempts: true },
      },
    },
  });

  const otp = user?.otps[0];
  if (!user || !otp || otp.expiresAt < new Date()) {
    throw new AppError(GENERIC_OTP_FAILURE, 401, "INVALID_OTP");
  }
  if (otp.attempts >= env.auth.loginOtpMaxAttempts) {
    throw new AppError("Too many incorrect attempts. Please request a new code.", 429, "OTP_LOCKED");
  }

  const ok = await verifyPassword(code, otp.codeHash);
  if (!ok) {
    await prisma.loginOtp.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    throw new AppError(GENERIC_OTP_FAILURE, 401, "INVALID_OTP");
  }

  const token = randomToken();
  await prisma.$transaction([
    prisma.loginOtp.update({ where: { id: otp.id }, data: { consumedAt: new Date() } }),
    prisma.user.update({
      where: { id: user.id },
      data: {
        resetToken: token,
        resetTokenExpiresAt: new Date(Date.now() + RESET_AFTER_CODE_MINUTES * 60 * 1000),
      },
    }),
  ]);
  return token;
}

export interface TokenValidity {
  valid: boolean;
  reason?: "NOT_FOUND" | "EXPIRED" | "WRONG_ROLE" | "ALREADY_USED" | "LOCKED";
  email?: string;
  vendorCode?: string | null;
  /** True for a login made at invitation, where the email carried a temporary password. */
  needsTemporaryPassword?: boolean;
}

const ACTIVATION_SELECT = {
  id: true,
  email: true,
  fullName: true,
  role: true,
  vendorId: true,
  crAccess: true,
  vpAccess: true,
  passwordHash: true,
  activatedAt: true,
  lockedAt: true,
  activationTokenExpiresAt: true,
  vendor: { select: { name: true, vendorCode: true, onboardingStatus: true } },
} as const;

export async function checkActivationToken(token: string): Promise<TokenValidity> {
  const user = await prisma.user.findFirst({ where: { activationToken: token }, select: ACTIVATION_SELECT });
  if (!user) return { valid: false, reason: "NOT_FOUND" };
  if (user.role !== "vendor_user") return { valid: false, reason: "WRONG_ROLE" };
  const vendorCode = user.vendor?.vendorCode ?? null;
  // A used link opens sign-in, so this is checked before the expiry.
  if (user.activatedAt) return { valid: false, reason: "ALREADY_USED", vendorCode, email: user.email };
  if (!user.activationTokenExpiresAt || user.activationTokenExpiresAt < new Date()) {
    return { valid: false, reason: "EXPIRED" };
  }
  if (user.lockedAt) return { valid: false, reason: "LOCKED", vendorCode, email: user.email };
  return { valid: true, email: user.email, vendorCode, needsTemporaryPassword: Boolean(user.passwordHash) };
}

export const ACTIVATION_EXPIRED_MESSAGE = "This link has expired, ask your contact to resend.";

/**
 * Activation, from the link in the invitation email: the vendor proves they
 * hold the temporary password and chooses their own. A wrong temporary
 * password counts towards the lock like a wrong sign-in.
 *
 * Logins made at approval before this flow existed have no temporary
 * password; for those the link alone is enough, as it always was.
 */
export async function activateAccount(
  token: string,
  password: string,
  temporaryPassword: string | undefined,
  ipAddress?: string,
): Promise<AuthResult> {
  const user = await prisma.user.findFirst({ where: { activationToken: token }, select: ACTIVATION_SELECT });

  if (!user || user.role !== "vendor_user") {
    throw new AppError("This activation link is not valid.", 400, "INVALID_TOKEN");
  }
  if (user.activatedAt) {
    throw new AppError(
      "This account is already activated. Sign in with your vendor code and password.",
      409,
      "ALREADY_ACTIVATED",
    );
  }
  if (!user.activationTokenExpiresAt || user.activationTokenExpiresAt < new Date()) {
    throw new AppError(ACTIVATION_EXPIRED_MESSAGE, 400, "TOKEN_EXPIRED");
  }
  if (user.lockedAt) throw lockedError();

  if (user.passwordHash) {
    const ok = await verifyPassword(temporaryPassword ?? "", user.passwordHash);
    if (!ok) {
      if (await recordWrongPassword(user.id, ipAddress)) throw lockedError();
      const message = "The temporary password is not correct. Copy it from your invitation email.";
      throw new AppError(message, 401, "INVALID_TEMPORARY_PASSWORD", [{ path: "temporaryPassword", message }]);
    }
    if (password === temporaryPassword) {
      const message = "Choose a new password; it cannot be the temporary one.";
      throw new AppError(message, 400, "WEAK_PASSWORD", [{ path: "password", message }]);
    }
  } else if (user.vendor?.onboardingStatus !== "APPROVED") {
    throw new AppError("Your vendor registration is not approved yet.", 403, "VENDOR_NOT_APPROVED");
  }
  assertPasswordStrength(password);

  // The token is kept, so opening the link again shows sign-in instead of an
  // error; activatedAt is what marks it used.
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(password),
      activatedAt: new Date(),
      failedLoginCount: 0,
    },
    select: { id: true, email: true, fullName: true, role: true, vendorId: true, crAccess: true, vpAccess: true },
  });

  await touchLogin(updated.id);
  return toAuthResult(updated, user.vendor?.name);
}

export async function resetPassword(token: string, password: string): Promise<void> {
  assertPasswordStrength(password);

  const user = await prisma.user.findFirst({
    where: { resetToken: token },
    select: {
      id: true,
      email: true,
      role: true,
      resetTokenExpiresAt: true,
    },
  });

  if (!user) throw new AppError("This reset session is not valid. Start again from the sign-in page.", 400, "INVALID_TOKEN");
  if (user.role !== "vendor_user") {
    throw new AppError("This reset session is not valid. Start again from the sign-in page.", 400, "INVALID_TOKEN");
  }
  if (!user.resetTokenExpiresAt || user.resetTokenExpiresAt < new Date()) {
    throw new AppError("This reset session has expired. Please request a new code.", 400, "TOKEN_EXPIRED");
  }

  // A reset also unlocks the account, and counts as activation for a vendor
  // who was locked out (or lost the link) before activating.
  const before = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { lockedAt: true, activatedAt: true },
  });
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(password),
      resetToken: null,
      resetTokenExpiresAt: null,
      failedLoginCount: 0,
      lockedAt: null,
      ...(before.activatedAt ? {} : { activatedAt: new Date() }),
    },
  });
  await recordAudit({
    entity: "User",
    entityId: user.id,
    action: "PASSWORD_RESET",
    newValue: { unlocked: Boolean(before.lockedAt), activated: !before.activatedAt },
  });
}

// ---------------------------------------------------------------------------
// Internal users: email + one-time code
// ---------------------------------------------------------------------------

function generateOtpCode(): string {
  // randomInt is uniform; Math.random is not acceptable for a login code.
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export async function requestLoginOtp(email: string, ipAddress?: string): Promise<void> {
  const normalised = email.trim().toLowerCase();

  const user = await prisma.user.findFirst({
    where: {
      email: normalised,
      role: { in: ["admin_user", "sales_user", "spoc", "procurement_team", "gst_team", "ap_team"] },
      isActive: true,
    },
    select: { id: true, email: true, fullName: true, vendorId: true },
  });

  if (!user) return; // Generic response stands; nothing is emailed.

  const code = generateOtpCode();

  // Invalidate any earlier outstanding code so only the newest one works.
  await prisma.loginOtp.updateMany({
    where: { userId: user.id, purpose: OtpPurpose.LOGIN, consumedAt: null },
    data: { consumedAt: new Date() },
  });

  await prisma.loginOtp.create({
    data: {
      userId: user.id,
      purpose: OtpPurpose.LOGIN,
      codeHash: await hashPassword(code),
      expiresAt: new Date(Date.now() + env.auth.loginOtpTtlMinutes * 60 * 1000),
      ipAddress: ipAddress ?? null,
    },
  });

  await sendTemplate({
    to: user.email,
    template: "login_otp",
    vars: {
      otpCode: code,
      otpTtlMinutes: env.auth.loginOtpTtlMinutes,
      fullName: user.fullName ? ` ${user.fullName}` : "",
    },
    entity: "User",
    entityId: user.id,
  });
}

/**
 * P5 SSO: exchange a verified provider identity for a portal session.
 *
 * A provider proves the email; the portal still decides whether that email
 * belongs to an active SML user. Vendor accounts are deliberately excluded —
 * SSO is for internal users only, and a vendor must keep using the password
 * flow that their own contact controls.
 */
export async function signInWithSso(email: string): Promise<AuthResult> {
  const normalised = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email: normalised },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      vendorId: true,
      crAccess: true,
      vpAccess: true,
      isActive: true,
    },
  });

  if (!user || !user.isActive) {
    throw AppError.forbidden("That account cannot sign in with SSO");
  }
  if (user.role === "vendor_user") {
    throw AppError.forbidden("That account cannot sign in with SSO");
  }

  await touchLogin(user.id);
  return toAuthResult(user);
}

export async function verifyLoginOtp(email: string, code: string): Promise<AuthResult> {
  const normalised = email.trim().toLowerCase();

  const user = await prisma.user.findFirst({
    where: {
      email: normalised,
      role: { in: ["admin_user", "sales_user", "spoc", "procurement_team", "gst_team", "ap_team"] },
      isActive: true,
    },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      vendorId: true,
      crAccess: true,
      vpAccess: true,
      otps: {
        where: { purpose: OtpPurpose.LOGIN, consumedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, codeHash: true, expiresAt: true, attempts: true },
      },
    },
  });

  const otp = user?.otps[0];
  if (!user || !otp) throw new AppError(GENERIC_OTP_FAILURE, 401, "INVALID_OTP");

  if (otp.expiresAt < new Date()) {
    throw new AppError(GENERIC_OTP_FAILURE, 401, "INVALID_OTP");
  }

  if (otp.attempts >= env.auth.loginOtpMaxAttempts) {
    throw new AppError("Too many incorrect attempts. Please request a new code.", 429, "OTP_LOCKED");
  }

  const ok = await verifyPassword(code, otp.codeHash);
  if (!ok) {
    await prisma.loginOtp.update({
      where: { id: otp.id },
      data: { attempts: { increment: 1 } },
    });
    throw new AppError(GENERIC_OTP_FAILURE, 401, "INVALID_OTP");
  }

  // Single use: consumed before the session is issued.
  await prisma.loginOtp.update({
    where: { id: otp.id },
    data: { consumedAt: new Date() },
  });

  await touchLogin(user.id);
  return toAuthResult(user);
}

// ---------------------------------------------------------------------------
// Current user
// ---------------------------------------------------------------------------

export async function describeUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      vendorId: true,
      crAccess: true,
      vpAccess: true,
      isActive: true,
      activatedAt: true,
      vendor: { select: { id: true, name: true, vendorCode: true, onboardingStatus: true } },
    },
  });
  if (!user) throw AppError.unauthorized();
  return user;
}
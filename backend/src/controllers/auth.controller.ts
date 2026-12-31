import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/database";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { AuthedRequest } from "../middleware/auth";
import {
  activateAccount,
  assertPasswordStrength,
  checkActivationToken,
  describeUser,
  hashPassword,
  loginWithPassword,
  requestLoginOtp,
  requestPasswordReset,
  resetPassword,
  verifyPasswordResetCode,
  verifyLoginOtp,
  verifyPassword,
} from "../services/auth.service";
import { recordAudit } from "../services/audit.service";
import { capabilitiesOf } from "../utils/rbac";
import { env } from "../config/env";

/**
 * Auth endpoints. Note that no response here reveals whether an email address
 * is registered — a wrong password, an unknown address and an inactive
 * account all produce the same 401 with the same text.
 */

const emailField = z
  .string()
  .trim()
  .min(1, "Email is required")
  .max(200, "Email is too long")
  .email("Enter a valid email address")
  .transform((value) => value.toLowerCase());

/** A vendor signs in with their vendor code (VN-000001) or their email. */
const signInNameField = z
  .string()
  .trim()
  .min(1, "Enter your vendor code or email")
  .max(200, "That is too long");

export const loginSchema = z.object({
  // `identifier` is the field's name; `email` is still accepted from older pages.
  identifier: signInNameField.optional(),
  email: signInNameField.optional(),
  password: z.string().min(1, "Password is required").max(200),
}).transform(({ identifier, email, password }, ctx) => {
  const name = identifier ?? email;
  if (!name) {
    ctx.addIssue({ code: "custom", path: ["identifier"], message: "Enter your vendor code or email" });
    return z.NEVER;
  }
  return { identifier: name, password };
});

export const otpRequestSchema = z.object({ email: emailField });
export const otpVerifySchema = z.object({
  email: emailField,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code from your email"),
});
export const forgotPasswordSchema = z.object({ identifier: signInNameField });
export const resetCodeSchema = z.object({
  identifier: signInNameField,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code from your email"),
});

export const activateSchema = z.object({
  token: z.string().min(10, "Activation link is not valid"),
  // Required for logins made at invitation; the service decides.
  temporaryPassword: z.string().max(200).optional(),
  password: z.string().min(1, "Password is required").max(200),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(10, "Reset link is not valid"),
  password: z.string().min(1, "Password is required").max(200),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(1, "New password is required").max(200),
});

/**
 * The session the sign-in screens receive. A vendor's registration status and
 * code ride along, so the page can send a vendor who is not approved yet to
 * the registration form instead of the portal.
 */
async function sessionResponse(
  user: { id: string; email: string; fullName: string | null; role: string; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean },
  token: string,
) {
  const vendor = user.vendorId
    ? await prisma.vendor.findUnique({
        where: { id: user.vendorId },
        select: { id: true, name: true, vendorCode: true, onboardingStatus: true },
      })
    : null;
  const isDeveloper =
    user.role !== "vendor_user" &&
    env.developerEmails.includes(user.email.toLowerCase());
  const access = (user.crAccess !== undefined && user.vpAccess !== undefined)
    ? { crAccess: user.crAccess, vpAccess: user.vpAccess }
    : await prisma.user.findUnique({
        where: { id: user.id },
        select: { crAccess: true, vpAccess: true },
      }) ?? { crAccess: false, vpAccess: false };
  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      vendorId: user.vendorId,
      ...access,
      vendor,
      capabilities: capabilitiesOf(user.role as never),
      isDeveloper,
    },
  };
}

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { identifier, password } = loginSchema.parse(req.body);
  const result = await loginWithPassword(identifier, password, req.ip);
  res.json(await sessionResponse(result.user, result.token));
});

export const requestOtp = asyncHandler(async (req: Request, res: Response) => {
  const { email } = otpRequestSchema.parse(req.body);

  await requestLoginOtp(email, req.ip);
  // The code only ever goes to the user's mailbox — never in the response.
  res.json({
    message:
      "If that email address belongs to an SML user account, a sign-in code has been sent.",
  });
});

export const verifyOtp = asyncHandler(async (req: Request, res: Response) => {
  const { email, code } = otpVerifySchema.parse(req.body);
  const result = await verifyLoginOtp(email, code);
  await recordAudit({
    entity: "User",
    entityId: result.user.id,
    action: "OTP_LOGIN",
    actor: {
      id: result.user.id,
      email: result.user.email,
      role: result.user.role as never,
      vendorId: result.user.vendorId,
      crAccess: result.user.crAccess,
      vpAccess: result.user.vpAccess,
    },
    ipAddress: req.ip,
  });
  res.json(await sessionResponse(result.user, result.token));
});

export const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const { identifier } = forgotPasswordSchema.parse(req.body);
  await requestPasswordReset(identifier, req.ip);
  res.json({
    message: "If that vendor code or email belongs to a vendor account, a 6-digit code has been sent to its email.",
  });
});

export const verifyResetCode = asyncHandler(async (req: Request, res: Response) => {
  const { identifier, code } = resetCodeSchema.parse(req.body);
  res.json({ resetToken: await verifyPasswordResetCode(identifier, code) });
});

export const checkActivation = asyncHandler(async (req: Request, res: Response) => {
  const token = z.string().min(10).parse(req.body?.token ?? req.query.token);
  const result = await checkActivationToken(token);
  res.json({
    valid: result.valid,
    reason: result.reason ?? null,
    email: result.email ?? null,
    vendorCode: result.vendorCode ?? null,
    needsTemporaryPassword: result.needsTemporaryPassword ?? false,
  });
});

export const activate = asyncHandler(async (req: Request, res: Response) => {
  const { token, password, temporaryPassword } = activateSchema.parse(req.body);
  const result = await activateAccount(token, password, temporaryPassword, req.ip);
  await recordAudit({
    entity: "User",
    entityId: result.user.id,
    action: "ACTIVATED",
    actor: {
      id: result.user.id,
      email: result.user.email,
      role: result.user.role as never,
      vendorId: result.user.vendorId,
      crAccess: result.user.crAccess,
      vpAccess: result.user.vpAccess,
    },
    ipAddress: req.ip,
  });
  res.json(await sessionResponse(result.user, result.token));
});

export const resetPasswordHandler = asyncHandler(async (req: Request, res: Response) => {
  const { token, password } = resetPasswordSchema.parse(req.body);
  await resetPassword(token, password);
  res.json({ message: "Your password has been changed. You can now sign in." });
});

export const me = asyncHandler(async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const detail = await describeUser(user.id);
  res.json({
    user: {
      id: detail.id,
      email: detail.email,
      fullName: detail.fullName,
      role: detail.role,
      vendorId: detail.vendorId,
      vendor: detail.vendor,
      crAccess: detail.crAccess,
      vpAccess: detail.vpAccess,
      capabilities: capabilitiesOf(detail.role),
      isDeveloper: user.isDeveloper,
    },
  });
});

export const changePassword = asyncHandler(async (req: AuthedRequest, res: Response) => {
  const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);

  if (req.user.role !== "vendor_user") {
    throw AppError.badRequest(
      "Internal accounts sign in with a one-time code and do not use passwords.",
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { passwordHash: true },
  });
  if (!user?.passwordHash) {
    throw AppError.badRequest("This account has no password set. Use the activation link.");
  }

  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw AppError.badRequest("Current password is incorrect");
  }
  assertPasswordStrength(newPassword);

  await prisma.user.update({
    where: { id: req.user.id },
    data: { passwordHash: await hashPassword(newPassword) },
  });

  await recordAudit({
    entity: "User",
    entityId: req.user.id,
    action: "PASSWORD_CHANGED",
    actor: req.user,
    ipAddress: req.ip,
  });

  res.json({ message: "Password updated" });
});
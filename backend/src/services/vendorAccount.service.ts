import { randomInt } from "crypto";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";
import { AuthedRequest } from "../middleware/auth";
import { randomToken } from "../utils/crypto";
import { portalUrl } from "../utils/jwt";
import { formatDate } from "../lib/emailFormat";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import bcrypt from "bcryptjs";

/**
 * A vendor's login, created when the vendor is invited.
 *
 * The invitation gives the vendor a code (VN-000001), which is also their
 * sign-in name, a temporary password and a 7-day activation link. On the link
 * they enter the temporary password and choose their own; from then on they
 * sign in with the code (or their email) and fill the onboarding form.
 */

const VENDOR_CODE_PATTERN = /^VN-\d{6,}$/i;

/** Wrong passwords in a row before the account locks. */
export const MAX_FAILED_LOGINS = 5;

export function isVendorCode(value: string): boolean {
  return VENDOR_CODE_PATTERN.test(value.trim());
}

/** Takes the next code from the database sequence. A taken value is never handed out again. */
export async function nextVendorCode(tx: Prisma.TransactionClient = prisma): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('vendor_code_seq') AS n`;
  const n = rows[0]?.n;
  if (n === undefined) throw new Error("Could not allocate a vendor code");
  return `VN-${String(n).padStart(6, "0")}`;
}

/**
 * A 10-character temporary password with an upper-case letter, a lower-case
 * letter, a number and a special character. Look-alike characters (O/0, l/1/I)
 * are left out because the vendor types it from an email.
 */
export function generateTemporaryPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const special = "@#$%&*!?";
  const all = upper + lower + digits + special;
  const pick = (set: string) => set[randomInt(set.length)]!;
  const chars = [pick(upper), pick(lower), pick(digits), pick(special)];
  while (chars.length < 10) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

export interface IssuedCredentials {
  userId: string;
  vendorCode: string;
  temporaryPassword: string;
  activationUrl: string;
  expiresAt: Date;
}

/**
 * Gives a vendor a fresh temporary password and a fresh 7-day activation link,
 * creating the login and the vendor code if they do not exist yet.
 *
 * Used by the invitation, by a resend, and when a vendor registered before
 * codes existed needs a login. The earlier temporary password and link stop
 * working, because both are replaced. Refused once the vendor has activated:
 * from then on they sign in, or reset a forgotten password themselves.
 */
export async function issueVendorCredentials(
  tx: Prisma.TransactionClient,
  params: {
    vendorId: string;
    email: string;
    fullName: string | null;
    /** A rejected registration being reopened: an activated login starts over too. */
    reopen?: boolean;
    /** Which portal the vendor is invited to. Defaults to CR on create; preserved on update when omitted. */
    targetPortal?: "CR" | "VP";
  },
): Promise<IssuedCredentials> {
  const vendor = await tx.vendor.findUniqueOrThrow({
    where: { id: params.vendorId },
    select: {
      vendorCode: true,
      users: { where: { role: "vendor_user" }, select: { id: true, email: true, activatedAt: true }, take: 1 },
    },
  });

  const vendorCode = vendor.vendorCode ?? (await nextVendorCode(tx));
  if (!vendor.vendorCode) {
    await tx.vendor.update({ where: { id: params.vendorId }, data: { vendorCode } });
  }

  const existing = vendor.users[0];
  if (existing?.activatedAt && !params.reopen) {
    throw AppError.conflict(
      `This vendor has already activated their account. They can sign in with ${vendorCode}, or use "Forgot password" if they no longer know the password.`,
    );
  }

  const email = (existing?.email ?? params.email).toLowerCase();
  const owner = await tx.user.findUnique({ where: { email }, select: { id: true, vendorId: true } });
  if (owner && owner.id !== existing?.id) {
    throw AppError.conflict("An account already exists for that email address.");
  }

  const temporaryPassword = generateTemporaryPassword();
  const activationToken = randomToken(32);
  const expiresAt = new Date(Date.now() + env.onboarding.invitationTtlDays * 24 * 60 * 60 * 1000);
  const data = {
    passwordHash: await bcrypt.hash(temporaryPassword, 12),
    activationToken,
    activationTokenExpiresAt: expiresAt,
    activatedAt: null,
    failedLoginCount: 0,
    lockedAt: null,
    resetToken: null,
    resetTokenExpiresAt: null,
    isActive: true,
    ...(params.targetPortal
      ? { crAccess: params.targetPortal === "CR", vpAccess: params.targetPortal === "VP" }
      : {}),
  };

  const user = existing
    ? await tx.user.update({ where: { id: existing.id }, data, select: { id: true } })
    : await tx.user.create({
        data: {
          ...data,
          // Vendors created through CrossRental flows need CR access to reach onboarding.
          crAccess: params.targetPortal !== "VP",
          vpAccess: params.targetPortal === "VP",
          email,
          fullName: params.fullName,
          role: "vendor_user",
          vendorId: params.vendorId,
        },
        select: { id: true },
      });

  return {
    userId: user.id,
    vendorCode,
    temporaryPassword,
    // Fragment (#token=) keeps the token out of HTTP request logs and Referer
    // headers; the activate page reads it from window.location.hash.
    activationUrl: portalUrl(`/auth/activate#token=${encodeURIComponent(activationToken)}`),
    expiresAt,
  };
}

/** The date a link expires, written the way the emails write dates. */
export function emailDate(date: Date): string {
  return formatDate(date, "Asia/Kolkata");
}

/**
 * Emails the vendor their code, temporary password and activation link.
 * Never throws: a failure is returned so the caller can tell the sender.
 */
export async function sendCredentialsEmail(params: {
  to: string;
  vendorId: string;
  vendorName: string | null;
  credentials: IssuedCredentials;
  actor: { id: string; email: string; role: AuthedRequest["user"]["role"]; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean; isDeveloper?: boolean };
  reason: "invited" | "resent";
}): Promise<boolean> {
  let sent = false;
  try {
    const result = await sendTemplate({
      to: params.to,
      template: "vendor_invitation",
      vars: {
        vendorName: params.vendorName ?? "",
        vendorCode: params.credentials.vendorCode,
        temporaryPassword: params.credentials.temporaryPassword,
        activationUrl: params.credentials.activationUrl,
        linkExpiresOn: emailDate(params.credentials.expiresAt),
      },
      entity: "vendor",
      entityId: params.vendorId,
    });
    sent = result.sent;
  } catch (err) {
    console.error("[invite] invitation email failed", err);
  }

  // The temporary password is never written to the audit log.
  await recordAudit({
    entity: "vendor",
    entityId: params.vendorId,
    action: params.reason === "invited" ? "vendor_invited" : "vendor_invite_resent",
    newValue: {
      vendorCode: params.credentials.vendorCode,
      email: params.to,
      linkExpiresAt: params.credentials.expiresAt.toISOString(),
      emailSent: sent,
    },
    actor: params.actor,
  });
  return sent;
}

import { env } from "../config/env";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { portalUrl } from "../utils/jwt";
import { randomToken } from "../utils/crypto";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import { assertSubmittable } from "./onboarding.service";
import { inviteCredentialsForDisplay, issueVendorCredentials, sendCredentialsEmail } from "./vendorAccount.service";
import { onboardingStatusLabel } from "../utils/onboardingStatus";
import { correctionFieldsText, normaliseCorrectionFields } from "../utils/correctionFields";

/**
 * Admin decisions on a submitted onboarding form (brief 7.3).
 *
 * On approval (brief 7.3): "create the vendor master record, contact records
 * and login credentials automatically, record the SAP vendor code if the admin
 * has it, and send the activation email."
 *
 * Vendors invited since vendor codes were introduced already have their login
 * (made at invitation, activated before they could fill the form), so approval
 * only opens the portal to them and says so by email. A vendor registered
 * before that has no login yet: for them approval still creates one and emails
 * an activation link, as it always did.
 *
 * On rejection: remarks are mandatory (brief 7.3) and are emailed to the
 * vendor. A rejection is final; a new invitation reopens the record.
 */

export interface ApproveInput {
  vendorId: string;
  adminRemarks?: string | null;
}

export interface ApproveResult {
  vendorId: string;
  userId: string;
  activationEmailSent: boolean;
  /** True when a User already existed, e.g. a resubmission after rejection. */
  reusedExistingUser: boolean;
}

export async function approveVendor(
  input: ApproveInput,
  actor: AuthedRequest["user"],
): Promise<ApproveResult> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: input.vendorId },
    select: {
      id: true,
      name: true,
      email: true,
      vendorCode: true,
      onboardingStatus: true,
      contacts: {
        where: { isPrimary: true },
        select: { id: true, name: true, email: true, mobile: true },
        take: 1,
      },
    },
  });

  if (!vendor) throw AppError.notFound("Vendor not found");

  if (vendor.onboardingStatus === "APPROVED") {
    throw AppError.conflict("This vendor is already approved.");
  }
  if (vendor.onboardingStatus !== "SUBMITTED") {
    throw AppError.conflict(
      `Only a registration that is under review can be approved. This one is ${onboardingStatusLabel(vendor.onboardingStatus).toLowerCase()}.`,
    );
  }

  // Belt and braces: an APPROVED vendor must be complete. This re-runs the same
  // checks the vendor's own submit did.
  await assertSubmittable(vendor.id);

  const login = await prisma.user.findFirst({
    where: { vendorId: vendor.id, role: "vendor_user", activatedAt: { not: null } },
    select: { id: true, email: true },
  });
  if (login) return approveWithExistingLogin(vendor, login, input, actor);

  // The login address is the primary contact's email (brief 5.1: Vendor.email
  // is "also the primary login email"), falling back to the company email.
  const loginEmail = (vendor.contacts[0]?.email ?? vendor.email ?? "").toLowerCase();
  if (!loginEmail) {
    throw AppError.badRequest("This vendor has no email address to create a login with.");
  }

  const token = randomToken(32);
  const activationExpiresAt = new Date(
    Date.now() + env.auth.activationTokenTtlHours * 60 * 60 * 1000,
  );

  // A resubmission after a rejection may already have a user row (created by an
  // earlier approval that was later reversed, or seeded). Reuse it rather than
  // failing on the unique email index.
  const existingUser = await prisma.user.findUnique({
    where: { email: loginEmail },
    select: { id: true, vendorId: true, role: true },
  });

  if (existingUser && existingUser.vendorId !== vendor.id) {
    throw AppError.conflict(
      "That login email already belongs to a different vendor. Correct the contact email before approving.",
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    const user = existingUser
      ? await tx.user.update({
          where: { id: existingUser.id },
          data: {
            vendorId: vendor.id,
            role: "vendor_user",
            fullName: vendor.contacts[0]?.name ?? vendor.name,
            isActive: true,
            // A fresh activation link each time, so a link sent before a
            // rejection cannot be replayed afterwards.
            activationToken: token,
            activationTokenExpiresAt: activationExpiresAt,
            activatedAt: null,
            resetToken: null,
            resetTokenExpiresAt: null,
          },
          select: { id: true },
        })
      : await tx.user.create({
          data: {
            email: loginEmail,
            fullName: vendor.contacts[0]?.name ?? vendor.name,
            role: "vendor_user",
            vendorId: vendor.id,
            activationToken: token,
            activationTokenExpiresAt: activationExpiresAt,
          },
          select: { id: true },
        });

    await tx.vendor.update({
      where: { id: vendor.id },
      data: {
        onboardingStatus: "APPROVED",
        approvedById: actor.id,
        approvedAt: new Date(),
        adminRemarks: input.adminRemarks || null,
      },
    });

    await tx.vendorDecision.create({
      data: {
        vendorId: vendor.id,
        outcome: "APPROVED",
        remarks: input.adminRemarks?.trim() || null,
        decidedById: actor.id,
      },
    });

    return { userId: user.id };
  });

  // Brief 7.3: send the approval email. Vendors approved with a new login
  // were invited earlier and already hold their vendor code; the password
  // reset flow covers anyone who has not set one yet.
  const mail = await sendTemplate({
    to: loginEmail,
    template: "onboarding_approved",
    vars: {
      vendorName: vendor.name ?? "",
      vendorCode: vendor.vendorCode ?? loginEmail,
      loginUrl: portalUrl("/auth/login"),
    },
    entity: "vendor",
    entityId: vendor.id,
  });

  await recordAudit({
    entity: "vendor",
    entityId: vendor.id,
    action: "onboarding_approved",
    oldValue: { onboardingStatus: "SUBMITTED" },
    newValue: {
      onboardingStatus: "APPROVED",
      userId: result.userId,
      activationEmailSent: mail.sent,
    },
    actor,
  });

  if (!mail.sent) {
    // The vendor is approved and can be activated, but nobody has the link.
    // This is the one failure that must not be silent.
    throw new AppError(
      "The vendor was approved but the activation email could not be sent. Resend it from the vendor detail page.",
      502,
      "ACTIVATION_EMAIL_FAILED",
    );
  }

  return {
    vendorId: vendor.id,
    userId: result.userId,
    activationEmailSent: mail.sent,
    reusedExistingUser: existingUser !== null,
  };
}

/**
 * Approval for a vendor who already signs in: the record is approved and the
 * vendor is told the full portal is open. No new login or link is needed.
 */
async function approveWithExistingLogin(
  vendor: { id: string; name: string | null },
  login: { id: string; email: string },
  input: ApproveInput,
  actor: AuthedRequest["user"],
): Promise<ApproveResult> {
  const { vendorCode } = await prisma.$transaction(async (tx) => {
    const updated = await tx.vendor.update({
      where: { id: vendor.id },
      data: {
        onboardingStatus: "APPROVED",
        approvedById: actor.id,
        approvedAt: new Date(),
        adminRemarks: input.adminRemarks || null,
      },
      select: { vendorCode: true },
    });
    await tx.vendorDecision.create({
      data: {
        vendorId: vendor.id,
        outcome: "APPROVED",
        remarks: input.adminRemarks?.trim() || null,
        decidedById: actor.id,
      },
    });
    return updated;
  });

  const mail = await sendTemplate({
    to: login.email,
    template: "onboarding_approved",
    vars: {
      vendorName: vendor.name ?? "",
      vendorCode: vendorCode ?? login.email,
      loginUrl: portalUrl("/auth/login"),
    },
    entity: "vendor",
    entityId: vendor.id,
  });

  await recordAudit({
    entity: "vendor",
    entityId: vendor.id,
    action: "onboarding_approved",
    oldValue: { onboardingStatus: "SUBMITTED" },
    newValue: { onboardingStatus: "APPROVED", userId: login.id, approvalEmailSent: mail.sent },
    actor,
  });

  // The approval stands either way: the vendor can already sign in, so a lost
  // email only means they find out on their next sign-in.
  return { vendorId: vendor.id, userId: login.id, activationEmailSent: mail.sent, reusedExistingUser: true };
}

export interface RejectInput {
  vendorId: string;
  /** Mandatory on rejection (brief 7.3). */
  remarks: string;
}

export interface RejectResult {
  vendorId: string;
  rejectionEmailSent: boolean;
}

export async function rejectVendor(
  input: RejectInput,
  actor: AuthedRequest["user"],
): Promise<RejectResult> {
  const remarks = input.remarks?.trim();
  if (!remarks) {
    // Brief 7.3: "Approve or reject, with remarks required on rejection."
    throw AppError.badRequest("Remarks are required when rejecting a registration.");
  }

  const vendor = await prisma.vendor.findUnique({
    where: { id: input.vendorId },
    select: {
      id: true,
      name: true,
      email: true,
      onboardingStatus: true,
      contacts: { where: { isPrimary: true }, select: { email: true }, take: 1 },
      invitations: {
        where: { revokedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, tokenHash: true },
        take: 1,
      },
    },
  });

  if (!vendor) throw AppError.notFound("Vendor not found");
  if (vendor.onboardingStatus === "REJECTED") {
    throw AppError.conflict("This registration has already been rejected.");
  }
  if (vendor.onboardingStatus !== "SUBMITTED") {
    throw AppError.conflict(
      `Only a registration that is under review can be rejected. This one is ${onboardingStatusLabel(vendor.onboardingStatus).toLowerCase()}.`,
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.vendor.update({
      where: { id: vendor.id },
      data: {
        onboardingStatus: "REJECTED",
        adminRemarks: remarks,
      },
    });
    await tx.vendorDecision.create({
      data: {
        vendorId: vendor.id,
        outcome: "REJECTED",
        remarks,
        decidedById: actor.id,
      },
    });
    // Final: the invitation link is not reopened. A new invitation to the same
    // email reopens this record (see inviteVendor).
  });

  const contactEmail = vendor.contacts[0]?.email ?? vendor.email;
  let mail = { sent: false, subject: "" };
  if (contactEmail) {
    mail = await sendTemplate({
      to: contactEmail,
      template: "onboarding_rejected",
      vars: {
        vendorName: vendor.name ?? "",
        adminRemarks: remarks,
      },
      entity: "vendor",
      entityId: vendor.id,
    });
  }

  await recordAudit({
    entity: "vendor",
    entityId: vendor.id,
    action: "onboarding_rejected",
    oldValue: { onboardingStatus: "SUBMITTED" },
    newValue: { onboardingStatus: "REJECTED", remarks },
    actor,
  });

  return { vendorId: vendor.id, rejectionEmailSent: mail.sent };
}

/**
 * Sends a submitted registration back to the vendor to correct. SML ticks the
 * fields that need fixing (a free-text note is optional), the vendor sees the
 * same list beside their form, corrects and resubmits. Unlike a rejection,
 * nothing is closed. A vendor registered before logins were made at invitation
 * has none yet, so one is issued and its details emailed as well.
 */
export async function requestCorrection(
  input: { vendorId: string; remarks: string; fields?: string[] },
  actor: AuthedRequest["user"],
): Promise<{ vendorId: string; emailSent: boolean }> {
  const remarks = input.remarks?.trim() ?? "";
  const fields = normaliseCorrectionFields(input.fields ?? []);
  if (fields.length === 0 && !remarks) {
    throw AppError.badRequest("Choose at least one field to correct, or write a note for the vendor.");
  }

  const vendor = await prisma.vendor.findUnique({
    where: { id: input.vendorId },
    select: {
      id: true,
      name: true,
      email: true,
      onboardingStatus: true,
      vendorCode: true,
      contacts: { where: { isPrimary: true }, select: { email: true, name: true }, take: 1 },
      users: { where: { role: "vendor_user" }, select: { email: true }, take: 1 },
      invitations: {
        where: { revokedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, email: true },
        take: 1,
      },
    },
  });
  if (!vendor) throw AppError.notFound("Vendor not found");
  if (vendor.onboardingStatus !== "SUBMITTED") {
    throw AppError.conflict(
      `Only a registration that is under review can be sent back. This one is ${onboardingStatusLabel(vendor.onboardingStatus).toLowerCase()}.`,
    );
  }

  const contactEmail = vendor.users[0]?.email ?? vendor.invitations[0]?.email ?? vendor.contacts[0]?.email ?? vendor.email;
  const credentials = await prisma.$transaction(async (tx) => {
    await tx.vendor.update({
      where: { id: vendor.id },
      data: { onboardingStatus: "CORRECTION_REQUESTED", adminRemarks: remarks },
    });
    await tx.vendorDecision.create({
      data: {
        vendorId: vendor.id,
        outcome: "CORRECTION_REQUESTED",
        remarks: remarks || null,
        correctionFields: fields,
        decidedById: actor.id,
      },
    });
    const invitation = vendor.invitations[0];
    if (invitation) {
      await tx.vendorInvitation.update({ where: { id: invitation.id }, data: { submittedAt: null } });
    }
    return vendor.users[0] || !contactEmail
      ? null
      : issueVendorCredentials(tx, {
          vendorId: vendor.id,
          email: contactEmail,
          fullName: vendor.contacts[0]?.name ?? vendor.name,
        });
  });

  let mail = { sent: false, subject: "" };
  if (contactEmail) {
    if (credentials) {
      await sendCredentialsEmail({
        to: contactEmail,
        vendorId: vendor.id,
        vendorName: vendor.name,
        credentials,
        actor,
        reason: "invited",
      });
    }
    mail = await sendTemplate({
      to: contactEmail,
      template: "onboarding_correction_requested",
      vars: {
        vendorName: vendor.name ?? "",
        correctionFields: correctionFieldsText(fields),
        adminRemarks: remarks,
        vendorCode: credentials?.vendorCode ?? vendor.vendorCode ?? contactEmail,
        loginUrl: portalUrl("/auth/login"),
      },
      entity: "vendor",
      entityId: vendor.id,
    });
  }

  await recordAudit({
    entity: "vendor",
    entityId: vendor.id,
    action: "onboarding_correction_requested",
    oldValue: { onboardingStatus: "SUBMITTED" },
    newValue: { onboardingStatus: "CORRECTION_REQUESTED", remarks, correctionFields: fields },
    actor,
  });

  return { vendorId: vendor.id, emailSent: mail.sent };
}

/**
 * Sends a vendor a new temporary password and a new 7-day activation link,
 * for a vendor who has not activated yet (lost the email, or the link
 * expired). The earlier password and link stop working. A vendor registered
 * before logins were made at invitation gets their login and code here.
 *
 * When the email does not go out the details are returned so the sender can
 * pass them on by another channel; while `EXPOSE_INVITE_CREDENTIALS` is on
 * they are returned even when it did go out.
 */
export async function resendRegistrationLink(
  vendorId: string,
  actor: AuthedRequest["user"],
): Promise<{
  sent: boolean;
  vendorCode: string;
  expiresAt: Date;
  temporaryPassword?: string;
  activationUrl?: string;
}> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      id: true,
      name: true,
      email: true,
      onboardingStatus: true,
      contacts: { where: { isPrimary: true }, select: { email: true, name: true }, take: 1 },
      users: { where: { role: "vendor_user" }, select: { email: true }, take: 1 },
      invitations: {
        where: { revokedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, email: true },
        take: 1,
      },
    },
  });
  if (!vendor) throw AppError.notFound("Vendor not found");
  if (vendor.onboardingStatus !== "DRAFT" && vendor.onboardingStatus !== "CORRECTION_REQUESTED") {
    throw AppError.conflict(
      `An invitation can only be re-sent while the vendor still has the form to fill in. This one is ${onboardingStatusLabel(vendor.onboardingStatus).toLowerCase()}.`,
    );
  }
  const to = vendor.users[0]?.email ?? vendor.invitations[0]?.email ?? vendor.contacts[0]?.email ?? vendor.email;
  if (!to) throw AppError.badRequest("This vendor has no email address to send the invitation to.");

  const credentials = await prisma.$transaction(async (tx) => {
    const issued = await issueVendorCredentials(tx, {
      vendorId: vendor.id,
      email: to,
      fullName: vendor.contacts[0]?.name ?? vendor.name,
    });
    const invitation = vendor.invitations[0];
    if (invitation) {
      await tx.vendorInvitation.update({ where: { id: invitation.id }, data: { expiresAt: issued.expiresAt } });
    }
    return issued;
  });

  const sent = await sendCredentialsEmail({
    to,
    vendorId: vendor.id,
    vendorName: vendor.name,
    credentials,
    actor,
    reason: "resent",
  });

  return {
    sent,
    vendorCode: credentials.vendorCode,
    expiresAt: credentials.expiresAt,
    ...inviteCredentialsForDisplay(sent, credentials),
  };
}

export async function resendActivation(
  vendorId: string,
  actor: AuthedRequest["user"],
): Promise<{ sent: boolean }> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      id: true,
      name: true,
      onboardingStatus: true,
      users: {
        where: { role: "vendor_user" },
        select: { id: true, email: true, activatedAt: true, fullName: true },
        take: 1,
      },
    },
  });

  if (!vendor) throw AppError.notFound("Vendor not found");
  if (vendor.onboardingStatus !== "APPROVED") {
    throw AppError.conflict("Only an approved vendor has an activation link to resend.");
  }

  const user = vendor.users[0];
  if (!user) throw AppError.notFound("This vendor has no login yet.");
  if (user.activatedAt) {
    throw AppError.conflict("This vendor has already activated their account. Use password reset instead.");
  }

  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + env.auth.activationTokenTtlHours * 60 * 60 * 1000);

  await prisma.user.update({
    where: { id: user.id },
    data: { activationToken: token, activationTokenExpiresAt: expiresAt },
  });

  const mail = await sendTemplate({
    to: user.email,
    template: "onboarding_approved",
    vars: {
      vendorName: vendor.name ?? "",
      activationTtlHours: String(env.auth.activationTokenTtlHours),
      activationUrl: portalUrl(`/auth/activate?token=${encodeURIComponent(token)}`),
    },
    entity: "vendor",
    entityId: vendor.id,
  });

  await recordAudit({
    entity: "vendor",
    entityId: vendor.id,
    action: "activation_resent",
    newValue: { userId: user.id, sent: mail.sent },
    actor,
  });

  return { sent: mail.sent };
}

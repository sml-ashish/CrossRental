import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import {
  isEditableStatus,
  REQUIRED_DOCUMENTS,
} from "./onboarding.service";

export type InviteTargetPortal = "CR" | "VP";

export type VpVendorStage =
  | "invited"
  | "activated"
  | "draft"
  | "submitted"
  | "correction"
  | "approved"
  | "rejected";

/**
 * A vendor belongs to a SPOC on SConnect only when its live (non-revoked)
 * invitation was created by that SPOC. Re-inviting an unactivated address
 * revokes the earlier invitation and creates a new one, so the current
 * inviter is always the owner. A SPOC looking up somebody else's vendor gets
 * 404, never a hint that the vendor exists.
 */
export async function assertOwnInvitedVendor(userId: string, vendorId: string): Promise<void> {
  if (!vendorId) throw AppError.notFound("Vendor not found");
  const link = await prisma.vendorInvitation.findFirst({
    where: { vendorId, createdById: userId, revokedAt: null },
    select: { id: true },
  });
  if (!link) throw AppError.notFound("Vendor not found");
}

function filled(...values: Array<string | null | undefined>): boolean {
  return values.every((value) => (value ?? "").trim() !== "");
}

/**
 * Mirrors `stepDone` in frontend/src/routes/onboarding/start.tsx so the four
 * section ticks a SPOC sees on the tracker are the form's own four sections.
 */
function sectionProgress(v: {
  name: string | null;
  natureOfCompany: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  country: string | null;
  telephone: string | null;
  pincode: string | null;
  pan: string | null;
  gstRegistered: boolean | null;
  gstn: string | null;
  gstRegistrationType: string | null;
  msmeRegistered: boolean | null;
  msmeRegNo: string | null;
  tdsLowerDeduction: boolean | null;
  tdsCertificateNo: string | null;
  tdsRatePercent: unknown;
  tdsValidFrom: Date | null;
  tdsValidTo: Date | null;
  bankAccountHolderName: string | null;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountType: string | null;
  bankAccountNoLast4: string | null;
  bankIfscEnc: string | null;
  codeOfConductAccepted: boolean | null;
  declarationName: string | null;
  declarationDesignation: string | null;
  declarationDate: Date | null;
  contacts: { name: string; mobile: string; email: string | null; isPrimary: boolean }[];
  docTypes: Set<string>;
}): { stepsDone: number; missingDocuments: string[] } {
  const primary = v.contacts.find((c) => c.isPrimary);
  const secondary = v.contacts.find((c) => !c.isPrimary);
  const company =
    filled(v.name, v.natureOfCompany, v.city, v.district, v.stateCode, v.country ?? "India", v.telephone) &&
    (v.pincode ?? "").length === 6 &&
    Boolean(primary && filled(primary.name, primary.mobile, primary.email)) &&
    Boolean(secondary && filled(secondary.name, secondary.mobile));
  const registration =
    filled(v.pan) &&
    v.docTypes.has("PAN_COPY") &&
    (!v.gstRegistered || (filled(v.gstn, v.gstRegistrationType) && v.docTypes.has("GST_CERTIFICATE"))) &&
    (!v.msmeRegistered || (filled(v.msmeRegNo) && v.docTypes.has("MSME_CERTIFICATE"))) &&
    (!v.tdsLowerDeduction ||
      (filled(v.tdsCertificateNo) &&
        v.tdsRatePercent !== null &&
        v.tdsRatePercent !== undefined &&
        v.tdsValidFrom !== null &&
        v.tdsValidTo !== null));
  const bank =
    filled(v.bankAccountHolderName, v.bankName, v.bankBranch) &&
    Boolean(v.bankAccountType) &&
    Boolean(v.bankAccountNoLast4) &&
    Boolean(v.bankIfscEnc) &&
    v.docTypes.has("CANCELLED_CHEQUE");
  const declaration =
    v.codeOfConductAccepted === true &&
    filled(v.declarationName, v.declarationDesignation) &&
    v.declarationDate !== null;

  return {
    stepsDone: [company, registration, bank, declaration].filter(Boolean).length,
    missingDocuments: REQUIRED_DOCUMENTS.filter((docType) => !v.docTypes.has(docType)),
  };
}

export async function listOwnInvitedVendors(actor: { id: string }) {
  const vendors = await prisma.vendor.findMany({
    // Only vendors whose current live invitation was sent by this SPOC.
    where: { invitations: { some: { createdById: actor.id, revokedAt: null } } },
    orderBy: { updatedAt: "desc" },
    take: 500,
    select: {
      id: true,
      vendorCode: true,
      name: true,
      email: true,
      onboardingStatus: true,
      approvedAt: true,
      updatedAt: true,
      natureOfCompany: true,
      street: true,
      city: true,
      district: true,
      stateCode: true,
      country: true,
      telephone: true,
      pincode: true,
      pan: true,
      gstRegistered: true,
      gstn: true,
      gstRegistrationType: true,
      msmeRegistered: true,
      msmeRegNo: true,
      tdsLowerDeduction: true,
      tdsCertificateNo: true,
      tdsRatePercent: true,
      tdsValidFrom: true,
      tdsValidTo: true,
      bankAccountHolderName: true,
      bankName: true,
      bankBranch: true,
      bankAccountType: true,
      bankAccountNoLast4: true,
      // Presence only — never returned to staff or decrypted.
      bankIfscEnc: true,
      codeOfConductAccepted: true,
      declarationName: true,
      declarationDesignation: true,
      declarationDate: true,
      contacts: { select: { name: true, mobile: true, email: true, isPrimary: true } },
      documents: { select: { docType: true } },
      users: {
        where: { role: "vendor_user" },
        select: {
          email: true,
          activatedAt: true,
          lastLoginAt: true,
          crAccess: true,
          vpAccess: true,
          activationTokenExpiresAt: true,
        },
        take: 1,
      },
      invitations: {
        where: { revokedAt: null },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          email: true,
          companyName: true,
          contactNumber: true,
          createdAt: true,
          expiresAt: true,
          submittedAt: true,
        },
      },
    },
  });

  const rows = vendors.map((v) => {
    const login = v.users[0];
    const invite = v.invitations[0];
    const docTypes = new Set(v.documents.map((d) => d.docType));
    const { stepsDone, missingDocuments } = sectionProgress({
      ...v,
      gstRegistrationType: v.gstRegistrationType ? String(v.gstRegistrationType) : null,
      bankAccountType: v.bankAccountType ? String(v.bankAccountType) : null,
      contacts: v.contacts,
      docTypes,
    });
    const activated = Boolean(login?.activatedAt);
    const status = v.onboardingStatus;

    let stage: VpVendorStage;
    let stageLabel: string;
    if (status === "APPROVED") {
      stage = "approved";
      stageLabel = "Approved";
    } else if (status === "REJECTED") {
      stage = "rejected";
      stageLabel = "Rejected";
    } else if (status === "SUBMITTED") {
      stage = "submitted";
      stageLabel = "Submitted for review";
    } else if (status === "CORRECTION_REQUESTED") {
      stage = "correction";
      stageLabel = "Correction requested";
    } else if (!activated) {
      stage = "invited";
      stageLabel = "Invited — awaiting activation";
    } else if (stepsDone > 0) {
      stage = "draft";
      stageLabel = "Filling form";
    } else {
      stage = "activated";
      stageLabel = "Activated — form not started";
    }

    const progressPercent =
      status === "APPROVED" || status === "SUBMITTED" || status === "REJECTED"
        ? 100
        : status === "CORRECTION_REQUESTED"
          ? Math.max(60, Math.round((stepsDone / 4) * 90))
          : Math.round((stepsDone / 4) * 90);

    const portal: InviteTargetPortal =
      login && login.vpAccess && !login.crAccess ? "VP" : "CR";

    return {
      id: v.id,
      vendorCode: v.vendorCode,
      name: v.name ?? invite?.companyName ?? null,
      email: login?.email ?? v.email ?? invite?.email ?? null,
      contactNumber: invite?.contactNumber ?? v.contacts.find((c) => c.isPrimary)?.mobile ?? null,
      portal,
      onboardingStatus: status,
      stage,
      stageLabel,
      progressPercent,
      stepsDone,
      stepsTotal: 4,
      missingDocuments,
      activated,
      activatedAt: login?.activatedAt?.toISOString() ?? null,
      lastLoginAt: login?.lastLoginAt?.toISOString() ?? null,
      invitedAt: invite?.createdAt.toISOString() ?? null,
      inviteExpiresAt: invite?.expiresAt.toISOString() ?? login?.activationTokenExpiresAt?.toISOString() ?? null,
      submittedAt: invite?.submittedAt?.toISOString() ?? null,
      updatedAt: v.updatedAt.toISOString(),
      approvedAt: v.approvedAt?.toISOString() ?? null,
      canFillForm: isEditableStatus(status),
      canResend: !activated && (status === "DRAFT" || status === "CORRECTION_REQUESTED"),
    };
  });

  const count = (predicate: (r: (typeof rows)[number]) => boolean) => rows.filter(predicate).length;

  return {
    vendors: rows,
    counts: {
      total: rows.length,
      invited: count((r) => r.stage === "invited"),
      inProgress: count((r) => r.stage === "activated" || r.stage === "draft" || r.stage === "correction"),
      submitted: count((r) => r.stage === "submitted"),
      approved: count((r) => r.stage === "approved"),
      rejected: count((r) => r.stage === "rejected"),
      cr: count((r) => r.portal === "CR"),
      vp: count((r) => r.portal === "VP"),
    },
  };
}

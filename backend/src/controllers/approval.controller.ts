import { Request, Response } from "express";
import { prisma } from "../lib/database";
import { asyncHandler } from "../middleware/asyncHandler";
import { AppError } from "../middleware/errorHandler";
import { AuthedRequest } from "../middleware/auth";
import { can } from "../utils/rbac";
import { decryptField, maskAccountNumber } from "../utils/crypto";
import { recordAudit } from "../services/audit.service";
import {
  inviteVendor,
  REQUIRED_DOCUMENT_LABELS,
  requiredDocumentsFor,
} from "../services/onboarding.service";
import { approveVendor, rejectVendor, requestCorrection, resendActivation, resendRegistrationLink } from "../services/approval.service";
import { readOnboardingDocument } from "../services/documents.service";
import * as bulkInvites from "../services/bulkInvite.service";
import { validateSpreadsheet, uploadedFile, XLSX_MIME } from "../middleware/upload";
import { loadVendorActivity } from "../services/vendorActivity.service";
import { correctionFieldGroupsFor } from "../utils/correctionFields";

/**
 * Admin and sales onboarding screens (brief 7.3).
 *
 * The rule that shapes this file is brief 6.6: bank details are privileged.
 * `vendor:view_bank` is checked in exactly two places — `vendorDetail`, which
 * always masks the account number and IFSC, and `revealBank`, the only
 * endpoint that returns the clear values. Every reveal is written to the audit
 * trail; the decrypted values themselves are never logged.
 */

function actorOf(req: Request): AuthedRequest["user"] {
  const user = (req as AuthedRequest).user;
  if (!user) throw AppError.unauthorized();
  return user;
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw AppError.badRequest(`Missing ${key}`);
  }
  return value.trim();
}

// --- invitations ------------------------------------------------------------

export const createInvitation = asyncHandler(async (req: Request, res: Response) => {
  const result = await inviteVendor(req.body, actorOf(req));
  res.status(201).json(result);
});

/**
 * Bulk invitations (admin and sales). `dryRun=true` validates the sheet and
 * returns the same per-row report without writing anything or sending mail.
 */
export const bulkImportInvitations = asyncHandler(async (req: Request, res: Response) => {
  const file = validateSpreadsheet(uploadedFile(req));
  const dryRun = req.query["dryRun"] === "true";
  const result = await bulkInvites.importInvitations({
    actor: actorOf(req),
    buffer: file.buffer,
    dryRun,
  });
  res.status(dryRun ? 200 : 201).json(result);
});

/** The `.xlsx` template for the bulk invitation upload. */
export const bulkInviteTemplate = asyncHandler(async (req: Request, res: Response) => {
  const buffer = await bulkInvites.inviteImportTemplate(actorOf(req));
  res.setHeader("Content-Type", XLSX_MIME);
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="crossrentel-vendor-invitations.xlsx"',
  );
  res.setHeader("Content-Length", String(buffer.length));
  res.send(buffer);
});

/**
 * Invitation list for the queue screen.
 *
 * The raw token is never returned — only its hash is stored, so the link cannot
 * be re-shown later. An admin who needs a fresh link sends a new invitation.
 */
export const listInvitations = asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as Record<string, string | undefined>;
  const vendorId = typeof query.vendorId === "string" ? query.vendorId : undefined;

  const invitations = await prisma.vendorInvitation.findMany({
    where: {
      ...(vendorId ? { vendorId } : {}),
      ...(query.status === "ACTIVE" ? { revokedAt: null, submittedAt: null } : {}),
      ...(query.status === "SUBMITTED" ? { submittedAt: { not: null } } : {}),
      ...(query.status === "REVOKED" ? { revokedAt: { not: null } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      email: true,
      companyName: true,
      contactName: true,
      expiresAt: true,
      submittedAt: true,
      revokedAt: true,
      createdAt: true,
      vendor: { select: { id: true, name: true, onboardingStatus: true } },
    },
  });

  res.json({ invitations });
});

// --- queue and detail -------------------------------------------------------

/**
 * The approval queue (brief 7.3: "a list of submitted vendors with filters").
 *
 * Defaults to SUBMITTED because that is the queue an admin opens to work
 * through. Search matches company name, email, PAN or SAP code.
 */
export const listVendors = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  const query = req.query as Record<string, string | undefined>;

  const status = typeof query.status === "string" && query.status !== "" ? query.status : "SUBMITTED";
  const search = typeof query.search === "string" ? query.search.trim() : "";

  const vendors = await prisma.vendor.findMany({
    where: {
      ...(status !== "ALL" ? { onboardingStatus: status as never } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { pan: { contains: search.toUpperCase(), mode: "insensitive" } },
              { vendorCode: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ onboardingStatus: "asc" }, { updatedAt: "desc" }],
    take: 200,
    select: {
      id: true,
      vendorCode: true,
      name: true,
      email: true,
      pan: true,
      gstn: true,
      onboardingStatus: true,
      adminRemarks: true,
      approvedAt: true,
      totalFleetSize: true,
      street: true,
      houseNumber: true,
      city: true,
      district: true,
      stateCode: true,
      pincode: true,
      updatedAt: true,
      // Bank columns are deliberately absent: this list is readable by sales.
      contacts: {
        where: { isPrimary: true },
        select: { name: true, email: true, mobile: true },
        take: 1,
      },
      documents: { select: { docType: true } },
      users: {
        where: { role: "vendor_user" },
        select: { email: true, activatedAt: true, activationTokenExpiresAt: true },
        take: 1,
      },
    },
  });

  const canSeeBank = can(user.role, "vendor:view_bank");

  // An invitation has no vendor record until the vendor opens the link, but the
  // vendor is already "pending with them", so those show in that list too.
  const invited = status === "DRAFT" || status === "ALL" ? await invitedOnlyRows(search) : [];

  res.json({
    vendors: [
      ...vendors.map(({ users, ...v }) => {
        // Invited: the vendor has a login from the invitation but has not
        // activated it yet. Shown as "Invited" until they do.
        const login = users[0];
        const notActivated = v.onboardingStatus === "DRAFT" && login !== undefined && !login.activatedAt;
        return {
          ...v,
          // Before the form is filled the login's address is the only one known.
          email: v.email ?? login?.email ?? null,
          // Sales gets a flag instead of the values; admins get them in the detail
          // endpoint, never in this list.
          bankVisible: canSeeBank,
          invitedOnly: false as boolean,
          invited: notActivated,
          inviteExpiresAt: notActivated ? (login?.activationTokenExpiresAt ?? null) : null,
        };
      }),
      ...invited.map((row) => ({ ...row, bankVisible: canSeeBank, invitedOnly: true as boolean, invited: true })),
    ],
    counts: await statusCounts(),
  });
});

/**
 * Invitations sent before vendors and logins were created at invitation, whose
 * vendor never opened the link. Those links no longer work; the row stays so
 * SML can see who to invite again. Newest first and one per email address. An address that already belongs to a vendor record (a reopened
 * rejection, a later re-invite) is left out: that vendor is listed in its own right.
 */
async function invitedOnlyRows(search: string) {
  const [pending, linked, vendorEmails] = await Promise.all([
    prisma.vendorInvitation.findMany({
      where: {
        vendorId: null,
        revokedAt: null,
        ...(search
          ? {
              OR: [
                { companyName: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, email: true, companyName: true, contactName: true, contactNumber: true, createdAt: true, expiresAt: true },
    }),
    prisma.vendorInvitation.findMany({ where: { vendorId: { not: null } }, select: { email: true } }),
    prisma.vendor.findMany({ select: { email: true } }),
  ]);
  const taken = new Set(
    [...linked, ...vendorEmails].map((row) => row.email?.toLowerCase()).filter((e): e is string => Boolean(e)),
  );
  const seen = new Set<string>();
  const rows = [];
  for (const inv of pending) {
    const email = inv.email?.toLowerCase() ?? null;
    if (email && (taken.has(email) || seen.has(email))) continue;
    if (email) seen.add(email);
    rows.push({
      id: `invite:${inv.id}`,
      vendorCode: null,
      name: inv.companyName,
      email: inv.email,
      pan: null,
      gstn: null,
      onboardingStatus: "DRAFT" as const,
      adminRemarks: null,
      approvedAt: null,
      totalFleetSize: 0,
      street: null,
      houseNumber: null,
      city: null,
      district: null,
      stateCode: null,
      pincode: null,
      updatedAt: inv.createdAt,
      contacts: [{ name: inv.contactName ?? "", email: inv.email, mobile: inv.contactNumber }],
      documents: [] as { docType: string }[],
      invitedAt: inv.createdAt,
      inviteExpiresAt: inv.expiresAt,
    });
  }
  return rows;
}

async function statusCounts() {
  const grouped = await prisma.vendor.groupBy({
    by: ["onboardingStatus"],
    _count: { _all: true },
  });
  const counts: Record<string, number> = {
    DRAFT: 0,
    SUBMITTED: 0,
    CORRECTION_REQUESTED: 0,
    APPROVED: 0,
    REJECTED: 0,
  };
  for (const row of grouped) counts[row.onboardingStatus] = row._count._all;
  counts.DRAFT = (counts.DRAFT ?? 0) + (await invitedOnlyRows("")).length;
  return counts;
}

/**
 * The detail screen behind an approval decision: the whole submitted form, the
 * uploaded documents, the decision history, and — for callers with
 * `vendor:view_bank` — the bank block with the account number and IFSC
 * masked. The clear values are available only through `revealBank`.
 */
export const vendorDetail = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  const vendorId = param(req, "vendorId");
  const canSeeBank = can(user.role, "vendor:view_bank");

  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      id: true,
      name: true,
      natureOfCompany: true,
      street: true,
      houseNumber: true,
      city: true,
      district: true,
      stateCode: true,
      addressState: { select: { name: true } },
      pincode: true,
      country: true,
      telephone: true,
      email: true,
      pan: true,
      tan: true,
      gstRegistered: true,
      gstn: true,
      gstRegistrationType: true,
      gstr1FilingFrequency: true,
      cin: true,
      msmeRegistered: true,
      msmeRegNo: true,
      msmeExemptionDate: true,
      tdsLowerDeduction: true,
      tdsCertificateNo: true,
      tdsRatePercent: true,
      tdsExemptionAmount: true,
      tdsValidFrom: true,
      tdsValidTo: true,
      codeOfConductAccepted: true,
      declarationName: true,
      declarationDesignation: true,
      declarationDate: true,
      bankAccountHolderName: true,
      bankName: true,
      bankBranch: true,
      bankAccountType: true,
      bankMicr: true,
      bankIban: true,
      bankSwift: true,
      onboardingStatus: true,
      adminRemarks: true,
      approvedAt: true,
      totalFleetSize: true,
      createdAt: true,
      updatedAt: true,
      // Encrypted bank columns. Prisma cannot narrow a select on a runtime
      // condition, so they are always selected here and stripped from the
      // response below unless the caller has vendor:view_bank. They never
      // reach a sales user's payload. The clear-text last4 lets the detail
      // response mask the account number without decrypting anything.
      bankAccountNoEnc: true,
      bankAccountNoLast4: true,
      bankIfscEnc: true,
      contacts: {
        select: {
          id: true,
          name: true,
          mobile: true,
          telephone: true,
          email: true,
          isPrimary: true,
        },
        orderBy: { isPrimary: "desc" },
      },
      documents: {
        select: { id: true, docType: true, fileName: true, sizeBytes: true, uploadedAt: true },
        orderBy: { uploadedAt: "desc" },
      },
      decisions: {
        select: {
          id: true,
          outcome: true,
          remarks: true,
          correctionFields: true,
          createdAt: true,
          decidedBy: { select: { fullName: true, email: true } },
        },
        orderBy: { createdAt: "desc" },
      },
      vendorCode: true,
      users: {
        select: {
          id: true,
          email: true,
          fullName: true,
          activatedAt: true,
          activationTokenExpiresAt: true,
          lockedAt: true,
        },
      },
      approvedBy: { select: { id: true, fullName: true, email: true } },
    },
  });

  if (!vendor) throw AppError.notFound("Vendor not found");

  const uploaded = new Set<string>(vendor.documents.map((d) => d.docType));
  const { bankAccountNoEnc, bankIfscEnc, bankAccountNoLast4, ...rest } = vendor;

  res.json({
    vendor: {
      ...rest,
      documents: vendor.documents.map((d) => ({
        ...d,
        label: REQUIRED_DOCUMENT_LABELS[d.docType] ?? d.docType,
        uploadedAt: d.uploadedAt.toISOString(),
      })),
      decisions: vendor.decisions.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })),
      activity: await loadVendorActivity(vendor.id),
      // The account number and IFSC are always masked in this response, even
      // for a caller with vendor:view_bank. The full values are served only by
      // the reveal endpoint, which re-checks the capability and writes an
      // audit entry per reveal. MICR/IBAN/SWIFT are stored in clear and pass
      // through in `rest` unchanged.
      ...(canSeeBank
        ? {
            bankAccountNo: bankAccountNoLast4 ? maskAccountNumber(bankAccountNoLast4) : null,
            bankIfsc: bankIfscEnc ? "hidden" : null,
            bankVisible: true,
          }
        : { bankVisible: false }),
    },
    missingDocuments: requiredDocumentsFor(vendor.gstRegistered === true, vendor.msmeRegistered === true).filter((d) => !uploaded.has(d)),
    canApprove: can(user.role, "vendor:approve"),
    canDecide: can(user.role, "vendor:decide"),
    // What the send-back dialog can tick. Sent with the detail so the dialog
    // and the vendor's form use the same names. Fields the vendor was never
    // shown are left out: the GST, MSME and lower-TDS blocks only exist once
    // the matching answer is "yes".
    correctionFieldGroups: correctionFieldGroupsFor(vendor),
  });
});

/**
 * Reveals the full bank account number and IFSC for a vendor.
 *
 * The detail endpoint always masks these fields; the clear values leave the
 * server only through this endpoint. The route requires `vendor:view_bank`,
 * the capability is re-checked here defensively, and every reveal is written
 * to the audit trail. The decrypted values are never written to the audit log
 * — only the fact and the field names are recorded.
 */
export const revealBank = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  if (!can(user.role, "vendor:view_bank")) {
    throw AppError.forbidden("You do not have permission to view bank details");
  }
  const vendorId = param(req, "vendorId");

  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: { name: true, bankAccountNoEnc: true, bankIfscEnc: true },
  });
  if (!vendor) throw AppError.notFound("Vendor not found");

  await recordAudit({
    entity: "vendor",
    entityId: vendorId,
    action: "bank_revealed",
    actor: user,
    ipAddress: req.ip,
    newValue: { vendorName: vendor.name, fields: ["bankAccountNo", "bankIfsc"] },
  });

  res.json({
    bankAccountNo: vendor.bankAccountNoEnc ? decryptField(vendor.bankAccountNoEnc) : null,
    bankIfsc: vendor.bankIfscEnc ? decryptField(vendor.bankIfscEnc) : null,
  });
});

// --- decisions --------------------------------------------------------------

export const approve = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const result = await approveVendor(
    {
      vendorId: param(req, "vendorId"),
      adminRemarks: typeof body.adminRemarks === "string" ? body.adminRemarks : null,
    },
    user,
  );

  res.json(result);
});

export const sendBack = asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const fields = Array.isArray(body.fields)
    ? body.fields.filter((value): value is string => typeof value === "string")
    : [];
  res.json(
    await requestCorrection(
      {
        vendorId: param(req, "vendorId"),
        remarks: typeof body.remarks === "string" ? body.remarks : "",
        fields,
      },
      actorOf(req),
    ),
  );
});

export const reject = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  const body = (req.body ?? {}) as Record<string, unknown>;

  const result = await rejectVendor(
    {
      vendorId: param(req, "vendorId"),
      remarks: typeof body.remarks === "string" ? body.remarks : "",
    },
    user,
  );

  res.json(result);
});

export const resendRegistrationLinkHandler = asyncHandler(async (req: Request, res: Response) => {
  const result = await resendRegistrationLink(param(req, "vendorId"), actorOf(req));
  res.json({ ...result, expiresAt: result.expiresAt.toISOString() });
});

export const resendActivationEmail = asyncHandler(async (req: Request, res: Response) => {
  const result = await resendActivation(param(req, "vendorId"), actorOf(req));
  res.json(result);
});

/**
 * Downloads an uploaded registration document. Restricted to
 * `vendor:view_bank` because these files include cancelled cheques and bank
 * letters.
 */
export const downloadDocument = asyncHandler(async (req: Request, res: Response) => {
  const user = actorOf(req);
  if (!can(user.role, "vendor:view_bank")) {
    throw AppError.forbidden("Registration documents are restricted to administrators");
  }

  const file = await readOnboardingDocument({
    vendorId: param(req, "vendorId"),
    docType: param(req, "docType"),
  });

  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("Content-Length", String(file.buffer.length));
  res.setHeader("Content-Disposition", `attachment; filename="${file.fileName.replace(/"/g, "")}"`);
  res.send(file.buffer);
});
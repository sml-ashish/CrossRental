import { createHash } from "crypto";
import { ifscBankMismatch } from "../lib/ifscBanks";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { portalUrl } from "../utils/jwt";
import { decryptField, encryptField, last4, randomToken } from "../utils/crypto";
import { recordAudit } from "./audit.service";
import { sendTemplate } from "./email.service";
import {
  accountNoField,
  cinField,
  emailField,
  gstnField,
  gstinPanMismatch,
  ifscField,
  micrField,
  mobileField,
  panCompanyTypeMismatch,
  panField,
  pastOrTodayField,
  phoneField,
  tanField,
  tdsCertificateField,
  pincodeField,
  shortText,
  textOnlyField,
  placeNameField,
} from "../validation/vendorFields";
import { inviteVendorSchema } from "../validation/inviteFields";
import type { AuthedRequest } from "../middleware/auth";
import { issueVendorCredentials, sendCredentialsEmail } from "./vendorAccount.service";
import { correctionFieldsText, describeCorrectionFields } from "../utils/correctionFields";

/**
 * Vendor onboarding: invitation, draft, submission (brief 7.2 and 7.3).
 *
 * Flow
 * ----
 *   inviteVendor()          admin/sales invites: vendor record, vendor code,
 *                           login with a temporary password, activation link
 *   activateAccount()       (auth.service.ts) vendor sets their own password
 *   saveDraft()             signed-in vendor saves; no validation beyond shape
 *   submit()                full validation, status -> SUBMITTED, admin emailed
 *   approveVendor()         (approval.service.ts) opens the portal to them
 *   rejectVendor()          (approval.service.ts) emails the remarks
 *
 * Onboarding is invite-gated: there is no public sign-up. The vendor fills the
 * form signed in with the login their invitation created.
 *
 * A draft is allowed to be incomplete — that is the point of it — so "mandatory"
 * in brief 5.1 is enforced on submit, not by the database. `submit()` re-runs
 * the same `onboardingSchema` that `approveVendor()` uses, so an incomplete
 * form can never reach APPROVED.
 */

// ---------------------------------------------------------------------------
// Token hashing (API keys, and the invitation rows' unused token column)
// ---------------------------------------------------------------------------

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .or(z.literal("").transform(() => undefined));

/**
 * A house, flat or plot number as printed on the address: letters and digits,
 * with the separators people write in them (12/A, B-204, Plot 5, 7.1). It is
 * not digits-only because many addresses carry a letter or a word.
 */
const houseNumberField = z
  .string()
  .trim()
  .max(10, "House number must be 10 characters or fewer")
  .regex(/^[A-Za-z0-9][A-Za-z0-9 /\-.,#]*$/, "Use letters, numbers and / - , . # only")
  .optional()
  .or(z.literal("").transform(() => undefined));

/**
 * An optional choice, where a blank means "not answered".
 *
 * A `<select>` with a placeholder submits `""` when nothing is picked, which a
 * bare `z.enum(...).optional()` rejects with "Invalid option" — an error the
 * vendor cannot act on, for a field they deliberately left alone. This mirrors
 * `optionalTrimmed` above so a blank is uniformly "not provided" across the
 * form. Required choices are left strict, since there a blank *is* a mistake.
 */
const optionalChoice = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .enum(values)
    .optional()
    .or(z.literal("").transform(() => undefined));

/**
 * An optional field with a format (GSTIN, MICR, a date…), where a blank means
 * "not provided", the same as `optionalTrimmed`. The form posts "" for an
 * empty box; without this, a vendor that is not GST registered could not get
 * past a blank GSTIN.
 */
const blankOr = <T extends z.ZodType>(field: T) =>
  z.literal("").transform(() => undefined).or(field.optional());

/**
 * An email that may be left blank.
 *
 * A form posts "" for an untouched input, so "" has to mean "no email" rather
 * than "invalid email" — otherwise a secondary contact with no address, which
 * the schema explicitly allows, cannot be saved at all.
 */
const optionalEmail = z
  .union([emailField, z.literal("").transform(() => undefined)])
  .optional();

/**
 * The draft shape. Everything the vendor types on the onboarding form.
 *
 * Bank account number and IFSC arrive in clear text over the wire and are
 * encrypted before they touch the database — they are never stored in clear,
 * and never logged (the request logger deliberately records no body).
 */
/** One contact's fields; the list rules (primary, secondary, distinct emails) sit on the form schema. */
const contactItems = z.array(
  z.object({
    name: textOnlyField("Contact name", 200),
    mobile: mobileField,
    telephone: blankOr(phoneField),
    email: optionalEmail,
    isPrimary: z.boolean().default(false),
  }),
);

export const onboardingSchema = z.object({
  // Company
  name: textOnlyField("Name as per PAN / GST", 200),
  natureOfCompany: z.enum(["COMPANY", "PRIVATE_LTD", "PARTNERSHIP", "PROPRIETORSHIP"], {
    message: "Select the nature of the company",
  }),
  // Address as on the VR form, with SAP's field lengths: house number (10,
  // optional), district and city (35 each), pincode, state, country.
  street: optionalTrimmed(100),
  houseNumber: houseNumberField,
  city: placeNameField("City", 35),
  district: placeNameField("District", 35),
  stateCode: z.string().trim().toUpperCase().length(2, "Select the state"),
  pincode: pincodeField,
  // The portal registers Indian vendors only, so the country is always India,
  // whatever the request carries.
  country: z.unknown().optional().transform(() => "India"),
  telephone: phoneField,
  email: emailField,

  // Registration
  pan: panField,
  tan: blankOr(tanField),

  // GST block. Whether the vendor is registered drives the rest, so the
  // choice itself is a required field (brief 5.1: "Mandatory choice"); the
  // consequences are enforced at submit, not here, so a draft can be parked
  // half-way through the block.
  gstRegistered: z.boolean({ message: "Choose Yes or No" }),
  gstn: blankOr(gstnField),
  gstRegistrationType: optionalChoice(["REGULAR", "COMPOSITE", "SEZ", "EOU"]),
  gstr1FilingFrequency: optionalChoice(["MONTHLY", "QUARTERLY", "COMPOSITE"]),
  cin: blankOr(cinField),

  // MSME block
  msmeRegistered: z.boolean({ message: "Choose Yes or No" }),
  msmeRegNo: optionalTrimmed(50),
  msmeExemptionDate: blankOr(pastOrTodayField),

  // TDS block
  tdsLowerDeduction: z.boolean(),
  tdsCertificateNo: blankOr(tdsCertificateField),
  tdsRatePercent: blankOr(
    z.coerce.number().min(0, "Enter a rate from 0 to 100").max(100, "Enter a rate from 0 to 100")
      .refine((n) => Number.isInteger(n * 100), "Use at most two decimals"),
  ),
  tdsExemptionAmount: blankOr(z.coerce.number().min(0, "The amount cannot be negative")),
  tdsValidFrom: blankOr(pastOrTodayField),
  tdsValidTo: blankOr(pastOrTodayField),

  // Contact persons. One primary (its email becomes the login) and at least one
  // secondary contact, who is the second person SML can reach.
  contacts: contactItems
    .min(2, "Add a primary and a secondary contact")
    .max(10, "A maximum of 10 contacts is allowed")
    .refine((c) => c.some((x) => x.isPrimary), "Mark one contact as primary")
    .refine((c) => c.filter((x) => x.isPrimary).length === 1, "Only one contact can be primary")
    .refine((c) => c.some((x) => !x.isPrimary), "Add a secondary contact")
    .refine((c) => {
      const emails = c.map((x) => x.email?.toLowerCase()).filter(Boolean);
      return new Set(emails).size === emails.length;
    }, "Each contact needs a different email address")
    .refine((c) => new Set(c.map((x) => x.mobile)).size === c.length, "Each contact needs a different mobile number")
    .refine(
      (c) => {
        const primary = c.find((x) => x.isPrimary);
        return primary?.email ? true : "The primary contact needs an email — it becomes the portal login";
      },
      { message: "The primary contact needs an email — it becomes the portal login" },
    ),

  // Bank
  bankAccountHolderName: textOnlyField("Account holder name", 55),
  bankName: shortText.min(2, "Bank name is required"),
  bankBranch: textOnlyField("Branch", 200),
  bankAccountType: z.enum(["SAVING", "CURRENT", "OTHER"], { message: "Select the account type" }),
  // Optional in the schema: the edit form is only ever given the mask, never
  // the clear value back, so a resubmission cannot be required to retype it.
  // Submit checks these against the stored values instead.
  bankAccountNo: blankOr(accountNoField),
  bankIfsc: blankOr(ifscField),
  bankMicr: blankOr(micrField),
  // Foreign-bank fields (brief 5.1): optional, only meaningful for accounts
  // outside India.
  bankIban: optionalTrimmed(34),
  bankSwift: optionalTrimmed(11),

  // Declaration
  codeOfConductAccepted: z.literal(true, {
    message: "Tick the declaration to confirm the details are correct",
  }),
  declarationName: textOnlyField("Your name", 200),
  declarationDesignation: textOnlyField("Designation", 200),
  declarationDate: pastOrTodayField,

});

export type OnboardingInput = z.infer<typeof onboardingSchema>;

/**
 * Cross-field and conditional rules that a single field cannot carry (brief
 * 5.1). Returns a list rather than throwing so `submit` can report every
 * problem at once — a vendor filling a long form should not fix one field per
 * round trip. Draft saves deliberately skip these: parking a half-finished GST
 * block must not require having decided `gstRegistered` first.
 */
/** A problem tied to the form field it belongs to ("documents" for an upload). */
export interface FieldIssue {
  path: string;
  message: string;
}

export function onboardingSubmitProblems(input: OnboardingInput): FieldIssue[] {
  const problems: FieldIssue[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  // GST: registered means a GSTN and a registration type; unregistered means
  // neither (the GSTN column is stored as null, brief 5.1).
  if (input.gstRegistered) {
    if (!input.gstn) add("gstn", "GSTIN is required for a GST-registered vendor");
    if (!input.gstRegistrationType) add("gstRegistrationType", "GST registration type is required for a GST-registered vendor");
  } else if (input.gstn || input.gstRegistrationType) {
    add("gstn", "GSTIN and registration type only apply to a GST-registered vendor");
  }

  // The PAN embedded in the GSTIN must match the PAN entered (brief 5.1).
  if (input.gstn && input.pan && gstinPanMismatch(input.gstn, input.pan)) {
    add("gstn", "The PAN embedded in the GSTIN does not match the PAN you entered");
  }

  // The PAN's 4th letter must match the nature of the company (brief 5.1).
  if (input.pan && panCompanyTypeMismatch(input.pan, input.natureOfCompany)) {
    add("pan", "The 4th letter of the PAN does not match the nature of the company (C for a company, F for a partnership, P for a proprietorship)");
  }

  // Bank: the IFSC must belong to the bank that was chosen (for the banks whose
  // IFSC prefix is known).
  if (input.bankIfsc && input.bankName) {
    const owner = ifscBankMismatch(input.bankIfsc, input.bankName);
    if (owner) add("bankIfsc", `This IFSC belongs to ${owner}, not ${input.bankName}. Check the bank or the IFSC.`);
  }

  // MSME: category and registration number are required when registered
  // (brief 5.1); the exemption date stays optional.
  if (input.msmeRegistered) {
    if (!input.msmeRegNo) add("msmeRegNo", "MSME registration number is required for an MSME-registered vendor");
  }

  // TDS: certificate number, section, rate and the validity window are
  // required when a lower deduction is claimed (brief 5.1).
  if (input.tdsLowerDeduction) {
    if (!input.tdsCertificateNo) add("tdsCertificateNo", "TDS certificate number is required for a lower-deduction claim");
    if (input.tdsRatePercent === undefined) add("tdsRatePercent", "TDS rate is required for a lower-deduction claim");
    if (!input.tdsValidFrom) add("tdsValidFrom", "TDS valid-from date is required for a lower-deduction claim");
    if (!input.tdsValidTo) add("tdsValidTo", "TDS valid-to date is required for a lower-deduction claim");
  }

  return problems;
}

/**
 * Advisory checks reported on submit but never blocking (brief 7.2). A CIN on
 * a proprietorship is odd but harmless; the submit endpoint returns these so
 * the UI can show them without failing the submission.
 */
export function onboardingWarnings(input: OnboardingInput): string[] {
  const warnings: string[] = [];
  if (input.cin && input.natureOfCompany !== "COMPANY" && input.natureOfCompany !== "PRIVATE_LTD") {
    warnings.push("A CIN applies to a company. You have selected a different nature of company.");
  }
  const emails = input.contacts.map((c) => c.email?.toLowerCase()).filter(Boolean) as string[];
  if (new Set(emails).size !== emails.length) {
    warnings.push("Two contacts share the same email address.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Invitation
// ---------------------------------------------------------------------------

export interface InviteResult {
  invitationId: string;
  vendorId: string;
  vendorCode: string;
  expiresAt: Date;
  /** False when the vendor and login were created but the email did not go out. */
  emailSent: boolean;
  /** True when this invite created the vendor record (not a resend or a reopen). */
  createdVendor: boolean;
  // Temporary passwords and activation links are only ever emailed, never
  // returned to the browser.
}

/**
 * The registration an email address already has, if any: the vendor of the
 * login at that address, or else (for vendors invited before logins were
 * created at invite time) the newest invited vendor that has no login yet.
 */
async function existingRegistrationFor(email: string) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      role: true,
      activatedAt: true,
      vendor: { select: { id: true, name: true, vendorCode: true, onboardingStatus: true } },
    },
  });
  if (user) return { hasLogin: true as const, user };
  const invitation = await prisma.vendorInvitation.findFirst({
    where: { email, vendor: { users: { none: {} } } },
    orderBy: { createdAt: "desc" },
    select: { vendor: { select: { id: true, name: true, vendorCode: true, onboardingStatus: true } } },
  });
  return { hasLogin: false as const, vendor: invitation?.vendor ?? null };
}

/** "VN-000012 (ABC Cranes)" for a refusal message, so SML can find the vendor. */
function describeVendor(vendor: { name: string | null; vendorCode: string | null } | null | undefined): string {
  if (!vendor) return "another vendor";
  const parts = [vendor.vendorCode, vendor.name ? `(${vendor.name})` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "another vendor";
}

/**
 * The duplicate guard, shared by the single invite and the bulk upload.
 *
 * Inviting an address again is allowed while that vendor has not activated
 * yet (it works as a resend: a new temporary password and link), and after a
 * rejection (it reopens the registration). Any other existing account, or an
 * address that is already another vendor's primary contact, is refused.
 */
export async function assertInvitable(email: string): Promise<void> {
  const existing = await existingRegistrationFor(email);
  if (existing.hasLogin) {
    const { user } = existing;
    const status = user.vendor?.onboardingStatus;
    const reinvitable =
      user.role === "vendor_user" &&
      user.vendor !== null &&
      (status === "REJECTED" || (!user.activatedAt && (status === "DRAFT" || status === "CORRECTION_REQUESTED")));
    if (!reinvitable) {
      const who = describeVendor(user.vendor);
      throw AppError.conflict(
        user.role === "vendor_user" && user.activatedAt && status !== "REJECTED"
          ? `This email already belongs to ${who}, who has activated their account. They can sign in, or use "Forgot password".`
          : `An account already exists for that email address (${who}).`,
      );
    }
  } else if (existing.vendor?.onboardingStatus === "SUBMITTED" || existing.vendor?.onboardingStatus === "APPROVED") {
    throw AppError.conflict(`This email already belongs to ${describeVendor(existing.vendor)}, whose registration is already with SML.`);
  }

  // An address that is already on another vendor (a contact of theirs, or their own
  // registered email) would fail at submit ("already used by another vendor"), after
  // the vendor had filled the whole form. Refuse it here instead, naming that vendor.
  // A vendor invited at this very address is the same registrant, so re-inviting
  // stays possible.
  const notInvitedHere = { invitations: { none: { email: { equals: email, mode: "insensitive" as const } } } };
  const [byContact, byVendorEmail] = await Promise.all([
    prisma.vendorContact.findFirst({
      where: { email: { equals: email, mode: "insensitive" }, vendor: notInvitedHere },
      select: { vendor: { select: { name: true, vendorCode: true } } },
    }),
    prisma.vendor.findFirst({
      where: { email: { equals: email, mode: "insensitive" }, ...notInvitedHere },
      select: { name: true, vendorCode: true },
    }),
  ]);
  const usedElsewhere = byContact?.vendor ?? byVendorEmail;
  if (usedElsewhere) {
    throw AppError.conflict(`That email address already belongs to ${describeVendor(usedElsewhere)}.`);
  }
}

/**
 * Invites a vendor (brief 8, reworked): creates the vendor record with the next
 * vendor code, a login with a temporary password and a 7-day activation link,
 * and emails all three. Inviting the same address again before activation, or
 * after a rejection, reuses that vendor and replaces the password and link.
 *
 * A mail failure never throws: the vendor and login already exist, so the
 * caller gets `emailSent: false` with the details to pass on by hand.
 */
export async function inviteVendor(
  raw: unknown,
  actor: { id: string; email: string; role: AuthedRequest["user"]["role"]; vendorId: string | null; crAccess?: boolean; vpAccess?: boolean; isDeveloper?: boolean },
  targetPortal: "CR" | "VP" = "CR",
): Promise<InviteResult> {
  const input = inviteVendorSchema.parse(raw);
  await assertInvitable(input.email);

  const existing = await existingRegistrationFor(input.email);
  const prior = existing.hasLogin ? existing.user.vendor : existing.vendor;

  const result = await prisma.$transaction(async (tx) => {
    let vendorId = prior?.id ?? null;
    const reopened = prior?.onboardingStatus === "REJECTED";
    if (vendorId && reopened) {
      await tx.vendor.update({ where: { id: vendorId }, data: { onboardingStatus: "DRAFT" } });
    }
    if (!vendorId) {
      const created = await tx.vendor.create({
        data: { onboardingStatus: "DRAFT", name: input.name },
        select: { id: true },
      });
      vendorId = created.id;
    }

    const credentials = await issueVendorCredentials(tx, {
      vendorId,
      email: input.email,
      fullName: input.name,
      reopen: reopened,
      targetPortal,
    });

    // Only the newest invitation is live; earlier ones for this vendor or this
    // address are withdrawn so the vendor list shows one row.
    await tx.vendorInvitation.updateMany({
      where: { OR: [{ vendorId }, { email: input.email }], revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const invitation = await tx.vendorInvitation.create({
      data: {
        // The invitation no longer carries a usable link; the column is unique,
        // so it holds the hash of a token nobody is given.
        tokenHash: hashToken(randomToken(32)),
        vendorId,
        email: input.email,
        companyName: input.name,
        contactNumber: input.contactNumber,
        createdById: actor.id,
        expiresAt: credentials.expiresAt,
      },
      select: { id: true },
    });

    return { vendorId, invitationId: invitation.id, credentials, reopened };
  });

  if (result.reopened) {
    await recordAudit({
      entity: "vendor",
      entityId: result.vendorId,
      action: "onboarding_reopened",
      oldValue: { onboardingStatus: "REJECTED" },
      newValue: { onboardingStatus: "DRAFT", reason: "New invitation sent" },
      actor,
    });
  }

  await recordAudit({
    entity: "vendor",
    entityId: result.vendorId,
    action: "vendor_invited",
    newValue: {
      email: input.email,
      vendorCode: result.credentials.vendorCode,
      portal: targetPortal,
      resent: Boolean(prior),
    },
    actor,
  });

  const emailSent = await sendCredentialsEmail({
    to: input.email,
    vendorId: result.vendorId,
    vendorName: input.name,
    credentials: result.credentials,
    actor,
    reason: prior ? "resent" : "invited",
  });

  return {
    invitationId: result.invitationId,
    vendorId: result.vendorId,
    vendorCode: result.credentials.vendorCode,
    expiresAt: result.credentials.expiresAt,
    emailSent,
    createdVendor: !prior,
  };
}

/**
 * Takes back an invitation whose email did not go out, for callers with nobody
 * to read the details off a screen (the API push). A vendor this invite created
 * is deleted with its login; for a resend, the new link is expired instead.
 */
export async function withdrawFailedInvite(result: InviteResult): Promise<void> {
  await prisma.vendorInvitation.update({ where: { id: result.invitationId }, data: { revokedAt: new Date() } });
  if (result.createdVendor) {
    await prisma.vendor.delete({ where: { id: result.vendorId } });
  } else {
    await prisma.user.updateMany({
      where: { vendorId: result.vendorId, role: "vendor_user", activatedAt: null },
      data: { activationTokenExpiresAt: new Date() },
    });
  }
}

/**
 * Whether a registration may still be edited.
 *
 * DRAFT is always editable, and so is CORRECTION_REQUESTED: SML sent it back for
 * the vendor to correct and resubmit. Once SUBMITTED the form is frozen for
 * review; APPROVED and REJECTED (final) are frozen permanently.
 */
export function isEditableStatus(status: string): boolean {
  return status === "DRAFT" || status === "CORRECTION_REQUESTED";
}

/**
 * Documents every submit needs (brief 7.2): the cancelled cheque and PAN copy
 * for everyone.
 */
// The signed declaration page is no longer asked for: the declaration checkbox,
// name, designation and date stand on their own. Pages uploaded before stay on
// record and still show on the vendor's page.
export const REQUIRED_DOCUMENTS = ["CANCELLED_CHEQUE", "PAN_COPY"] as const;

export const REQUIRED_DOCUMENT_LABELS: Record<string, string> = {
  CANCELLED_CHEQUE: "Cancelled cheque",
  GST_CERTIFICATE: "GST certificate",
  PAN_COPY: "PAN copy",
  DECLARATION_SCAN: "Signed declaration page",
  TDS_CERTIFICATE: "TDS exemption certificate",
  MSME_CERTIFICATE: "MSME registration certificate",
  OTHER: "Other supporting document",
};

/**
 * The full list for a given form state: a GST-registered vendor also owes the
 * GST certificate (brief 7.2's "if applicable"), and an MSME-registered vendor
 * the MSME certificate. Both are uploaded in the Registration step.
 */
export function requiredDocumentsFor(gstRegistered: boolean, msmeRegistered: boolean): string[] {
  return [
    ...REQUIRED_DOCUMENTS,
    ...(gstRegistered ? ["GST_CERTIFICATE"] : []),
    ...(msmeRegistered ? ["MSME_CERTIFICATE"] : []),
  ];
}

/**
 * Where a missing document is reported. Each upload sits next to the field it
 * proves: PAN copy and the certificates in Registration, the cheque in Bank.
 */
const DOCUMENT_FIELD: Record<string, string> = {
  PAN_COPY: "panCopy",
  GST_CERTIFICATE: "gstCertificate",
  MSME_CERTIFICATE: "msmeCertificate",
  CANCELLED_CHEQUE: "cancelledCheque",
};

/** Maps a vendor row back onto the form's field names for the edit screen. */
function shapeDraft(vendor: VendorDraftRow) {
  return {
    name: vendor.name ?? "",
    natureOfCompany: vendor.natureOfCompany ?? undefined,
    street: vendor.street ?? "",
    houseNumber: vendor.houseNumber ?? "",
    city: vendor.city ?? "",
    district: vendor.district ?? "",
    stateCode: vendor.stateCode ?? "",
    pincode: vendor.pincode ?? "",
    country: vendor.country ?? "India",
    telephone: vendor.telephone ?? "",
    email: vendor.email ?? "",
    pan: vendor.pan ?? "",
    tan: vendor.tan ?? "",
    gstRegistered: vendor.gstRegistered ?? undefined,
    gstn: vendor.gstn ?? "",
    gstRegistrationType: vendor.gstRegistrationType ?? undefined,
    gstr1FilingFrequency: vendor.gstr1FilingFrequency ?? undefined,
    cin: vendor.cin ?? "",
    msmeRegistered: vendor.msmeRegistered ?? undefined,
    msmeRegNo: vendor.msmeRegNo ?? "",
    msmeExemptionDate: vendor.msmeExemptionDate?.toISOString().slice(0, 10) ?? "",
    tdsLowerDeduction: vendor.tdsLowerDeduction ?? undefined,
    tdsCertificateNo: vendor.tdsCertificateNo ?? "",
    tdsRatePercent: vendor.tdsRatePercent === null ? undefined : Number(vendor.tdsRatePercent),
    tdsExemptionAmount: vendor.tdsExemptionAmount === null ? undefined : Number(vendor.tdsExemptionAmount),
    tdsValidFrom: vendor.tdsValidFrom?.toISOString().slice(0, 10) ?? "",
    tdsValidTo: vendor.tdsValidTo?.toISOString().slice(0, 10) ?? "",
    contacts: vendor.contacts.map((c) => ({
      name: c.name,
      mobile: c.mobile,
      telephone: c.telephone ?? "",
      email: c.email ?? "",
      isPrimary: c.isPrimary,
    })),
    bankAccountHolderName: vendor.bankAccountHolderName ?? "",
    bankName: vendor.bankName ?? "",
    bankBranch: vendor.bankBranch ?? "",
    bankAccountType: vendor.bankAccountType ?? undefined,
    // The vendor's own saved bank details, decrypted for their own form only
    // (decided 2026-12-15): this draft is served solely to the vendor's own
    // onboarding page, never to staff (onboarding.controller scopeOf).
    bankAccountNo: safeDecrypt(vendor.bankAccountNoEnc),
    bankAccountNoMasked: vendor.bankAccountNoLast4
      ? `XXXXXXXX${vendor.bankAccountNoLast4}`
      : null,
    bankIfsc: safeDecrypt(vendor.bankIfscEnc),
    bankIfscMasked: vendor.bankIfscEnc ? "hidden" : null,
    bankMicr: vendor.bankMicr ?? "",
    bankIban: vendor.bankIban ?? "",
    bankSwift: vendor.bankSwift ?? "",
    codeOfConductAccepted: vendor.codeOfConductAccepted ?? false,
    declarationName: vendor.declarationName ?? "",
    declarationDesignation: vendor.declarationDesignation ?? "",
    declarationDate: vendor.declarationDate?.toISOString().slice(0, 10) ?? "",
  };
}

type VendorDraftRow = {
  id: string;
  onboardingStatus: string;
  adminRemarks: string | null;
  name: string | null;
  natureOfCompany: string | null;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  pincode: string | null;
  country: string | null;
  telephone: string | null;
  email: string | null;
  pan: string | null;
  tan: string | null;
  gstRegistered: boolean | null;
  gstn: string | null;
  gstRegistrationType: string | null;
  gstr1FilingFrequency: string | null;
  cin: string | null;
  msmeRegistered: boolean | null;
  msmeRegNo: string | null;
  msmeExemptionDate: Date | null;
  tdsLowerDeduction: boolean | null;
  tdsCertificateNo: string | null;
  tdsRatePercent: { toString(): string } | null;
  tdsExemptionAmount: { toString(): string } | null;
  tdsValidFrom: Date | null;
  tdsValidTo: Date | null;
  codeOfConductAccepted: boolean | null;
  declarationName: string | null;
  declarationDesignation: string | null;
  declarationDate: Date | null;
  bankAccountHolderName: string | null;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountType: string | null;
  bankAccountNoLast4: string | null;
  bankAccountNoEnc: string | null;
  bankIfscEnc: string | null;
  bankMicr: string | null;
  bankIban: string | null;
  bankSwift: string | null;
  contacts: {
    id: string;
    name: string;
    mobile: string;
    telephone: string | null;
    email: string | null;
    isPrimary: boolean;
  }[];
  documents: { docType: string; fileName: string; uploadedAt: Date }[];
  decisions: { remarks: string | null; correctionFields: string[]; createdAt: Date }[];
};

/** Reads a vendor's onboarding row for the authenticated edit path. */
async function loadVendorDraft(vendorId: string): Promise<VendorDraftRow | null> {
  return prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      id: true,
      onboardingStatus: true,
      adminRemarks: true,
      name: true,
      natureOfCompany: true,
      street: true,
      houseNumber: true,
      city: true,
      district: true,
      stateCode: true,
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
      bankAccountNoLast4: true,
      bankAccountNoEnc: true,
      bankIfscEnc: true,
      bankMicr: true,
      bankIban: true,
      bankSwift: true,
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
      documents: { select: { docType: true, fileName: true, uploadedAt: true } },
      decisions: {
        where: { outcome: { in: ["CORRECTION_REQUESTED", "REJECTED"] } },
        select: { remarks: true, correctionFields: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });
}

export { loadVendorDraft, shapeDraft };
export type { VendorDraftRow };

// ---------------------------------------------------------------------------
// Persisting
// ---------------------------------------------------------------------------

/**
 * Field -> column map for everything the vendor types, minus the bank block.
 *
 * Presence-based on purpose. A draft save is partial, so the mapper may only
 * touch fields the client actually sent: emitting a column for every field would
 * write `null` over the values saved by an earlier section and quietly destroy
 * them.
 *
 * "Sent" is tested as `!== undefined` rather than with `Object.hasOwn`, because
 * Zod's `.partial()` output always carries every key, using `undefined` for the
 * ones the client omitted. An explicit `""` is still honoured as "cleared" —
 * that is a deliberate act, whereas `undefined` means "untouched".
 */
function vendorDataFrom(input: Partial<OnboardingInput>) {
  const data: Record<string, unknown> = {};

  const setText = (key: keyof OnboardingInput, column: string, value?: string | null) => {
    if (value === undefined) return;
    data[column] = value === "" ? null : value;
  };
  const setEnum = <K extends keyof OnboardingInput>(key: K, column: string) => {
    const value = input[key];
    if (value === undefined) return;
    data[column] = value ?? null;
  };

  setText("name", "name", input.name);
  setEnum("natureOfCompany", "natureOfCompany");
  setText("street", "street", input.street);
  setText("houseNumber", "houseNumber", input.houseNumber);
  setText("city", "city", input.city);
  setText("district", "district", input.district);
  setText("stateCode", "stateCode", input.stateCode);
  setText("pincode", "pincode", input.pincode);
  setText("country", "country", input.country);
  setText("telephone", "telephone", input.telephone);
  setText("email", "email", input.email);
  setText("pan", "pan", input.pan);
  setText("tan", "tan", input.tan);
  setEnum("gstRegistered", "gstRegistered");
  setText("gstn", "gstn", input.gstn);
  setEnum("gstRegistrationType", "gstRegistrationType");
  setEnum("gstr1FilingFrequency", "gstr1FilingFrequency");
  setText("cin", "cin", input.cin);
  setEnum("msmeRegistered", "msmeRegistered");
  setText("msmeRegNo", "msmeRegNo", input.msmeRegNo);
  setEnum("tdsLowerDeduction", "tdsLowerDeduction");
  setText("tdsCertificateNo", "tdsCertificateNo", input.tdsCertificateNo);
  setEnum("codeOfConductAccepted", "codeOfConductAccepted");
  setText("declarationName", "declarationName", input.declarationName);
  setText("declarationDesignation", "declarationDesignation", input.declarationDesignation);

  // Guarded rather than `new Date(undefined)`, which would hand Prisma an
  // Invalid Date and fail the whole save.
  if (input.declarationDate !== undefined) {
    data["declarationDate"] = input.declarationDate ? new Date(input.declarationDate) : null;
  }
  if (input.msmeExemptionDate !== undefined) {
    data["msmeExemptionDate"] = input.msmeExemptionDate ? new Date(input.msmeExemptionDate) : null;
  }
  if (input.tdsRatePercent !== undefined) {
    data["tdsRatePercent"] = input.tdsRatePercent ?? null;
  }
  if (input.tdsExemptionAmount !== undefined) {
    data["tdsExemptionAmount"] = input.tdsExemptionAmount ?? null;
  }
  if (input.tdsValidFrom !== undefined) {
    data["tdsValidFrom"] = input.tdsValidFrom ? new Date(input.tdsValidFrom) : null;
  }
  if (input.tdsValidTo !== undefined) {
    data["tdsValidTo"] = input.tdsValidTo ? new Date(input.tdsValidTo) : null;
  }

  setText("bankAccountHolderName", "bankAccountHolderName", input.bankAccountHolderName);
  setText("bankName", "bankName", input.bankName);
  setText("bankBranch", "bankBranch", input.bankBranch);
  setEnum("bankAccountType", "bankAccountType");
  setText("bankMicr", "bankMicr", input.bankMicr);
  setText("bankIban", "bankIban", input.bankIban);
  setText("bankSwift", "bankSwift", input.bankSwift);

  return data;
}

/**
 * Writes the form. `bankAccountNo`/`bankIfsc` are omitted when the client sends
 * them blank, which is how the edit form avoids having to send back the clear
 * value it was never given.
 */
function bankDataFrom(input: Partial<OnboardingInput>, previous?: { last4: string | null; hasIfsc: boolean }) {
  const data: Record<string, string> = {};
  if (input.bankAccountNo) {
    data["bankAccountNoEnc"] = encryptField(input.bankAccountNo);
    data["bankAccountNoLast4"] = last4(input.bankAccountNo);
  } else if (previous?.last4) {
    data["bankAccountNoLast4"] = previous.last4;
  }
  if (input.bankIfsc) {
    data["bankIfscEnc"] = encryptField(input.bankIfsc);
  }
  return data;
}

/**
 * Everything beyond field shapes that stops a submit: the stored-or-typed bank
 * numbers, the cross-field rules, PAN/GSTIN already in use and the required
 * uploads. Shared by submit and the per-step check, so both say the same thing.
 */
/**
 * P0 A8: PAN, GSTIN and contact emails are unique across vendors. The columns
 * are @unique, so a duplicate would be refused anyway, but only as a bare 409
 * "value already in use". Naming the field tells the vendor which one collided.
 * Run on draft save as well as submit, since both write these columns.
 */
async function duplicateIssues(
  input: Partial<OnboardingInput>,
  vendorId: string | undefined,
): Promise<FieldIssue[]> {
  const problems: FieldIssue[] = [];
  const notThisVendor = vendorId ? { NOT: { id: vendorId } } : {};
  // An empty OR would match every vendor, so only ask about what was given.
  const numbers = [...(input.pan ? [{ pan: input.pan }] : []), ...(input.gstn ? [{ gstn: input.gstn }] : [])];
  const duplicate = numbers.length
    ? await prisma.vendor.findFirst({ where: { ...notThisVendor, OR: numbers }, select: { pan: true, gstn: true } })
    : null;
  if (duplicate && input.pan && duplicate.pan === input.pan) {
    problems.push({ path: "pan", message: "This PAN is already registered" });
  }
  if (duplicate && input.gstn && duplicate.gstn === input.gstn) {
    problems.push({ path: "gstn", message: "This GSTIN is already registered" });
  }

  const emails = [...new Set((input.contacts ?? []).map((c) => c.email?.toLowerCase()).filter((e): e is string => Boolean(e)))];
  if (emails.length) {
    const taken = await prisma.vendorContact.findMany({
      where: { email: { in: emails }, ...(vendorId ? { NOT: { vendorId } } : {}) },
      select: { email: true },
    });
    for (const { email } of taken) {
      problems.push({ path: "contacts", message: `The contact email ${email} is already used by another vendor` });
    }
  }
  return problems;
}

async function submitIssues(
  full: OnboardingInput,
  vendorId: string | undefined,
  previous: { last4: string | null; hasIfsc: boolean } | undefined,
): Promise<FieldIssue[]> {
  // Bank account number and IFSC are optional in the schema because the edit
  // form never receives the clear values back — it only ever had the mask. So
  // "required" here means "a value was typed, or one is already stored".
  const problems: FieldIssue[] = [];
  if (!full.bankAccountNo && !previous?.last4) problems.push({ path: "bankAccountNo", message: "Bank account number is required" });
  if (!full.bankIfsc && !previous?.hasIfsc) problems.push({ path: "bankIfsc", message: "IFSC is required" });

  // Cross-field and conditional rules from brief 5.1: GST consequences, the
  // PAN inside the GSTIN, the PAN's company-type letter, and the MSME/TDS
  // blocks. Hard blocks, unlike the advisory warnings below.
  problems.push(...onboardingSubmitProblems(full));

  problems.push(...(await duplicateIssues(full, vendorId)));

  // Brief 7.2 makes the cheque and PAN copy part of the
  // registration — plus the GST certificate when the vendor is registered —
  // so a submit without them is incomplete. Checked before anything is
  // written: a vendor must not reach SUBMITTED — and therefore an admin's
  // queue — with documents still outstanding.
  const uploaded = new Set<string>(
    vendorId
      ? (await prisma.vendorDocument.findMany({ where: { vendorId }, select: { docType: true } })).map(
          (d) => d.docType,
        )
      : [],
  );
  for (const docType of requiredDocumentsFor(full.gstRegistered === true, full.msmeRegistered === true)) {
    if (!uploaded.has(docType)) {
      problems.push({ path: DOCUMENT_FIELD[docType] ?? "documents", message: `${REQUIRED_DOCUMENT_LABELS[docType] ?? docType} has not been uploaded` });
    }
  }

  return problems;
}

/** The form's steps and the fields each one holds; mirrors the onboarding page. */
export const ONBOARDING_STEP_FIELDS = {
  company: ["name", "natureOfCompany", "street", "houseNumber", "city", "district", "stateCode", "pincode", "country", "telephone", "contacts"],
  registration: ["pan", "tan", "gstRegistered", "gstn", "gstRegistrationType", "gstr1FilingFrequency", "cin", "msmeRegistered", "msmeRegNo", "msmeExemptionDate", "tdsLowerDeduction", "tdsCertificateNo", "tdsRatePercent", "tdsValidFrom", "tdsValidTo", "tdsExemptionAmount", "panCopy", "gstCertificate", "msmeCertificate"],
  bank: ["bankAccountHolderName", "bankName", "bankBranch", "bankAccountType", "bankAccountNo", "bankIfsc", "bankMicr", "bankIban", "bankSwift", "cancelledCheque"],
  declaration: ["codeOfConductAccepted", "declarationName", "declarationDesignation", "declarationDate"],
} as const;

export type OnboardingStep = keyof typeof ONBOARDING_STEP_FIELDS;

/**
 * Checks one step of the form with the same rules as submit, without saving,
 * so "Next" can stop on the step that has the problem. Only problems in that
 * step's fields are reported; later steps are checked when the vendor gets there.
 */
export async function checkOnboardingStep(params: {
  vendorId?: string;
  step: string;
  input: unknown;
}): Promise<{ ok: true }> {
  if (!(params.step in ONBOARDING_STEP_FIELDS)) throw AppError.badRequest("Unknown form step");
  const fields = new Set<string>(ONBOARDING_STEP_FIELDS[params.step as OnboardingStep]);
  const inStep = (issue: FieldIssue) => fields.has(issue.path.split(".")[0] ?? issue.path);

  const vendorId = params.vendorId;
  const stored = vendorId
    ? await prisma.vendor.findUnique({ where: { id: vendorId }, select: { bankAccountNoLast4: true, bankIfscEnc: true } })
    : null;
  const previous = stored ? { last4: stored.bankAccountNoLast4, hasIfsc: Boolean(stored.bankIfscEnc) } : undefined;

  const full = onboardingSchema.safeParse(params.input);
  const issues: FieldIssue[] = full.success
    ? []
    : full.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));

  // The later steps are usually still blank, so the full parse fails. The
  // cross-field rules then run on this step and the ones before it (already
  // checked), with blanks read as "not answered yet".
  const steps = Object.keys(ONBOARDING_STEP_FIELDS) as OnboardingStep[];
  const upTo = new Set<string>(steps.slice(0, steps.indexOf(params.step as OnboardingStep) + 1).flatMap((s) => ONBOARDING_STEP_FIELDS[s]));
  const raw = typeof params.input === "object" && params.input !== null ? (params.input as Record<string, unknown>) : {};
  // Field by field, so one bad answer does not hide the rest.
  const shape = onboardingSchema.shape as Record<string, z.ZodType>;
  const sofar: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!upTo.has(key) || value === "" || !shape[key]) continue;
    const parsed = shape[key].safeParse(value);
    if (parsed.success) sofar[key] = parsed.data;
  }
  const answered = full.success ? full.data : (sofar as OnboardingInput);
  issues.push(...(await submitIssues(answered, vendorId, previous)));

  // One message per field, the first: a badly formatted answer is not parsed,
  // so the "required" rule would fire on it too and hide the real reason.
  const seen = new Set<string>();
  const problems = issues.filter(inStep).filter((p) => !seen.has(p.path) && seen.add(p.path));
  if (problems.length > 0) {
    throw new AppError(problems.map((p) => p.message).join(". "), 400, "VALIDATION_ERROR", problems);
  }
  return { ok: true };
}

/**
 * Validates and persists, creating the draft vendor row on first save.
 *
 * `mode: "draft"` accepts a partial form — only the field shapes are checked.
 * `mode: "submit"` requires everything and moves the record to SUBMITTED.
 */
export async function saveDraft(params: {
  vendorId?: string;
  input: unknown;
  mode: "draft" | "submit";
  actor?: AuthedRequest["user"] | null;
  ipAddress?: string;
}): Promise<{ vendorId: string; status: string; warnings: string[] }> {
  const { input, mode, actor } = params;

  const vendorId = params.vendorId;
  let previous: { last4: string | null; hasIfsc: boolean } | undefined;

  if (!vendorId) {
    throw AppError.badRequest("No onboarding record to save.");
  }

  const existing = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: { onboardingStatus: true, bankAccountNoLast4: true, bankIfscEnc: true },
  });
  if (!existing) throw AppError.notFound("Onboarding record not found");

  if (!isEditableStatus(existing.onboardingStatus)) {
    throw AppError.conflict(
      existing.onboardingStatus === "SUBMITTED"
        ? "This registration has already been submitted and is under review."
        : existing.onboardingStatus === "REJECTED"
          ? "This registration was not approved and is closed."
          : "This registration has been approved and can no longer be edited here.",
    );
  }
  previous = { last4: existing.bankAccountNoLast4, hasIfsc: Boolean(existing.bankIfscEnc) };

  if (mode === "draft") {
    // Partial save. Reject only what is structurally impossible, so a vendor
    // can park a half-typed form without fighting the validator.
    //
    // Blank inputs are dropped first. An untouched dropdown or text box submits
    // "", but in a partial save that means "not answered yet" rather than
    // "invalid" — without this, saving a draft while the account type was still
    // unset failed on a field the vendor had not reached. Submitting still
    // requires the mandatory fields, because that path never drops blanks.
    const answered = typeof input === "object" && input !== null ? input : {};
    const withoutBlanks = Object.fromEntries(
      Object.entries(answered as Record<string, unknown>).filter(([, value]) => value !== ""),
    );
    // A contact box left empty (the secondary, before they reach it) is not a
    // contact yet, and the list rules (a secondary is required) apply at submit.
    if (Array.isArray(withoutBlanks["contacts"])) {
      withoutBlanks["contacts"] = (withoutBlanks["contacts"] as Array<Record<string, unknown>>).filter((c) =>
        ["name", "mobile", "telephone", "email"].some((k) => String(c?.[k] ?? "").trim() !== ""),
      );
    }
    const parsed = onboardingSchema.partial().extend({ contacts: contactItems.max(10).optional() }).safeParse(withoutBlanks);
    if (!parsed.success) throw parsed.error;
    const partial = parsed.data as Partial<OnboardingInput>;
    const duplicates = await duplicateIssues(partial, vendorId);
    if (duplicates.length > 0) {
      throw new AppError(duplicates.map((p) => p.message).join(". "), 409, "DUPLICATE", duplicates);
    }

    await prisma.$transaction(async (tx) => {
      await tx.vendor.update({
        where: { id: vendorId },
        data: {
          ...vendorDataFrom(partial),
          ...bankDataFrom(partial as OnboardingInput, previous),
        },
      });
      if (partial.contacts) {
        await replaceContacts(tx, vendorId, partial.contacts);
      }
    });

    return { vendorId, status: existing.onboardingStatus, warnings: [] };
  }

// --- submit -------------------------------------------------------------

  const parsed = onboardingSchema.safeParse(input);
  if (!parsed.success) throw parsed.error;
  const full = parsed.data;

  const problems = await submitIssues(full, vendorId, previous);
  if (problems.length > 0) {
    throw new AppError(problems.map((p) => p.message).join(". "), 400, "VALIDATION_ERROR", problems);
  }

  await prisma.$transaction(async (tx) => {
    await tx.vendor.update({
      where: { id: vendorId },
      data: {
        ...vendorDataFrom(full),
        ...bankDataFrom(full, previous),
      },
    });
    await replaceContacts(tx, vendorId, full.contacts);
    await tx.vendor.update({
      where: { id: vendorId },
      data: { onboardingStatus: "SUBMITTED" },
    });
    await tx.vendorInvitation.updateMany({
      where: { vendorId, revokedAt: null },
      data: { submittedAt: new Date() },
    });
  });

  // Brief 7.2: "On submit, status is Submitted, and the admin is notified."
  const vendor = await prisma.vendor.findUniqueOrThrow({
    where: { id: vendorId },
    select: {
      name: true,
      vendorCode: true,
      email: true,
      pan: true,
      gstn: true,
      contacts: { select: { name: true, mobile: true, email: true, isPrimary: true } },
      street: true,
      houseNumber: true,
      city: true,
      district: true,
      addressState: { select: { name: true } },
      pincode: true,
      country: true,
    },
  });

  await sendTemplate({
    to: env.mail.internalNotifyEmail,
    template: "onboarding_submitted",
    vars: {
      vendorName: vendor.name ?? "(name not given)",
      vendorCode: vendor.vendorCode ?? "no code",
      vendorEmail: vendor.email ?? "",
      primaryContact: describeContact(vendor.contacts.find((c) => c.isPrimary)),
      secondaryContact: describeContact(vendor.contacts.find((c) => !c.isPrimary)),
      pan: vendor.pan ?? "",
      gstn: vendor.gstn ?? "",
      registeredAddress: [
        vendor.street,
        vendor.houseNumber,
        [vendor.city, vendor.district, vendor.addressState?.name, vendor.pincode].filter(Boolean).join(" "),
        vendor.country,
      ]
        .filter(Boolean)
        .join(", "),
      reviewUrl: portalUrl(`/app/vendors/${vendorId}`),
    },
    entity: "vendor",
    entityId: vendorId,
  });

  // A resubmission after a correction request also goes to the person who asked
  // for the correction, so they know it is back without watching the queue.
  if (existing.onboardingStatus === "CORRECTION_REQUESTED") {
    const request = await prisma.vendorDecision.findFirst({
      where: { vendorId, outcome: "CORRECTION_REQUESTED" },
      orderBy: { createdAt: "desc" },
      select: {
        remarks: true,
        correctionFields: true,
        decidedBy: { select: { email: true, fullName: true, isActive: true } },
      },
    });
    if (request?.decidedBy?.isActive) {
      await sendTemplate({
        to: request.decidedBy.email,
        template: "onboarding_correction_submitted",
        vars: {
          requesterName: request.decidedBy.fullName ?? "",
          vendorName: vendor.name ?? "(name not given)",
          correctionFields: correctionFieldsText(request.correctionFields),
          adminRemarks: request.remarks ?? "",
          reviewUrl: portalUrl(`/app/vendors/${vendorId}`),
        },
        entity: "vendor",
        entityId: vendorId,
      });
    }
  }

  await recordAudit({
    entity: "vendor",
    entityId: vendorId,
    action: "onboarding_submitted",
    newValue: { onboardingStatus: "SUBMITTED" },
    actor,
    ipAddress: params.ipAddress,
    onBehalfOfVendor: actor ? actor.role !== "vendor_user" : false,
  });

  return { vendorId, status: "SUBMITTED", warnings: onboardingWarnings(full) };
}

async function replaceContacts(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  vendorId: string,
  contacts: OnboardingInput["contacts"],
) {
  // Contacts are replaced wholesale rather than diffed: the section is small,
  // and a diff would need to decide what a removed contact means for an
  // already-created login.
  await tx.vendorContact.deleteMany({ where: { vendorId } });
  for (const contact of contacts) {
    await tx.vendorContact.create({
      data: {
        vendorId,
        name: contact.name,
        mobile: contact.mobile,
        telephone: contact.telephone || null,
        email: contact.email?.toLowerCase() ?? null,
        isPrimary: contact.isPrimary,
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Authenticated read/edit (vendor already has an account)
// ---------------------------------------------------------------------------

/**
 * Re-opens a rejected registration for the signed-in vendor. Used by the
 * "correct and resubmit" screen, which is reached with a session rather than
 * the original invitation token.
 */
export async function saveOwnOnboarding(params: {
  vendorId: string;
  input: unknown;
  mode: "draft" | "submit";
  actor?: AuthedRequest["user"] | null;
  ipAddress?: string;
}): Promise<{ vendorId: string; status: string; warnings: string[] }> {
  const { vendorId, ...rest } = params;
  return saveDraft({ ...rest, vendorId });
}

/**
 * Re-checks a submitted form against the full schema without changing it.
 * `approveVendor` calls this so an APPROVED vendor is always complete even if a
 * future change lets something through a partial save.
 */
export async function assertSubmittable(vendorId: string): Promise<void> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: {
      name: true,
      natureOfCompany: true,
      city: true,
      district: true,
      stateCode: true,
      pincode: true,
      telephone: true,
      email: true,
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
      bankName: true,
      bankBranch: true,
      bankAccountType: true,
      bankAccountNoEnc: true,
      bankIfscEnc: true,
      codeOfConductAccepted: true,
      declarationName: true,
      declarationDesignation: true,
      declarationDate: true,
      contacts: { select: { name: true, mobile: true, email: true, isPrimary: true } },
      documents: { select: { docType: true } },
    },
  });

  if (!vendor) throw AppError.notFound("Vendor not found");

  const problems: string[] = [];
  const need = (label: string, value: unknown) => {
    if (value === null || value === undefined || value === "") problems.push(label);
  };

  need("Company name", vendor.name);
  need("Nature of company", vendor.natureOfCompany);
  need("City", vendor.city);
  need("District", vendor.district);
  need("State", vendor.stateCode);
  need("Pincode", vendor.pincode);
  need("Telephone", vendor.telephone);
  need("Email", vendor.email);
  need("PAN", vendor.pan);

  // Same conditional rules as the submit path (brief 5.1): an approved vendor
  // must be complete whichever blocks were filled in.
  if (vendor.gstRegistered) {
    need("GSTIN", vendor.gstn);
    need("GST registration type", vendor.gstRegistrationType);
  }
  if (vendor.msmeRegistered) {
    need("MSME registration number", vendor.msmeRegNo);
  }
  if (vendor.tdsLowerDeduction) {
    need("TDS certificate number", vendor.tdsCertificateNo);
    need("TDS rate", vendor.tdsRatePercent);
    need("TDS valid-from date", vendor.tdsValidFrom);
    need("TDS valid-to date", vendor.tdsValidTo);
  }

  need("Bank name", vendor.bankName);
  need("Bank branch", vendor.bankBranch);
  need("Bank account type", vendor.bankAccountType);
  need("Bank account number", vendor.bankAccountNoEnc);
  need("IFSC", vendor.bankIfscEnc);
  need("Code of conduct acceptance", vendor.codeOfConductAccepted === true ? "yes" : null);
  need("Declaration name", vendor.declarationName);
  need("Declaration designation", vendor.declarationDesignation);
  need("Declaration date", vendor.declarationDate);

  if (vendor.contacts.length === 0) problems.push("Contact person");
  else {
    const primary = vendor.contacts.find((c) => c.isPrimary);
    if (!primary) problems.push("Primary contact");
    else need("Primary contact email", primary.email);
    if (!vendor.contacts.some((c) => !c.isPrimary)) problems.push("Secondary contact");
  }

  const uploaded = new Set<string>(vendor.documents.map((d) => d.docType));
  for (const doc of requiredDocumentsFor(vendor.gstRegistered === true, vendor.msmeRegistered === true)) {
    if (!uploaded.has(doc)) problems.push(REQUIRED_DOCUMENT_LABELS[doc]);
  }

  if (problems.length > 0) {
    throw AppError.badRequest(
      `This registration is incomplete: ${problems.join(", ")}.`,
      "INCOMPLETE_ONBOARDING",
    );
  }
}

export { hashToken };

/**
 * The vendor takes back a submitted registration to change it, before SML has
 * decided. The form opens for editing again and leaves SML's review queue until
 * they submit again; nothing they entered is lost.
 *
 * It goes back to "correction requested" when that is where the submission came
 * from (SML's flagged fields and the "corrections submitted" email to the
 * requester then still apply on the next submit), and to draft otherwise. The
 * status change is conditional on the form still being SUBMITTED, so a decision
 * SML makes at the same moment wins and the vendor is told it was reviewed.
 */
export async function withdrawSubmission(params: {
  vendorId: string;
  actor: AuthedRequest["user"] | null;
  ipAddress?: string;
}): Promise<{ status: "DRAFT" | "CORRECTION_REQUESTED" }> {
  const { vendorId } = params;
  const lastDecision = await prisma.vendorDecision.findFirst({
    where: { vendorId },
    orderBy: { createdAt: "desc" },
    select: { outcome: true },
  });
  const status = lastDecision?.outcome === "CORRECTION_REQUESTED" ? "CORRECTION_REQUESTED" : "DRAFT";

  const changed = await prisma.$transaction(async (tx) => {
    const updated = await tx.vendor.updateMany({
      where: { id: vendorId, onboardingStatus: "SUBMITTED" },
      data: { onboardingStatus: status },
    });
    if (updated.count === 0) return false;
    await tx.vendorInvitation.updateMany({
      where: { vendorId, revokedAt: null },
      data: { submittedAt: null },
    });
    return true;
  });

  if (!changed) {
    const current = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { onboardingStatus: true } });
    throw AppError.conflict(
      current?.onboardingStatus === "SUBMITTED" || !current
        ? "This registration could not be withdrawn. Reload the page and try again."
        : "This registration is not waiting for review, so there is nothing to withdraw. Reload the page to see its status.",
    );
  }

  await recordAudit({
    entity: "vendor",
    entityId: vendorId,
    action: "onboarding_withdrawn",
    oldValue: { onboardingStatus: "SUBMITTED" },
    newValue: { onboardingStatus: status },
    actor: params.actor,
    ipAddress: params.ipAddress,
  });

  // SML is told the registration left the queue. A mail failure must not undo
  // the withdrawal, so it is logged rather than thrown.
  try {
    const vendor = await prisma.vendor.findUniqueOrThrow({
      where: { id: vendorId },
      select: { name: true, vendorCode: true },
    });
    await sendTemplate({
      to: env.mail.internalNotifyEmail,
      template: "onboarding_withdrawn",
      vars: {
        vendorName: vendor.name ?? "(name not given)",
        vendorCode: vendor.vendorCode ?? "no code",
        reviewUrl: portalUrl(`/app/vendors/${vendorId}`),
      },
      entity: "vendor",
      entityId: vendorId,
    });
  } catch (err) {
    console.error("[onboarding] withdrawal email failed", err instanceof Error ? err.message : err);
  }

  return { status };
}

/** "Ravi Kumar, 9123456780, ravi@example.com" for an email, or "not given". */
function describeContact(contact: { name: string; mobile: string; email: string | null } | undefined): string {
  if (!contact) return "not given";
  return [contact.name, contact.mobile, contact.email].filter(Boolean).join(", ");
}

/** A stored encrypted value in clear, or "" when absent or unreadable. */
function safeDecrypt(stored: string | null): string {
  if (!stored) return "";
  try {
    return decryptField(stored);
  } catch {
    return "";
  }
}

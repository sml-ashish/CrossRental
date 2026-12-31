import { BASE_URL, api, apiUpload, getStoredToken } from "@/lib/api";

/**
 * Client for the M2 onboarding endpoints (brief 7.2, 7.3).
 *
 * Two entry points exist for the same form: an invitation token from the
 * emailed link, and a signed-in vendor revisiting their own registration. The
 * paths are chosen here so the screens never build a URL themselves, and so the
 * token — which is a bearer credential — is only ever passed as a path
 * segment, never logged or stored.
 */

export type DocType =
  | "CANCELLED_CHEQUE"
  | "GST_CERTIFICATE"
  | "PAN_COPY"
  | "DECLARATION_SCAN"
  | "TDS_CERTIFICATE"
  | "MSME_CERTIFICATE"
  | "OTHER";

export interface OnboardingContact {
  name: string;
  mobile: string;
  telephone: string;
  email: string;
  isPrimary: boolean;
}

/** The editable form. Every field is optional until submit. */
export interface OnboardingForm {
  name: string;
  natureOfCompany: string;
  street: string;
  houseNumber: string;
  city: string;
  district: string;
  stateCode: string;
  pincode: string;
  country: string;
  telephone: string;
  email: string;
  pan: string;
  tan: string;
  /** Null until the vendor answers Yes or No. */
  gstRegistered: boolean | null;
  gstn: string;
  gstRegistrationType: string;
  gstr1FilingFrequency: string;
  cin: string;
  /** Null until the vendor answers Yes or No. */
  msmeRegistered: boolean | null;
  msmeRegNo: string;
  msmeExemptionDate: string;
  tdsLowerDeduction: boolean;
  tdsCertificateNo: string;
  tdsRatePercent: string;
  tdsExemptionAmount: string;
  tdsValidFrom: string;
  tdsValidTo: string;
  contacts: OnboardingContact[];
  bankAccountHolderName: string;
  bankName: string;
  bankBranch: string;
  bankAccountType: string;
  /** Left blank when the vendor is not changing the stored value. */
  bankAccountNo: string;
  bankIfsc: string;
  bankMicr: string;
  bankIban: string;
  bankSwift: string;
  codeOfConductAccepted: boolean;
  declarationName: string;
  declarationDesignation: string;
  declarationDate: string;
}

export interface OnboardingDocument {
  docType: string;
  fileName: string;
  uploadedAt: string;
  sizeBytes?: number | null;
  label?: string;
}

export interface OnboardingState {
  vendorId: string | null;
  vendorCode: string | null;
  status: string;
  rejectionRemarks: string | null;
  /** The fields SML asked to correct; empty unless a correction is open. */
  correctionFields: CorrectionField[];
  canEdit: boolean;
  draft: Partial<OnboardingForm> | null;
  documents: OnboardingDocument[];
  missingDocuments: string[];
  /** What SML typed when inviting, for the form's first open. */
  prefill: {
    companyName: string | null;
    contactName: string | null;
    email: string | null;
    contactNumber: string | null;
  };
}

export interface SaveResult {
  vendorId: string;
  status: string;
  warnings: string[];
}

const EMPTY_FORM: OnboardingForm = {
  name: "",
  natureOfCompany: "",
  street: "",
  houseNumber: "",
  city: "",
  district: "",
  stateCode: "",
  pincode: "",
  country: "India",
  telephone: "",
  email: "",
  pan: "",
  tan: "",
  gstRegistered: null,
  gstn: "",
  gstRegistrationType: "",
  gstr1FilingFrequency: "",
  cin: "",
  msmeRegistered: null,
  msmeRegNo: "",
  msmeExemptionDate: "",
  tdsLowerDeduction: false,
  tdsCertificateNo: "",
  tdsRatePercent: "",
  tdsExemptionAmount: "",
  tdsValidFrom: "",
  tdsValidTo: "",
  contacts: [],
  bankAccountHolderName: "",
  bankName: "",
  bankBranch: "",
  bankAccountType: "",
  bankAccountNo: "",
  bankIfsc: "",
  bankMicr: "",
  bankIban: "",
  bankSwift: "",
  codeOfConductAccepted: false,
  declarationName: "",
  declarationDesignation: "",
  declarationDate: "",
};

/**
 * Merges a saved draft over the invitation prefill.
 *
 * The draft wins per field, but an invitee who has typed nothing yet should
 * still see their company name and email in the boxes — that is the whole point
 * of the SML user typing them into the invitation.
 */
export function initialForm(
  draft: Partial<OnboardingForm> | null,
  prefill?: {
    companyName: string | null;
    contactName: string | null;
    email: string | null;
    contactNumber?: string | null;
  },
): OnboardingForm {
  const merged: OnboardingForm = { ...EMPTY_FORM, ...(draft ?? {}) };

  // A stored draft carries every field, with undefined for "not answered yet" —
  // those must not wipe the defaults above.
  // GST and MSME are questions the vendor must answer, so an unanswered one
  // stays empty rather than reading as "No".
  merged.gstRegistered = typeof merged.gstRegistered === "boolean" ? merged.gstRegistered : null;
  merged.msmeRegistered = typeof merged.msmeRegistered === "boolean" ? merged.msmeRegistered : null;
  merged.tdsLowerDeduction = merged.tdsLowerDeduction === true;
  merged.contacts = merged.contacts ?? [];
  // Registration is for Indian vendors only.
  merged.country = "India";

  if (prefill) {
    if (!merged.name && prefill.companyName) merged.name = prefill.companyName;
    if (!merged.email && prefill.email) merged.email = prefill.email;
    // The invitation carries no contact name, so the primary contact starts out
    // under the company's name; the vendor can change it to a person's name.
    const contactName = prefill.contactName || merged.name;
    if (merged.contacts.length === 0 && contactName) {
      merged.contacts = [
        {
          name: contactName,
          mobile: prefill.contactNumber ?? "",
          telephone: "",
          email: prefill.email ?? "",
          isPrimary: true,
        },
      ];
    } else if (prefill.contactNumber && merged.contacts[0] && !merged.contacts[0].mobile) {
      // The number SML captured at invitation time is the company's first point
      // of contact; fill it only where the vendor has not already typed one.
      merged.contacts[0] = { ...merged.contacts[0], mobile: prefill.contactNumber };
    }
  }

  // A contact is required, so the form opens with one to fill in rather than
  // an empty list and an "add" button.
  if (merged.contacts.length === 0) {
    merged.contacts = [
      {
        name: merged.name,
        mobile: prefill?.contactNumber ?? "",
        telephone: "",
        email: prefill?.email ?? "",
        isPrimary: true,
      },
    ];
  }

  // Primary first, then a secondary to fill in: the form shows one box for each.
  merged.contacts = [...merged.contacts].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  if (merged.contacts.length < 2) {
    merged.contacts = [
      ...merged.contacts,
      { name: "", mobile: "", telephone: "", email: "", isPrimary: false },
    ];
  }

  return merged;
}

export interface OnboardingApi {
  load: () => Promise<OnboardingState>;
  save: (form: OnboardingForm, touched: ReadonlySet<keyof OnboardingForm>) => Promise<SaveResult>;
  withdraw: () => Promise<{ status: "DRAFT" | "CORRECTION_REQUESTED" }>;
  submit: (form: OnboardingForm) => Promise<SaveResult>;
  checkStep: (form: OnboardingForm, step: string) => Promise<{ ok: true }>;
  uploadDocument: (docType: DocType, file: File) => Promise<{ document: OnboardingDocument }>;
}

/**
 * Same form, same payloads, different base path:
 * - "/onboarding"                CrossRental vendor self-onboarding
 * - "/vp/onboarding"             Vendor Portal vendor self-onboarding
 * - "/vp/onboarding/:vendorId"   SConnect assisted onboarding by the SPOC who invited them
 */
export function createOnboardingApi(basePath = "/onboarding"): OnboardingApi {
  return {
    load: () => api<OnboardingState>(basePath),
    save: (form, touched) => {
      const body: Record<string, unknown> = {};
      for (const key of touched) {
        body[key] = form[key];
      }

      // Never send an unchanged bank number: the field is blank by design after the
      // first save, and sending "" would be read as clearing the stored value.
      if (!touched.has("bankAccountNo")) delete body["bankAccountNo"];
      if (!touched.has("bankIfsc")) delete body["bankIfsc"];

      // Answered Yes/No questions always travel, even untouched, so a draft save
      // records the answer; an unanswered GST or MSME question is left out.
      for (const key of ["gstRegistered", "msmeRegistered", "tdsLowerDeduction"] as const) {
        if (form[key] === null) delete body[key];
        else body[key] ??= form[key];
      }
      // Numeric input arrives as a string from the form; the API expects a number.
      for (const key of ["tdsRatePercent", "tdsExemptionAmount"] as const) {
        if (typeof body[key] === "string") {
          const n = Number(body[key]);
          body[key] = body[key] === "" ? undefined : Number.isFinite(n) ? n : undefined;
        }
      }

      return api<SaveResult>(basePath, { method: "PUT", body });
    },
    withdraw: () =>
      api<{ status: "DRAFT" | "CORRECTION_REQUESTED" }>(`${basePath}/withdraw`, { method: "POST" }),
    submit: (form) => api<SaveResult>(`${basePath}/submit`, { method: "POST", body: form }),
    checkStep: (form, step) => api<{ ok: true }>(`${basePath}/check/${step}`, { method: "POST", body: form }),
    uploadDocument: (docType, file) =>
      apiUpload<{ document: OnboardingDocument }>(`${basePath}/documents/${docType}`, file),
  };
}

const defaultOnboardingApi = createOnboardingApi("/onboarding");

export function loadOwnOnboarding() {
  return defaultOnboardingApi.load();
}

export function saveForm(form: OnboardingForm, touched: ReadonlySet<keyof OnboardingForm>) {
  return defaultOnboardingApi.save(form, touched);
}

export function withdrawSubmission() {
  return defaultOnboardingApi.withdraw();
}

export function submitForm(form: OnboardingForm) {
  return defaultOnboardingApi.submit(form);
}

export function checkStep(form: OnboardingForm, step: string) {
  return defaultOnboardingApi.checkStep(form, step);
}

export function uploadDocument(docType: DocType, file: File) {
  return defaultOnboardingApi.uploadDocument(docType, file);
}

/** Streams a stored document back. Fetched rather than linked so it is authenticated. */
export async function downloadDocument(
  path: string,
  token?: string | null,
): Promise<{ blob: Blob; fileName: string }> {
  const headers: Record<string, string> = {};
  // A raw fetch, so the session token is not added for us as api() does.
  const authToken = token ?? getStoredToken();
  if (authToken) headers["Authorization"] = `Bearer ${authToken}`;

  const response = await fetch(`${BASE_URL}${path}`, { headers });
  if (!response.ok) {
    throw new Error("That file could not be downloaded.");
  }

  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  return {
    blob: await response.blob(),
    fileName: match?.[1] ?? "document",
  };
}

// ---------------------------------------------------------------------------
// Admin / sales side
// ---------------------------------------------------------------------------

export interface QueueVendor {
  id: string;
  /** VN-000001 onwards; null for vendors registered before codes existed. */
  vendorCode: string | null;
  name: string | null;
  email: string | null;
  pan: string | null;
  gstn: string | null;
  onboardingStatus: string;
  adminRemarks: string | null;
  approvedAt: string | null;
  totalFleetSize: number;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  pincode: string | null;
  updatedAt: string;
  contacts: { name: string; email: string | null; mobile: string | null }[];
  documents: { docType: string }[];
  bankVisible: boolean;
  /** An invitation from before vendors were created at invite time; its link no longer works. */
  invitedOnly?: boolean;
  /** Invited and the login not activated yet. */
  invited?: boolean;
  invitedAt?: string;
  inviteExpiresAt?: string | null;
}

export interface VendorQueue {
  vendors: QueueVendor[];
  counts: Record<string, number>;
}

export interface VendorDecision {
  id: string;
  outcome: string;
  remarks: string | null;
  /** The form fields SML ticked on a correction request, by form field name. */
  correctionFields: string[];
  createdAt: string;
  decidedBy: { fullName: string | null; email: string } | null;
}

/** A form field SML can ask a vendor to correct, as the API names it. */
export interface CorrectionFieldOption {
  key: string;
  label: string;
  step: string;
}

export interface CorrectionFieldGroup {
  step: string;
  label: string;
  fields: CorrectionFieldOption[];
}

export type CorrectionField = CorrectionFieldOption;

/** One thing that happened to a registration, from the invitation onwards. */
export interface ActivityEvent {
  at: string;
  kind: "invitation" | "vendor" | "document" | "decision" | "account";
  title: string;
  detail: string | null;
  by: string | null;
}

export interface VendorDetail {
  id: string;
  name: string | null;
  natureOfCompany: string | null;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  /** The related State row, as sent by the detail endpoint. */
  addressState: { name: string } | null;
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
  msmeExemptionDate: string | null;
  tdsLowerDeduction: boolean | null;
  tdsCertificateNo: string | null;
  tdsRatePercent: number | string | null;
  tdsExemptionAmount: number | string | null;
  tdsValidFrom: string | null;
  tdsValidTo: string | null;
  codeOfConductAccepted: boolean | null;
  declarationName: string | null;
  declarationDesignation: string | null;
  declarationDate: string | null;
  bankMicr: string | null;
  bankIban: string | null;
  bankSwift: string | null;
  onboardingStatus: string;
  adminRemarks: string | null;
  approvedAt: string | null;
  totalFleetSize: number;
  createdAt: string;
  updatedAt: string;
  contacts: OnboardingContact[];
  documents: OnboardingDocument[];
  decisions: VendorDecision[];
  activity: ActivityEvent[];
  vendorCode: string | null;
  users: {
    id: string;
    email: string;
    fullName: string | null;
    activatedAt: string | null;
    activationTokenExpiresAt: string | null;
    lockedAt: string | null;
  }[];
  approvedBy: { id: string; fullName: string | null; email: string } | null;
  /** True when the caller holds vendor:view_bank. The bank block renders with
   *  masked values and a Reveal button; the clear values come only from
   *  revealVendorBank(). */
  bankVisible: boolean;
  bankAccountHolderName?: string | null;
  bankName?: string | null;
  bankBranch?: string | null;
  bankAccountType?: string | null;
  /** Masked (XXXXXXXX + last 4) while unrevealed; clear after revealVendorBank(). */
  bankAccountNo?: string | null;
  /** "hidden" while unrevealed; clear after revealVendorBank(). */
  bankIfsc?: string | null;
}

export interface VendorDetailResponse {
  vendor: VendorDetail;
  missingDocuments: string[];
  canApprove: boolean;
  canDecide: boolean;
  /** The fields the send-back dialog offers, grouped as the form is. */
  correctionFieldGroups: CorrectionFieldGroup[];
}

export function listVendors(status: string, search: string) {
  const params = new URLSearchParams({ status });
  if (search.trim()) params.set("search", search.trim());
  return api<VendorQueue>(`/vendors?${params.toString()}`);
}

export function loadVendorDetail(vendorId: string) {
  return api<VendorDetailResponse>(`/vendors/${encodeURIComponent(vendorId)}`);
}

/**
 * Reveals the full bank account number and IFSC for a vendor. The detail
 * endpoint always masks these; the clear values come only from this call,
 * which the backend audits on every reveal.
 */
export function revealVendorBank(vendorId: string) {
  return api<{ bankAccountNo: string | null; bankIfsc: string | null }>(
    `/vendors/${encodeURIComponent(vendorId)}/bank/reveal`,
    { method: "POST" },
  );
}

export function approveVendor(
  vendorId: string,
  body: {
    adminRemarks?: string;
  },
) {
  return api<{ vendorId: string; userId: string; activationEmailSent: boolean }>(
    `/vendors/${encodeURIComponent(vendorId)}/approve`,
    { method: "POST", body },
  );
}

export function sendBackVendor(vendorId: string, body: { remarks: string; fields: string[] }) {
  return api<{ vendorId: string; emailSent: boolean }>(
    `/vendors/${encodeURIComponent(vendorId)}/send-back`,
    { method: "POST", body },
  );
}

export function rejectVendor(vendorId: string, body: { remarks: string }) {
  return api<{ vendorId: string; rejectionEmailSent: boolean }>(
    `/vendors/${encodeURIComponent(vendorId)}/reject`,
    { method: "POST", body },
  );
}

export function resendRegistrationLink(vendorId: string) {
  return api<{
    sent: boolean;
    vendorCode: string;
    expiresAt: string;
  }>(
    `/vendors/${encodeURIComponent(vendorId)}/resend-registration-link`,
    { method: "POST" },
  );
}

export function resendActivation(vendorId: string) {
  return api<{ sent: boolean }>(`/vendors/${encodeURIComponent(vendorId)}/resend-activation`, {
    method: "POST",
  });
}

export function inviteVendor(body: { name: string; email: string; contactNumber: string }) {
  return api<{
    invitationId: string;
    vendorId: string;
    vendorCode: string;
    expiresAt: string;
    emailSent: boolean;
  }>("/vendors/invitations", {
    method: "POST",
    body,
  });
}

// --- bulk invitations ------------------------------------------------------

export interface InviteRowResult {
  /** Excel row number, so the report points at the line to fix. */
  row: number;
  name: string | null;
  email: string | null;
  /** `valid` is what `imported` would become — the dry-run wording. */
  status: "imported" | "valid" | "skipped" | "failed";
  message: string | null;
  warnings: string[];
}

export interface InviteImportResult {
  dryRun: boolean;
  summary: {
    total: number;
    imported: number;
    /** Rows that would import in a dry run; 0 once the import has run. */
    valid: number;
    skipped: number;
    failed: number;
    /** Imported rows whose invitation email did not go out. */
    emailFailed: number;
  };
  rows: InviteRowResult[];
}

/** Validates the sheet and returns the per-row report without sending anything. */
export function previewBulkInvitations(file: File): Promise<InviteImportResult> {
  return apiUpload("/vendors/invitations/bulk?dryRun=true", file, { method: "POST" });
}

/** Creates and emails one invitation per valid row. */
export function importBulkInvitations(file: File): Promise<InviteImportResult> {
  return apiUpload("/vendors/invitations/bulk?dryRun=false", file, { method: "POST" });
}

/**
 * Downloads the invitation template through the authenticated API.
 *
 * A plain link would arrive without the bearer token, so the bytes are fetched
 * here and handed to the browser as an object URL.
 */
export async function downloadInviteTemplate(): Promise<void> {
  const base = BASE_URL;
  const response = await fetch(`${base}/vendors/invitations/bulk/template`, {
    headers: { Authorization: `Bearer ${getStoredToken() ?? ""}` },
  });
  if (!response.ok) throw new Error("The template could not be downloaded.");

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "crossrentel-vendor-invitations.xlsx";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const DOCUMENT_LABELS: Record<string, string> = {
  CANCELLED_CHEQUE: "Cancelled cheque",
  GST_CERTIFICATE: "GST certificate",
  PAN_COPY: "PAN card copy",
  DECLARATION_SCAN: "Signed declaration page",
  TDS_CERTIFICATE: "TDS exemption certificate",
  MSME_CERTIFICATE: "MSME registration certificate",
  OTHER: "Other supporting document",
};

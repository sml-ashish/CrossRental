import { api, apiUpload, getStoredToken } from "@/lib/api";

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
  houseNumber: string;
  street: string;
  city: string;
  district: string;
  stateCode: string;
  pincode: string;
  country: string;
  telephone: string;
  email: string;
  pan: string;
  tan: string;
  gstRegistered: boolean;
  gstn: string;
  gstRegistrationType: string;
  gstr1FilingFrequency: string;
  cin: string;
  msmeRegistered: boolean;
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
  status: string;
  rejectionRemarks: string | null;
  canEdit: boolean;
  draft: Partial<OnboardingForm> | null;
  documents: OnboardingDocument[];
  missingDocuments: string[];
}

/** The token-scoped view also carries what the invite knew about the vendor. */
export interface OnboardingInviteState extends OnboardingState {
  token: string;
  prefill: {
    companyName: string | null;
    contactName: string | null;
    email: string | null;
    contactNumber: string | null;
    expiresAt: string;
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
  houseNumber: "",
  street: "",
  city: "",
  district: "",
  stateCode: "",
  pincode: "",
  country: "India",
  telephone: "",
  email: "",
  pan: "",
  tan: "",
  gstRegistered: false,
  gstn: "",
  gstRegistrationType: "",
  gstr1FilingFrequency: "",
  cin: "",
  msmeRegistered: false,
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
  merged.gstRegistered = merged.gstRegistered === true;
  merged.msmeRegistered = merged.msmeRegistered === true;
  merged.tdsLowerDeduction = merged.tdsLowerDeduction === true;
  merged.contacts = merged.contacts ?? [];

  if (prefill) {
    if (!merged.name && prefill.companyName) merged.name = prefill.companyName;
    if (!merged.email && prefill.email) merged.email = prefill.email;
    if (merged.contacts.length === 0 && prefill.contactName) {
      merged.contacts = [
        {
          name: prefill.contactName,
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

  return merged;
}

export function loadInvite(token: string) {
  return api<OnboardingInviteState>(
    `/onboarding/invitation/${encodeURIComponent(token)}`,
    { anonymous: true },
  );
}

export function loadOwnOnboarding() {
  return api<OnboardingState>("/onboarding");
}

/**
 * Saves the form.
 *
 * Only fields the vendor actually touched are sent, so a section-by-section
 * save never blanks the sections they have not reached yet.
 */
export function saveForm(
  token: string | null,
  form: OnboardingForm,
  touched: ReadonlySet<keyof OnboardingForm>,
) {
  const body: Record<string, unknown> = {};
  for (const key of touched) {
    if (key === "contacts") {
      body[key] = form[key];
      continue;
    }
    body[key] = form[key];
  }

  // Never send an unchanged bank number: the field is blank by design after the
  // first save, and sending "" would be read as clearing the stored value.
  if (!touched.has("bankAccountNo")) delete body["bankAccountNo"];
  if (!touched.has("bankIfsc")) delete body["bankIfsc"];

  // Booleans always travel, even untouched, so a draft save records an
  // explicit answer rather than leaving the master flags null.
  for (const key of ["gstRegistered", "msmeRegistered", "tdsLowerDeduction"] as const) {
    body[key] ??= form[key];
  }
  // Numeric input arrives as a string from the form; the API expects a number.
  for (const key of ["tdsRatePercent", "tdsExemptionAmount"] as const) {
    if (typeof body[key] === "string") {
      const n = Number(body[key]);
      body[key] = body[key] === "" ? undefined : Number.isFinite(n) ? n : undefined;
    }
  }

  return token
    ? api<SaveResult>(`/onboarding/invitation/${encodeURIComponent(token)}`, {
        method: "PUT",
        body,
        anonymous: true,
      })
    : api<SaveResult>("/onboarding", { method: "PUT", body });
}

export function submitForm(token: string | null, form: OnboardingForm) {
  return token
    ? api<SaveResult>(`/onboarding/invitation/${encodeURIComponent(token)}/submit`, {
        method: "POST",
        body: form,
        anonymous: true,
      })
    : api<SaveResult>("/onboarding/submit", { method: "POST", body: form });
}

/** "Next" on the form: the server checks one step with the submit rules and saves nothing. */
export function checkStep(token: string | null, form: OnboardingForm, step: string) {
  return token
    ? api<{ ok: true }>(`/onboarding/invitation/${encodeURIComponent(token)}/check/${step}`, {
        method: "POST",
        body: form,
        anonymous: true,
      })
    : api<{ ok: true }>(`/onboarding/check/${step}`, { method: "POST", body: form });
}

export function uploadDocument(token: string | null, docType: DocType, file: File) {
  const path = token
    ? `/onboarding/invitation/${encodeURIComponent(token)}/documents/${docType}`
    : `/onboarding/documents/${docType}`;
  return apiUpload<{ document: OnboardingDocument }>(path, file, {
    anonymous: Boolean(token),
  });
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

  const response = await fetch(`${import.meta.env.VITE_API_BASE_URL ?? "/api"}${path}`, { headers });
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
  name: string | null;
  email: string | null;
  pan: string | null;
  gstn: string | null;
  sapVendorCode: string | null;
  onboardingStatus: string;
  adminRemarks: string | null;
  approvedAt: string | null;
  totalFleetSize: number;
  houseNumber: string | null;
  street: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  pincode: string | null;
  updatedAt: string;
  contacts: { name: string; email: string | null; mobile: string | null }[];
  documents: { docType: string }[];
  bankVisible: boolean;
}

export interface VendorQueue {
  vendors: QueueVendor[];
  counts: Record<string, number>;
}

export interface VendorDecision {
  id: string;
  outcome: string;
  remarks: string | null;
  createdAt: string;
  decidedBy: { fullName: string | null; email: string } | null;
}

export interface VendorDetail {
  id: string;
  sapVendorCode: string | null;
  name: string | null;
  natureOfCompany: string | null;
  houseNumber: string | null;
  street: string | null;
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
  suspendedAt: string | null;
  suspendReason: string | null;
  gstr1CheckedOnPortal: boolean | null;
  lowerTdsCheckedOnPortal: boolean | null;
  vendorOrigin: string | null;
  vendorType: string | null;
  purchaseOrg: string | null;
  paymentTerm: string | null;
  withholdingTaxType: string | null;
  legalForm: string | null;
  totalFleetSize: number;
  createdAt: string;
  updatedAt: string;
  contacts: OnboardingContact[];
  documents: OnboardingDocument[];
  decisions: VendorDecision[];
  users: { id: string; email: string; fullName: string | null; activatedAt: string | null }[];
  approvedBy: { id: string; fullName: string | null; email: string } | null;
  /** Present only for an admin. Absent entirely for sales. */
  bankVisible: boolean;
  bankAccountHolderName?: string | null;
  bankName?: string | null;
  bankBranch?: string | null;
  bankAccountType?: string | null;
  bankAccountNo?: string | null;
  bankIfsc?: string | null;
}

export interface VendorDetailResponse {
  vendor: VendorDetail;
  missingDocuments: string[];
  canApprove: boolean;
}

export function listVendors(status: string, search: string) {
  const params = new URLSearchParams({ status });
  if (search.trim()) params.set("search", search.trim());
  return api<VendorQueue>(`/vendors?${params.toString()}`);
}

export function loadVendorDetail(vendorId: string) {
  return api<VendorDetailResponse>(`/vendors/${encodeURIComponent(vendorId)}`);
}

/** The SML-only block of the VR form, recorded at approval. */
export interface OfficeUse {
  gstr1CheckedOnPortal?: boolean;
  lowerTdsCheckedOnPortal?: boolean;
  vendorOrigin?: string;
  vendorType?: string;
  purchaseOrg?: string;
  paymentTerm?: string;
  withholdingTaxType?: string;
  legalForm?: string;
}

export function approveVendor(
  vendorId: string,
  body: {
    sapVendorCode?: string;
    adminRemarks?: string;
    officeUse?: OfficeUse;
  },
) {
  return api<{ vendorId: string; userId: string; activationEmailSent: boolean }>(
    `/vendors/${encodeURIComponent(vendorId)}/approve`,
    { method: "POST", body },
  );
}

/** Corrects the office-use block of an approved vendor. The whole block is sent. */
export function updateOfficeUse(vendorId: string, body: { sapVendorCode: string; officeUse: OfficeUse }) {
  return api<{ ok: true }>(`/vendors/${encodeURIComponent(vendorId)}/office-use`, { method: "PATCH", body });
}

export function sendBackVendor(vendorId: string, body: { remarks: string }) {
  return api<{ vendorId: string; emailSent: boolean; linkExpiresAt: string }>(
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

export function resendActivation(vendorId: string) {
  return api<{ sent: boolean }>(`/vendors/${encodeURIComponent(vendorId)}/resend-activation`, {
    method: "POST",
  });
}

export function inviteVendor(body: { name: string; email: string; contactNumber: string }) {
  return api<{
    invitationId: string;
    token: string;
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
  const base = import.meta.env.VITE_API_BASE_URL ?? "/api";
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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { VendorPage } from "@/components/vendor/vendor-page";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/format";
import {
  DOCUMENT_LABELS,
  downloadDocument,
  loadOwnOnboarding,
  uploadDocument,
  type DocType,
  type OnboardingDocument,
} from "@/lib/onboarding";
import { onboardingLabel } from "@/lib/onboardingStatus";

export interface MyVendor {
  id: string;
  name: string;
  natureOfCompany: string;
  street: string | null;
  houseNumber: string | null;
  city: string | null;
  district: string | null;
  stateCode: string | null;
  pincode: string | null;
  country: string | null;
  telephone: string | null;
  email: string;
  pan: string | null;
  gstRegistered: boolean | null;
  gstn: string | null;
  gstRegistrationType: string | null;
  onboardingStatus: string;
  totalFleetSize: number;
  contacts: {
    id: string;
    name: string;
    mobile: string | null;
    email: string | null;
    isPrimary: boolean;
  }[];
  bankName: string | null;
  bankBranch: string | null;
  bankAccountType: string | null;
  bankAccountHolderName: string | null;
  /** Already masked by the backend. Never decrypt it here. */
  bankAccountNo: string;
  bankIfsc: string;
  bankMasked: boolean;
}

const ONBOARDING_KEY = ["onboarding", "own"] as const;

/** Base required documents; GST/MSME certificates are conditional on registration. */
const BASE_REQUIRED_DOCS: DocType[] = ["CANCELLED_CHEQUE", "PAN_COPY"];
const ALL_DOC_TYPES: DocType[] = [
  "CANCELLED_CHEQUE",
  "GST_CERTIFICATE",
  "PAN_COPY",
  "DECLARATION_SCAN",
  "TDS_CERTIFICATE",
  "MSME_CERTIFICATE",
  "OTHER",
];

function onboardingTone(status: string): StatusPillTone {
  switch (status) {
    case "SUBMITTED":
      return "amber";
    case "CORRECTION_REQUESTED":
      return "blue";
    case "APPROVED":
      return "emerald";
    case "REJECTED":
      return "red";
    default:
      return "neutral";
  }
}

/**
 * The vendor's own company profile: registration status, documents, tax, bank
 * and contact details. Reads `/api/vendors/me` for the vendor record and
 * `/api/onboarding` for documents, missing-document checklist and full tax
 * fields. Bank account number and IFSC arrive masked from the backend.
 */
export function VendorProfilePage() {
  return (
    <VendorPage>
      <VendorProfile />
    </VendorPage>
  );
}

function VendorProfile() {
  const queryClient = useQueryClient();
  const vendorQuery = useQuery({
    queryKey: ["vendors", "me"],
    queryFn: () => api<{ vendor: MyVendor }>("/vendors/me").then((r) => r.vendor),
  });
  const onboardingQuery = useQuery({
    queryKey: ONBOARDING_KEY,
    queryFn: loadOwnOnboarding,
    retry: false,
  });

  const uploadMutation = useMutation({
    mutationFn: ({ docType, file }: { docType: DocType; file: File }) =>
      uploadDocument(docType, file),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ONBOARDING_KEY });
    },
  });

  const isLoading = vendorQuery.isLoading || onboardingQuery.isLoading;
  const error = vendorQuery.error ?? onboardingQuery.error;

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Spinner /> Loading your company profile
      </div>
    );
  }

  if (error) {
    return (
      <Alert title="Could not load your profile">
        {(error as Error).message}
        <button
          type="button"
          onClick={() => {
            void vendorQuery.refetch();
            void onboardingQuery.refetch();
          }}
          className="btn-secondary mt-3 px-3 py-1.5"
        >
          Try again
        </button>
      </Alert>
    );
  }

  const vendor = vendorQuery.data;
  const onboarding = onboardingQuery.data;
  if (!vendor) return null;

  const documents = onboarding?.documents ?? [];
  const uploadedByType = new Map<string, OnboardingDocument>();
  for (const doc of documents) {
    if (!uploadedByType.has(doc.docType)) uploadedByType.set(doc.docType, doc);
  }

  const draft = onboarding?.draft ?? null;
  const gstRegistered = draft?.gstRegistered ?? vendor.gstRegistered;
  const msmeRegistered = draft?.msmeRegistered ?? null;

  // Required documents: base set + conditional GST/MSME certificates.
  const requiredDocs: DocType[] = [...BASE_REQUIRED_DOCS];
  if (gstRegistered === true) requiredDocs.push("GST_CERTIFICATE");
  if (msmeRegistered === true) requiredDocs.push("MSME_CERTIFICATE");
  const requiredSet = new Set(requiredDocs);

  const missingCount = requiredDocs.filter((d) => !uploadedByType.has(d)).length;

  return (
    <div className="space-y-5">
      <PageHeader
        title={vendor.name}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            {onboarding?.vendorCode ? (
              <Badge tone="neutral">{onboarding.vendorCode}</Badge>
            ) : null}
            <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>
              {onboardingLabel(vendor.onboardingStatus)}
            </StatusPill>
            {missingCount > 0 ? (
              <Badge tone="amber">{missingCount} document{missingCount > 1 ? "s" : ""} outstanding</Badge>
            ) : null}
          </span>
        }
      />

      {/* Rejection / correction notices */}
      {onboarding?.status === "REJECTED" && onboarding.rejectionRemarks ? (
        <Alert tone="error" title="Registration rejected">
          {onboarding.rejectionRemarks}
        </Alert>
      ) : null}
      {onboarding?.status === "CORRECTION_REQUESTED" && onboarding.correctionFields.length > 0 ? (
        <Alert tone="info" title="Corrections requested by SML">
          <ul className="list-inside list-disc">
            {onboarding.correctionFields.map((f) => (
              <li key={f.key}>{f.label}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {/* Registration status */}
      <Panel title="Registration status">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Vendor code" value={onboarding?.vendorCode ?? "—"} mono />
          <Field
            label="Status"
            value={onboardingLabel(vendor.onboardingStatus)}
          />
          <Field label="Fleet size" value={String(vendor.totalFleetSize)} />
          <Field
            label="Documents"
            value={
              missingCount === 0
                ? "All required documents uploaded"
                : `${missingCount} required document${missingCount > 1 ? "s" : ""} outstanding`
            }
          />
        </dl>
      </Panel>

      {/* Documents */}
      <Panel
        title="Documents"
        description="Upload PDF, JPG or PNG. Required documents are marked *."
      >
        <div className="space-y-3">
          {ALL_DOC_TYPES.map((docType) => {
            const uploaded = uploadedByType.get(docType);
            const isRequired = requiredSet.has(docType);
            const isConditional =
              (docType === "GST_CERTIFICATE" && gstRegistered !== true) ||
              (docType === "MSME_CERTIFICATE" && msmeRegistered !== true);
            // Hide conditional docs the vendor hasn't told us they need.
            if (isConditional && !uploaded) return null;
            return (
              <DocumentRow
                key={docType}
                docType={docType}
                uploaded={uploaded}
                required={isRequired}
                disabled={uploadMutation.isPending}
                onFile={(file) => uploadMutation.mutate({ docType, file })}
                onDownload={() => {
                  void downloadDocument(`/onboarding/documents/${docType}`).then(
                    ({ blob, fileName }) => {
                      const url = URL.createObjectURL(blob);
                      const a = window.document.createElement("a");
                      a.href = url;
                      a.download = fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                  );
                }}
                uploadError={
                  uploadMutation.isError && uploadMutation.variables?.docType === docType
                    ? (uploadMutation.error as Error).message
                    : undefined
                }
              />
            );
          })}
        </div>
      </Panel>

      {/* Tax details */}
      <Panel title="Tax details">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="PAN" value={draft?.pan ?? vendor.pan ?? "—"} mono />
          <Field label="TAN" value={draft?.tan ?? "—"} mono />
          <Field
            label="GST"
            value={
              gstRegistered === true
                ? `${draft?.gstn ?? vendor.gstn ?? "—"}${
                    (draft?.gstRegistrationType ?? vendor.gstRegistrationType)
                      ? ` (${(draft?.gstRegistrationType ?? vendor.gstRegistrationType)!.replaceAll("_", " ").toLowerCase()})`
                      : ""
                  }`
                : gstRegistered === false
                  ? "Not registered"
                  : "—"
            }
          />
          <Field label="CIN" value={draft?.cin ?? "—"} mono />
          <Field
            label="MSME registered"
            value={msmeRegistered === true ? "Yes" : msmeRegistered === false ? "No" : "—"}
          />
          {msmeRegistered === true ? (
            <>
              <Field label="MSME registration no." value={draft?.msmeRegNo ?? "—"} mono />
              <Field
                label="MSME exemption valid up to"
                value={draft?.msmeExemptionDate ? formatIstDate(draft.msmeExemptionDate) : "—"}
              />
            </>
          ) : null}
          <Field
            label="TDS lower deduction"
            value={draft?.tdsLowerDeduction ? "Yes" : "No"}
          />
          {draft?.tdsLowerDeduction ? (
            <>
              <Field label="TDS certificate no." value={draft.tdsCertificateNo ?? "—"} mono />
              <Field label="TDS rate %" value={draft.tdsRatePercent ?? "—"} />
              <Field label="TDS exemption amount" value={draft.tdsExemptionAmount ?? "—"} />
              <Field
                label="TDS valid from"
                value={draft.tdsValidFrom ? formatIstDate(draft.tdsValidFrom) : "—"}
              />
              <Field
                label="TDS valid up to"
                value={draft.tdsValidTo ? formatIstDate(draft.tdsValidTo) : "—"}
              />
            </>
          ) : null}
        </dl>
      </Panel>

      {/* Company details */}
      <Panel title="Company details">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Legal name" value={vendor.name} />
          <Field label="Nature of company" value={vendor.natureOfCompany} />
          <div className="sm:col-span-2">
            <Field
              label="Address"
              value={
                [
                  vendor.street,
                  vendor.houseNumber,
                  [vendor.city, vendor.district, vendor.pincode].filter(Boolean).join(" "),
                  vendor.country,
                ]
                  .filter(Boolean)
                  .join(", ") || "—"
              }
            />
          </div>
          <Field label="Telephone" value={vendor.telephone ?? "—"} />
          <Field label="Email" value={vendor.email} />
        </dl>
      </Panel>

      {/* Bank details */}
      <Panel
        title="Bank details"
        description="Account number and IFSC are stored encrypted and are never shown in full in the portal."
      >
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Field label="Account holder" value={vendor.bankAccountHolderName ?? "—"} />
          <Field label="Bank" value={vendor.bankName ?? "—"} />
          <Field label="Branch" value={vendor.bankBranch ?? "—"} />
          <Field label="Account type" value={vendor.bankAccountType ?? "—"} />
          <Field label="Account number" value={vendor.bankAccountNo} mono />
          <Field label="IFSC" value={vendor.bankIfsc} mono />
        </dl>
      </Panel>

      {/* Contacts */}
      <Panel title="Contacts" bodyClassName="p-0">
        <ul className="divide-y divide-ink-800">
          {vendor.contacts.map((contact) => (
            <li key={contact.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-800">
                  {contact.name}
                  {contact.isPrimary ? (
                    <span className="ml-2 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                      Primary
                    </span>
                  ) : null}
                </p>
                <p className="truncate text-xs text-slate-500">{contact.email ?? "—"}</p>
              </div>
              <p className="shrink-0 text-sm text-slate-600">{contact.mobile ?? "—"}</p>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function DocumentRow({
  docType,
  uploaded,
  required,
  disabled,
  onFile,
  onDownload,
  uploadError,
}: {
  docType: DocType;
  uploaded: OnboardingDocument | undefined;
  required: boolean;
  disabled: boolean;
  onFile: (file: File) => void;
  onDownload: () => void;
  uploadError?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3",
        uploadError ? "border-red-300 bg-red-50/50" : "border-slate-200",
      )}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-900">
          {DOCUMENT_LABELS[docType] ?? docType}
          {required ? <span className="ml-0.5 text-red-600">*</span> : null}
        </p>
        {uploaded ? (
          <p className="truncate text-[13px] text-emerald-600" title={uploaded.fileName}>
            {uploaded.fileName} · uploaded {formatIstDate(uploaded.uploadedAt)}
            {uploaded.sizeBytes ? ` · ${formatBytes(uploaded.sizeBytes)}` : ""}
          </p>
        ) : (
          <p className="text-[13px] text-slate-500">PDF, JPG or PNG. Not yet uploaded.</p>
        )}
        {uploadError ? (
          <p className="mt-1 text-[13px] font-medium text-red-600">{uploadError}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {uploaded ? (
          <button
            type="button"
            onClick={onDownload}
            className="btn-secondary !py-1.5 !text-[13px]"
          >
            <Download className="size-3.5" aria-hidden />
            Download
          </button>
        ) : null}
        <label
          className={cn(
            "btn-secondary cursor-pointer !py-1.5 !text-[13px]",
            disabled && "pointer-events-none opacity-50",
          )}
        >
          <Upload className="size-3.5" aria-hidden />
          {uploaded ? "Replace" : "Upload"}
          <span className="sr-only"> {DOCUMENT_LABELS[docType]}</span>
          <input
            type="file"
            className="sr-only"
            accept="application/pdf,image/jpeg,image/png"
            disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onFile(file);
            }}
          />
        </label>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Field({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className={`mt-0.5 text-sm text-slate-900 ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}

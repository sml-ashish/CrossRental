import { toast } from "sonner";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Ban, Download, FileText, Pencil, Plus, RotateCcw, Send, ShieldCheck, Undo2 } from "lucide-react";
import {
  approveVendor,
  DOCUMENT_LABELS,
  downloadDocument,
  loadVendorDetail,
  rejectVendor,
  sendBackVendor,
  resendActivation,
  updateOfficeUse,
  type OfficeUse,
} from "@/lib/onboarding";
import { loadMasterLists, MASTER_LIST_LABELS, SAP_MASTER_LIST_KEYS, type SapMasterListKey } from "@/lib/settings";
import { listCranes } from "@/lib/fleet";
import { craneStatusLabel, craneStatusPillTone } from "@/lib/craneStatus";
import { getVendorInsights } from "@/lib/vendorInsights";
import { reinstateVendor, suspendVendor } from "@/lib/admin";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs } from "@/components/ui/tabs";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { ForbiddenNotice } from "@/components/guards";
import { BulkCraneUpload } from "@/components/crane-bulk-upload";
import { BulkLoadCharts } from "@/components/bulk-load-charts";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/**
 * The registration detail workspace behind an approval decision (brief 7.3).
 *
 * Only an admin receives decrypted bank details; for a sales user the backend
 * omits them entirely, so `bankVisible` is false and the section is not rendered.
 * The SAP creation sheet has been removed — review notes stay on this screen.
 */

/** The vendor column each SAP office-use list fills, as on the VR form. */
const OFFICE_USE_FIELDS: Record<SapMasterListKey, keyof OfficeUse> = {
  VENDOR_ORIGIN: "vendorOrigin",
  VENDOR_TYPE: "vendorType",
  PURCHASE_ORG: "purchaseOrg",
  PAYMENT_TERM: "paymentTerm",
  WITHHOLDING_TAX_TYPE: "withholdingTaxType",
  LEGAL_FORM: "legalForm",
};

/** Free text on the VR form, so typed here rather than picked from a list. */
const OFFICE_USE_TEXT: ReadonlySet<SapMasterListKey> = new Set(["PAYMENT_TERM", "WITHHOLDING_TAX_TYPE", "LEGAL_FORM"]);

type Notice = { tone: "success" | "error"; title: string; text: string };

/** Each decision's result is a toast; a failure stays up until it is closed. */
function showNotice(notice: Notice) {
  if (notice.tone === "success") toast.success(notice.title, { description: notice.text });
  else toast.error(notice.title, { description: notice.text, duration: Infinity });
}

export function VendorDetailPage() {
  const { theme } = useTheme();
  const { vendorId } = useParams({ from: "/app/vendors/$vendorId" });

  const [decision, setDecision] = useState<"approve" | "sendBack" | "reject" | null>(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [sapVendorCode, setSapVendorCode] = useState("");
  const [adminRemarks, setAdminRemarks] = useState("");
  const [rejectionRemarks, setRejectionRemarks] = useState("");
  // Only what the reviewer changed; the rest falls back to the stored value.
  const [officeEdits, setOfficeEdits] = useState<OfficeUse>({});
  const [suspendReason, setSuspendReason] = useState("");
  const [officeOpen, setOfficeOpen] = useState(false);
  const [tab, setTab] = useState<"overview" | "documents" | "fleet" | "activity">("overview");

  const queryClient = useQueryClient();

  const detail = useQuery({
    queryKey: ["vendors", "detail", vendorId],
    queryFn: () => loadVendorDetail(vendorId),
  });

  const fleet = useQuery({
    queryKey: ["fleet", "list", "vendor", vendorId],
    queryFn: () => listCranes({ vendorId, includeInactive: true }),
  });

  // Discovery view — invitations, quotes and awards. Bank details are not in
  // this payload at all, so sales cannot reach them here.
  const insights = useQuery({
    queryKey: ["vendors", "insights", vendorId],
    queryFn: () => getVendorInsights(vendorId),
  });

  const masterLists = useQuery({
    queryKey: ["settings", "master-lists"],
    queryFn: loadMasterLists,
    enabled: detail.data?.canApprove === true,
  });

  const stored = detail.data?.vendor;
  const officeUse: OfficeUse = {
    gstr1CheckedOnPortal: stored?.gstr1CheckedOnPortal ?? undefined,
    lowerTdsCheckedOnPortal: stored?.lowerTdsCheckedOnPortal ?? undefined,
    vendorOrigin: stored?.vendorOrigin ?? undefined,
    vendorType: stored?.vendorType ?? undefined,
    purchaseOrg: stored?.purchaseOrg ?? undefined,
    paymentTerm: stored?.paymentTerm ?? undefined,
    withholdingTaxType: stored?.withholdingTaxType ?? undefined,
    legalForm: stored?.legalForm ?? undefined,
    ...officeEdits,
  };

  const approve = useMutation({
    mutationFn: () =>
      approveVendor(vendorId, {
        sapVendorCode: sapVendorCode.trim(),
        adminRemarks: adminRemarks.trim(),
        officeUse,
      }),
    onSuccess: async (result) => {
      setDecision(null);
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice(
        result.activationEmailSent
          ? {
              tone: "success",
              title: "Vendor approved",
              text: "The portal login is active and the activation link has been emailed.",
            }
          : {
              tone: "error",
              title: "Approved, but email not sent",
              text: "The vendor was approved. Use Resend activation link on the approval queue.",
            },
      );
    },
  });

  const reject = useMutation({
    mutationFn: () => rejectVendor(vendorId, { remarks: rejectionRemarks.trim() }),
    onSuccess: async () => {
      setDecision(null);
      setRejectionRemarks("");
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice({
        tone: "success",
        title: "Registration rejected",
        text: "The registration is closed. A new invitation to the same email reopens it.",
      });
    },
  });

  const sendBack = useMutation({
    mutationFn: () => sendBackVendor(vendorId, { remarks: rejectionRemarks.trim() }),
    onSuccess: async (result) => {
      setDecision(null);
      setRejectionRemarks("");
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice(
        result.emailSent
          ? {
              tone: "success",
              title: "Sent back for correction",
              text: "The vendor has been emailed your notes and can resubmit through their original link.",
            }
          : {
              tone: "error",
              title: "Sent back, but email not sent",
              text: "The registration is open for correction, but the vendor was not emailed. Let them know directly.",
            },
      );
    },
  });

  const resend = useMutation({
    mutationFn: () => resendActivation(vendorId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice(
        result.sent
          ? {
              tone: "success",
              title: "Activation link sent",
              text: "A fresh activation link has been emailed to the vendor.",
            }
          : {
              tone: "error",
              title: "Activation link not sent",
              text: "The email could not be delivered. Try again in a moment.",
            },
      );
    },
  });

  const suspend = useMutation({
    mutationFn: () => suspendVendor(vendorId, suspendReason.trim()),
    onSuccess: async () => {
      setSuspendReason("");
      setSuspendOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice({
        tone: "success",
        title: "Vendor suspended",
        text: "Sign-in and RFQ invitations are blocked until the vendor is reinstated.",
      });
    },
  });

  const reinstate = useMutation({
    mutationFn: () => reinstateVendor(vendorId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice({
        tone: "success",
        title: "Vendor reinstated",
        text: "The vendor can sign in and receive RFQs again.",
      });
    },
  });

  const saveOffice = useMutation({
    mutationFn: () => updateOfficeUse(vendorId, { sapVendorCode: sapVendorCode.trim(), officeUse }),
    onSuccess: async () => {
      setOfficeOpen(false);
      setOfficeEdits({});
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice({ tone: "success", title: "Office-use details saved", text: "The changes are recorded in the audit trail." });
    },
  });

  if (detail.isLoading) {
    return (
      <div className={enquiryPageClass(theme)}>
        <div
          className="enq-card flex items-center gap-2 px-5 py-4 text-[14px] text-slate-500"
          aria-busy="true"
        >
          <Spinner /> Loading registration
        </div>
      </div>
    );
  }

  if (detail.error) {
    const error = detail.error as ApiError;
    if (error.isForbidden) {
      return <ForbiddenNotice>Your account cannot view vendor registrations.</ForbiddenNotice>;
    }
    return (
      <div className={enquiryPageClass(theme)}>
        <Alert tone="error" title="Could not load this registration">
          {error.message}
        </Alert>
      </div>
    );
  }

  if (!detail.data) return null;

  const { vendor, missingDocuments, canApprove } = detail.data;
  const anyDecisionError = approve.error ?? sendBack.error ?? reject.error;
  const deciding = approve.isPending || sendBack.isPending || reject.isPending;

  const profile = insights.data?.profile;
  const cranes = fleet.data?.cranes ?? [];
  const location = [vendor.city, vendor.addressState?.name].filter(Boolean).join(", ");
  const primary = vendor.contacts.find((contact) => contact.isPrimary) ?? vendor.contacts[0];
  const tabs = [
    { value: "overview" as const, label: "Overview" },
    { value: "documents" as const, label: "Documents", count: vendor.documents.length },
    { value: "fleet" as const, label: "Fleet", count: cranes.length },
    { value: "activity" as const, label: "Activity", count: vendor.decisions.length },
  ];
  const officeUseFields = (
    <>
            <div>
              <p className="enq-label mb-2">For office use</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="enq-label">Vendor code</span>
                  <input
                    value={sapVendorCode}
                    onChange={(event) => setSapVendorCode(event.target.value)}
                    placeholder="e.g. 10004567"
                    className="field-input h-9 px-2 font-mono text-[14px]"
                  />
                  <span className="text-[13px] text-slate-500">Optional. Must be unique.</span>
                </label>
                {SAP_MASTER_LIST_KEYS.map((key) => {
                  const field = OFFICE_USE_FIELDS[key];
                  const value = (officeUse[field] as string | undefined) ?? "";
                  const onChange = (next: string) => setOfficeEdits((prev) => ({ ...prev, [field]: next }));
                  if (OFFICE_USE_TEXT.has(key)) {
                    return (
                      <label key={key} className="flex flex-col gap-1">
                        <span className="enq-label">{MASTER_LIST_LABELS[key]}</span>
                        <input value={value} onChange={(event) => onChange(event.target.value)} className="field-input h-9 px-2 text-[14px]" />
                      </label>
                    );
                  }
                  const options = masterLists.data?.[key] ?? [];
                  return (
                    <label key={key} className="flex flex-col gap-1">
                      <span className="enq-label">{MASTER_LIST_LABELS[key]}</span>
                      <select value={value} onChange={(event) => onChange(event.target.value)} className="field-input h-9 px-2 text-[14px]">
                        <option value="">Not set</option>
                        {value && !options.includes(value) ? <option value={value}>{value}</option> : null}
                        {options.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
              <div className="mt-4 flex flex-col gap-2">
                <label className="flex items-center gap-2 text-[14px] text-neutral-300">
                  <input
                    type="checkbox"
                    checked={officeUse.gstr1CheckedOnPortal === true}
                    onChange={(event) => setOfficeEdits((prev) => ({ ...prev, gstr1CheckedOnPortal: event.target.checked }))}
                  />
                  GSTR-1 filing checked on the GST portal
                </label>
                <label className="flex items-center gap-2 text-[14px] text-neutral-300">
                  <input
                    type="checkbox"
                    checked={officeUse.lowerTdsCheckedOnPortal === true}
                    onChange={(event) => setOfficeEdits((prev) => ({ ...prev, lowerTdsCheckedOnPortal: event.target.checked }))}
                  />
                  Lower TDS certificate checked on TRACES
                </label>
              </div>
            </div>
    </>
  );
  const documentPath = (docType: string) => `/vendors/${vendorId}/documents/${docType}`;
  const documentFailed = (error: unknown) =>
    showNotice({ tone: "error", title: "Could not open the document", text: (error as Error).message });

  /** Opens a document in a new tab; the tab is opened first so it is not blocked as a pop-up. */
  function openDocument(docType: string) {
    const tab = window.open("", "_blank");
    // Pop-ups blocked: fall back to a download rather than leaving the portal.
    if (!tab) return saveDocument(docType);
    void downloadDocument(documentPath(docType))
      .then(({ blob }) => {
        const url = URL.createObjectURL(blob);
        tab.location.href = url;
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      })
      .catch((error: unknown) => {
        tab.close();
        documentFailed(error);
      });
  }

  function saveDocument(docType: string) {
    void downloadDocument(documentPath(docType))
      .then(({ blob, fileName }) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
      })
      .catch(documentFailed);
  }

  const activeTab = tabs.some((entry) => entry.value === tab) ? tab : "overview";

  return (
    <div className={enquiryPageClass(theme, "enq-detail")}>
      {/* ---------------------------------------------------- header */}
      <header className="pb-4">
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <PageBackButton className="text-neutral-400 hover:text-white" />
          {canApprove ? (
            <div className="flex flex-wrap items-center gap-2">
              {vendor.onboardingStatus === "APPROVED" ? (
                <>
                  <button
                    type="button"
                    className="btn-secondary !py-1.5 !text-[14px]"
                    onClick={() => resend.mutate()}
                    disabled={resend.isPending}
                  >
                    {resend.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}
                    Resend activation
                  </button>
                  {vendor.suspendedAt ? (
                    <button
                      type="button"
                      className="btn-primary !py-1.5 !text-[14px]"
                      onClick={() => reinstate.mutate()}
                      disabled={reinstate.isPending}
                    >
                      {reinstate.isPending ? <Spinner /> : <RotateCcw className="size-4" aria-hidden />}
                      Reinstate
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary !py-1.5 !text-[14px]"
                      onClick={() => setSuspendOpen(true)}
                    >
                      <Ban className="size-4" aria-hidden />
                      Suspend
                    </button>
                  )}
                </>
              ) : null}
              {vendor.onboardingStatus === "SUBMITTED" ? (
                <>
                  <button
                    type="button"
                    className="btn-secondary !py-1.5 !text-[14px] text-red-500"
                    onClick={() => setDecision("reject")}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn-secondary !py-1.5 !text-[14px]"
                    onClick={() => setDecision("sendBack")}
                  >
                    <Undo2 className="size-4" aria-hidden />
                    Send back for correction
                  </button>
                  <button
                    type="button"
                    className="btn-primary !py-1.5 !text-[14px]"
                    onClick={() => setDecision("approve")}
                    disabled={missingDocuments.length > 0}
                    title={missingDocuments.length > 0 ? "Waiting on required documents" : undefined}
                  >
                    <ShieldCheck className="size-4" aria-hidden />
                    Review &amp; approve
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex w-full flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="font-mono text-[14px] tracking-[0.12em] text-slate-500 uppercase">Vendor</p>
            <h1 className="enq-serif mt-1 text-[32px] leading-tight font-semibold text-white">
              {vendor.name ?? "Name pending"}
            </h1>
            <p className="mt-1.5 text-[16px] text-slate-500">
              {[natureLabel(vendor.natureOfCompany), location, primary ? `${primary.name}` : null]
                .filter(Boolean)
                .join(" · ") || "Registration in progress"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={vendor.suspendedAt ? "red" : onboardingTone(vendor.onboardingStatus)}>
              {vendor.suspendedAt ? "Suspended" : onboardingLabel(vendor.onboardingStatus)}
            </StatusPill>
            <span className="font-mono text-[14px] text-slate-500">
              {vendor.sapVendorCode ? `Code ${vendor.sapVendorCode}` : "No vendor code"}
              {vendor.approvedAt ? ` · Approved ${shortDate(vendor.approvedAt)}` : ""}
            </span>
          </div>
        </div>
      </header>

      <div className="w-full space-y-4">
        {/* ---------------------------------------------------- notices */}
        {missingDocuments.length > 0 ? (
          <Alert tone="info" title="Required documents outstanding">
            {missingDocuments.map((docType) => DOCUMENT_LABELS[docType] ?? docType).join(", ")}. The
            registration cannot be approved until they are uploaded.
          </Alert>
        ) : null}
        {vendor.suspendedAt ? (
          <Alert tone="error" title={`Suspended on ${shortDate(vendor.suspendedAt)}`}>
            <p>This vendor cannot sign in or receive RFQs until reinstated.</p>
            {vendor.suspendReason ? <p className="mt-1 whitespace-pre-wrap">{vendor.suspendReason}</p> : null}
          </Alert>
        ) : null}
        {vendor.onboardingStatus === "CORRECTION_REQUESTED" && vendor.adminRemarks ? (
          <Alert tone="info" title="Sent back for correction">
            <p className="whitespace-pre-wrap">{vendor.adminRemarks}</p>
            <p className="mt-1 text-[13px] text-slate-500">
              Waiting for the vendor to correct and resubmit through their original invitation link.
            </p>
          </Alert>
        ) : null}
        {vendor.onboardingStatus === "REJECTED" && vendor.adminRemarks ? (
          <Alert title="Rejected">
            <p className="whitespace-pre-wrap">{vendor.adminRemarks}</p>
            <p className="mt-1 text-[13px] text-slate-500">
              This registration is closed. A new invitation to the same email reopens it.
            </p>
          </Alert>
        ) : null}
        {anyDecisionError ? (
          <Alert tone="error" title="That decision was not saved">
            {(anyDecisionError as Error).message}
          </Alert>
        ) : null}
        {suspend.isError ? (
          <Alert tone="error" title="Suspension failed">
            {(suspend.error as Error).message}
          </Alert>
        ) : null}
        {reinstate.isError ? (
          <Alert tone="error" title="Reinstatement failed">
            {(reinstate.error as Error).message}
          </Alert>
        ) : null}

        {/* ---------------------------------------------------- metrics */}
        {/* Only an approved vendor can have RFQs, quotes or cranes to count. */}
        {vendor.onboardingStatus === "APPROVED" ? (
        <div className="enq-card grid grid-cols-2 divide-ink-800 sm:grid-cols-3 lg:grid-cols-6 lg:divide-x">
          <Metric label="Cranes" value={fleet.isLoading ? "…" : String(cranes.length)} />
          <Metric label="RFQs received" value={profile ? String(profile.rfqsReceived) : "…"} />
          <Metric label="Quotations" value={profile ? String(profile.quotationsSubmitted) : "…"} />
          <Metric label="Awarded" value={profile ? String(profile.participation.awarded) : "…"} />
          <Metric label="Responsiveness" value={profile ? percent(profile.participation.responsivenessPct) : "…"} hint="Quoted ÷ invited" />
          <Metric label="Win ratio" value={profile ? percent(profile.participation.winPct) : "…"} hint="Awarded ÷ quoted" />
        </div>
        ) : null}

        {/* ---------------------------------------------------- tabs */}
        <div className="sticky top-[49px] z-20 -mx-1 bg-ink-950/95 px-1 backdrop-blur">
          <Tabs value={activeTab} onChange={setTab} label="Vendor sections" idPrefix="vendor-tab" tabs={tabs} />
        </div>

        {activeTab === "overview" ? (
          <div role="tabpanel" id="vendor-tab-panel-overview" aria-labelledby="vendor-tab-overview" className="grid gap-4 lg:grid-cols-2">
            <Panel title="Company">
              <Facts>
                <Fact label="Name as per PAN / GST" value={vendor.name} span />
                <Fact label="Nature of company" value={natureLabel(vendor.natureOfCompany)} />
                <Fact label="Telephone" value={vendor.telephone} mono />
                <Fact label="Email" value={vendor.email} span />
                <Fact
                  label="Address"
                  span
                  value={[
                    [vendor.houseNumber, vendor.street].filter(Boolean).join(" "),
                    [vendor.city, vendor.district, vendor.addressState?.name, vendor.pincode].filter(Boolean).join(" "),
                    vendor.country,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                />
              </Facts>
            </Panel>

            <Panel title="Tax & registration">
              <Facts>
                <Fact label="PAN" value={vendor.pan} mono />
                <Fact label="TAN" value={vendor.tan} mono />
                <Fact label="GSTIN" value={vendor.gstRegistered === false ? "Not registered" : vendor.gstn} mono={vendor.gstRegistered !== false} />
                <Fact label="CIN" value={vendor.cin} mono />
                {vendor.gstRegistered ? (
                  <>
                    <Fact label="GST registration type" value={titleWords(vendor.gstRegistrationType)} />
                    <Fact label="GSTR-1 frequency" value={titleWords(vendor.gstr1FilingFrequency)} />
                  </>
                ) : null}
                <Fact label="MSME" value={vendor.msmeRegistered ? vendor.msmeRegNo : vendor.msmeRegistered === false ? "Not registered" : null} mono={Boolean(vendor.msmeRegistered)} />
                {vendor.msmeExemptionDate ? <Fact label="MSME exemption date" value={shortDate(vendor.msmeExemptionDate)} /> : null}
                <Fact label="Lower TDS deduction" value={yesNo(vendor.tdsLowerDeduction)} />
                {vendor.tdsLowerDeduction ? (
                  <>
                    <Fact label="TDS certificate" value={vendor.tdsCertificateNo} mono />
                    <Fact label="TDS rate" value={vendor.tdsRatePercent == null ? "" : `${Number(vendor.tdsRatePercent)}%`} />
                    <Fact label="Valid" value={[shortDate(vendor.tdsValidFrom), shortDate(vendor.tdsValidTo)].join(" – ")} />
                    <Fact label="Exemption amount" value={vendor.tdsExemptionAmount == null ? "" : `₹${Number(vendor.tdsExemptionAmount).toLocaleString("en-IN")}`} />
                  </>
                ) : null}
              </Facts>
            </Panel>

            <Panel title="Sales person / contacts" count={vendor.contacts.length}>
              {vendor.contacts.length === 0 ? (
                <p className="text-[14px] text-slate-500">No contacts on record.</p>
              ) : (
                <ul className="divide-y divide-ink-800">
                  {vendor.contacts.map((contact, index) => (
                    <li key={`${contact.email}-${index}`} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink-800 text-[13px] font-semibold text-neutral-300">
                        {initials(contact.name)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-[15px] font-medium text-white">{contact.name}</p>
                          {contact.isPrimary ? <Badge tone="blue">Primary</Badge> : null}
                        </div>
                        <p className="enq-value-mono truncate text-[13px]">{contact.email || "—"}</p>
                      </div>
                      <p className="enq-value-mono shrink-0 text-[13px]">{contact.mobile || "—"}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            {vendor.bankVisible ? (
              <Panel title="Bank details" description="Decrypted for your review. Never shown to sales users.">
                <Facts>
                  <Fact label="Account holder" value={vendor.bankAccountHolderName} span />
                  <Fact label="Bank" value={vendor.bankName} />
                  <Fact label="Branch" value={vendor.bankBranch} />
                  <Fact label="Account type" value={titleWords(vendor.bankAccountType)} />
                  <Fact label="Account number" value={vendor.bankAccountNo} mono />
                  <Fact label="IFSC" value={vendor.bankIfsc} mono />
                  <Fact label="MICR" value={vendor.bankMicr} mono />
                  <Fact label="IBAN" value={vendor.bankIban} mono />
                  <Fact label="SWIFT" value={vendor.bankSwift} mono />
                </Facts>
              </Panel>
            ) : null}

            <Panel title="Declaration">
              <Facts>
                <Fact label="Code of conduct" value={vendor.codeOfConductAccepted ? "Accepted" : "Not accepted"} />
                <Fact label="Date" value={shortDate(vendor.declarationDate)} />
                <Fact label="Declared by" value={vendor.declarationName} />
                <Fact label="Designation" value={vendor.declarationDesignation} />
              </Facts>
            </Panel>

            {canApprove ? (
              <Panel
                title="For office use"
                className="lg:col-span-2"
                actions={
                  vendor.onboardingStatus === "APPROVED" ? (
                    <button
                      type="button"
                      className="btn-secondary !py-1.5 !text-[14px]"
                      onClick={() => {
                        setSapVendorCode(vendor.sapVendorCode ?? "");
                        setOfficeEdits({});
                        saveOffice.reset();
                        setOfficeOpen(true);
                      }}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                      Edit
                    </button>
                  ) : null
                }
              >
                <Facts cols={3}>
                  <Fact label="Vendor code" value={vendor.sapVendorCode} mono />
                  {SAP_MASTER_LIST_KEYS.map((key) => (
                    <Fact key={key} label={MASTER_LIST_LABELS[key]} value={vendor[OFFICE_USE_FIELDS[key]] as string | null} />
                  ))}
                  <Fact label="GSTR-1 checked on GST portal" value={yesNo(vendor.gstr1CheckedOnPortal)} />
                  <Fact label="Lower TDS checked on TRACES" value={yesNo(vendor.lowerTdsCheckedOnPortal)} />
                </Facts>
                {vendor.onboardingStatus === "SUBMITTED" ? (
                  <p className="mt-3 text-[13px] text-slate-500">Filled in when you approve the registration.</p>
                ) : null}
              </Panel>
            ) : null}
          </div>
        ) : null}

        {activeTab === "fleet" ? (
          <div role="tabpanel" id="vendor-tab-panel-fleet" aria-labelledby="vendor-tab-fleet">
            <Panel
              title="Fleet"
              description="Changes made here are recorded as made on the vendor's behalf."
              actions={
                vendor.onboardingStatus === "APPROVED" ? (
                  <>
                    <BulkCraneUpload vendorId={vendorId} vendorName={vendor.name ?? "this vendor"} />
                    <BulkLoadCharts vendorId={vendorId} cranes={cranes} />
                    <Link to="/app/fleet/new" search={{ vendorId, duplicate: undefined }} className="btn-primary !py-1.5 !text-[14px]">
                      <Plus className="size-4" aria-hidden />
                      Add crane
                    </Link>
                  </>
                ) : null
              }
            >
              {fleet.isError ? (
                <Alert tone="error" title="Could not load this vendor's fleet">
                  {(fleet.error as Error).message}
                </Alert>
              ) : fleet.isLoading ? (
                <p className="flex items-center gap-2 text-[14px] text-slate-500" aria-busy="true">
                  <Spinner /> Loading cranes
                </p>
              ) : cranes.length === 0 ? (
                <p className="text-[14px] text-slate-500">No cranes on record for this vendor.</p>
              ) : (
                <ul className="-mx-5 divide-y divide-ink-800 sm:-mx-6">
                  {cranes.map((crane) => (
                    <li key={crane.id} className="group flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 transition-colors hover:bg-ink-800/40 sm:px-6">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/app/cranes/$craneId"
                            params={{ craneId: crane.id }}
                            className="font-mono text-[15px] font-medium text-white tabular-nums hover:text-accent-400"
                          >
                            {crane.serialRegistrationNo}
                          </Link>
                          <StatusPill tone={craneStatusPillTone(crane.currentStatus)}>
                            {craneStatusLabel(crane.currentStatus)}
                          </StatusPill>
                          {!crane.isActive ? <Badge tone="neutral">Deactivated</Badge> : null}
                        </div>
                        <p className="mt-0.5 text-[14px] text-neutral-400">
                          {crane.make} {crane.model} · {crane.capacityT} t · {crane.currentLocation}
                        </p>
                      </div>
                      <span className="text-[13px] text-slate-500">Confirmed {shortDate(crane.statusUpdatedAt)}</span>
                      <div className="flex items-center gap-1">
                        <Link
                          to="/app/fleet/$craneId/edit"
                          params={{ craneId: crane.id }}
                          search={{ vendorId }}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[14px] font-medium text-neutral-400 transition-colors hover:bg-ink-800 hover:text-white"
                        >
                          <Pencil className="size-3.5" aria-hidden />
                          Edit
                        </Link>
                        <Link
                          to="/app/cranes/$craneId"
                          params={{ craneId: crane.id }}
                          aria-label={`Open ${crane.serialRegistrationNo}`}
                          className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-ink-800 hover:text-white"
                        >
                          <ArrowRight className="size-4" aria-hidden />
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        ) : null}

        {activeTab === "documents" ? (
          <div role="tabpanel" id="vendor-tab-panel-documents" aria-labelledby="vendor-tab-documents">
            <Panel title="Documents">
              {vendor.documents.length === 0 ? (
                <p className="text-[14px] text-slate-500">Nothing uploaded yet.</p>
              ) : (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {vendor.documents.map((doc) => (
                    <li
                      key={`${doc.docType}-${doc.uploadedAt}`}
                      className="group flex items-center gap-1 rounded-xl border border-ink-800 bg-ink-900 pr-2 transition-colors hover:border-ink-700 hover:bg-ink-800/40"
                    >
                      <button
                        type="button"
                        disabled={!canApprove}
                        title={canApprove ? "Open document" : undefined}
                        onClick={() => openDocument(doc.docType)}
                        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left disabled:cursor-default"
                      >
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ink-800 text-neutral-400">
                          <FileText className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-white group-hover:text-accent-400">
                            {doc.label ?? DOCUMENT_LABELS[doc.docType] ?? doc.docType}
                          </span>
                          <span className="block truncate text-[13px] text-slate-500">
                            {doc.fileName} · {shortDate(doc.uploadedAt)}
                          </span>
                        </span>
                      </button>
                      {canApprove ? (
                        <button
                          type="button"
                          aria-label={`Download ${doc.fileName}`}
                          title="Download"
                          className="rounded-md p-1.5 text-neutral-400 transition-colors hover:bg-ink-800 hover:text-white"
                          onClick={() => saveDocument(doc.docType)}
                        >
                          <Download className="size-4" aria-hidden />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        ) : null}


        {activeTab === "activity" ? (
          <div role="tabpanel" id="vendor-tab-panel-activity" aria-labelledby="vendor-tab-activity">
            <Panel title="Decision history">
              {vendor.decisions.length === 0 ? (
                <p className="text-[14px] text-slate-500">No decisions recorded yet.</p>
              ) : (
                <ol className="space-y-4">
                  {vendor.decisions.map((item) => (
                    <li key={item.id} className="relative pl-5">
                      <span
                        className={cn(
                          "absolute top-1.5 left-0 size-2 rounded-full",
                          item.outcome === "APPROVED"
                            ? "bg-emerald-500"
                            : item.outcome === "CORRECTION_REQUESTED"
                              ? "bg-blue-500"
                              : "bg-red-500",
                        )}
                        aria-hidden
                      />
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Badge tone={item.outcome === "APPROVED" ? "emerald" : item.outcome === "CORRECTION_REQUESTED" ? "blue" : "red"}>
                          {item.outcome === "CORRECTION_REQUESTED" ? "Sent back" : titleWords(item.outcome)}
                        </Badge>
                        <span className="text-[13px] text-slate-500">
                          {dateTime(item.createdAt)} · {item.decidedBy?.fullName ?? item.decidedBy?.email ?? "Unknown"}
                        </span>
                      </div>
                      {item.remarks ? (
                        <p className="mt-1 text-[14px] leading-6 whitespace-pre-wrap text-neutral-300">{item.remarks}</p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </div>
        ) : null}
      </div>

      {decision === "approve" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Approve registration"
          description="Approving creates the vendor's portal login and emails an activation link. It cannot be undone here."
          className="sm:max-w-[720px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary !py-1.5 !text-[14px]" onClick={() => setDecision(null)} disabled={deciding}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[14px]"
                onClick={() => approve.mutate()}
                disabled={deciding || missingDocuments.length > 0}
              >
                {approve.isPending ? <Spinner /> : null}
                Confirm approval
              </button>
            </div>
          }
        >
          <div className="space-y-5">
            {officeUseFields}
            <label className="flex flex-col gap-1">
              <span className="enq-label">Remarks</span>
              <textarea
                value={adminRemarks}
                onChange={(event) => setAdminRemarks(event.target.value)}
                rows={3}
                placeholder="e.g. Verified against the cheque and PAN."
                className="field-input px-2 py-2 text-[14px]"
              />
              <span className="text-[13px] text-slate-500">Optional. Kept in the history.</span>
            </label>
          </div>
        </Dialog>
      ) : null}

      {officeOpen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setOfficeOpen(false);
          }}
          title="Edit office-use details"
          description="Changes are saved to the vendor record and recorded in the audit trail."
          className="sm:max-w-[720px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary !py-1.5 !text-[14px]" onClick={() => setOfficeOpen(false)} disabled={saveOffice.isPending}>
                Cancel
              </button>
              <button type="button" className="btn-primary !py-1.5 !text-[14px]" onClick={() => saveOffice.mutate()} disabled={saveOffice.isPending}>
                {saveOffice.isPending ? <Spinner /> : null}
                Save changes
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            {saveOffice.isError ? (
              <Alert tone="error" title="Not saved">
                {(saveOffice.error as Error).message}
              </Alert>
            ) : null}
            {officeUseFields}
          </div>
        </Dialog>
      ) : null}

      {decision === "reject" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Reject registration"
          description="This is final: the registration is closed and the vendor cannot resubmit. To have something fixed instead, use Send back for correction."
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[14px]"
                onClick={() => setDecision(null)}
                disabled={deciding}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[14px]"
                onClick={() => reject.mutate()}
                disabled={deciding || rejectionRemarks.trim() === ""}
              >
                {reject.isPending ? <Spinner /> : null}
                Confirm rejection
              </button>
            </div>
          }
        >
          <label className="flex flex-col gap-1">
            <span className="enq-label">Reason for rejection</span>
            <textarea
              value={rejectionRemarks}
              onChange={(event) => setRejectionRemarks(event.target.value)}
              rows={4}
              placeholder="e.g. We are not onboarding vendors in this category at present."
              className="field-input px-2 py-2 text-[14px]"
            />
            <span className="text-[13px] text-slate-500">Required. Emailed to the vendor.</span>
          </label>
        </Dialog>
      ) : null}

      {decision === "sendBack" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Send back for correction"
          description="The vendor is emailed your notes, corrects the form through their original link and resubmits it for review."
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary !py-1.5 !text-[14px]" onClick={() => setDecision(null)} disabled={deciding}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[14px]"
                onClick={() => sendBack.mutate()}
                disabled={deciding || rejectionRemarks.trim() === ""}
              >
                {sendBack.isPending ? <Spinner /> : null}
                Send back
              </button>
            </div>
          }
        >
          <label className="flex flex-col gap-1">
            <span className="enq-label">What needs correcting</span>
            <textarea
              value={rejectionRemarks}
              onChange={(event) => setRejectionRemarks(event.target.value)}
              rows={5}
              placeholder={"e.g.\n- The bank branch does not match the cancelled cheque.\n- Please upload a clearer PAN copy."}
              className="field-input px-2 py-2 text-[14px]"
            />
            <span className="text-[13px] text-slate-500">Required. Emailed to the vendor, so write it for them to read.</span>
          </label>
        </Dialog>
      ) : null}

      <Dialog
        open={suspendOpen}
        onOpenChange={(open) => {
          if (!open) setSuspendOpen(false);
        }}
        title="Suspend vendor"
        description="They cannot sign in or receive RFQs until reinstated."
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary !py-1.5 !text-[14px]"
              onClick={() => setSuspendOpen(false)}
              disabled={suspend.isPending}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[14px]"
              onClick={() => suspend.mutate()}
              disabled={suspend.isPending}
            >
              {suspend.isPending ? <Spinner /> : null}
              Confirm suspension
            </button>
          </div>
        }
      >
        <label className="flex flex-col gap-1">
          <span className="enq-label">Reason</span>
          <textarea
            value={suspendReason}
            onChange={(event) => setSuspendReason(event.target.value)}
            rows={3}
            className="field-input px-2 py-2 text-[14px]"
          />
          <span className="text-[13px] text-slate-500">
            Optional. Recorded in the audit trail and shown while suspended.
          </span>
        </label>
      </Dialog>
    </div>
  );
}

/** A titled card for one group of details. */
function Panel({
  title,
  description,
  count,
  actions,
  className,
  children,
}: {
  title: string;
  description?: string;
  count?: number;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("enq-card px-5 py-4 sm:px-6", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-white">
            {title}
            {typeof count === "number" ? (
              <span className="font-mono text-[13px] font-normal text-slate-500 tabular-nums">{count}</span>
            ) : null}
          </h2>
          {description ? <p className="mt-0.5 text-[13px] text-slate-500">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Facts({ cols = 2, children }: { cols?: 2 | 3; children: ReactNode }) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-4 sm:grid-cols-2", cols === 3 && "lg:grid-cols-3")}>{children}</dl>
  );
}

function Fact({
  label,
  value,
  mono,
  span,
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  span?: boolean;
}) {
  const empty = !value || !value.trim() || value === "—";
  return (
    <div className={cn("min-w-0", span && "sm:col-span-2")}>
      <dt className="enq-label">{label}</dt>
      <dd
        className={cn(
          "mt-1 text-[14px] break-words",
          empty ? "text-slate-500" : "enq-value",
          mono && !empty && "enq-value-mono text-[13px]",
        )}
      >
        {empty ? "—" : value}
      </dd>
    </div>
  );
}

/** One figure in the metrics strip under the header. */
function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 px-5 py-3.5">
      <p className="enq-label truncate">{label}</p>
      <p className="enq-value mt-1 text-[22px] font-semibold tabular-nums">{value}</p>
      {hint ? <p className="mt-0.5 truncate text-[12px] text-slate-500">{hint}</p> : null}
    </div>
  );
}

function natureLabel(value: string | null | undefined): string {
  switch (value) {
    case "COMPANY":
      return "Company";
    case "PRIVATE_LTD":
      return "Private limited";
    case "PARTNERSHIP":
      return "Partnership";
    case "PROPRIETORSHIP":
      return "Proprietorship";
    default:
      return titleWords(value);
  }
}

function percent(value: number | null): string {
  return value === null ? "—" : `${value}%`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

function onboardingLabel(status: string): string {
  switch (status) {
    case "DRAFT":
      return "In progress";
    case "SUBMITTED":
      return "Awaiting review";
    case "CORRECTION_REQUESTED":
      return "Correction requested";
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected";
    case "SUSPENDED":
      return "Suspended";
    default:
      return titleWords(status);
  }
}

function onboardingTone(status: string): StatusPillTone {
  switch (status) {
    case "SUBMITTED":
      return "amber";
    case "CORRECTION_REQUESTED":
      return "blue";
    case "APPROVED":
      return "emerald";
    case "REJECTED":
    case "SUSPENDED":
      return "red";
    default:
      return "neutral";
  }
}

function yesNo(value: boolean | null | undefined): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return "—";
}

function titleWords(value: string | null | undefined): string {
  if (!value) return "";
  return value.replaceAll("_", " ").toLowerCase();
}

function shortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function dateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

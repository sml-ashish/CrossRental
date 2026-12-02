import { useState, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Download, Pencil, Plus, Send, ShieldCheck } from "lucide-react";
import {
  approveVendor,
  DOCUMENT_LABELS,
  downloadDocument,
  loadVendorDetail,
  rejectVendor,
  resendActivation,
} from "@/lib/onboarding";
import { listCranes } from "@/lib/fleet";
import { craneStatusLabel, craneStatusPillTone } from "@/lib/craneStatus";
import { getVendorInsights } from "@/lib/vendorInsights";
import { reinstateVendor, suspendVendor } from "@/lib/admin";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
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

const FACILITY_OPTIONS = [
  { value: "ADEQUATE", label: "Adequate" },
  { value: "NOT_ADEQUATE", label: "Not adequate" },
  { value: "NEEDS_IMPROVEMENT", label: "Needs improvement" },
] as const;

const MANPOWER_OPTIONS = [
  { value: "ADEQUATE", label: "Adequate" },
  { value: "NOT_ADEQUATE", label: "Not adequate" },
] as const;

type Notice = { tone: "success" | "error"; title: string; text: string };

export function VendorDetailPage() {
  const { theme } = useTheme();
  const { vendorId } = useParams({ from: "/app/vendors/$vendorId" });

  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [sapVendorCode, setSapVendorCode] = useState("");
  const [adminRemarks, setAdminRemarks] = useState("");
  const [rejectionRemarks, setRejectionRemarks] = useState("");
  const [facilityStatus, setFacilityStatus] = useState("");
  const [manpowerStatus, setManpowerStatus] = useState("");
  const [improvementRequirement, setImprovementRequirement] = useState("");
  const [improvementPeriod, setImprovementPeriod] = useState("");
  const [suspendReason, setSuspendReason] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);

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

  const officeUse = {
    facilityStatus,
    manpowerStatus,
    improvementRequirement,
    improvementPeriod,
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
      setNotice(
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
      setNotice({
        tone: "success",
        title: "Registration rejected",
        text: "The vendor can correct and resubmit through the original invitation link.",
      });
    },
  });

  const resend = useMutation({
    mutationFn: () => resendActivation(vendorId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      setNotice(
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
      setNotice({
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
      setNotice({
        tone: "success",
        title: "Vendor reinstated",
        text: "The vendor can sign in and receive RFQs again.",
      });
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
  const anyDecisionError = approve.error ?? reject.error;
  const deciding = approve.isPending || reject.isPending;

  return (
    <div className={enquiryPageClass(theme)}>
      <section className="enq-card">
        <header className="border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-4 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                {vendor.name ?? "Name pending"}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>
                  {onboardingLabel(vendor.onboardingStatus)}
                </StatusPill>
                {vendor.sapVendorCode ? (
                  <span className="enq-value-mono text-[14px]">
                    Vendor code {vendor.sapVendorCode}
                  </span>
                ) : (
                  <span className="text-[14px] text-slate-500">No vendor code assigned</span>
                )}
                {vendor.approvedAt ? (
                  <span className="text-[14px] text-slate-500">
                    Approved {shortDate(vendor.approvedAt)}
                  </span>
                ) : null}
              </div>
            </div>

            {canApprove && vendor.onboardingStatus === "APPROVED" ? (
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[14px]"
                onClick={() => resend.mutate()}
                disabled={resend.isPending}
              >
                {resend.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}
                Resend activation link
              </button>
            ) : null}
          </div>
        </header>

        {notice ? (
          <div className="border-b border-ink-800 px-5 py-3 sm:px-6">
            <Alert tone={notice.tone} title={notice.title}>
              {notice.text}
            </Alert>
          </div>
        ) : null}

        {missingDocuments.length > 0 ||
        (vendor.onboardingStatus === "REJECTED" && vendor.adminRemarks) ||
        anyDecisionError ||
        suspend.isError ||
        reinstate.isError ? (
          <div className="space-y-3 border-b border-ink-800 px-5 py-4 sm:px-6">
            {missingDocuments.length > 0 ? (
              <Alert tone="info" title="Required documents outstanding">
                {missingDocuments.map((docType) => DOCUMENT_LABELS[docType] ?? docType).join(", ")}.
                The registration cannot be approved until all three are uploaded.
              </Alert>
            ) : null}
            {vendor.onboardingStatus === "REJECTED" && vendor.adminRemarks ? (
              <Alert title="Rejected">
                <p className="whitespace-pre-wrap">{vendor.adminRemarks}</p>
                <p className="mt-1 text-[13px] text-slate-500">
                  The vendor can correct and resubmit through the original invitation link.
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
          </div>
        ) : null}

        <WorkspaceSection title="Company">
          <Facts>
            <Fact label="Legal name" value={vendor.name} />
            <Fact label="Nature of company" value={vendor.natureOfCompany} />
            <Fact label="Email" value={vendor.email} />
            <Fact label="Telephone" value={vendor.telephone} />
            <Fact label="Fax" value={vendor.fax} />
            <Fact label="Weekly off" value={vendor.weeklyOffDays} />
            <Fact label="Company size" value={vendor.companySize} />
            <Fact
              label="Address"
              span
              value={[
                vendor.addressLine1,
                vendor.addressLine2,
                [vendor.city, vendor.district, vendor.addressState?.name, vendor.pincode]
                  .filter(Boolean)
                  .join(" "),
              ]
                .filter(Boolean)
                .join(", ")}
            />
            <Fact label="Operating regions" value={vendor.operatingRegions.join(", ")} />
          </Facts>
        </WorkspaceSection>

        <WorkspaceSection title="Registration">
          <Facts>
            <Fact label="PAN" value={vendor.pan} mono />
            <Fact label="TAN" value={vendor.tan} mono />
            <Fact label="CIN" value={vendor.cin} mono />
            <Fact label="GST registered" value={yesNo(vendor.gstRegistered)} />
            <Fact label="GSTIN" value={vendor.gstn} mono />
            <Fact label="GST registration type" value={titleWords(vendor.gstRegistrationType)} />
            <Fact label="GSTR-1 frequency" value={vendor.gstr1FilingFrequency} />
            <Fact label="MSME registered" value={yesNo(vendor.msmeRegistered)} />
            <Fact
              label="MSME category / reg. no."
              value={[vendor.msmeCategory, vendor.msmeRegNo].filter(Boolean).join(" · ")}
            />
            <Fact label="MSME exemption date" value={shortDate(vendor.msmeExemptionDate)} />
            <Fact label="Lower TDS deduction" value={yesNo(vendor.tdsLowerDeduction)} />
            {vendor.tdsLowerDeduction ? (
              <>
                <Fact
                  label="TDS certificate"
                  value={[vendor.tdsCertificateNo, vendor.tdsValidFrom, vendor.tdsValidTo]
                    .filter(Boolean)
                    .join(" · ")}
                />
                <Fact
                  label="TDS section / rate"
                  value={[
                    vendor.tdsSection,
                    vendor.tdsRatePercent === 0
                      ? "0%"
                      : vendor.tdsRatePercent
                        ? `${vendor.tdsRatePercent}%`
                        : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              </>
            ) : null}
            <Fact
              label="Government registration"
              value={
                vendor.govtRegistrationType
                  ? `${vendor.govtRegistrationType} ${vendor.govtRegistrationNo ?? ""}`.trim()
                  : ""
              }
            />
            <Fact label="Fleet summary" value={vendor.fleetSummary} />
          </Facts>
        </WorkspaceSection>

        <WorkspaceSection title="Contacts">
          {vendor.contacts.length === 0 ? (
            <p className="text-[14px] text-slate-500">No contacts on record.</p>
          ) : (
            <ul className="divide-y divide-ink-800">
              {vendor.contacts.map((contact, index) => (
                <li
                  key={`${contact.email}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[15px] font-medium text-white">{contact.name}</p>
                      {contact.isPrimary ? <Badge tone="blue">Primary</Badge> : null}
                      {contact.receivesRfqs ? <Badge tone="emerald">Receives RFQs</Badge> : null}
                    </div>
                    <p className="enq-value-mono mt-0.5 text-[13px]">{contact.email || "—"}</p>
                  </div>
                  <p className="enq-value-mono text-[14px]">{contact.mobile || "—"}</p>
                </li>
              ))}
            </ul>
          )}
        </WorkspaceSection>

        <WorkspaceSection
          title="Participation"
          description="From RFQ invitations only — invitations, quotes and awards. Not a performance score."
        >
          {insights.isPending ? (
            <p className="flex items-center gap-2 text-[14px] text-slate-500" aria-busy="true">
              <Spinner /> Loading participation
            </p>
          ) : insights.isError ? (
            <Alert tone="error" title="Could not load participation">
              {(insights.error as Error).message}
            </Alert>
          ) : (
            <Facts>
              <Fact
                label="RFQs received"
                value={String(insights.data.profile.rfqsReceived)}
                mono
              />
              <Fact
                label="Quotations submitted"
                value={String(insights.data.profile.quotationsSubmitted)}
                mono
              />
              <Fact
                label="Invitations"
                value={String(insights.data.profile.participation.invitations)}
                mono
              />
              <Fact
                label="Quoted"
                value={String(insights.data.profile.participation.quoted)}
                mono
              />
              <Fact
                label="Awarded"
                value={String(insights.data.profile.participation.awarded)}
                mono
              />
              <Fact
                label="Responsiveness"
                value={
                  insights.data.profile.participation.responsivenessPct === null
                    ? "—"
                    : `${insights.data.profile.participation.responsivenessPct}%`
                }
                mono
              />
              <Fact
                label="Win ratio"
                value={
                  insights.data.profile.participation.winPct === null
                    ? "—"
                    : `${insights.data.profile.participation.winPct}%`
                }
                mono
              />
              <Fact
                label="Categories"
                value={insights.data.profile.categories.map((category) => category.name).join(", ")}
              />
            </Facts>
          )}
        </WorkspaceSection>

        <WorkspaceSection
          title="Fleet"
          description="Maintain this vendor's cranes here. Changes are recorded as made on the vendor's behalf."
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[14px] text-slate-500">
              {fleet.isLoading
                ? "Loading cranes…"
                : `${fleet.data?.cranes.length ?? 0} crane${
                    (fleet.data?.cranes.length ?? 0) === 1 ? "" : "s"
                  }`}
            </p>
            {vendor.onboardingStatus === "APPROVED" ? (
              <div className="flex flex-wrap items-center gap-2">
                <BulkCraneUpload vendorId={vendorId} vendorName={vendor.name ?? "this vendor"} />
                <BulkLoadCharts vendorId={vendorId} cranes={fleet.data?.cranes ?? []} />
                <Link
                  to="/app/fleet/new"
                  search={{ vendorId, duplicate: undefined }}
                  className="btn-secondary !py-1.5 !text-[14px]"
                >
                  <Plus className="size-4" aria-hidden />
                  Add crane
                </Link>
              </div>
            ) : null}
          </div>

          {fleet.isError ? (
            <Alert tone="error" title="Could not load this vendor's fleet">
              {(fleet.error as Error).message}
            </Alert>
          ) : !fleet.isLoading && (fleet.data?.cranes.length ?? 0) === 0 ? (
            <p className="text-[14px] text-slate-500">No cranes on record for this vendor.</p>
          ) : (
            <ul className="divide-y divide-ink-800">
              {fleet.data?.cranes.map((crane) => (
                <li
                  key={crane.id}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[15px] font-medium text-white tabular-nums">
                        {crane.serialRegistrationNo}
                      </span>
                      <StatusPill tone={craneStatusPillTone(crane.currentStatus)}>
                        {craneStatusLabel(crane.currentStatus)}
                      </StatusPill>
                      {!crane.isActive ? <Badge tone="neutral">Deactivated</Badge> : null}
                    </div>
                    <p className="mt-1 text-[14px] text-slate-300">
                      {crane.make} {crane.model} · {crane.capacityT}T · {crane.currentLocation}
                    </p>
                    <p className="mt-0.5 text-[13px] text-slate-500">
                      Data last confirmed {shortDate(crane.statusUpdatedAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/app/cranes/$craneId"
                      params={{ craneId: crane.id }}
                      className="inline-flex items-center gap-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500"
                    >
                      Detail
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                    <Link
                      to="/app/fleet/$craneId/edit"
                      params={{ craneId: crane.id }}
                      search={{ vendorId }}
                      className="inline-flex items-center gap-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500"
                    >
                      <Pencil className="size-3.5" aria-hidden />
                      Edit
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </WorkspaceSection>

        {vendor.bankVisible ? (
          <WorkspaceSection
            title="Bank details"
            description="Decrypted for your review. Never shown to sales users."
          >
            <Facts>
              <Fact label="Account holder" value={vendor.bankAccountHolderName} />
              <Fact label="Bank" value={vendor.bankName} />
              <Fact label="Branch" value={vendor.bankBranch} />
              <Fact label="Account type" value={vendor.bankAccountType} />
              <Fact label="Account number" value={vendor.bankAccountNo} mono />
              <Fact label="IFSC" value={vendor.bankIfsc} mono />
              <Fact label="MICR" value={vendor.bankMicr} mono />
              <Fact label="IBAN" value={vendor.bankIban} mono />
              <Fact label="SWIFT" value={vendor.bankSwift} mono />
            </Facts>
          </WorkspaceSection>
        ) : null}

        {vendor.communicationNotes ? (
          <WorkspaceSection title="Communication preferences">
            <p className="text-[14px] leading-6 whitespace-pre-wrap text-slate-300">
              {vendor.communicationNotes}
            </p>
          </WorkspaceSection>
        ) : null}

        <WorkspaceSection title="Documents">
          {vendor.documents.length === 0 ? (
            <p className="text-[14px] text-slate-500">Nothing uploaded yet.</p>
          ) : (
            <ul className="divide-y divide-ink-800">
              {vendor.documents.map((doc) => (
                <li
                  key={`${doc.docType}-${doc.uploadedAt}`}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-white">
                      {doc.label ?? DOCUMENT_LABELS[doc.docType] ?? doc.docType}
                    </p>
                    <p className="enq-value-mono mt-0.5 text-[13px]">
                      {doc.fileName} · {shortDate(doc.uploadedAt)}
                    </p>
                  </div>
                  {canApprove ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500"
                      onClick={() =>
                        void downloadDocument(
                          `/vendors/${vendorId}/documents/${doc.docType}`,
                        ).then(({ blob, fileName }) => {
                          const url = URL.createObjectURL(blob);
                          const link = document.createElement("a");
                          link.href = url;
                          link.download = fileName;
                          link.click();
                          URL.revokeObjectURL(url);
                        })
                      }
                    >
                      <Download className="size-3.5" aria-hidden />
                      Download
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </WorkspaceSection>

        <WorkspaceSection title="Declaration">
          <Facts>
            <Fact
              label="Code of conduct"
              value={vendor.codeOfConductAccepted ? "Accepted" : "Not accepted"}
            />
            <Fact label="Declared by" value={vendor.declarationName} />
            <Fact label="Designation" value={vendor.declarationDesignation} />
            <Fact label="Date" value={shortDate(vendor.declarationDate)} />
          </Facts>
        </WorkspaceSection>

        <WorkspaceSection title="History">
          {vendor.decisions.length === 0 ? (
            <p className="text-[14px] text-slate-500">No decisions recorded yet.</p>
          ) : (
            <ol className="border-l border-ink-800 pl-4">
              {vendor.decisions.map((item) => (
                <li key={item.id} className="relative pb-4 last:pb-0">
                  <span
                    className={cn(
                      "absolute -left-[21px] top-1.5 size-2 rounded-full ring-2 ring-ink-850",
                      item.outcome === "APPROVED" ? "bg-emerald-500" : "bg-red-500",
                    )}
                    aria-hidden
                  />
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge tone={item.outcome === "APPROVED" ? "emerald" : "red"}>
                      {item.outcome}
                    </Badge>
                    <span className="text-[13px] text-slate-500">
                      {dateTime(item.createdAt)} ·{" "}
                      {item.decidedBy?.fullName ?? item.decidedBy?.email ?? "Unknown"}
                    </span>
                  </div>
                  {item.remarks ? (
                    <p className="mt-1 text-[14px] leading-6 whitespace-pre-wrap text-slate-300">
                      {item.remarks}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </WorkspaceSection>

        {canApprove ? (
          <WorkspaceSection
            title="Review assessment"
            description="Saved with the decision and kept in SML's records."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="enq-label">Facility status</span>
                <select
                  value={facilityStatus}
                  onChange={(event) => setFacilityStatus(event.target.value)}
                  className="field-input h-9 px-2 text-[14px]"
                >
                  <option value="">Not reviewed</option>
                  {FACILITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="enq-label">Manpower status</span>
                <select
                  value={manpowerStatus}
                  onChange={(event) => setManpowerStatus(event.target.value)}
                  className="field-input h-9 px-2 text-[14px]"
                >
                  <option value="">Not reviewed</option>
                  {MANPOWER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="enq-label">Improvement required</span>
                <textarea
                  value={improvementRequirement}
                  onChange={(event) => setImprovementRequirement(event.target.value)}
                  rows={3}
                  placeholder="e.g. Quarantine area must be fenced."
                  className="field-input px-2 py-2 text-[14px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="enq-label">Improvement period</span>
                <input
                  value={improvementPeriod}
                  onChange={(event) => setImprovementPeriod(event.target.value)}
                  placeholder="e.g. 30 days"
                  className="field-input h-9 px-2 text-[14px]"
                />
              </label>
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
            </div>
          </WorkspaceSection>
        ) : null}

        {canApprove && vendor.onboardingStatus === "APPROVED" ? (
          <WorkspaceSection title="Vendor access">
            {vendor.suspendedAt ? (
              <>
                <Alert tone="error" title="Suspended">
                  <p>
                    This vendor cannot sign in or receive RFQs. Suspended on{" "}
                    {shortDate(vendor.suspendedAt)}.
                  </p>
                  {vendor.suspendReason ? (
                    <p className="mt-1 whitespace-pre-wrap">{vendor.suspendReason}</p>
                  ) : null}
                </Alert>
                <button
                  type="button"
                  className="btn-primary mt-3 !py-1.5 !text-[14px]"
                  onClick={() => reinstate.mutate()}
                  disabled={reinstate.isPending}
                >
                  {reinstate.isPending ? <Spinner /> : null}
                  Reinstate vendor
                </button>
              </>
            ) : (
              <>
                <p className="text-[14px] leading-6 text-slate-500">
                  Suspending blocks sign-in and removes the vendor from RFQ lists until reinstated.
                </p>
                <button
                  type="button"
                  className="btn-secondary mt-3 !py-1.5 !text-[14px]"
                  onClick={() => setSuspendOpen(true)}
                >
                  Suspend vendor
                </button>
              </>
            )}
          </WorkspaceSection>
        ) : null}

        {canApprove && vendor.onboardingStatus === "SUBMITTED" ? (
          <WorkspaceSection
            title="Decision"
            description="Approving creates the vendor's portal login and emails an activation link."
          >
            <p className="text-[14px] leading-6 text-slate-500">
              Approval cannot be undone here. A suspended vendor can be reinstated later.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[14px]"
                onClick={() => setDecision("reject")}
              >
                Reject
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[14px]"
                onClick={() => setDecision("approve")}
                disabled={missingDocuments.length > 0}
              >
                <ShieldCheck className="size-4" aria-hidden />
                Approve
              </button>
            </div>
            {missingDocuments.length > 0 ? (
              <p className="mt-2 text-[13px] font-medium text-amber-600">
                Waiting on {missingDocuments.length} required document
                {missingDocuments.length === 1 ? "" : "s"}.
              </p>
            ) : null}
          </WorkspaceSection>
        ) : null}
      </section>

      {decision === "approve" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Approve registration"
          description="The review assessment above is saved with the decision."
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
                onClick={() => approve.mutate()}
                disabled={deciding || missingDocuments.length > 0}
              >
                {approve.isPending ? <Spinner /> : null}
                Confirm approval
              </button>
            </div>
          }
        >
          <label className="flex flex-col gap-1">
            <span className="enq-label">Remarks</span>
            <textarea
              value={adminRemarks}
              onChange={(event) => setAdminRemarks(event.target.value)}
              rows={4}
              placeholder="e.g. Verified against the cheque and PAN."
              className="field-input px-2 py-2 text-[14px]"
            />
            <span className="text-[13px] text-slate-500">Optional. Kept in the history.</span>
          </label>
        </Dialog>
      ) : null}

      {decision === "reject" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Reject registration"
          description="The reason is emailed to the vendor, so write it for them to read."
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
              placeholder="e.g. The cancelled cheque is not legible."
              className="field-input px-2 py-2 text-[14px]"
            />
            <span className="text-[13px] text-slate-500">Required. Emailed to the vendor.</span>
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

function WorkspaceSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-ink-800 px-5 py-5 first:border-t-0 sm:px-6">
      <div className="sm:grid sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-8">
        <div className="mb-3 sm:mb-0">
          <h2 className="enq-serif text-[20px] leading-tight font-semibold text-white">{title}</h2>
          {description ? (
            <p className="mt-1 text-[14px] leading-6 text-slate-500">{description}</p>
          ) : null}
        </div>
        <div className="min-w-0">{children}</div>
      </div>
    </section>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">{children}</dl>;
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
  return (
    <div className={cn("min-w-0 border-t border-ink-800 pt-2.5", span && "sm:col-span-2")}>
      <dt className="enq-label">{label}</dt>
      <dd
        className={cn(
          "enq-value mt-1 text-[14px] break-words",
          mono && "enq-value-mono text-[13px]",
        )}
      >
        {value && value.trim() ? value : "—"}
      </dd>
    </div>
  );
}

function onboardingLabel(status: string): string {
  switch (status) {
    case "DRAFT":
      return "In progress";
    case "SUBMITTED":
      return "Awaiting review";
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

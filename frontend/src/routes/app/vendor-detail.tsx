import { toast } from "sonner";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Download, Eye, FileText, Pencil, Plus, Send, ShieldCheck, Undo2 } from "lucide-react";
import {
  approveVendor,
  DOCUMENT_LABELS,
  downloadDocument,
  loadVendorDetail,
  rejectVendor,
  sendBackVendor,
  resendActivation,
  resendRegistrationLink,
  revealVendorBank,
} from "@/lib/onboarding";
import { onboardingLabel } from "@/lib/onboardingStatus";
import { listCranes } from "@/lib/fleet";
import { craneStatusLabel, craneStatusPillTone } from "@/lib/craneStatus";
import { getVendorInsights } from "@/lib/vendorInsights";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { InviteCredentials, type InviteOutcome } from "@/components/invite-credentials";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs } from "@/components/ui/tabs";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { ForbiddenNotice } from "@/components/guards";
import { BulkCraneUpload } from "@/components/crane-bulk-upload";
import { BulkLoadCharts } from "@/components/bulk-load-charts";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatCapacityT, formatDate, formatDateTime, formatInr, lastConfirmedLabel } from "@/lib/format";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";
import { CraneCode } from "@/components/ui/crane-code";

/**
 * The registration detail workspace behind an approval decision (brief 7.3).
 *
 * Callers with `vendor:view_bank` see the bank block with the account number
 * and IFSC masked; the clear values come only from an explicit Reveal, which
 * the backend audits. Callers without the capability get `bankVisible` false
 * and the section is not rendered. The SAP creation sheet has been removed —
 * review notes stay on this screen.
 */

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
  const [adminRemarks, setAdminRemarks] = useState("");
  const [rejectionRemarks, setRejectionRemarks] = useState("");
  // The form fields ticked on a correction request, by the form's field name.
  const [correctionFields, setCorrectionFields] = useState<string[]>([]);
  const [tab, setTab] = useState<"overview" | "documents" | "fleet" | "activity">("overview");
  // The details of a re-sent invitation, shown once (also when the email went
  // out, in a testing environment).
  const [inviteDetails, setInviteDetails] = useState<InviteOutcome | null>(null);
  // Clear bank values after an explicit Reveal. The detail endpoint always
  // masks the account number and IFSC; these stay null until the user asks.
  const [revealedBank, setRevealedBank] = useState<{
    bankAccountNo: string | null;
    bankIfsc: string | null;
  } | null>(null);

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

  const approve = useMutation({
    mutationFn: () =>
      approveVendor(vendorId, {
        adminRemarks: adminRemarks.trim(),
      }),
    onSuccess: async (result) => {
      setDecision(null);
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice(
        result.activationEmailSent
          ? {
              tone: "success",
              title: "Vendor approved",
              text: "The full portal is open to the vendor, and they have been emailed.",
            }
          : {
              tone: "error",
              title: "Approved, but email not sent",
              text: "The vendor was approved but not emailed. Let them know directly.",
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
    mutationFn: () => sendBackVendor(vendorId, { remarks: rejectionRemarks.trim(), fields: correctionFields }),
    onSuccess: async (result) => {
      setDecision(null);
      setRejectionRemarks("");
      setCorrectionFields([]);
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      showNotice(
        result.emailSent
          ? {
              tone: "success",
              title: "Sent back for correction",
              text: "The vendor can sign in to see the flagged fields and resubmit.",
            }
          : {
              tone: "error",
              title: "Sent back, but email not sent",
              text: "The registration is open for correction, but the vendor was not emailed. Let them know directly.",
            },
      );
    },
  });

  const resendLink = useMutation({
    mutationFn: () => resendRegistrationLink(vendorId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["vendors"] });
      // In a testing environment the response carries the details even when
      // the email went out, so show them on screen instead of a bare toast.
      if (result.temporaryPassword || result.activationUrl) {
        setInviteDetails({ ...result, emailSent: result.sent });
      } else if (result.sent) {
        toast.success("Invitation re-sent", {
          description: `A new temporary password and activation link were emailed for ${result.vendorCode}. The earlier ones no longer work.`,
        });
      }
    },
    onError: (error: Error) => toast.error(error.message, { duration: Infinity }),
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

  // Reveals the clear bank values. The backend audits every reveal; the
  // decrypted values are shown in the panel but never persisted client-side.
  const revealBank = useMutation({
    mutationFn: () => revealVendorBank(vendorId),
    onSuccess: (data) => setRevealedBank(data),
    onError: (error) => {
      showNotice({
        tone: "error",
        title: "Could not reveal bank details",
        text: error instanceof Error ? error.message : "Please try again.",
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

  const { vendor, missingDocuments, canApprove, canDecide, correctionFieldGroups } = detail.data;
  // The field names SML ticked on the latest correction request, for the notice.
  const correctionLabels = (vendor.decisions[0]?.correctionFields ?? []).map(
    (key) =>
      (correctionFieldGroups ?? [])
        .flatMap((group) => group.fields)
        .find((field) => field.key === key)?.label ?? key,
  );
  const anyDecisionError = approve.error ?? sendBack.error ?? reject.error;
  const deciding = approve.isPending || sendBack.isPending || reject.isPending;

  const profile = insights.data?.profile;
  const cranes = fleet.data?.cranes ?? [];
  const location = [vendor.city, vendor.addressState?.name].filter(Boolean).join(", ");
  const primary = vendor.contacts.find((contact) => contact.isPrimary) ?? vendor.contacts[0];
  const login = vendor.users[0];
  // Before activation, SML can send a new temporary password and link.
  const notActivated = !login?.activatedAt;
  // Shown as "Invited" (as in the vendor list) until the vendor activates.
  const invited = vendor.onboardingStatus === "DRAFT" && Boolean(login) && notActivated;
  const inviteExpired =
    invited && login?.activationTokenExpiresAt ? new Date(login.activationTokenExpiresAt).getTime() < Date.now() : false;
  const tabs = [
    { value: "overview" as const, label: "Overview" },
    { value: "documents" as const, label: "Documents", count: vendor.documents.length },
    { value: "fleet" as const, label: "Fleet", count: cranes.length },
    { value: "activity" as const, label: "Activity", count: vendor.activity.length },
  ];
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
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-2">
              {vendor.onboardingStatus === "APPROVED" && login && notActivated ? (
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
                </>
              ) : null}
              {(vendor.onboardingStatus === "DRAFT" || vendor.onboardingStatus === "CORRECTION_REQUESTED") && notActivated ? (
                <button
                  type="button"
                  className="btn-secondary !py-1.5 !text-[14px]"
                  onClick={() => resendLink.mutate()}
                  disabled={resendLink.isPending}
                >
                  {resendLink.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}
                  Resend invitation
                </button>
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
                    onClick={() => {
                      setRejectionRemarks("");
                      setCorrectionFields([]);
                      setDecision("sendBack");
                    }}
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
                    Approve
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-3 flex w-full flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="font-mono text-[14px] tracking-[0.12em] text-slate-500 uppercase">
              Vendor{vendor.vendorCode ? ` · ${vendor.vendorCode}` : ""}
            </p>
            <h1 className="enq-serif mt-1 text-[32px] leading-tight font-semibold text-white">
              {vendor.name ?? "Name pending"}
            </h1>
            <p className="mt-1.5 text-[16px] text-slate-500">
              {/* The primary contact is shown unless it is just the company name again. */}
              {[
                natureLabel(vendor.natureOfCompany),
                location,
                primary && primary.name.trim().toLowerCase() !== (vendor.name ?? "").trim().toLowerCase() ? primary.name : null,
              ]
                .filter(Boolean)
                .join(" · ") || "Registration in progress"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {invited ? (
              <StatusPill tone="neutral">{inviteExpired ? "Invited · link expired" : "Invited"}</StatusPill>
            ) : (
              <StatusPill tone={onboardingTone(vendor.onboardingStatus)}>{onboardingLabel(vendor.onboardingStatus)}</StatusPill>
            )}
            {vendor.approvedAt ? (
              <span className="text-[14px] text-slate-500">Approved {shortDate(vendor.approvedAt)}</span>
            ) : null}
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
        {vendor.onboardingStatus === "CORRECTION_REQUESTED" && vendor.adminRemarks ? (
          <Alert tone="info" title={onboardingLabel("CORRECTION_REQUESTED")}>
            <p className="whitespace-pre-wrap">{vendor.adminRemarks}</p>
            {correctionLabels.length > 0 ? (
              <p className="mt-2 text-[13px] text-slate-500">
                Fields flagged: {correctionLabels.join(", ")}.
              </p>
            ) : null}
            <p className="mt-1 text-[13px] text-slate-500">
              Waiting for the vendor to correct and resubmit through their original invitation link.
            </p>
          </Alert>
        ) : null}
        {vendor.onboardingStatus === "REJECTED" && vendor.adminRemarks ? (
          <Alert title={onboardingLabel("REJECTED")}>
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
                <Fact label="Company Name as per PAN / GST" value={vendor.name} span />
                <Fact label="Nature of company" value={natureLabel(vendor.natureOfCompany)} />
                <Fact label="Telephone" value={vendor.telephone} mono />
                <Fact label="Email" value={vendor.email} span />
                <Fact
                  label="Address"
                  span
                  value={[
                    vendor.street,
                    vendor.houseNumber,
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
                    <Fact label="Exemption amount" value={vendor.tdsExemptionAmount == null ? "" : formatInr(Number(vendor.tdsExemptionAmount))} />
                  </>
                ) : null}
              </Facts>
            </Panel>

            <Panel title="Sales person / contacts" count={vendor.contacts.length}>
              {vendor.contacts.length === 0 ? (
                <p className="text-[14px] text-slate-500">No contacts on record.</p>
              ) : (
                <ul className="divide-y divide-ink-800">
                  {[...vendor.contacts]
                    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
                    .map((contact, index) => (
                    <li key={`${contact.email}-${index}`} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink-800 text-[13px] font-semibold text-neutral-300">
                        {initials(contact.name)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-[15px] font-medium text-white">{contact.name}</p>
                          {contact.isPrimary ? (
                            <Badge tone="blue">Primary</Badge>
                          ) : (
                            <Badge tone="neutral">{index === 1 ? "Secondary" : "Other"}</Badge>
                          )}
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
              <Panel
                title="Bank details"
                description={
                  revealedBank
                    ? "Revealed — this reveal is recorded in the audit trail."
                    : "Account number and IFSC are masked. Reveal to view the full values."
                }
                actions={
                  revealedBank ? null : (
                    <button
                      type="button"
                      onClick={() => revealBank.mutate()}
                      disabled={revealBank.isPending}
                      className="btn-secondary inline-flex items-center gap-1.5 !py-1.5 !text-[13px] disabled:opacity-50"
                    >
                      {revealBank.isPending ? <Spinner /> : <Eye className="size-3.5" aria-hidden />}
                      Reveal
                    </button>
                  )
                }
              >
                <Facts>
                  <Fact label="Account holder" value={vendor.bankAccountHolderName} span />
                  <Fact label="Bank" value={vendor.bankName} />
                  <Fact label="Branch" value={vendor.bankBranch} />
                  <Fact label="Account type" value={vendor.bankAccountType ? (ACCOUNT_TYPE_LABELS[vendor.bankAccountType] ?? titleWords(vendor.bankAccountType)) : ""} />
                  <Fact
                    label="Account number"
                    value={revealedBank ? revealedBank.bankAccountNo : vendor.bankAccountNo}
                    mono
                  />
                  <Fact
                    label="IFSC"
                    value={
                      revealedBank
                        ? revealedBank.bankIfsc
                        : vendor.bankIfsc === "hidden"
                          ? "•••••••••"
                          : vendor.bankIfsc
                    }
                    mono
                  />
                  <Fact label="MICR" value={vendor.bankMicr} mono />
                  <Fact label="IBAN" value={vendor.bankIban} mono />
                  <Fact label="SWIFT" value={vendor.bankSwift} mono />
                </Facts>
              </Panel>
            ) : null}

            <Panel title="Declaration">
              <Facts>
                <Fact label="Declaration" value={vendor.codeOfConductAccepted ? "Accepted" : "Not accepted"} />
                <Fact label="Date" value={shortDate(vendor.declarationDate)} />
                <Fact label="Declared by" value={vendor.declarationName} />
                <Fact label="Designation" value={vendor.declarationDesignation} />
              </Facts>
            </Panel>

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
                            <CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}
                          </Link>
                          <StatusPill tone={craneStatusPillTone(crane.currentStatus)}>
                            {craneStatusLabel(crane.currentStatus)}
                          </StatusPill>
                          {!crane.isActive ? <Badge tone="neutral">Deactivated</Badge> : null}
                        </div>
                        <p className="mt-0.5 text-[14px] text-neutral-400">
                          {crane.make} {crane.model} · {formatCapacityT(crane.capacityT)} · {crane.currentLocation}
                        </p>
                      </div>
                      <span className="text-[13px] text-slate-500">
                        {lastConfirmedLabel({
                          confirmedAt: crane.statusUpdatedAt,
                          daysSinceUpdate: crane.freshness.daysSinceUpdate,
                          stale: crane.freshness.stale,
                        })}
                      </span>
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
            <Panel title="Everything that has happened">
              {vendor.activity.length === 0 ? (
                <p className="text-[14px] text-slate-500">Nothing has been recorded yet.</p>
              ) : (
                <ol className="space-y-5">
                  {vendor.activity.map((event, index) => (
                    <li key={`${event.at}-${index}`} className="relative pl-5">
                      <span
                        className={cn(
                          "absolute top-1.5 left-0 size-2 rounded-full",
                          event.kind === "decision"
                            ? event.title === "Approved"
                              ? "bg-emerald-500"
                              : event.title === "Rejected"
                                ? "bg-red-500"
                                : "bg-blue-500"
                            : event.kind === "vendor" || event.kind === "document"
                              ? "bg-amber-400"
                              : "bg-slate-500",
                        )}
                        aria-hidden
                      />
                      <p className="text-[15px] font-medium text-white">{event.title}</p>
                      <p className="text-[13px] text-slate-500">
                        {dateTime(event.at)}
                        {event.by ? ` · ${event.by}` : ""}
                      </p>
                      {event.detail ? (
                        <p className="mt-1 text-[14px] leading-6 whitespace-pre-wrap text-neutral-300">{event.detail}</p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </div>
        ) : null}
      </div>

      {inviteDetails ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setInviteDetails(null);
          }}
          title={inviteDetails.emailSent ? "Invitation re-sent" : "Invitation re-sent, email not sent"}
          description="The earlier temporary password and activation link no longer work."
          className="sm:max-w-[520px]"
        >
          <InviteCredentials outcome={inviteDetails} />
        </Dialog>
      ) : null}

      {decision === "approve" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDecision(null);
          }}
          title="Approve registration"
          description="Approving opens the full portal to the vendor and emails them. It cannot be undone here."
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
          title={
            <span className="enq-serif block text-[22px] leading-tight font-semibold text-white">
              Send back for correction
            </span>
          }
          description="Tick the fields the vendor must fix. They see them marked on their registration form and are emailed as well."
          // A side panel rather than a centred modal: the long field list reads
          // top to bottom beside the vendor's details, and the footer actions
          // stay in reach.
          viewportClassName="sm:items-stretch sm:justify-end sm:p-0"
          className="transition-transform duration-200 ease-out data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full motion-reduce:transition-none sm:h-[100dvh] sm:max-h-[100dvh] sm:max-w-[640px] sm:rounded-none sm:border-0 sm:border-l"
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="mr-auto text-[13px] text-slate-500">
                {correctionFields.length > 0
                  ? `${correctionFields.length} field${correctionFields.length === 1 ? "" : "s"} selected`
                  : "No fields selected"}
              </span>
              <button type="button" className="btn-secondary !py-1.5 !text-[14px]" onClick={() => setDecision(null)} disabled={deciding}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[14px]"
                onClick={() => sendBack.mutate()}
                disabled={deciding || (correctionFields.length === 0 && rejectionRemarks.trim() === "")}
              >
                {sendBack.isPending ? <Spinner /> : null}
                Send back
              </button>
            </div>
          }
        >
          <div className="space-y-5">
            <div>
              <p className="enq-label">Which fields need correcting?</p>
              <div className="mt-2 space-y-4">
                {(correctionFieldGroups ?? []).map((group) => (
                  <fieldset key={group.label}>
                    <legend className="text-[12px] font-semibold tracking-[0.12em] text-slate-500 uppercase">
                      {group.label}
                    </legend>
                    <div className="mt-1.5 grid gap-1 sm:grid-cols-2">
                      {group.fields.map((field) => {
                        const checked = correctionFields.includes(field.key);
                        return (
                          <label
                            key={field.key}
                            className={cn(
                              "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-[14px] transition-colors",
                              checked
                                ? "border-red-500/50 bg-red-500/5 text-white"
                                : "border-ink-800 text-neutral-300 hover:border-ink-700",
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) =>
                                setCorrectionFields((current) =>
                                  event.target.checked
                                    ? [...current, field.key]
                                    : current.filter((key) => key !== field.key),
                                )
                              }
                              className="size-4 shrink-0 rounded border-slate-600 bg-ink-900 text-red-600 focus:ring-red-500"
                            />
                            {field.label}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                ))}
              </div>
              <span className="mt-2 block text-[13px] text-slate-500">
                Tick at least one field, or write a note below. The vendor cannot miss either. Fields the vendor was
                never shown are left out.
              </span>
            </div>

            <label className="flex flex-col gap-1">
              <span className="enq-label">
                Notes <span className="font-normal text-slate-500">(optional)</span>
              </span>
              <textarea
                value={rejectionRemarks}
                onChange={(event) => setRejectionRemarks(event.target.value)}
                rows={4}
                placeholder={"e.g.\nThe bank branch does not match the cancelled cheque.\nPlease upload a clearer PAN copy."}
                className="field-input px-2 py-2 text-[14px]"
              />
              <span className="text-[13px] text-slate-500">Emailed to the vendor along with the ticked fields.</span>
            </label>
          </div>
        </Dialog>
      ) : null}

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

function yesNo(value: boolean | null | undefined): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return "—";
}

/** "REGULAR" -> "Regular", "PRIVATE_LTD" -> "Private ltd": a stored code as words, capitalised. */
function titleWords(value: string | null | undefined): string {
  if (!value) return "";
  const words = value.replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The account type as the vendor's form names it. */
const ACCOUNT_TYPE_LABELS: Record<string, string> = { SAVING: "Savings", CURRENT: "Current", OTHER: "Other" };

function shortDate(value: string | null | undefined): string {
  return formatDate(value);
}

function dateTime(value: string): string {
  return formatDateTime(value);
}

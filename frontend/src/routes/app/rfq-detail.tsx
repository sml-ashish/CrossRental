import { useCallback, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Pencil, UserPlus, X } from "lucide-react";
import {
  RESPONSE_LABELS,
  ROLLUPE_STATUS_LABELS,
  awardQuotation,
  cancelRfq,
  extendDeadline,
  getCandidates,
  getRfq,
  getRfqAudit,
  type RfqAuditEvent,
  remindRfq,
  type CandidateMode,
  type RfqDetail,
  type RfqRecipient,
  type RfqStatus,
  type ReceivedQuotation,
} from "@/lib/rfqs";
import { Alert } from "@/components/ui/alert";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Menu } from "@/components/ui/menu";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { Tabs } from "@/components/ui/tabs";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/data-table";
import { Field, TextArea, TextInput } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { Toast } from "@/components/ui/toast";
import { RFQ_STATUS_LABELS } from "@/lib/rfqs";
import { extraTermRows } from "@/lib/quotations";
import { deadlineCountdown, deadlineRelative } from "@/lib/rfq-display";
import { formatCalendarDate, formatDate, formatDateTime } from "@/lib/format";
import { cityOf, craneTypeLabel, siteLabel, titleCase } from "@/lib/format";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";
import { loadRfqReplies } from "@/lib/replies";
import { useAuth } from "@/lib/auth";
import { getRfqNegotiations, type NegotiationThread } from "@/lib/negotiations";
import { VendorRfqDetailPage } from "@/routes/app/vendor-rfq-detail";
import {
  CounterButton,
  NegotiationsSection,
} from "./rfq-detail/negotiations";
import { DEADLINE_ZONE_LABEL, dayMonth, formatDeadline, formatDeadlineExact } from "./rfq-detail/datetime";
import { VendorPickerSection, type SendOutcome } from "./rfq-detail/vendor-picker";
import { QuoteComparisonTable } from "./rfq-detail/quote-comparison";

/**
 * One RFQ: pick vendors, dispatch, and track (brief 7.9).
 *
 * Drafts and sent RFQs share this screen deliberately. The requirement is
 * immutable once sent, so everything above the action bar is read-only from
 * then on; below it, the same vendor list and picker stay visible because
 * chasing a stalled RFQ means re-reading who was offered it and how far away
 * their cranes were.
 *
 * **The candidate snapshot is not recomputed here.** Brief 6.9 stores what the
 * sales user saw at send time, and this screen reads that stored copy for sent
 * RFQs rather than re-deriving it, because cranes move and re-deriving would
 * quietly rewrite history about what a vendor was offered. The live picker
 * below is for choosing recipients, and it says so.
 */

/**
 * `/app/rfqs/$rfqId` is one path for two audiences, so this picks the screen
 * before any query runs. The vendor must branch *here* rather than partway
 * down: the internal screen calls `/api/rfqs/:id`, which a vendor cannot read at
 * all, so a late branch would fire a request guaranteed to fail with a 403.
 */
export function RfqDetailPage() {
  const { user } = useAuth();

  if (user?.role === "vendor_user") {
    return <VendorRfqDetailPage />;
  }
  return <InternalRfqDetailPage />;
}

/** The sections of the RFQ screen, in the order work moves through them. */
type DetailTab =
  | "overview"
  | "vendors"
  | "replies"
  | "quotations"
  | "negotiations"
  | "audit";

const DETAIL_TABS: Array<{ value: DetailTab; label: string }> = [
  { value: "overview", label: "Overview" },
  { value: "vendors", label: "Vendors" },
  { value: "replies", label: "Replies" },
  { value: "quotations", label: "Quotations" },
  { value: "negotiations", label: "Negotiations" },
  { value: "audit", label: "Audit trail" },
];

/** One status word, with the same dot-and-word treatment as the other workspaces. */
const RFQ_PILL_TONES: Record<RfqStatus, StatusPillTone> = {
  DRAFT: "neutral",
  AWAITING_QUOTES: "blue",
  QUOTES_RECEIVED: "blue",
  FINALISED: "emerald",
  CANCELLED: "muted",
};

function statusDescription(status: RfqStatus): string | null {
  if (status === "CANCELLED") return "Reminders are switched off because this RFQ was cancelled.";
  if (status === "FINALISED")
    return "Reminders are switched off because this RFQ is finalised.";
  return null;
}

/** A ruled block inside the single RFQ workspace panel. */
function WorkspaceSection({
  index,
  title,
  description,
  actions,
  children,
  id,
}: {
  index: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="scroll-mt-40 border-t border-ink-800 px-4 py-5 first:border-t-0 sm:px-6">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <span className="font-mono text-[13px] text-slate-500">{index}</span>
          <h2 className="text-[15px] font-semibold text-white">{title}</h2>
        </div>
        {description || actions ? (
          <div className="flex flex-wrap items-center gap-3">
            {description ? <p className="text-[13px] text-slate-500">{description}</p> : null}
            {actions}
          </div>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** Fact cells: label above value, hairline grid, no nested card. */
function FactGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <dl
      className={cn(
        "grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-ink-800 bg-ink-800 sm:grid-cols-3 lg:grid-cols-4",
        className,
      )}
    >
      {children}
    </dl>
  );
}

function Fact({
  label,
  value,
  mono,
  wide,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
}) {
  return (
    <div className={cn("min-w-0 bg-ink-900 px-3.5 py-2.5", wide && "sm:col-span-2")}>
      <dt className="enq-label">{label}</dt>
      <dd className={cn("enq-value", mono && "enq-value-mono")}>{value || "—"}</dd>
    </div>
  );
}

/** One inline fact in the overview summary — no card, just label and value. */
function Metric({
  label,
  value,
  note,
  tone,
  title,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: "amber" | "red" | "emerald";
  title?: string;
}) {
  return (
    <div className="inline-flex min-w-0 items-baseline gap-2" title={title}>
      <span className="enq-label">{label}</span>
      <span className="enq-value tabular-nums">{value}</span>
      {note ? (
        <span
          className={cn(
            "text-[13px]",
            tone === "amber"
              ? "font-medium text-amber-600"
              : tone === "red"
                ? "font-medium text-red-600"
                : tone === "emerald"
                  ? "font-medium text-emerald-600"
                  : "text-slate-500",
          )}
        >
          {note}
        </span>
      ) : null}
    </div>
  );
}

// The picker always recommends from the technical list now; distance is a sort
// on that list, so an old stored "distance" choice is ignored.
function readStoredMode(): CandidateMode {
  return "technical";
}

function InternalRfqDetailPage() {
  const { rfqId } = useParams({ from: "/app/rfqs/$rfqId" }) as { rfqId: string };
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as { tab?: string };

  const detail = useQuery({ queryKey: ["rfq", rfqId], queryFn: () => getRfq(rfqId) });
  const rfq = detail.data?.rfq;

  // The picker's ranking is remembered per browser; the shortlist is not, so a
  // stale selection can never be sent days later by accident.
  const [mode, setMode] = useState<CandidateMode>(readStoredMode);
  const { theme } = useTheme();
  const [addingVendors, setAddingVendors] = useState(false);
  const [actionForm, setActionForm] = useState<"cancel" | "extend" | null>(null);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfqs"] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-candidates", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-audit", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-negotiations", rfqId] });
  };

  const isDraft = rfq?.status === "DRAFT";
  const isCancelled = rfq?.status === "CANCELLED";
  // Quotes received is still an open RFQ: pending vendors can reply and SML can
  // extend or negotiate until the RFQ is closed or cancelled.
  const isOpen =
    rfq?.status === "AWAITING_QUOTES" || rfq?.status === "QUOTES_RECEIVED";

  // Sending is gated by the same capability the server checks (`rfq:dispatch`),
  // not by the role name: an admin holds it as an override, and a management
  // viewer holds no operational capability at all. Falling back to the roles
  // that hold it today covers an older `/auth/me` without the list.
  const canDispatch = user?.capabilities
    ? user.capabilities.includes("rfq:dispatch")
    : user?.role === "sales_user" || user?.role === "admin_user";

  // Negotiation powers both the counter action and the counter/accept/reject
  // controls. It is gated on quotation:counter — the same capability the backend
  // checks — with a role fallback for older /auth/me responses without the list.
  const canAward = user?.capabilities
    ? user.capabilities.includes("quotation:award")
    : user?.role === "admin_user";
  const canCounter = user?.capabilities
    ? user.capabilities.includes("quotation:counter")
    : user?.role === "sales_user" || user?.role === "admin_user";

  const negotiations = useQuery({
    queryKey: ["rfq-negotiations", rfqId],
    queryFn: () => getRfqNegotiations(rfqId),
    enabled: Boolean(rfq) && isOpen,
  });
  const negotiationThreads: NegotiationThread[] = negotiations.data?.negotiations ?? [];
  const craneKey = (thread: Pick<NegotiationThread, "vendorId" | "craneId">) =>
    `${thread.vendorId}:${thread.craneId}`;
  const openNegotiationCraneKeys = new Set(
    negotiationThreads
      .filter((thread) => ["AWAITING_VENDOR", "AWAITING_SML"].includes(thread.status))
      .map(craneKey),
  );
  const agreedNegotiationCraneKeys = new Set(
    negotiationThreads.filter((thread) => thread.status === "AGREED").map(craneKey),
  );

  // The same query the picker reads, owned here so the Vendors tab can say how
  // many vendors are available before the section below has rendered.
  const showPicker = Boolean(rfq) && (isDraft === true || addingVendors) && !isCancelled;
  const candidates = useQuery({
    queryKey: ["rfq-candidates", rfqId, mode],
    queryFn: () => getCandidates(rfqId, mode),
    enabled: showPicker,
  });
  const candidateCount = new Set([
    ...(candidates.data?.candidates.located ?? []).map((group) => group.vendorId),
    ...(candidates.data?.candidates.unverified ?? []).map((crane) => crane.vendorId),
  ]).size;

  // A draft opens on the vendor picker because that is the only thing standing
  // between it and a send; everything else opens on the requirement. The choice
  // is in the URL so a section can be linked to.
  const tab: DetailTab =
    DETAIL_TABS.find((entry) => entry.value === routeSearch.tab)?.value ??
    (isDraft ? "vendors" : "overview");

  const setTab = (next: DetailTab) => {
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { tab: next },
      replace: true,
    });
  };

  const tabCount = (entry: DetailTab): number | undefined => {
    if (!rfq) return undefined;
    if (entry === "vendors") {
      return isDraft ? candidateCount || undefined : rfq.recipients.length || undefined;
    }
    if (entry === "quotations") return rfq.quotations.length || undefined;
    if (entry === "negotiations") return negotiationThreads.length || undefined;
    return undefined;
  };

  const deadlinePassed = rfq
    ? new Date(rfq.submissionDeadline).getTime() <= Date.now()
    : false;
  const relative = rfq
    ? isDraft
      ? deadlineRelative(rfq.submissionDeadline)
      : deadlineCountdown(rfq.submissionDeadline, rfq.status)
    : null;

  const responded = rfq
    ? rfq.recipients.filter((recipient) => recipient.responseStatus === "QUOTED").length
    : 0;

  function handleSent(result: SendOutcome) {
    setOutcome(result);
    setAddingVendors(false);
    invalidate();
    // The recipients table replaces the picker once the refetch lands; bring it
    // into view rather than leaving the user at the top of a changed page.
    window.setTimeout(() => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document
        .getElementById("rfq-recipients")
        ?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    }, 350);
  }

  return (
    <div className={enquiryPageClass(theme)}>
      {/* ---------------------------------------------------- slim header */}
      <header className="pb-4">
        <div className="mx-auto flex w-full max-w-[1400px] items-center justify-between gap-3">
          <PageBackButton className="text-slate-400 hover:text-white" />
          {rfq ? (
            <RfqHeaderActions
              rfqId={rfqId}
              isDraft={isDraft}
              isOpen={isOpen}
              isCancelled={isCancelled}
              onCancel={() => setActionForm(actionForm === "cancel" ? null : "cancel")}
              onExtend={() => setActionForm(actionForm === "extend" ? null : "extend")}
              onAudit={() => setTab("audit")}
            />
          ) : null}
        </div>

        {rfq ? (
          <div className="mx-auto mt-3 flex w-full max-w-[1400px] flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <p className="font-mono text-[13px] tracking-[0.12em] text-slate-500 uppercase">
                Request for quotation
              </p>
              <h1 className="enq-serif enq-value-mono mt-1 text-[30px] leading-tight font-semibold text-white">
                {rfq.rfqNumber}
              </h1>
              <p className="mt-1.5 text-[15px] text-slate-500">
                {craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)} · {rfq.capacityT} t
                {rfq.capacityRule === "AT_LEAST" ? "+" : ""} · qty {rfq.quantity} · {cityOf(rfq)}
                {rfq.siteState ? `, ${titleCase(rfq.siteState.name)}` : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={RFQ_PILL_TONES[rfq.status]}>
                {RFQ_STATUS_LABELS[rfq.status]}
              </StatusPill>
              {rfq.status === "AWAITING_QUOTES" &&
              rfq.rollupStatus === "QUOTES_RECEIVED" ? (
                <span className="rounded-full border border-ink-800 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-600">
                  {ROLLUPE_STATUS_LABELS[rfq.rollupStatus]}
                </span>
              ) : null}
              <span className="font-mono text-[13px] text-slate-500">
                Created {dayMonth(rfq.createdAt)} ·{" "}
                {rfq.createdBy?.fullName ?? rfq.createdBy?.email ?? "—"}
              </span>
            </div>
          </div>
        ) : null}
      </header>

      {/* Action forms live in one dialog instead of wedging panels into the page. */}
      <Dialog
        open={actionForm !== null}
        onOpenChange={(open) => {
          if (!open) setActionForm(null);
        }}
        title={
          <span className="block">
            <span className="block font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
              RFQ action
            </span>
            <span className="enq-serif mt-1 block text-[22px] leading-tight font-semibold text-white">
              {actionForm === "cancel" ? "Cancel this RFQ" : "Extend submission deadline"}
            </span>
          </span>
        }
        description={
          actionForm === "cancel"
            ? "Every recipient is told. This cannot be undone."
            : "Pending recipients are emailed about the new deadline."
        }
        className="sm:max-w-[560px]"
      >
        {actionForm === "cancel" ? (
          <CancelForm
            rfqId={rfqId}
            onDone={() => {
              setActionForm(null);
              invalidate();
            }}
          />
        ) : actionForm === "extend" ? (
          <ExtendDeadlineForm
            rfqId={rfqId}
            onDone={() => {
              setActionForm(null);
              invalidate();
            }}
          />
        ) : null}
      </Dialog>

      <div className="mx-auto w-full max-w-[1400px] space-y-4">
        {detail.isLoading ? (
          <div className="enq-card flex items-center gap-2 px-5 py-10 text-[14px] text-slate-500">
            <Spinner /> Loading the RFQ
          </div>
        ) : detail.error ? (
          <Alert title="Could not load this RFQ">{(detail.error as Error).message}</Alert>
        ) : !rfq ? null : (
          <>
            <div className="sticky top-[49px] z-20 -mx-1 bg-ink-950/95 px-1 backdrop-blur">
              <Tabs
                value={tab}
                onChange={setTab}
                label="RFQ sections"
                idPrefix="rfq-tab"
                className="w-full justify-start"
                tabs={DETAIL_TABS.map((entry) => ({
                  ...entry,
                  count: tabCount(entry.value),
                }))}
              />
            </div>

            {/* Every section stays mounted so a half-made vendor selection is not
                thrown away by looking at the quotes and coming back. */}
            <div className="enq-card overflow-hidden">
              <div
                role="tabpanel"
                id="rfq-tab-panel-overview"
                aria-labelledby="rfq-tab-overview"
                className={cn(tab !== "overview" && "hidden")}
              >
                <div className="flex flex-wrap items-baseline gap-x-7 gap-y-2 border-b border-ink-800 px-4 py-3 sm:px-6">
                  <Metric label="Invited" value={String(rfq.recipients.length)} />
                  <Metric
                    label="Responded"
                    value={`${responded}/${rfq.recipients.length}`}
                    note={rfq.recipients.length === 0 ? "No invitations sent" : undefined}
                  />
                  <Metric
                    label="Quotations"
                    value={String(rfq.quotations.length)}
                    note={rfq.quotations.length > 0 ? "Ready to review" : undefined}
                    tone={rfq.quotations.length > 0 ? "emerald" : undefined}
                  />
                  <Metric
                    label="Submission deadline"
                    value={formatDeadline(rfq.submissionDeadline)}
                    note={relative?.label}
                    title={formatDeadlineExact(rfq.submissionDeadline)}
                    tone={
                      relative?.tone === "overdue"
                        ? "red"
                        : relative?.tone === "soon"
                          ? "amber"
                          : undefined
                    }
                  />
                </div>

                <WorkspaceSection
                  index="01"
                  title="Requirement"
                  description="Frozen once the RFQ is sent."
                >
                  <FactGrid>
                    <Fact
                      label="Crane"
                      value={craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)}
                    />
                    <Fact
                      label="Capacity"
                      value={`${rfq.capacityT} t (${rfq.capacityRule === "EXACT" ? "exact" : "at least"}) × ${rfq.quantity}`}
                    />
                    <Fact label="Job site" value={siteLabel(rfq)} />
                    <Fact
                      label="Start"
                      value={
                        rfq.startDateTbc
                          ? "To be confirmed"
                          : formatCalendarDate(rfq.requiredStartDate)
                      }
                    />
                    <Fact
                      label="Duration"
                      value={`${rfq.durationValue} ${rfq.durationUnit === "MONTHS" ? "month(s)" : "day(s)"}`}
                    />
                    <Fact
                      label="Deadline"
                      value={`${formatDeadline(rfq.submissionDeadline)} ${DEADLINE_ZONE_LABEL}`}
                    />
                    {requirementExtras(rfq).map(([label, value]) => (
                      <Fact key={label} label={label} value={value} />
                    ))}
                  </FactGrid>

                  <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-ink-800 pt-3 text-[14px] text-slate-500">
                    <span>Enquiry</span>
                    <Link
                      to="/app/enquiries"
                      search={{ q: rfq.enquiryNo }}
                      className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                    >
                      {rfq.enquiryNo}/{rfq.lineNo}
                    </Link>
                    {rfq.enquiryLineId ? (
                      <Link
                        to="/app/enquiries/lines/$lineId/edit"
                        params={{ lineId: rfq.enquiryLineId }}
                        className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                      >
                        Open line item
                      </Link>
                    ) : null}
                    <span>·</span>
                    <span>{rfq.sentAt ? `Sent ${formatDateTime(rfq.sentAt)}` : "Not sent yet"}</span>
                  </div>
                </WorkspaceSection>

                <CommercialTerms rfq={rfq} />
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-vendors"
                aria-labelledby="rfq-tab-vendors"
                className={cn(tab !== "vendors" && "hidden")}
              >
                {showPicker ? (
                  <WorkspaceSection
                    index="02"
                    title="Choose vendors"
                    description="Tick the cranes you want invited, then send by email."
                  >
                    <VendorPickerSection
                      rfq={rfq}
                      alreadySent={rfq.recipients.map((recipient) => recipient.vendorId)}
                      disabled={isCancelled}
                      sendBlockedReason={canDispatch ? null : "Your account cannot send RFQs."}
                      mode={mode}
                      onModeChange={setMode}
                      candidates={candidates}
                      onSent={handleSent}
                    />
                  </WorkspaceSection>
                ) : null}

                {outcome ? (
                  <div className="border-b border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 text-[14px] text-emerald-700 sm:px-6">
                    <p className="font-medium">
                      Sent to {outcome.sent} vendor{outcome.sent === 1 ? "" : "s"}
                    </p>
                    <p className="mt-0.5 text-slate-600">The vendors can now quote from their portal.</p>
                  </div>
                ) : null}

                <WorkspaceSection
                  id="rfq-recipients"
                  index="03"
                  title="Recipients"
                  description={statusDescription(rfq.status) ?? "Responses from each vendor."}
                  actions={
                    isOpen && deadlinePassed === false ? (
                      addingVendors ? (
                        <button
                          type="button"
                          className="btn-secondary !py-1.5 !text-[14px]"
                          onClick={() => setAddingVendors(false)}
                        >
                          Stop adding
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-secondary !py-1.5 !text-[14px]"
                          onClick={() => {
                            setAddingVendors(true);
                            setOutcome(null);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                        >
                          <UserPlus className="size-4" aria-hidden />
                          Send to more vendors
                        </button>
                      )
                    ) : null
                  }
                >
                  <RecipientsSection
                    rfqId={rfqId}
                    status={rfq.status}
                    recipients={rfq.recipients}
                    onDone={invalidate}
                  />
                </WorkspaceSection>
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-replies"
                aria-labelledby="rfq-tab-replies"
                className={cn(tab !== "replies" && "hidden")}
              >
                <WorkspaceSection
                  index="04"
                  title="Inbound replies"
                  description="Email answers matched to this RFQ, as they arrive."
                >
                  <InboundRepliesSection rfqId={rfqId} />
                </WorkspaceSection>
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-quotations"
                aria-labelledby="rfq-tab-quotations"
                className={cn(tab !== "quotations" && "hidden")}
              >
                <WorkspaceSection
                  id="rfq-quotations-list"
                  index="05"
                  title="Quotations"
                  description="Current offers first, lowest total on top."
                >
                  <QuotationsSection
                    rfqId={rfqId}
                    quotations={rfq.quotations}
                    canAward={canAward}
                    canCounter={canCounter}
                    openNegotiationCraneKeys={openNegotiationCraneKeys}
                    agreedNegotiationCraneKeys={agreedNegotiationCraneKeys}
                    closed={isCancelled || rfq.status === "FINALISED"}
                    deadlinePassed={deadlinePassed}
                    submissionDeadline={rfq.submissionDeadline}
                    startDateTbc={rfq.startDateTbc}
                    defaultStartDate={rfq.requiredStartDate?.slice(0, 10) ?? ""}
                    onDone={invalidate}
                  />
                </WorkspaceSection>
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-negotiations"
                aria-labelledby="rfq-tab-negotiations"
                className={cn(tab !== "negotiations" && "hidden")}
              >
                <WorkspaceSection
                  index="06"
                  title="Negotiations"
                  description="Counter-offers, vendor replies and agreed terms."
                >
                  <NegotiationsSection
                    rfqId={rfqId}
                    negotiations={negotiationThreads}
                    loading={negotiations.isLoading}
                    canCounter={canCounter}
                    closed={isCancelled || rfq.status === "FINALISED"}
                    deadlinePassed={deadlinePassed}
                    submissionDeadline={rfq.submissionDeadline}
                    onDone={invalidate}
                    onStartCounter={() => {
                      setTab("quotations");
                      window.setTimeout(() => {
                        const reduced = window.matchMedia(
                          "(prefers-reduced-motion: reduce)",
                        ).matches;
                        document
                          .getElementById("rfq-quotations-list")
                          ?.scrollIntoView({
                            block: "start",
                            behavior: reduced ? "auto" : "smooth",
                          });
                      }, 50);
                    }}
                  />
                </WorkspaceSection>
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-audit"
                aria-labelledby="rfq-tab-audit"
                className={cn(tab !== "audit" && "hidden")}
              >
                <WorkspaceSection
                  index="07"
                  title="Audit trail"
                  description="Every action on this RFQ, newest first."
                >
                  <AuditTrailSection rfqId={rfqId} active={tab === "audit"} />
                </WorkspaceSection>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );

}

// --- summary ---------------------------------------------------------------

type RfqView = RfqDetail;

/** Optional requirement fields, shown only when the RFQ actually has them. */
function requirementExtras(rfq: RfqView): Array<[string, string]> {
  const rows: Array<[string, string | null]> = [
    ["Capacity note", rfq.capacityNote],
    ["Application", rfq.applicationDescription],
    ["Load details", rfq.loadDescription],
    ["Weight to be lifted", rfq.liftLoadT !== null ? `${rfq.liftLoadT} t` : null],
    ["Height to be lifted", rfq.liftHeightM !== null ? `${rfq.liftHeightM} m` : null],
    ["Working radius", rfq.workingRadiusM !== null ? `${rfq.workingRadiusM} m` : null],
    ["Main boom", rfq.mainBoomM !== null ? `${rfq.mainBoomM} m` : null],
    ["Fixed jib", rfq.fixedJibM !== null ? `${rfq.fixedJibM} m` : null],
    ["Luffing jib", rfq.luffingJibM !== null ? `${rfq.luffingJibM} m` : null],
    ["Wind jib", rfq.windJibM !== null ? `${rfq.windJibM} m` : null],
    ["Jib length", rfq.jibLengthM !== null ? `${rfq.jibLengthM} m` : null],
    ["Configuration", rfq.configuration],
    ["Pincode", rfq.sitePincode],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

/** Commercial terms: only what was filled in, collapsed until wanted. */
function CommercialTerms({ rfq }: { rfq: RfqView }) {
  const rows: Array<[string, string | null]> = [
    ["Payment terms", rfq.paymentTerms],
    ["OT charges", rfq.otCharges],
    ["Breakdown charges", rfq.breakdownTerms],
    ["Mobilisation & demobilisation", rfq.mobilisationTerms],
    ["Diesel scope", rfq.dieselScope],
    ["Working hours / shift", rfq.workingHoursShift],
    [
      "Crane age criteria",
      rfq.craneAgeCriteriaYears === null ? null : `${rfq.craneAgeCriteriaYears} years`,
    ],
    ["Accommodation & conveyance", rfq.accommodationConveyance],
    ["Support crane", rfq.supportCrane],
    ["Steel mats & ground prep", rfq.steelMatsGroundPrep],
    ["EHS / HR requirements", rfq.ehsHrRequirements],
    ["Insurance", rfq.insuranceTerms],
    ["Extension clause", rfq.extensionClause],
    ["Notes", rfq.notes],
  ];
  for (const term of extraTermRows(rfq.commercialTermsExtra)) {
    rows.push([term.label, term.value]);
  }
  const filled = rows.filter((row): row is [string, string] => Boolean(row[1]));
  const hasContact = Boolean(rfq.smlContactName || rfq.smlContactMobile || rfq.smlContactEmail);

  return (
    <details className="border-t border-ink-800" open={filled.length > 0 && filled.length <= 4}>
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-5 sm:px-6 [&::-webkit-details-marker]:hidden">
        <span className="flex items-baseline gap-2.5">
          <span className="font-mono text-[13px] text-slate-500">02</span>
          <span className="text-[15px] font-semibold text-white">Commercial terms</span>
        </span>
        <span className="text-[13px] text-slate-500">
          {filled.length === 0 ? "None specified" : `${filled.length} specified`}
        </span>
      </summary>
      <div className="space-y-4 border-t border-ink-800 px-4 py-5 sm:px-6">
        {filled.length > 0 ? (
          <FactGrid>
            {filled.map(([label, value]) => (
              <Fact key={label} label={label} value={value} />
            ))}
          </FactGrid>
        ) : (
          <p className="text-[14px] text-slate-500">No commercial terms were added to this RFQ.</p>
        )}
        {hasContact ? (
          <div className="border-t border-ink-800 pt-3">
            <p className="enq-label">SML contact</p>
            <p className="enq-value">
              {[rfq.smlContactName, rfq.smlContactMobile, rfq.smlContactEmail]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        ) : null}
        {rfq.attachments.length > 0 ? (
          <div className="border-t border-ink-800 pt-3">
            <p className="enq-label">Attachments</p>
            <ul className="mt-1 space-y-0.5 text-[14px] text-slate-700">
              {rfq.attachments.map((file) => (
                <li key={file.id}>{file.fileName}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}

// --- audit trail -----------------------------------------------------------

const AUDIT_FIELD_LABELS: Record<string, string> = {
  submissionDeadline: "Deadline",
  capacityT: "Capacity",
  quantity: "Quantity",
  siteLocation: "Site",
  requiredStartDate: "Start date",
  notes: "Notes",
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** One human sentence per event, plus an optional line of detail beneath it. */
function describeAudit(
  event: RfqAuditEvent,
  names: Record<string, string>,
): { title: string; detail?: string; tone: "neutral" | "good" | "warn" | "bad" } {
  const value = (event.newValue ?? {}) as Record<string, unknown>;
  const vendor = (event.vendorId ? names[event.vendorId] : null) ??
    (typeof value.vendorId === "string" ? names[value.vendorId] : null) ??
    "A vendor";

  if (event.entity === "negotiation") {
    const total =
      typeof value.totalQuotedValue === "number"
        ? `₹${value.totalQuotedValue.toLocaleString("en-IN")}`
        : null;
    const round = value.roundNumber ? `round ${String(value.roundNumber)}` : null;
    const detail = [round, total].filter(Boolean).join(" · ") || undefined;
    switch (event.action) {
      case "counter_sml":
        return { title: `SML countered ${vendor}`, detail, tone: "neutral" };
      case "counter_vendor":
        return { title: `${vendor} sent a counter-offer`, detail, tone: "neutral" };
      case "log_vendor_offer":
        return {
          title: `${vendor}'s offer was logged from ${String(value.channel ?? "an offline channel").toLowerCase()}`,
          detail,
          tone: "neutral",
        };
      case "accept":
        return { title: `${vendor}'s offer was accepted`, detail, tone: "good" };
      case "reject":
        return {
          title: `SML rejected ${vendor}'s counter`,
          detail: asString(value.reason) ?? undefined,
          tone: "bad",
        };
      case "decline":
        return {
          title: `${vendor} declined the counter`,
          detail: asString(value.reason) ?? undefined,
          tone: "bad",
        };
      case "expire":
        return { title: `Negotiation with ${vendor} expired`, tone: "warn" };
      case "cancel":
        return { title: `Negotiation with ${vendor} was closed`, tone: "neutral" };
      default:
        return {
          title: `Negotiation with ${vendor}: ${event.action.replaceAll("_", " ")}`,
          detail,
          tone: "neutral",
        };
    }
  }

  if (event.entity === "quotation") {
    const total =
      typeof value.totalQuotedValue === "number"
        ? `₹${value.totalQuotedValue.toLocaleString("en-IN")}`
        : null;
    switch (event.action) {
      case "submit":
        return { title: `${vendor} submitted a quotation`, detail: total ?? undefined, tone: "good" };
      case "inbound_capture":
        return {
          title: `A quotation from ${vendor} was captured from ${String(value.source ?? "a reply").toLowerCase()}`,
          detail: total ?? undefined,
          tone: "good",
        };
      case "revise":
        return {
          title: `${vendor} revised their quotation to v${event.quotationVersion ?? "?"}`,
          detail: total ?? undefined,
          tone: "neutral",
        };
      case "award":
        return {
          title: `Quotation from ${vendor} was awarded`,
          detail: value.partial
            ? `Partial award: ${String(value.awardedCount)} of ${String(value.quantity)}`
            : "RFQ closed",
          tone: "good",
        };
      default:
        return { title: `${vendor}: quotation ${event.action.replaceAll("_", " ")}`, tone: "neutral" };
    }
  }

  switch (event.action) {
    case "create":
      return { title: "RFQ created", tone: "neutral" };
    case "update":
      return { title: "Draft edited", tone: "neutral" };
    case "confirm_site_pin":
    case "site_pin":
      return { title: "Job-site pin confirmed", tone: "neutral" };
    case "send": {
      const sent = Array.isArray(value.vendors)
        ? (value.vendors as Array<{ vendorName?: string; craneIds?: string[]; status?: string }>)
        : [];
      const failures = typeof value.failures === "number" ? value.failures : 0;
      return {
        title: `Sent to ${plural(sent.length || Number(value.recipients ?? 0), "vendor")}`,
        detail:
          sent.length > 0
            ? sent
                .map((entry) => {
                  const count = entry.craneIds?.length ?? 0;
                  return `${entry.vendorName ?? "Vendor"}${count ? ` (${plural(count, "crane")} tagged)` : ""}`;
                })
                .join(", ") + (failures > 0 ? ` · ${failures} failed to deliver` : "")
            : failures > 0
              ? `${failures} failed to deliver`
              : undefined,
        tone: failures > 0 ? "warn" : "good",
      };
    }
    case "viewed":
      return { title: `${vendor} opened the RFQ`, tone: "neutral" };
    case "remind": {
      const ids = Array.isArray(value.vendorIds) ? (value.vendorIds as string[]) : [];
      return {
        title: `Reminder sent to ${plural(Number(value.recipients ?? ids.length), "vendor")}`,
        detail: ids.length > 0 ? ids.map((id) => names[id] ?? "A vendor").join(", ") : undefined,
        tone: "neutral",
      };
    }
    case "extend_deadline":
    case "extend": {
      const next = asString(value.submissionDeadline) ?? asString(value.deadline);
      return {
        title: "Deadline extended",
        detail: [next ? `New deadline ${formatDateTime(next)}` : null, asString(value.reason)]
          .filter(Boolean)
          .join(" · ") || undefined,
        tone: "neutral",
      };
    }
    case "cancel":
      return { title: "RFQ cancelled", detail: asString(value.reason) ?? undefined, tone: "bad" };
    case "expire":
    case "expire_pending":
      return { title: "Pending vendors expired at the deadline", tone: "warn" };
    default: {
      const changed = Object.keys(value)
        .map((key) => AUDIT_FIELD_LABELS[key] ?? null)
        .filter(Boolean);
      return {
        title: event.action.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()),
        detail: changed.length > 0 ? changed.join(", ") : undefined,
        tone: "neutral",
      };
    }
  }
}

/**
 * Everything that has happened to this RFQ, in place. It reads the same audit
 * log the rest of the portal writes to, so nothing here is a second source of
 * truth that could drift from what was actually recorded.
 */
function AuditTrailSection({ rfqId, active }: { rfqId: string; active: boolean }) {
  const audit = useQuery({
    queryKey: ["rfq-audit", rfqId],
    queryFn: () => getRfqAudit(rfqId),
    enabled: active,
    refetchOnMount: "always",
  });

  const events = audit.data?.events ?? [];
  const names = audit.data?.vendorNames ?? {};
  const dots = {
    neutral: "bg-slate-400",
    good: "bg-emerald-500",
    warn: "bg-amber-500",
    bad: "bg-red-500",
  } as const;

  return (
    <>
      {audit.isLoading ? (
        <div className="flex items-center gap-2 text-[14px] text-slate-500">
          <Spinner /> Loading the audit trail
        </div>
      ) : audit.error ? (
        <Alert title="Could not load the audit trail">{(audit.error as Error).message}</Alert>
      ) : events.length === 0 ? (
        <p className="text-[14px] text-slate-500">Nothing has been recorded for this RFQ yet.</p>
      ) : (
        <ol className="relative space-y-0 border-l border-ink-800 pl-6">
          {events.map((event) => {
            const info = describeAudit(event, names);
            return (
              <li key={event.id} className="relative pb-5 last:pb-0">
                <span
                  aria-hidden
                  className={cn(
                    "absolute top-1.5 -left-[31px] size-2.5 rounded-full ring-4 ring-ink-850",
                    dots[info.tone],
                  )}
                />
                <p className="text-[15px] font-medium text-slate-900">{info.title}</p>
                {info.detail ? (
                  <p className="mt-0.5 text-[14px] text-slate-600">{info.detail}</p>
                ) : null}
                <p className="mt-0.5 text-[13px] text-slate-500">
                  {formatDateTime(event.at)}
                  {event.actor ? ` · ${event.actor}` : ""}
                  {event.onBehalfOfVendor ? " · on behalf of the vendor" : ""}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

// --- actions ---------------------------------------------------------------

/**
 * The RFQ's page-level actions. A draft gets an explicit edit button; the rest
 * stay behind one menu so the header remains a quiet place to start reading.
 */
function RfqHeaderActions({
  rfqId,
  isDraft,
  isOpen,
  isCancelled,
  onCancel,
  onExtend,
  onAudit,
}: {
  rfqId: string;
  isDraft: boolean;
  isOpen: boolean;
  isCancelled: boolean;
  onCancel: () => void;
  onExtend: () => void;
  onAudit: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      {isDraft ? (
        <Link
          to="/app/rfqs/$rfqId/edit"
          params={{ rfqId }}
          className="btn-secondary !py-1.5 !text-[14px]"
        >
          <Pencil className="size-4" aria-hidden />
          Edit draft
        </Link>
      ) : null}
      <Menu
        label="RFQ actions"
        items={[
          ...(isOpen
            ? [
                {
                  label: "Extend deadline",
                  icon: <CalendarClock className="size-4" aria-hidden />,
                  onSelect: onExtend,
                },
              ]
            : []),
          { label: "Audit trail", onSelect: onAudit },
          ...(isCancelled
            ? []
            : [
                {
                  label: "Cancel RFQ",
                  icon: <X className="size-4" aria-hidden />,
                  tone: "danger" as const,
                  onSelect: onCancel,
                },
              ]),
        ]}
      />
    </div>
  );
}

function ExtendDeadlineForm({ rfqId, onDone }: { rfqId: string; onDone: () => void }) {
  const [deadline, setDeadline] = useState("");
  const [reason, setReason] = useState("");

  const extend = useMutation({
    mutationFn: () => extendDeadline(rfqId, deadline, reason),
    onSuccess: () => onDone(),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        extend.mutate();
      }}
    >
      <p className="rounded-lg border border-ink-800 bg-ink-950 px-3 py-2.5 text-[14px] leading-5 text-slate-500">
        Only a later date is accepted. To move a deadline forward, cancel the RFQ instead.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="New deadline" htmlFor="extend-deadline" required>
          <TextInput
            id="extend-deadline"
            type="datetime-local"
            value={deadline}
            onChange={setDeadline}
          />
        </Field>
        <Field label="Reason" htmlFor="extend-reason" hint="Included in the email.">
          <TextInput id="extend-reason" value={reason} onChange={setReason} />
        </Field>
      </div>
      {extend.isError ? <Alert title="Not extended">{(extend.error as Error).message}</Alert> : null}
      <div className="flex items-center justify-end gap-2 border-t border-ink-800 pt-4">
        <button
          type="button"
          className="btn-secondary !py-2 !text-[14px]"
          onClick={onDone}
        >
          Keep current deadline
        </button>
        <button
          type="submit"
          className="btn-primary !py-2 !text-[14px]"
          disabled={extend.isPending || deadline === ""}
        >
          {extend.isPending ? <Spinner /> : null}
          Extend and notify
        </button>
      </div>
    </form>
  );
}

function CancelForm({ rfqId, onDone }: { rfqId: string; onDone: () => void }) {
  const [reason, setReason] = useState("");

  const cancel = useMutation({
    mutationFn: () => cancelRfq(rfqId, reason),
    onSuccess: () => onDone(),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        cancel.mutate();
      }}
    >
      <p className="rounded-lg border border-red-500/25 bg-red-500/[0.06] px-3 py-2.5 text-[14px] leading-5 text-red-700">
        Cancelling tells every recipient. This is recorded and cannot be undone.
      </p>
      <Field label="Reason" htmlFor="cancel-reason" required>
        <TextArea id="cancel-reason" value={reason} onChange={setReason} rows={3} />
      </Field>
      {cancel.isError ? <Alert title="Not cancelled">{(cancel.error as Error).message}</Alert> : null}
      <div className="flex items-center justify-end gap-2 border-t border-ink-800 pt-4">
        <button
          type="button"
          className="btn-secondary !py-2 !text-[14px]"
          onClick={onDone}
        >
          Keep RFQ
        </button>
        <button
          type="submit"
          className="btn-primary !py-2 !text-[14px]"
          disabled={cancel.isPending || reason.trim().length < 3}
        >
          {cancel.isPending ? <Spinner /> : null}
          Cancel this RFQ
        </button>
      </div>
    </form>
  );
}

// --- recipients and quotations --------------------------------------------

/**
 * A response reads as a dot and its word. Colour never carries the meaning on
 * its own — the label is always present.
 */
function ToneWord({ tone, label }: { tone: { dot: string; text: string }; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden />
      <span className={cn("text-[15px]", tone.text)}>{label}</span>
    </span>
  );
}

const RESPONSE_TONES: Record<string, { dot: string; text: string }> = {
  QUOTED: { dot: "bg-emerald-500", text: "text-emerald-600" },
  PENDING: { dot: "bg-amber-500", text: "text-amber-600" },
  EXPIRED: { dot: "bg-slate-500", text: "text-slate-500" },
  CLOSED: { dot: "bg-slate-500", text: "text-slate-500" },
};

const NEUTRAL_TONE = { dot: "bg-slate-500", text: "text-slate-500" };

/**
 * Who has the RFQ, and what has come back.
 *
 * This is the tracking half of the Vendors tab. It is only about responses: the
 * commercial comparison lives under Quotations, so nothing here repeats a rate.
 */
function RecipientsSection({
  rfqId,
  status,
  recipients,
  onDone,
}: {
  rfqId: string;
  status: string;
  recipients: RfqRecipient[];
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const remind = useMutation({
    mutationFn: (recipientId: string) => remindRfq(rfqId, [recipientId]),
    onSuccess: () => onDone(),
    onSettled: () => setBusy(null),
  });

  const remindAll = useMutation({
    mutationFn: () => remindRfq(rfqId),
    onSuccess: () => onDone(),
  });

  const pending = recipients.filter((recipient) => recipient.responseStatus === "PENDING");

  // A cancelled RFQ has nothing to chase, and the backend refuses the call
  // outright; a finalised one has already been awarded. Offering the button would
  // only produce an error (or a pointless mail), so it is removed rather than
  // left to fail.
  const remindersOff = status === "CANCELLED" || status === "FINALISED";

  return (
    <>
      {recipients.length === 0 ? (
        <p className="text-sm text-slate-500">
          Nobody has been sent this RFQ yet. Pick vendors above and send.
        </p>
      ) : (
        <>
          {!remindersOff && pending.length > 0 ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="btn-secondary px-4 py-2 text-sm"
                onClick={() => remindAll.mutate()}
                disabled={remindAll.isPending}
              >
                {remindAll.isPending ? <Spinner /> : null}
                Remind all pending ({pending.length})
              </button>
              {remindAll.isError ? (
                <span className="text-[13px] text-red-600">{(remindAll.error as Error).message}</span>
              ) : null}
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <Table className="min-w-[52rem]">
              <THead>
                <tr>
                  <TH>Vendor</TH>
                  <TH>Response</TH>
                  <TH>First viewed</TH>
                  <TH>Reminders</TH>
                  <TH />
                </tr>
              </THead>
              <TBody>
                {recipients.map((recipient) => (
                  <TR key={recipient.recipientId} className="align-top">
                    <TD>
                      <Link
                        to="/app/vendors/$vendorId"
                        params={{ vendorId: recipient.vendorId }}
                        className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                      >
                        {recipient.vendorName}
                      </Link>
                      <p className="mt-0.5 text-[13px] text-slate-500">
                        {recipient.emails.length > 0
                          ? recipient.emails.join(", ")
                          : "No email on file"}
                      </p>
                    </TD>
                    <TD>
                      <ToneWord
                        tone={RESPONSE_TONES[recipient.responseStatus] ?? NEUTRAL_TONE}
                        label={RESPONSE_LABELS[recipient.responseStatus] ?? recipient.responseStatus}
                      />
                      {recipient.respondedAt ? (
                        <p className="mt-1 text-[13px] text-slate-500">
                          {formatDate(recipient.respondedAt)}
                        </p>
                      ) : null}
                    </TD>
                    <TD className="text-[13px] text-slate-600">
                      {recipient.firstViewedAt ? formatDate(recipient.firstViewedAt) : "Not opened"}
                    </TD>
                    <TD className="text-[13px] text-slate-600">
                      <span className="tabular-nums">{recipient.reminderCount}</span>
                      {recipient.lastReminderAt ? (
                        <p className="text-slate-500">Last {formatDate(recipient.lastReminderAt)}</p>
                      ) : null}
                    </TD>
                    <TD align="right">
                      {!remindersOff && recipient.responseStatus === "PENDING" ? (
                        <button
                          type="button"
                          className="btn-secondary px-2.5 py-1.5 text-[13px]"
                          onClick={() => {
                            setBusy(recipient.recipientId);
                            remind.mutate(recipient.recipientId);
                          }}
                          disabled={busy === recipient.recipientId}
                        >
                          {busy === recipient.recipientId ? <Spinner /> : null}
                          Remind
                        </button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </>
      )}
    </>
  );
}

function InboundRepliesSection({ rfqId }: { rfqId: string }) {
  const replies = useQuery({
    queryKey: ["rfq-replies", rfqId],
    queryFn: () => loadRfqReplies(rfqId, "ALL"),
  });

  const pending = replies.data?.replies.filter((reply) => reply.status === "PENDING").length ?? 0;

  return (
    <>
      {replies.isLoading ? (
        <div className="flex items-center gap-2 text-[14px] text-slate-500">
          <Spinner /> Loading replies
        </div>
      ) : replies.error ? (
        <Alert tone="error">{(replies.error as Error).message}</Alert>
      ) : (replies.data?.replies.length ?? 0) === 0 ? (
        <p className="text-[14px] text-slate-500">
          No replies yet. Email answers from the invited vendors appear here once they are matched to
          this RFQ.
        </p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={pending > 0 ? "amber" : "neutral"}>{pending} pending</Badge>
            <span className="text-[13px] text-slate-500">
              {replies.data?.replies.length} repl
              {(replies.data?.replies.length ?? 0) === 1 ? "y" : "ies"} in this conversation
            </span>
          </div>

          <div className="divide-y divide-ink-800 border-y border-ink-800">
            {replies.data?.replies.map((reply) => (
              <article key={reply.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-slate-900">
                      {reply.vendor?.name ?? reply.fromAddress}
                    </p>
                    <p className="mt-0.5 text-[13px] text-slate-500">
                      {reply.subject ?? "No subject"} · Email ·{" "}
                      {new Date(reply.receivedAt).toLocaleString("en-IN")}
                    </p>
                  </div>
                  <StatusBadge status={reply.status} />
                </div>
                <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap font-sans text-[14px] leading-6 text-slate-700">
                  {reply.bodyText}
                </pre>
                <FactGrid className="mt-3 sm:grid-cols-3 lg:grid-cols-3">
                  <Fact
                    label="Quoted rate"
                    value={
                      reply.parsedRentalRate === null
                        ? "—"
                        : `${reply.parsedRentalRate.toLocaleString("en-IN")} ${
                            reply.parsedRateBasis?.replaceAll("_", " ").toLowerCase() ?? ""
                          }`
                    }
                  />
                  <Fact
                    label="Validity"
                    value={
                      reply.parsedValidityDate
                        ? new Date(reply.parsedValidityDate).toLocaleDateString("en-IN")
                        : "—"
                    }
                  />
                  <Fact
                    label="Crane"
                    value={reply.crane?.serialRegistrationNo ?? "Not matched"}
                  />
                </FactGrid>
                {reply.parseNote ? (
                  <p className="mt-2 text-[13px] text-amber-700">{reply.parseNote}</p>
                ) : null}
                {reply.convertedQuotationId ? (
                  <p className="mt-2 text-[13px] text-emerald-700">
                    Converted to quotation {reply.convertedQuotationId.slice(0, 8)}.
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Received quotations (brief 7.9).
 *
 * Read-only for sales; the award action is admin-only (brief 6.7) and the
 * screen reflects that rather than guessing — the backend refuses the request
 * from a sales token regardless of what this UI shows. An award is final: it
 * books the winning crane, closes the RFQ and emails every vendor on the
 * invitation, so the confirm step names its consequences before it runs.
 */
const SOURCE_LABELS: Record<string, string> = {
  PORTAL: "Portal",
  WHATSAPP: "WhatsApp",
  EMAIL: "Email",
  MANUAL: "Manual",
  NEGOTIATED: "Negotiated",
};

function money(value: number): string {
  return value.toLocaleString("en-IN");
}

function QuotationsSection({
  rfqId,
  quotations,
  canAward,
  canCounter,
  openNegotiationCraneKeys,
  agreedNegotiationCraneKeys,
  closed,
  deadlinePassed,
  submissionDeadline,
  startDateTbc,
  defaultStartDate,
  onDone,
}: {
  rfqId: string;
  quotations: ReceivedQuotation[];
  canAward: boolean;
  canCounter: boolean;
  openNegotiationCraneKeys: Set<string>;
  agreedNegotiationCraneKeys: Set<string>;
  closed: boolean;
  deadlinePassed: boolean;
  submissionDeadline: string;
  startDateTbc: boolean;
  defaultStartDate: string;
  onDone: () => void;
}) {
  const [awarding, setAwarding] = useState<ReceivedQuotation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [blockedToast, setBlockedToast] = useState<string | null>(null);
  const closeBlockedToast = useCallback(() => setBlockedToast(null), []);

  // Current offers first, cheapest on top; superseded versions sink to the end.
  const sorted = [...quotations].sort((left, right) => {
    if (left.isLatest !== right.isLatest) return left.isLatest ? -1 : 1;
    return left.totalQuotedValue - right.totalQuotedValue;
  });
  const current = sorted.filter((quotation) => quotation.isLatest);
  const lowestId = current.length > 1 ? current[0]?.quotationId : null;
  const superseded = sorted.filter((quotation) => !quotation.isLatest);

  const renderActions = (quotation: ReceivedQuotation) => {
    const awardable = quotation.isLatest && quotation.status === "SUBMITTED";
    const key = `${quotation.vendorId}:${quotation.craneId}`;
    const openNegotiation = openNegotiationCraneKeys.has(key);
    const agreedNegotiation = agreedNegotiationCraneKeys.has(key);
    const awardBlockedReason = !awardable
      ? "Only the latest Submitted version can be awarded"
      : openNegotiation
        ? "Resolve the open negotiation in the Negotiations tab before awarding"
        : null;
    return (
      <>
        {canCounter && !closed && !deadlinePassed ? (
          <CounterButton
            rfqId={rfqId}
            quotation={quotation}
            submissionDeadline={submissionDeadline}
            disabled={!awardable || openNegotiation || agreedNegotiation}
            disabledReason={
              openNegotiation
                ? "This crane already has an open negotiation — respond in the Negotiations tab"
                : agreedNegotiation
                  ? "Terms were agreed in the Negotiations tab — award the agreed quotation instead"
                  : undefined
            }
            onBlocked={(reason) => {
              setNotice(null);
              setBlockedToast(reason);
            }}
            onDone={() => {
              setBlockedToast(null);
              onDone();
            }}
          />
        ) : null}
        {canAward && !closed ? (
          <button
            type="button"
            className={cn(
              "btn-primary !py-2 !text-[14px]",
              awardBlockedReason && "cursor-not-allowed opacity-50",
            )}
            aria-disabled={Boolean(awardBlockedReason)}
            title={awardBlockedReason ? `Blocked — ${awardBlockedReason}` : undefined}
            onClick={() => {
              if (awardBlockedReason) {
                setNotice(null);
                setBlockedToast(awardBlockedReason);
                return;
              }
              setNotice(null);
              setBlockedToast(null);
              setAwarding(quotation);
            }}
          >
            Award quotation
          </button>
        ) : null}
      </>
    );
  };

  return (
    <div className="space-y-4">
      {notice ? (
        <Alert tone="success" title="Awarded">
          {notice}
        </Alert>
      ) : null}

      {quotations.length === 0 ? (
        <div className="border-y border-ink-800 py-8 text-center">
          <p className="text-[16px] font-medium text-white">No quotations yet</p>
          <p className="mt-1 text-[14px] text-slate-500">
            They appear here as vendors submit them.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-slate-500">
            {current.length} current quotation{current.length === 1 ? "" : "s"} ·{" "}
            {closed ? "This RFQ is finalised." : "Lowest total first."}
          </p>

          {current.length > 0 ? (
            <QuoteComparisonTable
              quotations={current}
              lowestId={lowestId ?? null}
              sourceLabel={(quotation) => SOURCE_LABELS[quotation.source] ?? "Manual"}
              renderActions={renderActions}
            />
          ) : null}

          {superseded.length > 0 ? (
            <details className="group border-t border-ink-800 pt-3">
              <summary className="cursor-pointer text-[14px] font-medium text-slate-500 hover:text-white">
                Superseded versions ({superseded.length})
                <span className="ml-2 text-[13px] font-normal text-slate-500">
                  Older quotes kept for the record — only the latest version can be countered or
                  awarded.
                </span>
              </summary>
              <div className="mt-3">
                <QuoteComparisonTable
                  quotations={superseded}
                  lowestId={null}
                  sourceLabel={(quotation) => SOURCE_LABELS[quotation.source] ?? "Manual"}
                  renderActions={renderActions}
                  muted
                />
              </div>
            </details>
          ) : null}
        </div>
      )}

      {blockedToast ? (
        <Toast
          title="Action blocked"
          message={blockedToast}
          onClose={closeBlockedToast}
        />
      ) : null}

      {awarding ? (
        <AwardDialog
          rfqId={rfqId}
          quotation={awarding}
          startDateTbc={startDateTbc}
          defaultStartDate={defaultStartDate}
          onClose={() => setAwarding(null)}
          onDone={(message) => {
            setAwarding(null);
            setBlockedToast(null);
            setNotice(message);
            onDone();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Awarding is final, so it gets its own dialog rather than a form wedged into
 * a table cell. The shared shell keeps focus in the dialog and makes Escape and
 * the backdrop behave the same as every other action on this screen.
 */
function AwardDialog({
  rfqId,
  quotation,
  startDateTbc,
  defaultStartDate,
  onClose,
  onDone,
}: {
  rfqId: string;
  quotation: ReceivedQuotation;
  startDateTbc: boolean;
  defaultStartDate: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [startDate, setStartDate] = useState(startDateTbc ? defaultStartDate : "");
  const [endDate, setEndDate] = useState("");

  const award = useMutation({
    mutationFn: () =>
      awardQuotation(rfqId, quotation.quotationId, {
        reason,
        dates: startDateTbc ? { startDate, endDate } : undefined,
      }),
    onSuccess: (result) => {
      const detail = result.result.partial
        ? `Partial award (${result.result.awardedCount} of ${result.result.quantity}); the other quotations stay open.`
        : `${result.result.rejectedCount} other quotation(s) marked Rejected and the RFQ finalised.`;
      onDone(
        `${detail} ${result.result.notifiedAwarded} award email(s) and ${result.result.notifiedRejected} rejection email(s) sent.`,
      );
    },
  });

  const datesMissing = startDateTbc && (startDate === "" || endDate === "");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        <span className="block">
          <span className="block font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
            Final decision
          </span>
          <span className="enq-serif mt-1 block text-[22px] leading-tight font-semibold text-white">
            Award to {quotation.vendorName}
          </span>
        </span>
      }
      description={`${quotation.craneDescription} · ₹${money(quotation.totalQuotedValue)} ${quotation.taxBasis === "INCLUSIVE_OF_GST" ? "incl. GST" : "excl. GST"}`}
      className="sm:max-w-[620px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            className="btn-secondary !py-2 !text-[14px]"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary !py-2 !text-[14px]"
            onClick={() => award.mutate()}
            disabled={award.isPending || datesMissing}
          >
            {award.isPending ? <Spinner /> : null}
            Confirm award
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <ul className="space-y-1.5 text-[14px] leading-5 text-slate-500">
          <li>• Reserves the crane for the requirement window.</li>
          <li>• Emails the vendor about the award.</li>
          <li>• Other quotations stay open until the full quantity is awarded.</li>
        </ul>

        {startDateTbc ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Reservation start" htmlFor="award-start" required>
              <TextInput id="award-start" type="date" value={startDate} onChange={setStartDate} />
            </Field>
            <Field label="Reservation end" htmlFor="award-end" required>
              <TextInput id="award-end" type="date" value={endDate} onChange={setEndDate} />
            </Field>
          </div>
        ) : null}

        <Field label="Remarks" htmlFor="award-reason" hint="Optional. Included in the emails.">
          <TextArea id="award-reason" value={reason} onChange={setReason} rows={2} />
        </Field>

        {award.isError ? (
          <Alert title="Award failed">{(award.error as Error).message}</Alert>
        ) : null}
      </div>
    </Dialog>
  );
}

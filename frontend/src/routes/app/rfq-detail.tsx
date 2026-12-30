import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, UserPlus, X } from "lucide-react";
import {
  cancelRfq,
  getCandidates,
  getRfq,
  getRfqAudit,
  type RfqAuditEvent,
  type CandidateMode,
  type RfqDetail,
} from "@/lib/rfqs";
import { EditRfqFieldsDialog } from "@/components/edit-rfq-fields-dialog";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill } from "@/components/ui/status-pill";
import { Tabs } from "@/components/ui/tabs";
import { Field, Select, TextArea } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { RFQ_STATUS_LABELS } from "@/lib/rfqs";
import { RFQ_CANCEL_NOTICE, RFQ_CANCEL_REASONS, rfqStatusPillTone } from "@/lib/rfq-display";
import { extraTermRows } from "@/lib/quotations";
import {
  formatCalendarDate,
  formatCapacityT,
  formatDateTime,
  formatInr,
  formatIstDayMonth,
  formatItemReference,
  pluralWord,
} from "@/lib/format";
import { cityOf, craneTypeLabel, siteLabel, titleCase } from "@/lib/format";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";
import { loadRfqReplies, REPLY_STATUS_LABELS, REPLY_STATUS_TONES } from "@/lib/replies";
import { useAuth } from "@/lib/auth";
import { VendorRfqDetailPage } from "@/routes/app/vendor-rfq-detail";
import { VendorPickerSection, type SendOutcome } from "./rfq-detail/vendor-picker";
import { InvitedVendorsSection } from "./rfq-detail/invited-vendors";
import { ThreadComparisonSection } from "@/components/threads/thread-comparison";
import { RequirementSummary } from "@/components/threads/requirement-summary";
import { craneCodeText } from "@/components/ui/crane-code";

/**
 * One RFQ: pick vendors, dispatch, and track (brief 7.9).
 *
 * Drafts and sent RFQs share this screen deliberately. The requirement is
 * immutable once sent, so everything above the action bar is read-only from
 * then on; below it, the same vendor list and picker stay visible because
 * following up on an RFQ means re-reading who was offered it and how far away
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
  | "audit";

const DETAIL_TABS: Array<{ value: DetailTab; label: string }> = [
  { value: "overview", label: "Overview" },
  { value: "vendors", label: "Vendors" },
  { value: "quotations", label: "Quotations" },
  { value: "replies", label: "Replies" },
  { value: "audit", label: "Audit trail" },
];

/** A ruled block inside the single RFQ workspace panel. */
function WorkspaceSection({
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
          <h2 className="text-[16px] 2xl:text-[17px] font-semibold text-white">{title}</h2>
        </div>
        {description || actions ? (
          <div className="flex flex-wrap items-center gap-3">
            {description ? <p className="text-[14px] 2xl:text-[15px] text-slate-500">{description}</p> : null}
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
        "flex flex-wrap overflow-hidden rounded-lg border border-ink-800 border-b-0 bg-ink-900",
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
    <div
      className={cn(
        "min-w-0 flex-1 basis-1/2 border-b border-ink-800 px-3.5 py-2.5 sm:basis-1/3 lg:basis-1/4",
        wide && "sm:basis-2/3 lg:basis-1/2",
      )}
    >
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
            "text-[14px] 2xl:text-[15px]",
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
  const routeSearch = useSearch({ strict: false }) as {
    tab?: string;
    thread?: string;
    edit?: "fields";
  };

  const detail = useQuery({ queryKey: ["rfq", rfqId], queryFn: () => getRfq(rfqId) });
  const rfq = detail.data?.rfq;

  // The picker's ranking is remembered per browser; the shortlist is not, so a
  // stale selection can never be sent days later by accident.
  const [mode] = useState<CandidateMode>(readStoredMode);
  const { theme } = useTheme();
  const [addingVendors, setAddingVendors] = useState(false);
  /** Overview shows one block at a time: the requirement or the commercial terms. */
  const [overviewTab, setOverviewTab] = useState<"requirement" | "terms">("requirement");
  const [actionForm, setActionForm] = useState<"cancel" | null>(null);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfqs"] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-candidates", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-audit", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-threads", rfqId] });
  };

  const isDraft = rfq?.status === "DRAFT";
  const isCancelled = rfq?.status === "CANCELLED";
  const isExpired = rfq?.status === "EXPIRED";
  const isOpen = rfq?.status === "OPEN";

  // Sending is gated by the same capability the server checks (`rfq:dispatch`),
  // not by the role name: an admin holds it as an override, and a management
  // viewer holds no operational capability at all. Falling back to the roles
  // that hold it today covers an older `/auth/me` without the list.
  const canDispatch = user?.capabilities
    ? user.capabilities.includes("rfq:dispatch")
    : user?.role === "sales_user" || user?.role === "admin_user";
  const canRemind = user?.capabilities
    ? user.capabilities.includes("rfq:remind")
    : user?.role === "sales_user" || user?.role === "admin_user";

  // The same query the picker reads, owned here so the Vendors tab can say how
  // many vendors are available before the section below has rendered.
  const showPicker = Boolean(rfq) && (isDraft === true || addingVendors) && !isCancelled && !isExpired;
  const candidates = useQuery({
    queryKey: ["rfq-candidates", rfqId, mode, "v2"],
    queryFn: () => getCandidates(rfqId, mode),
    enabled: showPicker,
  });

  // A draft opens on the vendor picker because that is the only thing standing
  // between it and a send; everything else opens on the requirement. The choice
  // is in the URL so a section can be linked to.
  const tab: DetailTab = routeSearch.thread
    ? "quotations"
    : (DETAIL_TABS.find((entry) => entry.value === routeSearch.tab)?.value ??
      (isDraft ? "vendors" : "overview"));

  const setTab = (next: DetailTab) => {
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { tab: next },
      replace: true,
    });
  };

  const editFieldsOpen = routeSearch.edit === "fields" && isDraft && Boolean(rfq?.enquiryLineId);

  function openEditFields() {
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { tab, edit: "fields" },
      replace: true,
    });
  }

  function closeEditFields() {
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { tab, edit: undefined },
      replace: true,
    });
  }

  const tabCount = (entry: DetailTab): number | undefined => {
    if (!rfq) return undefined;
    if (entry === "vendors") {
      // Vendors actually invited; a draft's matching cranes are not invitations.
      return rfq.recipients.length || undefined;
    }
    if (entry === "quotations") {
      // The tab lists one row per vendor and crane, so its badge counts crane
      // quote threads — not quotation records, which include every counter and
      // revision and would read as more cranes than were actually sent.
      return rfq.threads.length || undefined;
    }
    return undefined;
  };

  // The overview reports cranes that have had a vendor price, not raw quotation
  // records. A thread with two counters is still one quoted crane.
  const quotedCraneCount = rfq
    ? new Set(
        rfq.quotations
          .filter((quotation) => quotation.offeredBy === "VENDOR")
          .map((quotation) => quotation.threadId),
      ).size
    : 0;

  function handleSent(result: SendOutcome) {
    setOutcome(result);
    setAddingVendors(false);
    invalidate();
    // The picker gives way to the invitation summary once the refetch lands;
    // bring it into view rather than leaving the user at the top of a changed page.
    window.setTimeout(() => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document
        .getElementById("rfq-vendors-summary")
        ?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    }, 350);
  }

  return (
    <div className={enquiryPageClass(theme, "enq-detail font-[450]")}>
      {/* ---------------------------------------------------- slim header */}
      <header className="pb-4">
        <div className="flex w-full items-center justify-between gap-3">
          <PageBackButton to="/app/enquiries" className="text-slate-400 hover:text-white" />
          {rfq ? (
            <RfqHeaderActions
              isDraft={isDraft && Boolean(rfq.enquiryLineId)}
              canCancel={!isCancelled && !isExpired && rfq.status !== "AWARDED"}
              onEditDraft={openEditFields}
              onCancel={() => setActionForm(actionForm === "cancel" ? null : "cancel")}
            />
          ) : null}
        </div>

        {rfq ? (
          <div className="mt-3 flex w-full flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <p className="font-mono text-[14px] 2xl:text-[15px] tracking-[0.12em] text-slate-500 uppercase">
                Request for quotation
              </p>
              <h1 className="enq-serif enq-value-mono mt-1 text-[32px] 2xl:text-[34px] leading-tight font-semibold text-white">
                {rfq.rfqNumber}
              </h1>
              <p className="mt-1.5 text-[16px] 2xl:text-[17px] text-slate-500">
                {craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)} · {formatCapacityT(rfq.capacityT)}
                {" · "}{cityOf(rfq)}
                {rfq.siteState ? `, ${titleCase(rfq.siteState.name)}` : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={rfqStatusPillTone(rfq.status)}>
                {RFQ_STATUS_LABELS[rfq.status]}
              </StatusPill>
              <span className="font-mono text-[14px] 2xl:text-[15px] text-slate-500">
                Created {formatIstDayMonth(rfq.createdAt)} ·{" "}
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
            <span className="block font-mono text-[14px] 2xl:text-[15px] font-medium tracking-[0.12em] text-slate-500 uppercase">
              RFQ action
            </span>
            <span className="enq-serif mt-1 block text-[24px] 2xl:text-[26px] leading-tight font-semibold text-white">
              Cancel this RFQ
            </span>
          </span>
        }
        description={RFQ_CANCEL_NOTICE}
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
        ) : null}
      </Dialog>

      {rfq ? (
        <EditRfqFieldsDialog
          open={editFieldsOpen}
          onClose={closeEditFields}
          rfq={rfq}
          onSaved={invalidate}
        />
      ) : null}

      <div className="w-full space-y-4">
        {detail.isLoading ? (
          <div className="enq-card flex items-center gap-2 px-5 py-10 text-[15px] 2xl:text-[16px] text-slate-500">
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
                    label="Crane quotes"
                    value={String(rfq.threads.length)}
                    note={rfq.threads.length === 0 ? "No invitations sent" : undefined}
                  />
                  <Metric
                    label="Cranes quoted"
                    value={String(quotedCraneCount)}
                    note={
                      rfq.threads.length > 0 ? `of ${rfq.threads.length}` : "None sent"
                    }
                    tone={quotedCraneCount > 0 ? "emerald" : undefined}
                  />
                </div>

                <div role="tablist" aria-label="RFQ overview" className="flex gap-1 border-b border-ink-800 px-3 sm:px-4">
                  {(
                    [
                      ["requirement", "Requirement", null],
                      ["terms", "Commercial terms", commercialTermRows(rfq).length],
                    ] as const
                  ).map(([key, label, count]) => {
                    const selected = overviewTab === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setOverviewTab(key)}
                        className={cn(
                          "relative flex items-center gap-2 px-3 py-3.5 text-[16px] font-semibold transition-colors 2xl:text-[17px]",
                          selected ? "text-white" : "text-slate-500 hover:text-white",
                        )}
                      >
                        {label}
                        {count !== null ? (
                          <span className="rounded-full bg-ink-850 px-2 py-0.5 text-[13px] font-medium text-slate-500 tabular-nums 2xl:text-[14px]">
                            {count}
                          </span>
                        ) : null}
                        {selected ? (
                          <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent-500" aria-hidden />
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {overviewTab === "requirement" ? (
                <WorkspaceSection
                  index="01"
                  title="Requirement"
                  description="Frozen once the RFQ is sent."
                >
                  {rfq.siteLocationUnverified ? (
                    <Alert tone="info">
                      Location unverified — this site has no map pin, so crane
                      distances are unavailable until a pin is confirmed.
                    </Alert>
                  ) : null}
                  <FactGrid>
                    <Fact
                      label="Crane"
                      value={craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)}
                    />
                    <Fact
                      label="Capacity"
                      value={formatCapacityT(rfq.capacityT)}
                    />
                    <Fact label="Job site" value={siteLabel(rfq)} />
                    <Fact
                      label="Start date"
                      value={
                        rfq.startDateTbc
                          ? "To be confirmed"
                          : formatCalendarDate(rfq.requiredStartDate)
                      }
                    />
                    <Fact
                      label="Duration"
                      value={`${rfq.durationValue} ${pluralWord(rfq.durationValue, rfq.durationUnit === "MONTHS" ? "month" : "day")}`}
                    />
                    {requirementExtras(rfq).map(([label, value]) => (
                      <Fact key={label} label={label} value={value} />
                    ))}
                  </FactGrid>

                  <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-ink-800 pt-3 text-[15px] 2xl:text-[16px] text-slate-500">
                    <span>Enquiry</span>
                    <Link
                      to="/app/enquiries"
                      search={{ q: rfq.enquiryNo }}
                      className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                    >
                      {formatItemReference(rfq.enquiryNo, rfq.lineNo)}
                    </Link>
                    {rfq.enquiryLineId ? (
                      <Link
                        to="/app/enquiries/lines/$lineId/edit"
                        params={{ lineId: rfq.enquiryLineId }}
                        className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                      >
                        Open item
                      </Link>
                    ) : null}
                    <span>·</span>
                    <span>{rfq.sentAt ? `Sent ${formatDateTime(rfq.sentAt)}` : "Not sent yet"}</span>
                  </div>
                </WorkspaceSection>
                ) : (
                  <CommercialTerms rfq={rfq} />
                )}
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-vendors"
                aria-labelledby="rfq-tab-vendors"
                className={cn(tab !== "vendors" && "hidden")}
              >
                <div
                  id="rfq-vendors-summary"
                  className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-4 py-3 sm:px-6"
                >
                  <p className="text-[14px] 2xl:text-[15px] text-slate-500 tabular-nums">
                    {rfq.recipients.length === 0
                      ? "No vendors invited yet."
                      : `${rfq.recipients.length} vendor${rfq.recipients.length === 1 ? "" : "s"} invited.`}
                  </p>
                  {isOpen ? (
                    addingVendors ? (
                      <button
                        type="button"
                        className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
                        onClick={() => setAddingVendors(false)}
                      >
                        Stop adding
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
                        onClick={() => {
                          setAddingVendors(true);
                          setOutcome(null);
                        }}
                      >
                        <UserPlus className="size-4" aria-hidden />
                        Send to more vendors
                      </button>
                    )
                  ) : null}
                </div>

                {(() => {
                  const failedWhatsApp = rfq.recipients.filter(
                    (r) => r.whatsappDelivery?.status === "failed" || (r.whatsappNotifications?.length ?? 0) > 0,
                  );
                  if (failedWhatsApp.length === 0 || addingVendors) return null;
                  return (
                    <div className="mx-4 my-3 rounded-lg border border-amber-300/40 bg-amber-500/10 px-3 py-2 text-[13px] text-amber-200 sm:mx-6">
                      <p className="font-medium">
                        WhatsApp failed for {failedWhatsApp.length} vendor{failedWhatsApp.length === 1 ? "" : "s"} — email is sent separately; follow up on WhatsApp if needed.
                      </p>
                      <p className="mt-0.5 text-amber-100/80">
                        {failedWhatsApp
                          .map((r) => {
                            const parts = [
                              ...(r.whatsappDelivery?.status === "failed" ? ["invite"] : []),
                              ...(r.whatsappNotifications ?? []).map((n) => n.label.toLowerCase()),
                            ];
                            return `${r.vendorName} (${[...new Set(parts)].join(", ")})`;
                          })
                          .join("; ")}
                      </p>
                    </div>
                  );
                })()}

                {rfq.recipients.length > 0 && !addingVendors ? (
                  <div className="border-b border-ink-800">
                    <InvitedVendorsSection
                      rfq={rfq}
                      canRemind={canRemind && (isOpen || isDraft)}
                    />
                  </div>
                ) : null}

                {showPicker ? (
                  <WorkspaceSection
                    index="02"
                    title="Choose vendors"
                    description="Tick the cranes you want invited, then choose channels and send."
                  >
                    <VendorPickerSection
                      rfq={rfq}
                      alreadySent={rfq.recipients.map((recipient) => recipient.vendorId)}
                      sentCraneIds={rfq.recipients.flatMap(
                        (recipient) => recipient.taggedCraneIds,
                      )}
                      disabled={isCancelled || isExpired}
                      sendBlockedReason={canDispatch ? null : "Your account cannot send RFQs."}
                      candidates={candidates}
                      onSent={handleSent}
                    />
                  </WorkspaceSection>
                ) : null}

                {outcome ? (
                  <div className="border-b border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 text-[15px] 2xl:text-[16px] text-emerald-700 sm:px-6">
                    <p className="font-medium">
                      {outcome.sent === 0 && outcome.skipped
                        ? "Nobody new to email"
                        : `Sent to ${outcome.sent} vendor${outcome.sent === 1 ? "" : "s"}`}
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      {outcome.sent === 0 && outcome.skipped
                        ? "Every selected vendor already has this RFQ."
                        : "The vendors can now quote from their portal."}
                      {outcome.sent > 0 && outcome.skipped
                        ? ` ${outcome.skipped} vendor${outcome.skipped === 1 ? " already had" : "s already had"} it and ${outcome.skipped === 1 ? "was" : "were"} not emailed again.`
                        : ""}
                    </p>
                  </div>
                ) : null}
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-quotations"
                aria-labelledby="rfq-tab-quotations"
                className={cn(tab !== "quotations" && "hidden")}
              >
                <WorkspaceSection
                  id="rfq-quotations-list"
                  index="04"
                  title="Quotations"
                  description="One row per vendor and crane. Open a row to see the offer and its history."
                >
                  <ThreadComparisonSection
                    rfqId={rfqId}
                    actor="SML"
                    initialThreadId={routeSearch.thread}
                    onDone={invalidate}
                    renderBeforeOffer={() => <RequirementSummary rfq={rfq} />}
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
                  index="05"
                  title="Inbound replies"
                  description="Email answers matched to this RFQ, as they arrive."
                >
                  <InboundRepliesSection rfqId={rfqId} />
                </WorkspaceSection>
              </div>

              <div
                role="tabpanel"
                id="rfq-tab-panel-audit"
                aria-labelledby="rfq-tab-audit"
                className={cn(tab !== "audit" && "hidden")}
              >
                <WorkspaceSection
                  index="06"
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
    ["Weight to be lifted", rfq.liftLoadT !== null ? formatCapacityT(rfq.liftLoadT) : null],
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

/** The commercial terms that were filled in, label and value. */
function commercialTermRows(rfq: RfqView): Array<[string, string]> {
  const rows: Array<[string, string | null]> = [
    ["Payment terms", rfq.paymentTerms],
    ["OT charges", rfq.otCharges],
    ["Breakdown charges", rfq.breakdownTerms],
    ["Mobilisation & demobilisation", rfq.mobilisationTerms],
    ["Diesel scope", rfq.dieselScope],
    ["Working hours / shift", rfq.workingHoursShift],
    [
      "Working days per month",
      rfq.workingDaysPerMonth === null ? null : `${rfq.workingDaysPerMonth} days / month`,
    ],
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
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

/** Commercial terms: only what was filled in, shown on its own overview tab. */
function CommercialTerms({ rfq }: { rfq: RfqView }) {
  const filled = commercialTermRows(rfq);
  const hasContact = Boolean(rfq.smlContactName || rfq.smlContactMobile || rfq.smlContactEmail);

  return (
    <section className="px-4 py-5 sm:px-6">
      <div className="space-y-4">
        {filled.length > 0 ? (
          <FactGrid>
            {filled.map(([label, value]) => (
              <Fact key={label} label={label} value={value} />
            ))}
          </FactGrid>
        ) : (
          <p className="text-[15px] 2xl:text-[16px] text-slate-500">No commercial terms were added to this RFQ.</p>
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
            <ul className="mt-1 space-y-0.5 text-[15px] 2xl:text-[16px] text-slate-700">
              {rfq.attachments.map((file) => (
                <li key={file.id}>{file.fileName}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

// --- audit trail -----------------------------------------------------------

const AUDIT_FIELD_LABELS: Record<string, string> = {
  capacityT: "Capacity",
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

/** "rentalRate" → "Rental rate"; "OTHER_VENDOR_AWARDED" → "Other vendor awarded". */
function humanise(key: string): string {
  if (!key) return "";
  const words = key.includes("_") ? key.toLowerCase().replaceAll("_", " ") : key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Which email this was, in words: "rfq_invite" → "RFQ invitation". */
function templateLabel(template: string | null): string | null {
  if (!template) return null;
  const known: Record<string, string> = {
    rfq_invitation: "RFQ invitation",
    rfq_quote_reminder: "Quote reminder",
    quotation_received: "New quotation alert to SML",
    thread_counter_to_vendor: "Counter-offer to the vendor",
    thread_rejected: "Offer rejected notice",
    thread_awarded: "Award notice",
  };
  return known[template] ?? humanise(template);
}

/** The fields an edit touched, by label. */
function changedFields(event: RfqAuditEvent): string | undefined {
  const keys = new Set([...Object.keys(event.oldValue ?? {}), ...Object.keys(event.newValue ?? {})]);
  const labels = [...keys]
    .filter((key) => !["rfqId", "vendorId", "quotationId", "craneId"].includes(key))
    .map((key) => AUDIT_FIELD_LABELS[key] ?? humanise(key));
  return labels.length > 0 ? labels.join(", ") : undefined;
}

/** A recorded value as text: dates read as dates, objects and lists flattened. */
function auditValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString("en-IN");
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return formatDateTime(value);
    return /^[A-Z][A-Z_]+$/.test(value) ? humanise(value) : value;
  }
  if (Array.isArray(value)) return value.map(auditValue).join(", ") || "—";
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, inner]) => `${humanise(key)}: ${auditValue(inner)}`)
      .join(" · ");
  }
  return String(value);
}

/** Every recorded field of an event, before and after, for the details panel. */
function auditRows(event: RfqAuditEvent): Array<{ label: string; before: string | null; after: string }> {
  const before = event.oldValue ?? {};
  const after = event.newValue ?? {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !["rfqId", "quotationId", "craneId", "vendorId", "vendorIds"].includes(key),
  );
  return keys.map((key) => ({
    label: AUDIT_FIELD_LABELS[key] ?? humanise(key),
    before: key in before ? auditValue((before as Record<string, unknown>)[key]) : null,
    after: key in after ? auditValue((after as Record<string, unknown>)[key]) : "—",
  }));
}

const AUDIT_FILTERS = [
  { key: "all", label: "All" },
  { key: "rfq", label: "RFQ" },
  { key: "quotes", label: "Quotes & offers" },
  { key: "messages", label: "Messages & replies" },
  { key: "bookings", label: "Bookings" },
] as const;
type AuditFilter = (typeof AUDIT_FILTERS)[number]["key"];

function auditGroup(event: RfqAuditEvent): Exclude<AuditFilter, "all"> {
  if (event.entity === "message" || event.entity === "inbound_reply") return "messages";
  if (event.entity === "reservation") return "bookings";
  if (event.entity === "quotation" || event.entity === "quote_thread") return "quotes";
  return "rfq";
}

const ROLE_LABELS: Record<string, string> = {
  admin_user: "Admin",
  sales_user: "Sales",
  vendor_user: "Vendor",
};

/** One human sentence per event, plus an optional line of detail beneath it. */
function describeAudit(
  event: RfqAuditEvent,
  names: Record<string, string>,
): { title: string; detail?: string; tone: "neutral" | "good" | "warn" | "bad" } {
  const value = (event.newValue ?? {}) as Record<string, unknown>;
  const vendor = (event.vendorId ? names[event.vendorId] : null) ??
    (typeof value.vendorId === "string" ? names[value.vendorId] : null) ??
    "A vendor";

  const vendorOrNull =
    (event.vendorId ? names[event.vendorId] : null) ??
    (typeof value.vendorId === "string" ? names[value.vendorId] : null) ??
    null;

  if (event.entity === "message") {
    const channel = value.channel === "WHATSAPP" ? "WhatsApp" : "Email";
    const to = vendorOrNull ?? asString(value.to) ?? "a recipient";
    const what = templateLabel(asString(value.template));
    const subject = asString(value.subject);
    switch (event.action) {
      case "failed":
        return {
          title: `${channel} to ${to} failed to send`,
          detail: [what, asString(value.error)].filter(Boolean).join(" · ") || undefined,
          tone: "bad",
        };
      case "queued":
        return { title: `${channel} to ${to} queued`, detail: what ?? subject ?? undefined, tone: "neutral" };
      default:
        return {
          title: `${channel} sent to ${to}`,
          detail: [what, subject].filter(Boolean).join(" · ") || undefined,
          tone: "neutral",
        };
    }
  }

  if (event.entity === "inbound_reply") {
    const from = vendorOrNull ?? asString(value.from) ?? "A vendor";
    switch (event.action) {
      case "received":
        return {
          title: `${from} replied by ${value.channel === "WHATSAPP" ? "WhatsApp" : "email"}`,
          detail: asString(value.subject) ?? asString(value.excerpt) ?? undefined,
          tone: "neutral",
        };
      case "converted":
        return {
          title: `Reply from ${from} was turned into a quotation`,
          detail: value.automatic ? "Converted automatically" : "Converted after review",
          tone: "good",
        };
      case "conversion_failed":
        return {
          title: `Reply from ${from} could not be turned into a quotation`,
          detail: asString(value.reason) ?? undefined,
          tone: "warn",
        };
      case "edited":
        return { title: `Reply from ${from} was corrected`, detail: changedFields(event), tone: "neutral" };
      case "dismissed":
        return { title: `Reply from ${from} was dismissed`, detail: asString(value.note) ?? undefined, tone: "bad" };
      default:
        return { title: `Reply from ${from}: ${humanise(event.action)}`, tone: "neutral" };
    }
  }

  if (event.entity === "reservation") {
    const crane = asString(value.crane);
    const span =
      asString(value.startDate) && asString(value.endDate)
        ? `${formatCalendarDate(String(value.startDate))} – ${formatCalendarDate(String(value.endDate))}`
        : null;
    switch (event.action) {
      case "booked":
        return {
          title: `Crane ${crane ?? ""} booked${vendorOrNull ? ` with ${vendorOrNull}` : ""}`.replace("  ", " "),
          detail: span ?? undefined,
          tone: "good",
        };
      case "block":
        return { title: `Crane ${crane ?? ""} blocked`.trim(), detail: span ?? undefined, tone: "neutral" };
      case "release":
        return {
          title: `Crane ${crane ?? ""} booking released`.replace("  ", " "),
          detail: asString(value.reason) ?? asString(value.releaseReason) ?? span ?? undefined,
          tone: "warn",
        };
      case "completed":
        return { title: `Crane ${crane ?? ""} hire completed`.replace("  ", " "), detail: span ?? undefined, tone: "good" };
      default:
        return { title: `Booking ${humanise(event.action)}`, detail: span ?? undefined, tone: "neutral" };
    }
  }

  if (event.entity === "quote_thread" && (event.action === "opened" || event.action === "auto_closed")) {
    const crane = asString(value.crane);
    if (event.action === "opened") {
      return { title: `Crane quote opened with ${vendor}`, detail: crane ?? undefined, tone: "neutral" };
    }
    // An award closes the RFQ's other quotes as "not awarded", with the reason
    // saying whether another crane of the same vendor or another vendor won.
    const awardLoss = value.reason === "OTHER_VENDOR_AWARDED" || value.reason === "OTHER_CRANE_AWARDED";
    return {
      title: `Crane quote with ${vendor} ${awardLoss ? "not awarded" : "closed"}`,
      detail: [
        value.reason === "OTHER_VENDOR_AWARDED"
          ? "Another vendor was awarded"
          : value.reason === "OTHER_CRANE_AWARDED"
            ? "Another crane on this RFQ was awarded"
            : "The RFQ was cancelled",
        crane,
      ]
        .filter(Boolean)
        .join(" · "),
      tone: "neutral",
    };
  }

  if (event.entity === "quote_thread") {
    const total =
      typeof value.totalQuotedValue === "number"
        ? formatInr(value.totalQuotedValue)
        : null;
    const offerVersion = value.roundNumber ? `offer ${String(value.roundNumber)}` : null;
    const detail = [offerVersion, total].filter(Boolean).join(" · ") || undefined;
    switch (event.action) {
      case "send_quote":
        return { title: `${vendor} sent an offer`, detail, tone: "good" };
      case "update_offer":
        return { title: `${vendor}'s offer was updated`, detail, tone: "neutral" };
      case "edit_counter":
        return { title: "SML updated the counter-offer", detail, tone: "neutral" };
      case "counter": {
        // A counter comes from either side; the audit's offeredBy (or the
        // actor's role for older rows) says whose counter it is.
        const bySml =
          value.offeredBy === "SML" ||
          (value.offeredBy == null && event.actorRole !== "vendor_user");
        return bySml
          ? { title: "SML sent a counter-offer", detail, tone: "neutral" }
          : { title: `${vendor} sent a counter-offer`, detail, tone: "neutral" };
      }
      case "log_vendor_offer":
        return {
          title: `${vendor}'s offer was logged from ${String(value.channel ?? "an offline channel").toLowerCase()}`,
          detail,
          tone: "neutral",
        };
      case "accept":
        return { title: `SML accepted and awarded ${vendor}'s offer`, detail, tone: "good" };
      case "accept_counter":
        return {
          title: `${vendor} accepted SML's counter`,
          detail: [detail, asString(value.reason)].filter(Boolean).join(" · ") || undefined,
          tone: "good",
        };
      case "withdraw":
        return { title: `${vendor} withdrew the offer`, detail, tone: "neutral" };
      case "reject":
        return {
          title: `SML rejected ${vendor}'s offer`,
          detail: asString(value.reason) ?? undefined,
          tone: "bad",
        };
      case "decline":
        return {
          title: `${vendor} declined the counter`,
          detail: asString(value.reason) ?? undefined,
          tone: "bad",
        };
      case "close":
      case "cancel":
        return { title: `Crane quote with ${vendor} was closed`, tone: "neutral" };
      default:
        return {
          title: `Crane quote with ${vendor}: ${event.action.replaceAll("_", " ")}`,
          detail,
          tone: "neutral",
        };
    }
  }

  if (event.entity === "quotation") {
    const total =
      typeof value.totalQuotedValue === "number"
        ? formatInr(value.totalQuotedValue)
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
          detail: "RFQ closed",
          tone: "good",
        };
      case "withdraw":
        return { title: `${vendor} withdrew their quotation`, detail: total ?? undefined, tone: "warn" };
      case "mark":
        return {
          title: `${vendor}'s quotation was marked ${humanise(String(value.status ?? value.mark ?? "")).toLowerCase()}`.trim(),
          detail: asString(value.reason) ?? undefined,
          tone: "neutral",
        };
      case "viewed":
        return { title: `${vendor}'s quotation was opened`, tone: "neutral" };
      case "mark_lost":
        return { title: `${vendor}'s quotation was marked lost`, detail: asString(value.reason) ?? undefined, tone: "bad" };
      default:
        return { title: `${vendor}: quotation ${event.action.replaceAll("_", " ")}`, tone: "neutral" };
    }
  }

  switch (event.action) {
    case "create":
      return { title: "RFQ created", tone: "neutral" };
    case "update":
      return { title: "RFQ details edited", detail: changedFields(event), tone: "neutral" };
    case "status_change":
      return {
        title: `Status changed: ${humanise(String((event.oldValue ?? {}).status ?? "—"))} → ${humanise(String(value.status ?? "—"))}`,
        detail: asString(value.reason) ?? undefined,
        tone: "neutral",
      };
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
      const cranes = Array.isArray(value.craneIds) ? value.craneIds.length : 0;
      if (typeof value.sent === "boolean") {
        return {
          title: value.sent ? `Quote reminder sent to ${vendor}` : `Quote reminder to ${vendor} not delivered`,
          detail: cranes > 0 ? `${plural(cranes, "crane")} awaiting a quote` : undefined,
          tone: value.sent ? "neutral" : "warn",
        };
      }
      return {
        title: `${vendor} was contacted`,
        detail: ids.length > 0 ? ids.map((id) => names[id] ?? "A vendor").join(", ") : undefined,
        tone: "neutral",
      };
    }
    case "extend_deadline":
    case "extend":
      return {
        title: "RFQ updated",
        detail: asString(value.reason) ?? undefined,
        tone: "neutral",
      };
    case "cancel":
      return { title: "RFQ cancelled", detail: asString(value.reason) ?? undefined, tone: "bad" };
    case "expire":
    case "expire_pending":
      return { title: "Open crane quotes closed by the server", tone: "warn" };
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

  const [filter, setFilter] = useState<AuditFilter>("all");
  const allEvents = audit.data?.events ?? [];
  const events = filter === "all" ? allEvents : allEvents.filter((event) => auditGroup(event) === filter);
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
        <div className="flex items-center gap-2 text-[15px] 2xl:text-[16px] text-slate-500">
          <Spinner /> Loading the audit trail
        </div>
      ) : audit.error ? (
        <Alert title="Could not load the audit trail">{(audit.error as Error).message}</Alert>
      ) : allEvents.length === 0 ? (
        <p className="text-[15px] 2xl:text-[16px] text-slate-500">Nothing has been recorded for this RFQ yet.</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter the audit trail">
              {AUDIT_FILTERS.map((option) => {
                const count =
                  option.key === "all"
                    ? allEvents.length
                    : allEvents.filter((event) => auditGroup(event) === option.key).length;
                const selected = filter === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setFilter(option.key)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[14px] font-medium transition-colors 2xl:text-[15px]",
                      selected
                        ? "border-emerald-600 bg-emerald-500/10 text-white"
                        : "border-ink-800 text-slate-600 hover:border-ink-700 hover:text-white",
                    )}
                  >
                    {option.label}
                    <span className={cn("tabular-nums", selected ? "text-emerald-600" : "text-slate-500")}>{count}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[14px] text-slate-500 2xl:text-[15px]">Newest first · every action on this RFQ</p>
          </div>

          {events.length === 0 ? (
            <p className="text-[15px] 2xl:text-[16px] text-slate-500">Nothing of this kind has happened yet.</p>
          ) : (
            <ol className="relative space-y-0 border-l border-ink-800 pl-6">
              {events.map((event) => {
                const info = describeAudit(event, names);
                const rows = auditRows(event);
                const who = event.actor
                  ? `${event.actor}${event.actorRole ? ` (${ROLE_LABELS[event.actorRole] ?? humanise(event.actorRole)})` : ""}`
                  : event.entity === "message" || event.entity === "inbound_reply" || event.entity === "quote_thread" || event.entity === "reservation"
                    ? null
                    : "System";
                return (
                  <li key={event.id} className="relative pb-5 last:pb-0">
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-1.5 -left-[31px] size-2.5 rounded-full ring-4 ring-ink-850",
                        dots[info.tone],
                      )}
                    />
                    <p className="text-[16px] 2xl:text-[17px] font-medium text-slate-900">{info.title}</p>
                    {info.detail ? (
                      <p className="mt-0.5 text-[15px] 2xl:text-[16px] text-slate-600">{info.detail}</p>
                    ) : null}
                    <p className="mt-0.5 text-[14px] 2xl:text-[15px] text-slate-500">
                      {formatDateTime(event.at)}
                      {who ? ` · ${who}` : ""}
                      {event.action === "log_vendor_offer" ? " · on behalf of the vendor" : ""}
                    </p>
                    {rows.length > 0 ? (
                      <details className="group mt-1.5">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[14px] font-medium text-slate-500 hover:text-white 2xl:text-[15px] [&::-webkit-details-marker]:hidden">
                          <span className="transition-transform group-open:rotate-90" aria-hidden>›</span>
                          Details
                        </summary>
                        <dl className="mt-2 grid max-w-3xl grid-cols-[minmax(120px,auto)_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-ink-800 bg-ink-850/50 px-3.5 py-3 text-[14px] 2xl:text-[15px]">
                          {rows.map((row) => (
                            <div key={row.label} className="contents">
                              <dt className="text-slate-500">{row.label}</dt>
                              <dd className="min-w-0 break-words text-slate-800">
                                {row.before !== null ? (
                                  <>
                                    <span className="text-slate-500 line-through decoration-slate-400">{row.before}</span>
                                    <span className="mx-1.5 text-slate-400" aria-label="changed to">→</span>
                                  </>
                                ) : null}
                                {row.after}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </>
  );
}

// --- actions ---------------------------------------------------------------

/**
 * The RFQ's page-level actions, each a direct button: edit (drafts only),
 * and cancel (until the RFQ is cancelled or awarded: an awarded RFQ has a booked
 * crane, which cancelling would leave behind). The audit trail is its own tab.
 */
function RfqHeaderActions({
  isDraft,
  canCancel,
  onEditDraft,
  onCancel,
}: {
  isDraft: boolean;
  canCancel: boolean;
  onEditDraft: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      {isDraft ? (
        <button
          type="button"
          onClick={onEditDraft}
          className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
        >
          <Pencil className="size-4" aria-hidden />
          Edit draft
        </button>
      ) : null}
      {canCancel ? (
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-[15px] font-medium text-red-600 transition-colors hover:bg-red-500/10 2xl:text-[16px]"
        >
          <X className="size-4" aria-hidden />
          Cancel RFQ
        </button>
      ) : null}
    </div>
  );
}

function CancelForm({ rfqId, onDone }: { rfqId: string; onDone: () => void }) {
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  // The API stores one reason string; the list choice leads, the note follows.
  const reason = note.trim() ? `${reasonCode} — ${note.trim()}` : reasonCode;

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
      {/* The warning lives in the dialog's description, shown once here. */}
      <Field label="Reason" htmlFor="cancel-reason" required>
        <Select
          id="cancel-reason"
          value={reasonCode}
          onChange={setReasonCode}
          options={RFQ_CANCEL_REASONS.map((option) => ({ value: option, label: option }))}
          placeholder="Choose a reason"
        />
      </Field>
      <Field label="Note (optional)" htmlFor="cancel-reason-note">
        <TextArea id="cancel-reason-note" value={note} onChange={setNote} rows={2} />
      </Field>
      {cancel.isError ? <Alert title="Not cancelled">{(cancel.error as Error).message}</Alert> : null}
      <div className="flex items-center justify-end gap-2 border-t border-ink-800 pt-4">
        <button
          type="button"
          className="btn-secondary !py-2 !text-[15px] 2xl:!text-[16px]"
          onClick={onDone}
        >
          Keep RFQ
        </button>
        <button
          type="submit"
          className="btn-primary !py-2 !text-[15px] 2xl:!text-[16px]"
          disabled={cancel.isPending || !reasonCode}
        >
          {cancel.isPending ? <Spinner /> : null}
          Cancel this RFQ
        </button>
      </div>
    </form>
  );
}

// --- inbound replies -------------------------------------------------------

function InboundRepliesSection({ rfqId }: { rfqId: string }) {
  const replies = useQuery({
    queryKey: ["rfq-replies", rfqId],
    queryFn: () => loadRfqReplies(rfqId, "ALL"),
  });

  const pending = replies.data?.replies.filter((reply) => reply.status === "PENDING").length ?? 0;

  return (
    <>
      {replies.isLoading ? (
        <div className="flex items-center gap-2 text-[15px] 2xl:text-[16px] text-slate-500">
          <Spinner /> Loading replies
        </div>
      ) : replies.error ? (
        <Alert tone="error">{(replies.error as Error).message}</Alert>
      ) : (replies.data?.replies.length ?? 0) === 0 ? (
        <p className="text-[15px] 2xl:text-[16px] text-slate-500">
          No replies yet. Email answers from the invited vendors appear here once they are matched to
          this RFQ.
        </p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={pending > 0 ? "amber" : "neutral"}>{pending} pending</Badge>
            <span className="text-[14px] 2xl:text-[15px] text-slate-500">
              {replies.data?.replies.length} repl
              {(replies.data?.replies.length ?? 0) === 1 ? "y" : "ies"} in this conversation
            </span>
          </div>

          <div className="divide-y divide-ink-800 border-y border-ink-800">
            {replies.data?.replies.map((reply) => (
              <article key={reply.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[16px] 2xl:text-[17px] font-medium text-slate-900">
                      {reply.vendor?.name ?? reply.fromAddress}
                    </p>
                    <p className="mt-0.5 text-[14px] 2xl:text-[15px] text-slate-500">
                      {reply.subject ?? "No subject"} · Email ·{" "}
                      {formatDateTime(reply.receivedAt)}
                    </p>
                  </div>
                  <Badge tone={REPLY_STATUS_TONES[reply.status]}>
                    {REPLY_STATUS_LABELS[reply.status]}
                  </Badge>
                </div>
                <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap font-sans text-[15px] 2xl:text-[16px] leading-6 text-slate-700">
                  {reply.bodyText}
                </pre>
                <FactGrid className="mt-3 sm:grid-cols-3 lg:grid-cols-3">
                  <Fact
                    label="Quoted rate"
                    value={
                      reply.parsedRentalRate === null
                        ? "—"
                        : `${formatInr(reply.parsedRentalRate)} ${
                            reply.parsedRateBasis?.replaceAll("_", " ").toLowerCase() ?? ""
                          }`
                    }
                  />
                  <Fact
                    label="Crane"
                    value={reply.crane ? craneCodeText(reply.crane.craneCode, reply.crane.serialRegistrationNo) : "Not matched"}
                  />
                </FactGrid>
                {reply.parseNote ? (
                  <p className="mt-2 text-[14px] 2xl:text-[15px] text-amber-700">{reply.parseNote}</p>
                ) : null}
                {reply.convertedQuotationId ? (
                  <p className="mt-2 text-[14px] 2xl:text-[15px] text-emerald-700">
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

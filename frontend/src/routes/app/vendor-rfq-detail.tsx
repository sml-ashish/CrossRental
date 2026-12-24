import { useState } from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, Phone } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Menu, type MenuItem } from "@/components/ui/menu";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { Tabs } from "@/components/ui/tabs";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { craneTypeLabel, formatCalendarDate, formatItemReference, formatMinCapacityT } from "@/lib/format";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { getVendorRfq } from "@/lib/quotations";
import { RFQ_STATUS_LABELS } from "@/lib/rfqs";
import { rfqStatusPillTone } from "@/lib/rfq-display";
import { useTheme } from "@/lib/theme";
import { ThreadComparisonSection } from "@/components/threads/thread-comparison";
import { RequirementSummary } from "@/components/threads/requirement-summary";
import { FirstQuoteLocationCheck } from "./vendor-rfq-detail/first-quote-location";
import { CraneStatusCheck } from "./vendor-rfq-detail/crane-status-check";
import {
  RequirementFull,
  commercialTermCount,
  type RequirementView,
} from "./vendor-rfq-detail/requirement";
import {
  durationLabel,
  expectedEndDate,
  shortDate,
} from "./vendor-rfq-detail/rfq-utils";
import { Fact, FactGrid, WorkspaceSection } from "./vendor-rfq-detail/workspace";

/**
 * The vendor's RFQ worksheet, split like the internal detail screen.
 *
 * The requirement is one tab; every quote thread is another. Thread status,
 * totals, history and buttons all come from the thread API — the browser never
 * re-prices an offer or re-derives whose turn it is. Both panels stay mounted so
 * a half-made quote is not lost by checking the requirement and coming back.
 */
type VendorTab = "requirement" | "quotations";

const VENDOR_TABS: Array<{ value: VendorTab; label: string }> = [
  { value: "requirement", label: "Requirement" },
  { value: "quotations", label: "Quotations" },
];

export function VendorRfqDetailPage() {
  const { rfqId } = useParams({ from: "/app/rfqs/$rfqId" }) as { rfqId: string };
  const routeSearch = useSearch({ strict: false }) as { tab?: string; thread?: string };
  const linkedThreadId = routeSearch.thread;
  const navigate = useNavigate();
  const { theme } = useTheme();
  const queryClient = useQueryClient();
  const [requirementView, setRequirementView] = useState<RequirementView>("requirement");

  // A thread deep link always opens the quotations panel, even when an old link
  // has no `tab` parameter. The choice lives in the URL so a panel can be linked.
  const tab: VendorTab =
    linkedThreadId || routeSearch.tab === "quotations" ? "quotations" : "requirement";

  const setTab = (next: VendorTab) => {
    void navigate({
      to: "/app/rfqs/$rfqId",
      params: { rfqId },
      search: { tab: next },
      replace: true,
    });
  };

  const detail = useQuery({
    queryKey: ["vendor-rfq", rfqId],
    queryFn: () => getVendorRfq(rfqId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["vendor-rfq", rfqId] });
    void queryClient.invalidateQueries({ queryKey: ["vendor-rfqs"] });
    void queryClient.invalidateQueries({ queryKey: ["rfq-threads", rfqId] });
  };

  if (detail.isLoading || !detail.data) {
    const error = detail.error as ApiError | null;
    return (
      <div className={enquiryPageClass(theme)}>
        <div className="mx-auto w-full max-w-[1400px]">
          {error ? (
            <Alert title="Could not open this RFQ">
              {error.status === 404
                ? "This RFQ was not sent to you, or it has been removed."
                : error.message}
            </Alert>
          ) : (
            <PageSkeleton />
          )}
        </div>
      </div>
    );
  }

  const { rfq, response } = detail.data;
  const site = [rfq.siteStateName, rfq.siteLocation, rfq.sitePincode].filter(Boolean).join(", ");

  const rollupStatus = response.rollupStatus;
  // The header pill names the RFQ's own status, the same words the SML side
  // uses; the rollup only drives the guidance message below it.
  const statusTone = rfqStatusPillTone(rfq.status);
  const statusLabel = RFQ_STATUS_LABELS[rfq.status];
  const quoteWord = response.threadCount === 1 ? "crane quote" : "crane quotes";
  const message =
    rollupStatus === "YOUR_TURN" && response.threadCount === 0
      ? "SML has asked you to quote. Open the Quotations tab and quote a crane from your fleet."
      : rollupStatus === "YOUR_TURN"
      ? response.threadCount === 1
        ? "Your response is needed on this crane quote."
        : `Your response is needed on ${response.awaitingVendorCount} of ${response.threadCount} crane quotes.`
      : rollupStatus === "AWAITING_SML"
        ? response.acceptedCount > 0
          ? "You accepted SML's counter. SML will confirm the award from here."
          : "Your offer is with SML. You can still update or withdraw it from the Quotations tab."
        : rollupStatus === "AWARDED"
          ? "A crane quote on this RFQ was awarded. Open it to read the outcome."
          : `All ${quoteWord} are closed. Open the Quotations tab to read the history.`;

  const tel = rfq.smlContact.mobile?.replace(/[^+\d]/g, "") ?? null;
  const actionItems: MenuItem[] = [
    ...(tel
      ? [
          {
            label: `Call ${rfq.smlContact.name ?? "SML"}`,
            icon: <Phone className="size-4" aria-hidden />,
            onSelect: () => {
              window.location.href = `tel:${tel}`;
            },
          },
        ]
      : []),
    ...(rfq.smlContact.email
      ? [
          {
            label: `Email ${rfq.smlContact.name ?? "SML"}`,
            icon: <Mail className="size-4" aria-hidden />,
            onSelect: () => {
              window.location.href = `mailto:${rfq.smlContact.email}`;
            },
          },
        ]
      : []),
  ];

  return (
    <div className={enquiryPageClass(theme, "enq-detail font-[450]")}>
      <div className="mx-auto w-full max-w-[1400px] space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <PageBackButton to="/app/approvals" className="text-slate-500 hover:text-white" />
          {actionItems.length > 0 ? <Menu label="RFQ actions" items={actionItems} /> : null}
        </header>

        <section className="enq-card overflow-hidden">
          <header className="border-b border-ink-800 bg-ink-900 px-5 pt-5 pb-5 sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
              <div className="min-w-0">
                <p className="enq-label">Request for quotation</p>
                <h1 className="enq-serif mt-1 text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
                  {rfq.rfqNumber}
                </h1>
                <p className="mt-1.5 text-[15px] 2xl:text-[16px] text-slate-500">
                  {formatItemReference(rfq.enquiryNo, rfq.lineNo)}
                  {site ? ` · ${site}` : ""}
                </p>
              </div>
              <StatusPill tone={statusTone}>{statusLabel}</StatusPill>
            </div>
            <p className="mt-4 max-w-3xl text-[15px] 2xl:text-[16px] text-slate-500">{message}</p>
          </header>
        </section>

        <div className="sticky top-[49px] z-20 -mx-1 bg-ink-950/95 px-1 backdrop-blur">
          <Tabs
            value={tab}
            onChange={setTab}
            label="RFQ sections"
            idPrefix="vendor-rfq-tab"
            className="w-full justify-start"
            tabs={VENDOR_TABS.map((entry) => ({
              ...entry,
              count: entry.value === "quotations" ? response.threadCount : undefined,
            }))}
          />
        </div>

        <div className="enq-card overflow-hidden">
          <div
            role="tabpanel"
            id="vendor-rfq-tab-panel-requirement"
            aria-labelledby="vendor-rfq-tab-requirement"
            className={cn(tab !== "requirement" && "hidden")}
          >
            <FactGrid className="rounded-none border-x-0 border-t-0 lg:grid-cols-5">
              <Fact
                label="Crane"
                value={`${formatMinCapacityT(rfq.capacityT)} ${craneTypeLabel(rfq.craneTypeName)}`}
                note="Required capacity"
              />
              <Fact label="Site" value={site || "—"} title={site} />
              <Fact
                label="Start date"
                value={rfq.startDateTbc ? "To be confirmed" : formatCalendarDate(rfq.requiredStartDate)}
                mono={!rfq.startDateTbc}
              />
              <Fact
                label="Duration"
                value={durationLabel(rfq)}
                note={expectedEndDate(rfq) ? `Ends ${shortDate(expectedEndDate(rfq)!)}` : undefined}
              />
              <Fact label="Crane quotes" value={String(response.threadCount)} mono />
            </FactGrid>

            {/* Sub-tabs, styled like SML's overview tabs. */}
            <div role="tablist" aria-label="Requirement sections" className="flex gap-1 border-b border-ink-800 px-3 sm:px-4">
              {(
                [
                  ["requirement", "Requirement", null],
                  ["terms", "Commercial terms", commercialTermCount(rfq)],
                ] as const
              ).map(([key, label, count]) => {
                const selected = requirementView === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setRequirementView(key)}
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

            <div id="rfq-print">
              <RequirementFull rfq={rfq} view={requirementView} canQuote={false} onQuote={() => undefined} />
            </div>
          </div>

          <div
            role="tabpanel"
            id="vendor-rfq-tab-panel-quotations"
            aria-labelledby="vendor-rfq-tab-quotations"
            className={cn(tab !== "quotations" && "hidden")}
          >
            <WorkspaceSection
              id="vendor-quote-threads"
              index="05"
              title="Your crane quotes"
              description="One row per crane. Open a row to read the latest offer and respond."
            >
              <ThreadComparisonSection
                rfqId={rfqId}
                actor="VENDOR"
                initialThreadId={linkedThreadId}
                onDone={refresh}
                canQuoteAnother={response.canRespond}
                renderBeforeOffer={(thread) => (
                  <>
                    <RequirementSummary rfq={rfq} />
                    <CraneStatusCheck thread={thread} onSaved={refresh} />
                    <FirstQuoteLocationCheck thread={thread} onSaved={refresh} />
                  </>
                )}
              />
            </WorkspaceSection>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Holds the shape of the page so the first paint does not jump. */
function PageSkeleton() {
  return (
    <div className="enq-card space-y-4 p-5" role="status" aria-label="Loading RFQ">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-3 w-full max-w-lg" />
      <div className="grid gap-px border border-ink-800 bg-ink-800 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-16 rounded-none bg-ink-900" />
        ))}
      </div>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

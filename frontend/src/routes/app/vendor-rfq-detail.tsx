import { useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarPlus,
  ClipboardCopy,
  Mail,
  Phone,
  Printer,
  Send,
  X,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { CountdownChip } from "@/components/ui/countdown-chip";
import { Menu, type MenuItem } from "@/components/ui/menu";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { getVendorRfqNegotiations, type NegotiationThread } from "@/lib/negotiations";
import {
  formatInr,
  getVendorRfq,
  QUOTATION_STATUS_LABELS,
  VENDOR_RESPONSE_LABELS,
  type VendorQuotation,
  type VendorRfqDetail,
} from "@/lib/quotations";
import { useTheme } from "@/lib/theme";
import { VendorNegotiations } from "./vendor-rfq-detail/negotiation";
import { QuotePanel } from "./vendor-rfq-detail/quote-panel";
import { QuotesList } from "./vendor-rfq-detail/quotes-list";
import { RequirementFull } from "./vendor-rfq-detail/requirement";
import {
  buildRfqSummary,
  copyText,
  deadlineInfo,
  downloadIcs,
  durationLabel,
  expectedEndDate,
  printRequirement,
  shortDate,
} from "./vendor-rfq-detail/rfq-utils";
import {
  Fact,
  FactGrid,
  QuotationStatusPill,
  WorkspaceSection,
} from "./vendor-rfq-detail/workspace";

/**
 * The vendor's single RFQ worksheet (brief 7.8, M5).
 *
 * One ruled sheet answers the dispatcher's questions in order: what is needed,
 * what was quoted, and what SML is negotiating. The status, deadline and totals
 * are projections of `/api/vendor/rfqs/:id`; the browser never re-prices a quote
 * or re-derives a status.
 *
 * The customer, other vendors, delivery state and SML's internal notes are not
 * in the payload, so this screen cannot reveal them by accident.
 */
type DetailTab = "requirement" | "quotations" | "negotiations";

export function VendorRfqDetailPage() {
  const { rfqId } = useParams({ from: "/app/rfqs/$rfqId" }) as { rfqId: string };
  const { theme } = useTheme();
  const queryClient = useQueryClient();
  const [quotingAnother, setQuotingAnother] = useState(false);
  const [step, setStep] = useState<DetailTab | null>(null);
  const [copied, setCopied] = useState(false);

  const detail = useQuery({
    queryKey: ["vendor-rfq", rfqId],
    queryFn: () => getVendorRfq(rfqId),
  });
  const negotiations = useQuery({
    queryKey: ["vendor-rfq-negotiations", rfqId],
    queryFn: () => getVendorRfqNegotiations(rfqId),
  });

  const goTo = (next: DetailTab) => {
    setStep(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const startQuote = () => {
    setQuotingAnother(true);
    goTo("quotations");
  };

  const refreshNegotiations = () => {
    void queryClient.invalidateQueries({ queryKey: ["vendor-rfq-negotiations", rfqId] });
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

  const { rfq, response, quotations } = detail.data;
  const threads: NegotiationThread[] = negotiations.data?.negotiations ?? [];
  const quoteFormOpen = response.canRespond && (quotations.length === 0 || quotingAnother);
  const showQuoteForm = quoteFormOpen;
  const defaultTab: DetailTab =
    quotations.length > 0 || !response.canRespond ? "quotations" : "requirement";
  const activeTab: DetailTab =
    step && !(step === "negotiations" && threads.length === 0) ? step : defaultTab;
  const latestQuote =
    quotations.find((quotation) => quotation.isLatest && quotation.status !== "WITHDRAWN") ??
    quotations[0] ??
    null;

  const countdown = deadlineInfo(rfq);
  const status = response.responseStatus;
  const statusTone: StatusPillTone =
    status === "PENDING" ? "amber" : status === "QUOTED" ? "emerald" : "muted";

  const message =
    status === "CLOSED"
      ? "This RFQ closed before you quoted. It stays here as a record."
      : rfq.locked
        ? "This RFQ is finalised. You can still read it and your quotes remain on record."
        : status === "QUOTED"
          ? "Quote received. You can revise it or quote another crane until the deadline."
          : status === "EXPIRED"
            ? "This RFQ expired without a quote from you."
            : null;

  const primary = !response.canRespond || (quoteFormOpen && quotations.length === 0)
    ? null
    : quotingAnother
      ? {
          label: "Close form",
          onClick: () => setQuotingAnother(false),
          quiet: true,
          icon: <X className="size-4" aria-hidden />,
        }
      : {
          label: "Quote another crane",
          onClick: startQuote,
          quiet: false,
          icon: <Send className="size-4" aria-hidden />,
        };

  const tel = rfq.smlContact.mobile?.replace(/[^+\d]/g, "") ?? null;
  const copy = async () => {
    const done = await copyText(buildRfqSummary(rfq));
    if (!done) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  const actionItems: MenuItem[] = [
    {
      label: copied ? "Copied to clipboard" : "Copy RFQ summary",
      icon: <ClipboardCopy className="size-4" aria-hidden />,
      onSelect: () => void copy(),
    },
    {
      label: "Add deadline to calendar",
      icon: <CalendarPlus className="size-4" aria-hidden />,
      onSelect: () => downloadIcs(rfq),
    },
    {
      label: "Print requirement",
      icon: <Printer className="size-4" aria-hidden />,
      onSelect: printRequirement,
    },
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

  const tabs: Array<{ value: DetailTab; label: string; count?: number }> = [
    { value: "requirement", label: "Requirement" },
    { value: "quotations", label: "Quotations", count: quotations.length || undefined },
    ...(threads.length > 0
      ? [{ value: "negotiations" as const, label: "Negotiations", count: threads.length }]
      : []),
  ];

  const site = [rfq.siteStateName, rfq.siteLocation, rfq.sitePincode]
    .filter(Boolean)
    .join(", ");
  const end = expectedEndDate(rfq);

  return (
    <div className={enquiryPageClass(theme)}>
      <div className="mx-auto w-full max-w-[1400px] space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <PageBackButton className="text-slate-400 hover:text-white" />
          <div className="flex items-center gap-2">
            <Menu label="RFQ actions" items={actionItems} />
            {primary ? (
              <button
                type="button"
                onClick={primary.onClick}
                className={cn(
                  "inline-flex min-h-9 items-center gap-2 px-3.5 py-1.5 text-[14px]",
                  primary.quiet ? "btn-secondary" : "btn-primary",
                )}
              >
                {primary.icon}
                {primary.label}
              </button>
            ) : null}
          </div>
        </header>

        <section className="enq-card overflow-hidden">
          <header className="border-b border-ink-800 bg-ink-900 px-5 pt-5 pb-5 sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
              <div className="min-w-0">
                <p className="enq-label">Request for quotation</p>
                <h1 className="enq-serif mt-1 text-[28px] leading-tight font-semibold text-white">
                  RFQ {rfq.rfqNumber}
                </h1>
                <p className="mt-1.5 text-[14px] text-slate-500">
                  {rfq.enquiryNo}
                  {rfq.lineNo ? ` · line ${rfq.lineNo}` : ""}
                  {site ? ` · ${site}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill tone={statusTone}>{VENDOR_RESPONSE_LABELS[status]}</StatusPill>
                <CountdownChip
                  label={countdown.label}
                  tone={countdown.tone}
                  urgent={countdown.tone === "soon" && response.canRespond}
                />
              </div>
            </div>
            {message ? (
              <p className="mt-4 max-w-3xl text-[14px] text-slate-500">
                {message}
                {response.respondedAt && status !== "PENDING"
                  ? ` You responded ${formatDateTime(response.respondedAt)}.`
                  : ""}
                {response.reminderCount > 0
                  ? ` SML sent ${response.reminderCount} reminder${
                      response.reminderCount === 1 ? "" : "s"
                    } about this RFQ.`
                  : ""}
              </p>
            ) : null}
          </header>

          <FactGrid className="rounded-none border-x-0 border-t-0 lg:grid-cols-6">
            <Fact
              label="Crane"
              value={`${rfq.capacityT} t ${rfq.craneTypeName}`}
              note={rfq.capacityRule === "EXACT" ? "Exact capacity" : "At least this capacity"}
            />
            <Fact label="Quantity" value={String(rfq.quantity)} mono />
            <Fact label="Site" value={site || "—"} title={site} />
            <Fact
              label="Starts"
              value={rfq.startDateTbc ? "To be confirmed" : shortDate(rfq.requiredStartDate)}
              mono={!rfq.startDateTbc}
            />
            <Fact
              label="Duration"
              value={durationLabel(rfq)}
              note={end ? `Ends ${shortDate(end)}` : undefined}
            />
            <Fact
              label="Quotes due"
              value={formatDateTime(rfq.submissionDeadline)}
              tone={countdown.tone === "overdue" ? "red" : countdown.tone === "soon" ? "amber" : "neutral"}
              note={countdown.label}
            />
          </FactGrid>

          <div
            role="tablist"
            aria-label="RFQ sections"
            className="flex gap-6 overflow-x-auto border-b border-ink-800 px-5 sm:px-6"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => goTo(tab.value)}
                  className={cn(
                    "relative shrink-0 border-b-2 py-3 text-[14px] whitespace-nowrap transition-colors",
                    active
                      ? "border-accent-500 font-medium text-white"
                      : "border-transparent text-slate-500 hover:text-slate-900",
                  )}
                >
                  {tab.label}
                  {tab.count ? (
                    <span className="ml-1.5 font-mono text-[13px] text-slate-600">{tab.count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {activeTab === "requirement" ? (
            <div id="rfq-print">
              <RequirementFull
                rfq={rfq}
                canQuote={response.canRespond}
                onQuote={startQuote}
              />
            </div>
          ) : null}

          {activeTab === "quotations" ? (
            <WorkspaceSection
              index="02"
              title="Quotations"
              description="Every version you have sent. Totals come from SML."
            >
              <div className="space-y-5">
                {showQuoteForm ? (
                  <div id="quote-panel" className="scroll-mt-24">
                    <QuotePanel
                      rfqId={rfqId}
                      rfq={rfq}
                      quotations={quotations}
                      onQuoted={() => setQuotingAnother(false)}
                    />
                  </div>
                ) : latestQuote ? (
                  <LatestQuote
                    quotation={latestQuote}
                    canRespond={response.canRespond}
                    onQuote={startQuote}
                  />
                ) : (
                  <ReadOnlyCard rfq={rfq} response={response} />
                )}

                {quotations.length > 0 ? (
                  <QuotesList rfqId={rfqId} rfq={rfq} quotations={quotations} />
                ) : null}
              </div>
            </WorkspaceSection>
          ) : null}

          {activeTab === "negotiations" && threads.length > 0 ? (
            <WorkspaceSection
              index="03"
              title="Negotiations"
              description="Counter-offers from SML on this RFQ."
            >
              <VendorNegotiations
                threads={threads}
                submissionDeadline={rfq.submissionDeadline}
                onDone={refreshNegotiations}
              />
            </WorkspaceSection>
          ) : null}
        </section>
      </div>
    </div>
  );
}

/** The calm rail when a quote exists and the form is put away. */
function LatestQuote({
  quotation,
  canRespond,
  onQuote,
}: {
  quotation: VendorQuotation;
  canRespond: boolean;
  onQuote: () => void;
}) {
  return (
    <div className="rounded-lg border border-ink-800 bg-ink-900 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="enq-label">Latest quote</p>
          <p className="mt-1 text-[24px] leading-tight font-semibold text-white tabular-nums">
            {formatInr(quotation.totalQuotedValue)}
          </p>
          <p className="mt-1 text-[14px] text-slate-700">{quotation.craneLabel}</p>
        </div>
        <QuotationStatusPill
          status={quotation.status}
          label={QUOTATION_STATUS_LABELS[quotation.status]}
        />
      </div>
      <FactGrid className="mt-3">
        <Fact label="Version" value={String(quotation.version)} mono />
        <Fact label="Valid until" value={shortDate(quotation.validityDate)} mono />
        <Fact
          label="Rate"
          value={`${formatInr(quotation.rentalRate)} ${
            quotation.rateBasis === "PER_MONTH" ? "per month" : quotation.rateBasis === "PER_DAY" ? "per day" : "lump sum"
          }`}
        />
      </FactGrid>
      <div className="mt-4 flex flex-wrap gap-2 border-t border-ink-800 pt-3">
        {canRespond ? (
          <button type="button" className="btn-primary min-h-10 px-4 text-[14px]" onClick={onQuote}>
            <Send className="size-4" aria-hidden />
            Quote another crane
          </button>
        ) : null}
        <a href="#your-quotes" className="btn-secondary min-h-10 px-4 text-[14px]">
          See all quotes
        </a>
      </div>
    </div>
  );
}

/** Closed, expired or locked: quiet, complete, and clearly final. */
function ReadOnlyCard({
  rfq,
  response,
}: {
  rfq: VendorRfqDetail["rfq"];
  response: VendorRfqDetail["response"];
}) {
  const message =
    response.responseStatus === "CLOSED"
      ? "This RFQ is closed. It stays here so you can read the requirement again, and any quote you sent remains on record."
      : rfq.locked
        ? "This RFQ is finalised. It stays here so you can read the requirement again, and any quote you sent remains on record."
        : response.responseStatus === "EXPIRED"
          ? "This RFQ expired without a quote from you. It stays here as a record."
          : "This RFQ is not accepting quotes right now.";

  return (
    <div className="rounded-lg border border-ink-800 bg-ink-900 px-4 py-3">
      <p className="enq-label">Read only</p>
      <p className="mt-1 text-[14px] leading-relaxed text-slate-700">{message}</p>
      <p className="mt-1 text-[13px] text-slate-500">
        Nothing on this page can be changed. Use RFQ actions to contact SML if you need to discuss it.
      </p>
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

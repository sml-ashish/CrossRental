import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, Mail, MapPin, MessageCircle, X } from "lucide-react";
import { getRfq, type RfqListRow, type RfqThread } from "@/lib/rfqs";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { SiteMap } from "@/components/site-map";
import { formatInr } from "@/lib/quotations";
import {
  cityOf,
  craneTypeLabel,
  formatCalendarDate,
  titleCase,
} from "@/lib/format";
import { durationLabel, statusDisplay } from "@/lib/rfq-display";
import { closedReasonLabel, THREAD_STATUS_LABELS } from "@/lib/thread-display";
import { pincodeStateMismatch } from "@/lib/geo";
import { cn } from "@/lib/cn";

/**
 * The RFQ preview drawer.
 *
 * It answers the question the list raises — who was asked, whose turn it is and
 * what came back — without leaving the queue. It deliberately shows no customer,
 * site address, budget or internal notes: `getRfq` carries them, and this surface
 * is a glance, not the full record.
 *
 * On a wide screen it docks beside the list. Below that it is a slide-over, and
 * the page draws the backdrop.
 */

const THREAD_DOT: Record<RfqThread["status"], string> = {
  WAITING_FOR_VENDOR: "bg-amber-500",
  WAITING_FOR_SML: "bg-blue-500",
  VENDOR_ACCEPTED: "bg-purple-500",
  AWARDED: "bg-emerald-500",
  CLOSED: "bg-slate-500",
};

function shortMoment(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[14px] font-medium tracking-[0.08em] text-slate-500 uppercase">
      {children}
    </h2>
  );
}

function Item({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[14px] text-slate-500">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 truncate text-[15px] text-slate-700",
          mono && "font-mono text-[14px]",
        )}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

export function RfqPreview({
  rfqId,
  row,
  docked,
  onClose,
}: {
  rfqId: string;
  /** The list row, used for the header until the detail lands. */
  row: RfqListRow | null;
  docked: boolean;
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
}) {
  const detail = useQuery({
    queryKey: ["rfq", rfqId],
    queryFn: () => getRfq(rfqId),
    placeholderData: (previous) => previous,
  });
  const rfq = detail.data?.rfq ?? null;

  const status = rfq?.status ?? row?.status ?? "DRAFT";
  const display = statusDisplay(status);

  const threads = rfq?.threads ?? [];
  const quotations = (rfq?.quotations ?? []).filter((quotation) => quotation.isLatest);
  const lowest = quotations.reduce<number | null>(
    (min, quotation) =>
      min === null || quotation.totalQuotedValue < min ? quotation.totalQuotedValue : min,
    null,
  );
  const mismatch = rfq
    ? pincodeStateMismatch(rfq.sitePincode, rfq.siteStateCode)
    : null;
  const channels = rfq?.channels ?? row?.channels ?? [];

  const fullHref = { to: "/app/rfqs/$rfqId" as const, params: { rfqId } };

  return (
    <aside
      aria-label="RFQ preview"
      aria-modal={docked ? undefined : true}
      role="dialog"
      tabIndex={-1}
      className={cn(
        "flex min-h-0 flex-col border-ink-800 bg-ink-900 outline-none",
        docked
          ? "relative z-0 w-[420px] shrink-0 border-l"
          : "fixed inset-y-0 right-0 z-[60] w-[420px] max-w-[92vw] border-l shadow-2xl",
      )}
    >
      {/* header */}
      <div className="flex shrink-0 items-start gap-3 border-b border-ink-800 px-4 py-4">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[14px] leading-tight text-slate-500">
            {rfq?.rfqNumber ?? row?.rfqNumber ?? "RFQ"}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("size-1.5 rounded-full", display.dot)} aria-hidden />
            <span className={cn("text-[15px] font-medium", display.text)}>{display.label}</span>
          </div>
          <p className="mt-1 text-[14px] text-slate-500 tabular-nums">
            {rfq ? `Invited ${rfq.recipients.length} vendors` : "Loading vendors"}
          </p>
          <Link
            {...fullHref}
            className="mt-2 inline-flex items-center gap-1 text-[15px] text-slate-500 transition-colors hover:text-white"
          >
            Open full page
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-ink-850 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {detail.isError ? (
          <div className="p-4">
            <Alert title="Could not load this RFQ">
              {detail.error instanceof Error ? detail.error.message : "Try again."}
            </Alert>
            <button
              type="button"
              onClick={() => void detail.refetch()}
              className="mt-3 inline-flex items-center gap-2 rounded-lg border border-ink-800 px-3 py-1.5 text-[15px] font-medium text-slate-600 transition-colors hover:border-ink-700 hover:text-white"
            >
              Retry
            </button>
          </div>
        ) : !rfq ? (
          <div className="flex items-center gap-2 p-4 text-[15px] text-slate-500" role="status">
            <Spinner /> Loading the RFQ
          </div>
        ) : (
          <>
            {/* requirement */}
            <section className="border-b border-ink-800 px-4 py-4">
              <SectionLabel>Requirement</SectionLabel>
              <p className="mt-1.5 text-[17px] leading-tight font-semibold text-white">
                {craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)} ·{" "}
                <span className="tabular-nums">{rfq.capacityT} t</span>
                {rfq.quantity > 1 ? (
                  <span className="ml-2 text-[15px] font-normal text-slate-500 tabular-nums">
                    × {rfq.quantity}
                  </span>
                ) : null}
              </p>

              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
                <Item label="Enquiry line" value={`${rfq.enquiryNo}/${rfq.lineNo}`} mono />
                <Item label="Quantity" value={String(rfq.quantity)} />
                {rfq.mainBoomM !== null ? (
                  <Item label="Boom" value={`${rfq.mainBoomM} m`} />
                ) : null}
                {rfq.jibLengthM !== null ? (
                  <Item label="Jib" value={`${rfq.jibLengthM} m`} />
                ) : null}
                <Item
                  label="Start"
                  value={
                    rfq.startDateTbc
                      ? "To be confirmed"
                      : formatCalendarDate(rfq.requiredStartDate)
                  }
                />
                <Item
                  label="Duration"
                  value={durationLabel(rfq.durationValue, rfq.durationUnit)}
                />
                {rfq.configuration ? (
                  <Item label="Configuration" value={rfq.configuration} />
                ) : null}
              </dl>

              {rfq.applicationDescription || rfq.loadDescription ? (
                <p className="mt-3 text-[15px] leading-relaxed text-slate-500">
                  {rfq.loadDescription ?? rfq.applicationDescription}
                </p>
              ) : null}
            </section>

            {/* site */}
            <section className="border-b border-ink-800">
              {rfq.siteLatitude !== null && rfq.siteLongitude !== null ? (
                <SiteMap
                  latitude={rfq.siteLatitude}
                  longitude={rfq.siteLongitude}
                  label={`Map of ${rfq.siteLocation}`}
                  className="h-[140px]"
                />
              ) : (
                <div className="flex h-[92px] items-center justify-center bg-ink-950">
                  <MapPin className="size-5 text-slate-600" aria-hidden />
                </div>
              )}
              <div className="px-4 py-3">
                <SectionLabel>Site</SectionLabel>
                <p className="mt-1.5 text-[16px] text-slate-700">
                  {rfq.siteState
                    ? `${cityOf(rfq)}, ${titleCase(rfq.siteState.name)}`
                    : cityOf(rfq)}
                </p>
                <p className="mt-0.5 text-[14px] text-slate-500 tabular-nums">
                  {rfq.sitePincode ?? "No pincode"}
                </p>
                {rfq.siteLocationUnverified ? (
                  <p className="mt-1 text-[14px] text-amber-600">
                    Location unverified — distances are unavailable.
                  </p>
                ) : null}
                {mismatch ? (
                  <p
                    className="mt-1 text-[14px] text-slate-500"
                    title={`${rfq.sitePincode} is a ${mismatch.expected} pincode, but the state is ${
                      rfq.siteState?.name ?? rfq.siteStateCode
                    }.`}
                  >
                    Check state: pincode suggests {mismatch.expected}.
                  </p>
                ) : null}
              </div>
            </section>

            {/* vendors and their threads */}
            <section className="border-b border-ink-800 px-4 py-4">
              <div className="flex items-baseline justify-between gap-3">
                <SectionLabel>Vendors ({rfq.recipients.length})</SectionLabel>
                {channels.length > 0 ? (
                  <span className="flex items-center gap-2 text-slate-500">
                    {channels.includes("EMAIL") ? (
                      <Mail className="size-3.5" aria-label="Sent by email" />
                    ) : null}
                    {channels.includes("WHATSAPP") ? (
                      <MessageCircle className="size-3.5" aria-label="Sent by WhatsApp" />
                    ) : null}
                  </span>
                ) : null}
              </div>

              {threads.length === 0 ? (
                <p className="mt-2 text-[15px] text-slate-500">
                  No vendors chosen yet.
                </p>
              ) : (
                <ul className="mt-1 divide-y divide-ink-800">
                  {threads.map((thread) => (
                    <li key={thread.threadId} className="py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-[15px] font-medium text-white">
                            {thread.vendorName}
                          </p>
                          <p className="mt-0.5 truncate text-[14px] text-slate-500">
                            {thread.craneLabel}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[14px] text-slate-500">
                            <span className="inline-flex items-center gap-1">
                              <span
                                className={cn("size-1.5 rounded-full", THREAD_DOT[thread.status])}
                                aria-hidden
                              />
                              {THREAD_STATUS_LABELS[thread.status]}
                            </span>
                            <span aria-hidden>·</span>
                            <span>Updated {shortMoment(thread.lastActivityAt)}</span>
                          </p>
                          {thread.closedReason ? (
                            <p className="mt-0.5 text-[14px] text-slate-500">
                              {closedReasonLabel(thread.closedReason)}
                            </p>
                          ) : null}
                        </div>
                        <span className="shrink-0 text-[14px] text-slate-500 tabular-nums">
                          {thread.offerCount} {thread.offerCount === 1 ? "offer" : "offers"}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* quotes */}
            <section className="border-b border-ink-800 px-4 py-4">
              <SectionLabel>Quotes ({quotations.length})</SectionLabel>
              {quotations.length === 0 ? (
                <p className="mt-2 text-[15px] text-slate-500">
                  {status === "OPEN"
                    ? "Nothing has come back yet."
                    : "No quotations on this RFQ."}
                </p>
              ) : (
                <ul className="mt-1 divide-y divide-ink-800">
                  {[...quotations]
                    .sort((a, b) => a.totalQuotedValue - b.totalQuotedValue)
                    .map((quotation) => (
                      <li key={quotation.quotationId} className="py-2.5">
                        <div className="flex items-baseline justify-between gap-3">
                          <p className="min-w-0 truncate text-[15px] text-slate-700">
                            {quotation.vendorName}
                          </p>
                          <p className="shrink-0 text-[15px] font-medium text-white tabular-nums">
                            {formatInr(quotation.totalQuotedValue, 0)}
                          </p>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[14px] text-slate-500">
                          <span>Valid to {formatCalendarDate(quotation.validityDate)}</span>
                          {quotation.totalQuotedValue === lowest ? (
                            <span className="text-emerald-600">Lowest</span>
                          ) : null}
                        </div>
                        {quotation.craneDescription ? (
                          <p className="mt-0.5 truncate text-[14px] text-slate-500">
                            {quotation.craneDescription}
                          </p>
                        ) : null}
                      </li>
                    ))}
                </ul>
              )}
              {quotations.length > 0 ? (
                <Link
                  to="/app/rfqs/$rfqId"
                  params={{ rfqId }}
                  search={{ tab: "quotations" }}
                  className="mt-2 inline-flex items-center gap-1 text-[15px] text-slate-500 transition-colors hover:text-white"
                >
                  Review quotes
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              ) : null}
            </section>

            {/* contact */}
            {rfq.smlContactName || rfq.smlContactMobile || rfq.smlContactEmail ? (
              <section className="border-b border-ink-800 px-4 py-4">
                <SectionLabel>SML contact</SectionLabel>
                <p className="mt-1.5 text-[15px] text-slate-700">
                  {rfq.smlContactName ?? "—"}
                </p>
                <p className="mt-0.5 text-[14px] text-slate-500 tabular-nums">
                  {[rfq.smlContactMobile, rfq.smlContactEmail].filter(Boolean).join(" · ")}
                </p>
              </section>
            ) : null}
          </>
        )}
      </div>

      {/* pinned action */}
      {rfq ? (
        <div className="shrink-0 border-t border-ink-800 p-4">
          {rfq.status === "DRAFT" ? (
            <Link
              to="/app/rfqs/$rfqId"
              params={{ rfqId }}
              search={{ tab: "vendors" }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent-500 px-4 py-2.5 text-[15px] font-medium text-white transition-colors hover:bg-accent-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
            >
              Choose vendors
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          ) : quotations.length > 0 ? (
            <Link
              to="/app/rfqs/$rfqId"
              params={{ rfqId }}
              search={{ tab: "quotations" }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent-500 px-4 py-2.5 text-[15px] font-medium text-white transition-colors hover:bg-accent-600"
            >
              Review quotes
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          ) : (
            <Link
              {...fullHref}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-ink-800 px-4 py-2.5 text-[15px] font-medium text-slate-600 transition-colors hover:border-ink-700 hover:text-white"
            >
              Open full page
              <ArrowUpRight className="size-4" aria-hidden />
            </Link>
          )}
        </div>
      ) : null}
    </aside>
  );
}

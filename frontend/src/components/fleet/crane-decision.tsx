import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Award, CalendarCheck2, X } from "lucide-react";
import {
  getCraneFulfilled,
  getCraneQuotes,
  rejectQuotation,
  type CraneQuote,
} from "@/lib/fleetOverview";
import { awardQuotation } from "@/lib/rfqs";
import { formatInr } from "@/lib/quotations";
import { formatItemLabel, formatItemReference } from "@/lib/format";
import { formatDate } from "@/lib/enquiries";
import { cn } from "@/lib/cn";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

/**
 * The crane detail's decision view: every live quotation on this crane across
 * RFQs, side by side, with Award and Reject — plus the enquiries it has served.
 *
 * Both actions call the RFQ routes the comparison screen would, so the server's
 * rules (open RFQ, latest version, no double booking, quantity) apply as they
 * do everywhere. The view only explains up front what the server would refuse.
 */

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase";
const TD = "px-3 py-3.5 align-top leading-6";

function perBasis(basis: CraneQuote["rateBasis"] | null): string {
  return basis === "PER_DAY" ? "/ day" : basis === "PER_MONTH" ? "/ month" : "";
}

function durationOf(rfq: CraneQuote["rfq"]): string {
  const unit = rfq.durationUnit === "DAYS" ? "day" : "month";
  return `${rfq.durationValue} ${unit}${rfq.durationValue === 1 ? "" : "s"}`;
}

/** Sends the quote and profile reads for this crane back to the server. */
function useRefreshCrane(craneId: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["crane-quotes", craneId] }),
      queryClient.invalidateQueries({ queryKey: ["crane-fulfilled", craneId] }),
      queryClient.invalidateQueries({ queryKey: ["crane-profile", craneId] }),
      queryClient.invalidateQueries({ queryKey: ["fleet-overview"] }),
    ]);
}

export function CraneQuotesSection({ craneId }: { craneId: string }) {
  const quotes = useQuery({
    queryKey: ["crane-quotes", craneId],
    queryFn: () => getCraneQuotes(craneId),
  });
  const [awarding, setAwarding] = useState<CraneQuote | null>(null);
  const [rejecting, setRejecting] = useState<CraneQuote | null>(null);

  const list = quotes.data?.quotes ?? [];
  const awardable = list.filter((quote) => quote.canAward);
  const lowestId =
    awardable.length > 1
      ? awardable.reduce((best, quote) =>
          quote.totalQuotedValue < best.totalQuotedValue ? quote : best,
        ).quotationId
      : null;

  return (
    <section id="quotes" className="enq-card mt-4 overflow-hidden">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-800 px-5 py-4">
        <div className="flex items-baseline gap-2.5">
          <span className="font-mono text-[13px] text-slate-500">03</span>
          <h2 className="text-[15px] font-semibold text-white">Quotes across RFQs</h2>
          {list.length > 0 ? (
            <span className="text-[14px] text-slate-500 tabular-nums">
              {awardable.length} awardable of {list.length}
            </span>
          ) : null}
        </div>
      </div>

      {quotes.isPending ? (
        <div className="grid min-h-[120px] place-items-center">
          <Spinner />
        </div>
      ) : quotes.isError ? (
        <div className="p-4">
          <Alert tone="error">Could not load this crane's quotations.</Alert>
        </div>
      ) : list.length === 0 ? (
        <p className="px-5 py-6 text-[15px] text-slate-500">
          This crane has not been quoted on any RFQ yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] border-separate border-spacing-0 text-[15px]">
            <thead>
              <tr className="bg-ink-950">
                <th scope="col" className={TH}>RFQ · enquiry</th>
                <th scope="col" className={TH}>Site · hire</th>
                <th scope="col" className={TH}>Quoted rate</th>
                <th scope="col" className={TH}>Day rate</th>
                <th scope="col" className={TH}>Mob + demob</th>
                <th scope="col" className={TH}>Total</th>
                <th scope="col" className={TH}>Status</th>
                <th scope="col" className={cn(TH, "text-right")}>Decision</th>
              </tr>
            </thead>
            <tbody className="[&>tr>td]:border-b [&>tr>td]:border-ink-800">
              {list.map((quote) => (
                <QuoteRow
                  key={quote.quotationId}
                  quote={quote}
                  lowest={quote.quotationId === lowestId}
                  onAward={() => setAwarding(quote)}
                  onReject={() => setRejecting(quote)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AwardDialog craneId={craneId} quote={awarding} onClose={() => setAwarding(null)} />
      <RejectDialog craneId={craneId} quote={rejecting} onClose={() => setRejecting(null)} />
    </section>
  );
}

function StatusCell({ quote }: { quote: CraneQuote }) {
  if (quote.status === "AWARDED") {
    return <span className="font-semibold text-emerald-600">Awarded</span>;
  }
  if (quote.rfq.status === "AWARDED" || quote.rfq.status === "CANCELLED") {
    // A quote lost because the RFQ was awarded reads "Not awarded" with the
    // reason — another crane of the same vendor or another vendor won — rather
    // than the harsher "Rejected" a manual mark carries.
    const awardLoss =
      quote.status === "REJECTED" &&
      (quote.markReasonCode === "OTHER_CRANE_AWARDED" || quote.markReasonCode === "OTHER_VENDOR_AWARDED");
    if (awardLoss) {
      return (
        <span className="text-slate-500">
          Not awarded
          <span className="block text-[13px] text-slate-500">
            {quote.markReasonText ??
              (quote.markReasonCode === "OTHER_CRANE_AWARDED"
                ? "Another crane on this RFQ was awarded"
                : "Another vendor was awarded")}
          </span>
        </span>
      );
    }
    return (
      <span className="text-slate-500">
        {quote.status === "REJECTED" ? "Rejected" : "RFQ closed"}
      </span>
    );
  }
  return (
    <span className={quote.status === "REJECTED" ? "text-amber-700" : "text-slate-700"}>
      {quote.status === "REJECTED" ? "Marked rejected" : "Live"}
      {quote.rfq.quantity > 1 ? (
        <span className="block text-[13px] text-slate-500 tabular-nums">
          {quote.rfq.awardedCount} of {quote.rfq.quantity} awarded
        </span>
      ) : null}
    </span>
  );
}

function QuoteRow({
  quote,
  lowest,
  onAward,
  onReject,
}: {
  quote: CraneQuote;
  lowest: boolean;
  onAward: () => void;
  onReject: () => void;
}) {
  const muted = !quote.canAward && quote.status !== "AWARDED";
  return (
    <tr className={cn(muted && "opacity-70", lowest && "bg-emerald-500/[0.04]")}>
      <td className={TD}>
        <Link
          to="/app/rfqs/$rfqId"
          params={{ rfqId: quote.rfq.id }}
          className="font-semibold text-white tabular-nums hover:underline"
        >
          {quote.rfq.rfqNumber}
        </Link>
        {quote.enquiry ? (
          <Link
            to="/app/enquiries/$enquiryId"
            params={{ enquiryId: quote.enquiry.id }}
            className="block text-[14px] text-slate-500 hover:text-white"
          >
            {formatItemReference(quote.enquiry.enquiryNo, quote.enquiry.lineNo)}
          </Link>
        ) : null}
        {lowest ? (
          <span className="mt-1 inline-flex rounded-md bg-emerald-500/15 px-1.5 text-[12px] font-semibold text-emerald-600">
            Lowest total
          </span>
        ) : null}
      </td>
      <td className={cn(TD, "text-slate-700")}>
        {quote.rfq.siteLocation}
        <span className="block text-[14px] text-slate-500">
          {quote.rfq.startDateTbc ? "Start TBC" : formatDate(quote.rfq.requiredStartDate)} · {durationOf(quote.rfq)}
        </span>
      </td>
      <td className={cn(TD, "text-slate-700 tabular-nums")}>
        {formatInr(quote.rentalRate, 0)}
        <span className="text-[14px] text-slate-500"> {perBasis(quote.rateBasis)}</span>
      </td>
      <td className={cn(TD, "tabular-nums")}>
        <span className="font-semibold text-white">{formatInr(quote.dailyRate, 0)}</span>
      </td>
      <td className={cn(TD, "text-slate-700 tabular-nums")}>
        {formatInr(quote.mobilisationCharges + quote.demobilisationCharges, 0)}
        {quote.distanceToSiteKm !== null ? (
          <span className="block text-[14px] text-slate-500">{Math.round(quote.distanceToSiteKm)} km to site</span>
        ) : null}
      </td>
      <td className={cn(TD, "tabular-nums")}>
        <span className="font-semibold text-white">{formatInr(quote.totalQuotedValue, 0)}</span>
        <span className="block text-[13px] text-slate-500">
          {quote.taxBasis === "INCLUSIVE_OF_GST" ? "incl. GST" : "excl. GST"}
          {quote.acceptsCommercialTerms ? "" : " · deviations"}
        </span>
      </td>
      <td className={TD}>
        <StatusCell quote={quote} />
      </td>
      <td className={cn(TD, "text-right")}>
        {quote.clash ? (
          <span className="block text-[13px] text-amber-700">
            Crane booked {formatDate(quote.clash.startDate)} – {formatDate(quote.clash.endDate)}
          </span>
        ) : null}
        {quote.rfq.startDateTbc && quote.rfq.status === "OPEN" ? (
          <span className="block text-[13px] text-amber-700">Set the RFQ start date to award</span>
        ) : null}
        {quote.awardBlocker && !quote.clash && !quote.rfq.startDateTbc ? (
          <span className="block text-[13px] text-amber-700">{quote.awardBlocker}</span>
        ) : null}
        <span className="inline-flex flex-wrap justify-end gap-1.5">
          {quote.canMark ? (
            <button
              type="button"
              onClick={onReject}
              className="rounded-lg border border-ink-700 px-2.5 py-1.5 text-[14px] font-medium text-slate-600 transition-[background-color,color,scale] duration-150 hover:bg-ink-850 hover:text-white active:scale-[0.97]"
            >
              Reject
            </button>
          ) : null}
          {quote.canAward ? (
            <button
              type="button"
              onClick={onAward}
              className="btn-gradient inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[14px] font-semibold text-[#fff] transition-[scale] duration-150 active:scale-[0.97]"
            >
              <Award className="size-3.5" aria-hidden />
              Award
            </button>
          ) : null}
        </span>
      </td>
    </tr>
  );
}

function AwardDialog({
  craneId,
  quote,
  onClose,
}: {
  craneId: string;
  quote: CraneQuote | null;
  onClose: () => void;
}) {
  const refresh = useRefreshCrane(craneId);
  const [reason, setReason] = useState("");
  const award = useMutation({
    mutationFn: (target: CraneQuote) =>
      awardQuotation(target.rfq.id, target.quotationId, { reason }),
    onSuccess: async () => {
      await refresh();
      setReason("");
      onClose();
    },
  });

  return (
    <Dialog
      open={quote !== null}
      onOpenChange={(open) => {
        if (!open) {
          award.reset();
          onClose();
        }
      }}
      title={quote ? `Award ${quote.rfq.rfqNumber}` : "Award"}
      description="Awarding books this crane for the RFQ's hire window and emails every vendor on the RFQ."
      className="sm:max-w-[520px]"
    >
      {quote ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[15px]">
            <dt className="text-slate-500">Vendor</dt>
            <dd className="text-white">{quote.vendorName ?? "—"}</dd>
            <dt className="text-slate-500">Hire</dt>
            <dd className="text-white">
              {formatDate(quote.rfq.requiredStartDate)} · {durationOf(quote.rfq)}
            </dd>
            <dt className="text-slate-500">Total quoted</dt>
            <dd className="font-semibold text-white tabular-nums">{formatInr(quote.totalQuotedValue, 0)}</dd>
          </dl>
          {quote.rfq.quantity - quote.rfq.awardedCount <= 1 ? (
            <p className="text-[14px] text-slate-500">
              This completes the RFQ: its other live quotations are rejected and their vendors told.
            </p>
          ) : (
            <p className="text-[14px] text-slate-500">
              The RFQ needs {quote.rfq.quantity} cranes; its other quotations stay open after this award.
            </p>
          )}
          <label className="block">
            <span className="text-[14px] font-medium text-slate-600">Remark for the email (optional)</span>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              className="field-input mt-1 w-full py-2 text-[14px]"
            />
          </label>
          {award.isError ? <Alert tone="error">{(award.error as Error).message}</Alert> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="btn-secondary !py-1.5 !text-[14px]">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => award.mutate(quote)}
              disabled={award.isPending}
              className="btn-primary btn-gradient !py-1.5 !text-[14px] disabled:opacity-60"
            >
              {award.isPending ? "Awarding…" : "Award and book crane"}
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

function RejectDialog({
  craneId,
  quote,
  onClose,
}: {
  craneId: string;
  quote: CraneQuote | null;
  onClose: () => void;
}) {
  const refresh = useRefreshCrane(craneId);
  const [reason, setReason] = useState("");
  const reject = useMutation({
    mutationFn: (target: CraneQuote) => rejectQuotation(target.rfq.id, target.quotationId, reason),
    onSuccess: async () => {
      await refresh();
      setReason("");
      onClose();
    },
  });

  return (
    <Dialog
      open={quote !== null}
      onOpenChange={(open) => {
        if (!open) {
          reject.reset();
          onClose();
        }
      }}
      title={quote ? `Reject quote on ${quote.rfq.rfqNumber}` : "Reject"}
      description="Rejects this quote and closes the negotiation. The vendor is emailed, and the quote can no longer be awarded."
      className="sm:max-w-[520px]"
    >
      {quote ? (
        <div className="space-y-4">
          <label className="block">
            <span className="text-[14px] font-medium text-slate-600">Reason (optional)</span>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              className="field-input mt-1 w-full py-2 text-[14px]"
            />
          </label>
          {reject.isError ? <Alert tone="error">{(reject.error as Error).message}</Alert> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="btn-secondary !py-1.5 !text-[14px]">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => reject.mutate(quote)}
              disabled={reject.isPending}
              className="btn-primary !py-1.5 !text-[14px] disabled:opacity-60"
            >
              <X className="size-3.5" aria-hidden />
              {reject.isPending ? "Rejecting…" : "Reject quote"}
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export function CraneFulfilledSection({ craneId }: { craneId: string }) {
  const fulfilled = useQuery({
    queryKey: ["crane-fulfilled", craneId],
    queryFn: () => getCraneFulfilled(craneId),
  });
  const list = fulfilled.data?.enquiries ?? [];

  return (
    <section className="enq-card mt-4 overflow-hidden">
      <div className="flex items-baseline justify-between gap-2 border-b border-ink-800 px-5 py-4">
        <div className="flex items-baseline gap-2.5">
          <span className="font-mono text-[13px] text-slate-500">05</span>
          <h2 className="text-[15px] font-semibold text-white">Previous enquiries fulfilled</h2>
          {list.length > 0 ? (
            <span className="text-[14px] text-slate-500 tabular-nums">{list.length}</span>
          ) : null}
        </div>
        <CalendarCheck2 className="size-4 text-slate-500" aria-hidden />
      </div>

      {fulfilled.isPending ? (
        <div className="grid min-h-[100px] place-items-center">
          <Spinner />
        </div>
      ) : fulfilled.isError ? (
        <div className="p-4">
          <Alert tone="error">Could not load this crane's past work.</Alert>
        </div>
      ) : list.length === 0 ? (
        <p className="px-5 py-6 text-[15px] text-slate-500">This crane has not completed an enquiry yet.</p>
      ) : (
        <ul className="divide-y divide-ink-800">
          {list.map((row) => {
            return (
              <li key={row.reservationId} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 text-[15px]">
                <Link
                  to="/app/enquiries/$enquiryId"
                  params={{ enquiryId: row.enquiry.id }}
                  className="min-w-[180px] font-semibold text-white tabular-nums hover:underline"
                >
                  {row.enquiry.enquiryNo}
                  <span className="font-normal text-slate-500">
                    {" "}
                    · {formatItemLabel(row.enquiry.lineNo)}
                  </span>
                </Link>
                <span className="min-w-[160px] text-slate-700">
                  {row.enquiry.shipToCity}
                  {row.enquiry.siteStateName ? (
                    <span className="text-slate-500">, {row.enquiry.siteStateName}</span>
                  ) : null}
                </span>
                <span className="min-w-[220px] font-mono text-[14px] text-slate-600">
                  {formatDate(row.startDate)} → {formatDate(row.endDate)}
                </span>
                <span className="min-w-[160px] text-slate-700 tabular-nums">
                  {row.rentalRate !== null ? (
                    <>
                      {formatInr(row.rentalRate, 0)}
                      <span className="text-[14px] text-slate-500"> {perBasis(row.rateBasis)}</span>
                    </>
                  ) : (
                    <span className="text-slate-500">Rate not recorded</span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

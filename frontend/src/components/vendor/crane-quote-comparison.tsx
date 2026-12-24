import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { ApiError } from "@/lib/api";
import { acceptThreadOffer } from "@/lib/threads";
import { formatInr } from "@/lib/quotations";
import { formatCalendarDate } from "@/lib/format";
import { threadStatusLabel, threadStatusTone } from "@/lib/thread-display";
import {
  VENDOR_CRANE_QUOTES_KEY,
  type VendorCraneQuote,
  type VendorCraneQuotes,
} from "@/lib/vendorCraneQuotes";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";

/**
 * One crane's live quotes side by side, for the vendor: the latest offer on
 * each RFQ (its own or SML's counter) as a day rate so RFQs compare like for
 * like, its quote status, and any date clash. From here the vendor opens the RFQ
 * to revise, or accepts an SML counter. Used on the vendor's crane page (My fleet).
 */

// The fleet and enquiry lists' header and cell rhythm; the outer columns sit
// on the card's 20px inset so the table lines up with the heading above it.
const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase first:pl-5 last:pr-5 2xl:text-[14px]";
const TD = "px-3 py-4 align-top leading-6 first:pl-5 last:pr-5 2xl:py-[18px]";
const SUB = "text-[13px] text-slate-500 2xl:text-[14px]";
const ROW_LINK =
  "rounded-sm text-[14px] font-medium whitespace-nowrap text-accent-400 transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:text-[15px]";

function basisText(basis: "PER_DAY" | "PER_MONTH"): string {
  return basis === "PER_DAY" ? "day" : "month";
}

function hireDates(quote: VendorCraneQuote): string {
  if (!quote.rfq.window) return "Start to be confirmed";
  return `${formatCalendarDate(quote.rfq.window.start)} – ${formatCalendarDate(quote.rfq.window.end)}`;
}

export function CraneQuoteComparison({ entry }: { entry: VendorCraneQuotes }) {
  const [accepting, setAccepting] = useState<VendorCraneQuote | null>(null);
  // The highest day rate is the vendor's best-paying option.
  const best = Math.max(...entry.quotes.map((quote) => quote.latest.dailyRate));

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-[15px] 2xl:text-[16px]">
          <thead>
            <tr className="bg-ink-950">
              <th className={TH}>RFQ</th>
              <th className={TH}>Hire dates</th>
              <th className={TH}>Latest offer</th>
              <th className={cn(TH, "text-right")}>Day rate</th>
              <th className={cn(TH, "text-right")}>Total</th>
              <th className={TH}>Status</th>
              <th className={cn(TH, "text-right")}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="[&>tr:not(:last-child)>td]:border-b [&>tr>td]:border-ink-800">
            {entry.quotes.map((quote) => {
              const clash = quote.clashes.booked || quote.clashes.overlapsWith.length > 0;
              return (
                <tr key={quote.threadId} className="fiori-row">
                  <td className={TD}>
                    <p className="font-semibold text-white">{quote.rfq.rfqNumber}</p>
                    <p className={SUB}>
                      {quote.rfq.siteLocation}
                      {quote.rfq.siteStateName ? `, ${quote.rfq.siteStateName}` : ""}
                    </p>
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>
                    <p className="text-slate-700">{hireDates(quote)}</p>
                    {clash ? (
                      <p className="mt-1 flex items-start gap-1.5 text-[13px] leading-snug text-amber-700 2xl:text-[14px]">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <span>
                          {quote.clashes.booked
                            ? `${quote.clashes.booked.type === "BLOCKED" ? "Blocked" : "Booked"} ${formatCalendarDate(quote.clashes.booked.start)} – ${formatCalendarDate(quote.clashes.booked.end)}`
                            : null}
                          {quote.clashes.booked && quote.clashes.overlapsWith.length > 0 ? <br /> : null}
                          {quote.clashes.overlapsWith.length > 0 ? overlapText(quote) : null}
                        </span>
                      </p>
                    ) : null}
                  </td>
                  <td className={TD}>
                    <p className="whitespace-nowrap text-slate-700">
                      {formatInr(quote.latest.rentalRate, 0)} / {basisText(quote.latest.rateBasis)}
                    </p>
                    <p className={SUB}>
                      {quote.latest.offeredBy === "SML" ? "SML's counter" : "Your quote"} ·{" "}
                      {formatCalendarDate(quote.latest.submittedAt)}
                    </p>
                  </td>
                  <td className={cn(TD, "text-right whitespace-nowrap tabular-nums")}>
                    <span className="font-semibold text-white">{formatInr(quote.latest.dailyRate, 0)}</span>
                    {entry.quotes.length > 1 && quote.latest.dailyRate === best ? (
                      <span className="block text-[13px] font-medium text-emerald-700 2xl:text-[14px]">Highest</span>
                    ) : null}
                  </td>
                  <td className={cn(TD, "text-right whitespace-nowrap text-slate-700 tabular-nums")}>
                    {formatInr(quote.latest.totalQuotedValue, 0)}
                  </td>
                  <td className={TD}>
                    <Badge tone={threadStatusTone(quote.status)} className="whitespace-nowrap">
                      {threadStatusLabel(quote.status, quote.latest.offeredBy)}
                    </Badge>
                  </td>
                  <td className={cn(TD, "text-right")}>
                    {/* One filled button only where the vendor has a move to make; opening is a quiet link. */}
                    <span className="inline-flex items-center gap-4">
                      {quote.acceptBlockedReason ? (
                        <span className="max-w-[220px] text-left text-[13px] leading-snug text-amber-700 2xl:text-[14px]">
                          {quote.acceptBlockedReason}
                        </span>
                      ) : null}
                      {quote.canAccept ? (
                        <button
                          type="button"
                          onClick={() => setAccepting(quote)}
                          className="btn-primary !px-3 !py-1 !text-[14px] whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                        >
                          Accept counter
                        </button>
                      ) : null}
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: quote.rfq.id }}
                        search={{ thread: quote.threadId }}
                        className={ROW_LINK}
                      >
                        {quote.status === "VENDOR_ACCEPTED" ? "Open RFQ" : "Revise"}
                      </Link>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <AcceptCounterDialog quote={accepting} onClose={() => setAccepting(null)} />
    </>
  );
}

/** "Overlaps RFQ-0903 (you accepted), RFQ-0904": the accepted one is the one that matters. */
function overlapText(quote: VendorCraneQuote): string {
  const names = quote.clashes.overlapsWith.map((rfqNumber) =>
    rfqNumber === quote.clashes.acceptedOverlap ? `${rfqNumber} (you accepted)` : rfqNumber,
  );
  return `Overlaps ${names.join(", ")}`;
}

function AcceptCounterDialog({
  quote,
  onClose,
}: {
  quote: VendorCraneQuote | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const accept = useMutation({
    mutationFn: (target: VendorCraneQuote) =>
      acceptThreadOffer(target.threadId, { expectedVersion: target.threadVersion }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: VENDOR_CRANE_QUOTES_KEY }),
        queryClient.invalidateQueries({ queryKey: ["rfq-threads"] }),
      ]);
      onClose();
    },
  });

  return (
    <Dialog
      open={quote !== null}
      onOpenChange={(next) => {
        if (!next) {
          accept.reset();
          onClose();
        }
      }}
      title={quote ? `Accept SML's counter on ${quote.rfq.rfqNumber}?` : "Accept counter"}
      description="Accepting is binding on your side. SML still decides whether to award the crane."
      className="sm:max-w-[480px]"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary !py-2 !text-[14px]">
            Cancel
          </button>
          <button
            type="button"
            disabled={!quote || accept.isPending}
            onClick={() => quote && accept.mutate(quote)}
            className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
          >
            {accept.isPending ? "Accepting…" : "Accept counter"}
          </button>
        </div>
      }
    >
      {quote ? (
        <div className="space-y-3">
          {accept.isError ? (
            <Alert tone="error" title="Could not accept">
              {accept.error instanceof ApiError
                ? accept.error.message
                : "Try again, or open the RFQ to see its latest state."}
            </Alert>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[14px]">
            <dt className="text-slate-500">Rate</dt>
            <dd className="text-right font-semibold text-white">
              {formatInr(quote.latest.rentalRate, 0)} / {basisText(quote.latest.rateBasis)}
            </dd>
            <dt className="text-slate-500">Mobilisation + demobilisation</dt>
            <dd className="text-right text-slate-700">
              {formatInr(quote.latest.mobilisationCharges + quote.latest.demobilisationCharges, 0)}
            </dd>
            <dt className="text-slate-500">Total</dt>
            <dd className="text-right font-semibold text-white">
              {formatInr(quote.latest.totalQuotedValue, 0)}
            </dd>
            <dt className="text-slate-500">Hire dates</dt>
            <dd className="text-right text-slate-700">{hireDates(quote)}</dd>
          </dl>
          {quote.clashes.overlapsWith.length > 0 ? (
            <p className="flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-[13px] text-amber-700">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              You have also quoted this crane on {quote.clashes.overlapsWith.join(", ")} for overlapping
              dates. Nothing is reserved until SML awards; once one of them is awarded, the others
              cannot be.
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

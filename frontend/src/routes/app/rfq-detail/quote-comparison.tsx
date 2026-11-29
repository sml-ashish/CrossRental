import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format";
import { formatDistance, type ReceivedQuotation } from "@/lib/rfqs";

const money = (value: number) => `₹${value.toLocaleString("en-IN")}`;
const gstWord = (quotation: ReceivedQuotation) =>
  quotation.taxBasis === "INCLUSIVE_OF_GST" ? "incl. GST" : "excl. GST";

function QuoteFact({
  label,
  value,
  note,
  best,
}: {
  label: string;
  value: string;
  note?: string;
  best?: boolean;
}) {
  return (
    <div className="min-w-0 bg-ink-900 px-3.5 py-2.5">
      <dt className="enq-label">{label}</dt>
      <dd className={cn("enq-value enq-value-mono", best && "text-emerald-600")}>
        {value || "—"}
      </dd>
      {note ? <p className="mt-0.5 text-[13px] text-slate-500">{note}</p> : null}
      {best ? (
        <p className="mt-0.5 text-[13px] font-medium tracking-[0.06em] text-emerald-600 uppercase">
          Best
        </p>
      ) : null}
    </div>
  );
}

function NoteBlock({ quotation }: { quotation: ReceivedQuotation }) {
  const deviation = !quotation.acceptsCommercialTerms
    ? quotation.deviationText?.trim() || "Deviation stated"
    : null;
  const remarks = quotation.remarks?.trim();
  const calculation = quotation.calculationNote?.trim();

  return (
    <div className="space-y-1.5 text-[13px] leading-5 whitespace-pre-wrap">
      {deviation ? <p className="font-medium text-amber-600">{deviation}</p> : null}
      {remarks ? <p className="text-slate-700">{remarks}</p> : null}
      {calculation ? <p className="text-slate-500">{calculation}</p> : null}
      {quotation.warnings.map((warning) => (
        <p key={warning.code} className="text-amber-600">
          • {warning.message}
        </p>
      ))}
    </div>
  );
}

/**
 * Current quotations as ruled rows: vendor, decisive numbers and actions stay
 * on one line; the full commercial comparison opens only when wanted.
 *
 * Actions remain with the caller — counter and award carry their own dialogs
 * and permissions, which this presentation component must not decide.
 */
export function QuoteComparisonTable({
  quotations,
  lowestId,
  sourceLabel,
  renderActions,
  muted = false,
}: {
  quotations: ReceivedQuotation[];
  /** The cheapest current quotation, when there is more than one to compare. */
  lowestId: string | null;
  sourceLabel: (quotation: ReceivedQuotation) => string;
  renderActions: (quotation: ReceivedQuotation) => ReactNode;
  muted?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const lowestTotal = Math.min(...quotations.map((q) => q.totalQuotedValue));
  const mixedTax = new Set(quotations.map((q) => q.taxBasis)).size > 1;

  const termDefs: Array<{
    key: string;
    label: string;
    value: (q: ReceivedQuotation) => string;
    note?: (q: ReceivedQuotation) => string;
    best?: (q: ReceivedQuotation) => number | null;
  }> = [
    {
      key: "rate",
      label: "Rate",
      value: (q) => money(q.rentalRate),
      note: (q) => q.rateBasis.replaceAll("_", " ").toLowerCase(),
    },
    {
      key: "gst",
      label: "GST",
      value: (q) => (q.taxBasis === "INCLUSIVE_OF_GST" ? "Inclusive" : "Exclusive"),
    },
    {
      key: "mobilisation",
      label: "Mobilisation",
      value: (q) => money(q.mobilisationCharges),
      best: (q) => q.mobilisationCharges,
    },
    {
      key: "demobilisation",
      label: "Demobilisation",
      value: (q) => money(q.demobilisationCharges),
      best: (q) => q.demobilisationCharges,
    },
    {
      key: "distance",
      label: "Distance to site",
      value: (q) => formatDistance(q.distanceToSiteKm, q.distanceApproximate),
      best: (q) => q.distanceToSiteKm,
    },
    { key: "validity", label: "Valid until", value: (q) => formatDate(q.validityDate) },
    {
      key: "availability",
      label: "Availability",
      value: (q) =>
        q.availabilityConfirmed
          ? q.availableFrom
            ? `From ${formatDate(q.availableFrom)}`
            : "Confirmed"
          : "Not confirmed",
    },
    {
      key: "terms",
      label: "Commercial terms",
      value: (q) => (q.acceptsCommercialTerms ? "Accepted" : "Deviation stated"),
    },
  ];

  const bestIds = (
    best: (q: ReceivedQuotation) => number | null,
  ): Set<string> => {
    if (quotations.length < 2) return new Set();
    const figures = quotations
      .map((q) => ({ id: q.quotationId, value: best(q) }))
      .filter((entry): entry is { id: string; value: number } => entry.value !== null);
    if (figures.length < 2) return new Set();
    const min = Math.min(...figures.map((entry) => entry.value));
    if (figures.every((entry) => entry.value === min)) return new Set();
    return new Set(figures.filter((entry) => entry.value === min).map((entry) => entry.id));
  };

  const bestByTerm = new Map(
    termDefs
      .filter((definition) => definition.best)
      .map((definition) => [definition.key, bestIds(definition.best!)] as const),
  );

  return (
    <div className="space-y-3">
      {mixedTax ? (
        <p className="border-l-2 border-l-amber-500 pl-3 text-[13px] text-amber-600">
          These quotes are on different GST bases. Compare like for like before choosing.
        </p>
      ) : null}

      <div className="divide-y divide-ink-800 border-y border-ink-800">
        {quotations.map((quotation) => {
          const isLowest = quotation.quotationId === lowestId;
          const above = quotation.totalQuotedValue - lowestTotal;
          const notes =
            !quotation.acceptsCommercialTerms ||
            quotation.remarks?.trim() ||
            quotation.calculationNote?.trim() ||
            quotation.warnings.length > 0;
          const open = expanded === quotation.quotationId;

          return (
            <article
              key={quotation.quotationId}
              className={cn(
                "py-3.5",
                isLowest && "border-l-2 border-l-emerald-600 pl-3",
                muted && "opacity-75",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : quotation.quotationId)}
                  className="group min-w-0 flex-1 text-left"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[16px] font-semibold text-white">
                      {quotation.vendorName}
                    </span>
                    {isLowest ? <Badge tone="emerald">Lowest total</Badge> : null}
                    {!quotation.isLatest ? <Badge tone="neutral">Superseded</Badge> : null}
                    <ChevronDown
                      className={cn(
                        "size-4 text-slate-500 transition-transform group-hover:text-slate-300",
                        open && "rotate-180",
                      )}
                      aria-hidden
                    />
                  </span>
                  <span className="mt-1 block text-[13px] text-slate-500">
                    {quotation.craneDescription}
                  </span>
                  <span className="mt-0.5 block text-[13px] text-slate-500">
                    {sourceLabel(quotation)} · v{quotation.version} ·{" "}
                    {formatDate(quotation.submittedAt)}
                  </span>
                </button>

                <dl className="flex flex-wrap items-start gap-x-7 gap-y-2">
                  <div className="min-w-0">
                    <dt className="enq-label">Total quoted</dt>
                    <dd
                      className={cn(
                        "enq-value enq-value-mono text-[21px]",
                        isLowest ? "text-emerald-600" : "text-white",
                      )}
                    >
                      {money(quotation.totalQuotedValue)}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="enq-label">Rate</dt>
                    <dd className="enq-value enq-value-mono">
                      {money(quotation.rentalRate)}
                      <span className="ml-1 text-[13px] font-normal text-slate-500">
                        / {quotation.rateBasis.replaceAll("_", " ").toLowerCase()}
                      </span>
                    </dd>
                  </div>
                </dl>

                {muted ? (
                  <p className="min-w-[180px] text-right text-[13px] text-slate-500">
                    History only — not actionable
                  </p>
                ) : (
                  <div className="flex flex-wrap justify-end gap-2">{renderActions(quotation)}</div>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-slate-500">
                <StatusBadge status={quotation.status} />
                <span>{gstWord(quotation)}</span>
                <span>Valid until {formatDate(quotation.validityDate)}</span>
                {lowestId && above > 0 ? <span>+{money(above)} vs lowest</span> : null}
                <button
                  type="button"
                  onClick={() => setExpanded(open ? null : quotation.quotationId)}
                  className="font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline"
                >
                  {open ? "Hide details" : "View details"}
                </button>
              </div>

              {open ? (
                <div className="mt-3 space-y-3">
                  <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-ink-800 bg-ink-800 sm:grid-cols-3 lg:grid-cols-4">
                    {termDefs.map((definition) => (
                      <QuoteFact
                        key={definition.key}
                        label={definition.label}
                        value={definition.value(quotation)}
                        note={definition.note?.(quotation)}
                        best={bestByTerm.get(definition.key)?.has(quotation.quotationId)}
                      />
                    ))}
                  </dl>
                  {notes ? (
                    <div className="border-t border-ink-800 pt-2.5">
                      <p className="enq-label">Remarks &amp; notes</p>
                      <NoteBlock quotation={quotation} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

import { formatCalendarDate, formatCapacityT, formatMinCapacityT } from "@/lib/format";

/**
 * The fields the quote drawer needs, structurally typed so the SML and vendor
 * RFQ views can both pass their own RFQ shape.
 */
export interface RequirementSummaryRfq {
  capacityT: number;
  quantity?: number;
  liftLoadT?: number | null;
  liftHeightM?: number | null;
  requiredStartDate: string;
  startDateTbc?: boolean;
  durationValue: number;
  durationUnit: string;
  paymentTerms?: string | null;
  mobilisationTerms?: string | null;
  otCharges?: string | null;
}

/**
 * Compact requirement recap pinned at the top of the quote drawer, so capacity,
 * lift, dates and key terms stay visible while the drawer covers the RFQ.
 */
export function RequirementSummary({ rfq }: { rfq: RequirementSummaryRfq }) {
  const unit = rfq.durationUnit === "MONTHS" ? "month" : "day";
  const duration = `${rfq.durationValue} ${unit}${rfq.durationValue === 1 ? "" : "s"}`;
  const terms: Array<[string, string]> = [
    ["Payment terms", rfq.paymentTerms ?? ""],
    ["Mobilisation", rfq.mobilisationTerms ?? ""],
    ["OT charges", rfq.otCharges ?? ""],
  ].filter(([, value]) => value !== "") as Array<[string, string]>;

  return (
    <dl className="mb-4 grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-ink-800 bg-ink-950/50 px-4 py-3 text-[13px] leading-5">
      <div>
        <dt className="text-slate-500">Capacity</dt>
        <dd className="font-medium text-white tabular-nums">
          {formatCapacityT(rfq.capacityT)} × {rfq.quantity ?? 1}
        </dd>
      </div>
      {rfq.liftLoadT != null ? (
        <div>
          <dt className="text-slate-500">Lift</dt>
          <dd className="font-medium text-white tabular-nums">
            {formatMinCapacityT(rfq.liftLoadT)}
            {rfq.liftHeightM != null ? ` · ${rfq.liftHeightM} m` : ""}
          </dd>
        </div>
      ) : null}
      <div>
        <dt className="text-slate-500">Start</dt>
        <dd className="font-medium text-white">
          {rfq.startDateTbc ? "To be confirmed" : formatCalendarDate(rfq.requiredStartDate)}
        </dd>
      </div>
      <div>
        <dt className="text-slate-500">Duration</dt>
        <dd className="font-medium text-white tabular-nums">{duration}</dd>
      </div>
      {terms.map(([label, value]) => (
        <div key={label} className="col-span-2">
          <dt className="text-slate-500">{label}</dt>
          <dd className="text-slate-300">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

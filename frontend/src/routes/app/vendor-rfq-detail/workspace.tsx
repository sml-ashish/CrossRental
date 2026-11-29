import type { ReactNode } from "react";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";

/**
 * The ruled vocabulary shared by the vendor RFQ tabs.
 *
 * The page is one sheet: sections are separated by hairlines, and every fact is
 * a label over a value on the same `bg-ink-900` surface. Nothing here nests a
 * second card inside the sheet, so an RFQ reads as one continuous worksheet.
 */

export function WorkspaceSection({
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
    <section id={id} className="scroll-mt-24 border-t border-ink-800 px-4 py-5 sm:px-6">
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

export function FactGrid({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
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

export function Fact({
  label,
  value,
  mono,
  wide,
  note,
  tone,
  title,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
  note?: string;
  tone?: "neutral" | "amber" | "red" | "emerald";
  title?: string;
}) {
  return (
    <div className={cn("min-w-0 bg-ink-900 px-3.5 py-2.5", wide && "sm:col-span-2")} title={title}>
      <dt className="enq-label">{label}</dt>
      <dd className={cn("enq-value", mono && "enq-value-mono")}>{value || "—"}</dd>
      {note ? (
        <p
          className={cn(
            "mt-0.5 text-[13px]",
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
        </p>
      ) : null}
    </div>
  );
}

/** A quotation status is always a dot and a word, never colour alone. */
export function quotationTone(status: string): StatusPillTone {
  switch (status) {
    case "AWARDED":
      return "emerald";
    case "SUBMITTED":
      return "blue";
    case "REJECTED":
      return "red";
    case "WITHDRAWN":
      return "muted";
    default:
      return "neutral";
  }
}

export function QuotationStatusPill({ status, label }: { status: string; label: string }) {
  return <StatusPill tone={quotationTone(status)}>{label}</StatusPill>;
}

import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { formatInr } from "@/lib/format";
import type { ThreadPreview } from "@/lib/threads";

/**
 * Live total and advisory warnings for an offer being composed.
 *
 * The total always comes from the server's preview; this component never
 * calculates one. Warnings are advisory data, but any warning must be
 * acknowledged before the offer can be sent (the caller enforces that).
 */
export function OfferPreview({
  preview,
  loading,
  error,
}: {
  preview: ThreadPreview | null;
  loading: boolean;
  error?: string | null;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-ink-800 bg-ink-850 px-4 py-3 text-[13px] text-slate-500">
        <Spinner /> Calculating total…
      </div>
    );
  }
  if (error) {
    return <Alert title="Could not preview">{error}</Alert>;
  }
  if (!preview) {
    return (
      <div className="rounded-xl border border-dashed border-ink-800 px-4 py-3 text-[13px] text-slate-500">
        Enter the offer terms to see the computed total.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-ink-900 px-4 py-3">
        <div>
          <p className="enq-label">Computed total</p>
          <p className="text-[26px] leading-8 font-semibold text-slate-900 tabular-nums">
            {formatInr(preview.totalQuotedValue)}
          </p>
        </div>
      </div>
      {preview.calculationNote ? (
        <p className="text-[13px] text-slate-500">{preview.calculationNote}</p>
      ) : null}
      {preview.notes.length > 0 ? (
        <ul className="space-y-1">
          {preview.notes.map((note) => (
            <li key={note} className="text-[13px] text-slate-500">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      <WarningList warnings={preview.warnings} />
    </div>
  );
}

export function WarningList({ warnings }: { warnings: Array<{ code: string; message: string }> }) {
  if (!warnings.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {warnings.map((warning) => (
        <li
          key={warning.code}
          className="rounded-full bg-amber-500/10 px-3 py-1 text-[13px] text-amber-600"
        >
          {warning.message}
        </li>
      ))}
    </ul>
  );
}

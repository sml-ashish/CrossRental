import { useState, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, FileText, Pencil } from "lucide-react";
import { getCrane, openLoadChart } from "@/lib/fleet";
import { craneStatusDot, craneStatusLabel } from "@/lib/craneStatus";
import { craneMakeModel, craneTypeLabel, formatCalendarDate, formatCapacityT } from "@/lib/format";
import { getVendorCraneQuotes, VENDOR_CRANE_QUOTES_KEY } from "@/lib/vendorCraneQuotes";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/theme";
import { workspacePageClass } from "@/lib/enquiryLayout";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { CraneQuoteComparison } from "@/components/vendor/crane-quote-comparison";
import { CraneReservationsSection } from "@/components/fleet/crane-reservations";
import { CraneCode } from "@/components/ui/crane-code";

/**
 * A vendor's own crane: what it is and where it is, and the RFQs it is quoted
 * on right now, side by side (the latest offer on each, the vendor's quote or
 * SML's counter). The vendor's counterpart of SML's crane detail.
 *
 * The crane comes from the vendor-scoped fleet read; the quotes from the
 * vendor's own comparison. Neither reads another vendor's data.
 */
export function VendorCraneDetailPage() {
  const { craneId } = useParams({ from: "/app/fleet/$craneId" });
  const { theme } = useTheme();
  const crane = useQuery({ queryKey: ["fleet", "crane", craneId], queryFn: () => getCrane(craneId) });
  const quotes = useQuery({ queryKey: VENDOR_CRANE_QUOTES_KEY, queryFn: getVendorCraneQuotes });
  const entry = quotes.data?.cranes.find((row) => row.crane.id === craneId);
  const [openingChart, setOpeningChart] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  async function viewChart() {
    setChartError(null);
    setOpeningChart(true);
    try {
      await openLoadChart(craneId);
    } catch (error) {
      setChartError(error instanceof Error ? error.message : "The load chart could not be opened.");
    } finally {
      setOpeningChart(false);
    }
  }

  if (crane.isPending) {
    return (
      <div className={workspacePageClass(theme)}>
        <div className="enq-card mx-auto grid min-h-[240px] w-full max-w-[1400px] place-items-center">
          <Spinner />
        </div>
      </div>
    );
  }
  if (crane.isError) {
    return (
      <div className={workspacePageClass(theme)}>
        <div className="enq-card mx-auto w-full max-w-[1400px] p-5">
          <Alert tone="error">Could not load that crane.</Alert>
        </div>
      </div>
    );
  }

  const c = crane.data.crane;
  const jibs = [
    c.fixedJibM ? `Fixed ${c.fixedJibM} m` : null,
    c.luffingJibM ? `Luffing ${c.luffingJibM} m` : null,
    c.windJibM ? `Wind ${c.windJibM} m` : null,
  ].filter(Boolean);

  return (
    <div className={workspacePageClass(theme)}>
      <div className="mx-auto w-full max-w-[1400px]">
        <header className="mb-4">
          <div className="flex items-center justify-between gap-3">
            <PageBackButton className="text-slate-400 hover:text-white" />
            <Link to="/app/fleet/$craneId/edit" params={{ craneId }} className="btn-secondary !py-1.5 !text-[14px]">
              <Pencil className="size-4" aria-hidden />
              Edit crane
            </Link>
          </div>
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-[13px] tracking-[0.12em] text-slate-500 uppercase">Crane</p>
              <h1 className="enq-serif mt-1 text-[30px] leading-tight font-semibold text-white">
                <CraneCode code={c.craneCode} />{c.serialRegistrationNo}
              </h1>
              <p className="mt-1.5 text-[15px] text-slate-500">
                {craneTypeLabel(c.typeOfCrane?.name ?? c.typeOfCraneCode)} · {formatCapacityT(c.capacityT)} · {craneMakeModel(c.make, c.model)}
              </p>
              {c.modelReviewNote ? (
                <p className="mt-1.5 text-[13px] font-medium text-amber-600">{c.modelReviewNote}</p>
              ) : null}
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-ink-800 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-600">
              <span className={cn("size-2 shrink-0 rounded-full", craneStatusDot(c.currentStatus))} aria-hidden />
              {craneStatusLabel(c.currentStatus)}
            </span>
          </div>
        </header>

        <section className="enq-card mb-4 overflow-hidden">
          <dl className="grid gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4">
            <Fact label="Year of manufacture">{c.yom}</Fact>
            <Fact label="Main boom">{c.mainBoomM ? `${c.mainBoomM} m` : "—"}</Fact>
            <Fact label="Jib">{jibs.length > 0 ? jibs.join(" · ") : "—"}</Fact>
            <Fact label="Load chart">
              {c.loadChart ? (
                <button
                  type="button"
                  onClick={() => void viewChart()}
                  disabled={openingChart}
                  title={c.loadChart.fileName}
                  className="inline-flex max-w-full items-center gap-1.5 text-left text-[15px] font-medium text-accent-400 hover:text-accent-500 disabled:opacity-60"
                >
                  <FileText className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{openingChart ? "Opening…" : c.loadChart.fileName}</span>
                  <ArrowUpRight className="size-3 shrink-0" aria-hidden />
                </button>
              ) : (
                "Missing"
              )}
              {chartError ? <span className="block text-[13px] text-red-700">{chartError}</span> : null}
            </Fact>
            <Fact label="Location">
              {c.currentLocation}
              {c.state ? `, ${c.state.name}` : ""}
            </Fact>
            <Fact label="Status confirmed">{formatCalendarDate(c.statusUpdatedAt)}</Fact>
            <Fact label="Available from">{c.availableFrom ? formatCalendarDate(c.availableFrom) : "—"}</Fact>
          </dl>
        </section>

        <section id="quotes" className="enq-card scroll-mt-4 overflow-hidden">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-800 px-5 py-4">
            <div>
              <h2 className="text-[15px] font-semibold text-white">Live quotes</h2>
              <p className="mt-0.5 text-[14px] text-slate-500">
                The latest offer on each RFQ, yours or SML's counter, as a day rate so they compare like for like.
              </p>
            </div>
            {entry ? (
              <p className="text-[14px] text-slate-600">
                Quoted on <span className="font-semibold text-white tabular-nums">{entry.quotes.length}</span> RFQ
                {entry.quotes.length === 1 ? "" : "s"}
              </p>
            ) : null}
          </div>
          {quotes.isPending ? (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          ) : quotes.isError ? (
            <div className="p-5">
              <Alert tone="error" title="Could not load the quotes" />
            </div>
          ) : entry ? (
            <CraneQuoteComparison entry={entry} />
          ) : (
            <p className="px-5 py-10 text-center text-[15px] text-slate-500">
              This crane is not quoted on any live RFQ right now.
            </p>
          )}
        </section>

        <CraneReservationsSection craneId={craneId} />
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="enq-label">{label}</dt>
      <dd className="mt-1 truncate text-[15px] text-white">{children}</dd>
    </div>
  );
}

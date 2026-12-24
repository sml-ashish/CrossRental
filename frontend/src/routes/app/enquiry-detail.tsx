import { toast } from "sonner";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Compass,
  FileText,
  Inbox,
  Layers,
  ListPlus,
  MapPin,
  Pencil,
  Plus,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  cancelLine,
  createRfqFromLine,
  ENQUIRY_LOST_ACTION,
  ENQUIRY_STATUS_LABELS,
  getEnquiry,
  LINE_STATUS_TONES,
  lineStatusDot,
  LINE_STEPS,
  lineStatusOf,
  markEnquiryLost,
  type EnquiryDetail,
  type EnquiryLine,
  type EnquiryOverallStatus,
} from "@/lib/enquiries";
import { lineRecommendations, recommendationCranes } from "@/lib/discovery";
import { listRfqs } from "@/lib/rfqs";
import {
  addDays,
  enquiryOverview,
  formatLongDate,
  lineActions,
  lineKeyFacts,
  lineRfqFacts,
  lineShort,
  lineStage,
  lineTitle,
  lineWindow,
  headerTermGroups,
  plural,
  requirementGroups,
  rfqSentence,
  siteCity,
  siteLine,
  summariseRfqs,
  todayDay,
  type EnquiryOverview,
  type LineActionDescriptor,
  type LineRfqSummary,
} from "@/lib/enquiryDetail";
import { formatDateShort, formatDateTime, formatItemLabel } from "@/lib/format";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { EnquiryBulkLines } from "@/components/enquiry-bulk-lines";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { PageBackButton } from "@/components/ui/page-back-button";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill } from "@/components/ui/status-pill";
import { Skeleton } from "@/components/ui/skeleton";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";

/**
 * Enquiry detail (P1).
 *
 * One internal screen answers two questions: where is this job, and what is the
 * single next action on each crane requirement. The state machine is folded in
 * `lib/enquiryDetail.ts`; this file is the layout, the two mutations and the
 * controls that open them.
 *
 * The ship-to city and state are shown here. When an RFQ is raised, the fields
 * ticked in the picker are sent; the backend still owns the allow-list and
 * copies the core requirement onto the RFQ.
 */

function discoverySearch(enquiry: EnquiryDetail, line: EnquiryLine) {
  const window = lineWindow(line);
  return {
    line: line.id,
    siteLocation: enquiry.shipToCity,
    ...(line.craneTypeCode ? { craneType: line.craneTypeCode } : {}),
    // Capacity is left unset: Find cranes opens on every capacity of this type.
    ...(window ? { availableFrom: window.from, availableTo: window.to } : {}),
  };
}

function availabilitySearch(line: EnquiryLine) {
  const window = lineWindow(line);
  const from = window?.from ?? todayDay();
  return {
    from,
    to: window?.to ?? addDays(from, 29),
    ...(line.craneTypeCode ? { type: line.craneTypeCode } : {}),
    // The recommendation engine's best-fit band: 50 t either side of the line.
    ...(line.capacityT !== null
      ? { min: Math.max(0, line.capacityT - 50), max: line.capacityT + 50 }
      : {}),
  };
}

export function EnquiryDetailPage() {
  const params = useParams({ strict: false }) as { enquiryId: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme } = useTheme();

  const enquiry = useQuery({
    queryKey: ["enquiry", params.enquiryId],
    queryFn: () => getEnquiry(params.enquiryId),
  });

  // The same unfiltered read the RFQ tracking screen uses. Matching on
  // `enquiryLineId` is what lets each line say "3 vendors · 1 replied".
  const rfqQuery = useQuery({
    queryKey: ["rfqs", "summary"],
    queryFn: () => listRfqs({}),
  });

  const [cancelFor, setCancelFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [lostOpen, setLostOpen] = useState(false);
  /** The line shown under the line tabs; the first line until one is picked. */
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState("");
  const [rfqFor, setRfqFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["enquiry", params.enquiryId] });
    await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
    await queryClient.invalidateQueries({ queryKey: ["raisable-lines"] });
    // Marking an enquiry lost cancels its RFQs too, so the per-line RFQ rows and
    // the sourcing history must be re-read, not left showing the old state.
    await queryClient.invalidateQueries({ queryKey: ["rfqs"] });
    await queryClient.invalidateQueries({ queryKey: ["enquiry-history", params.enquiryId] });
  }

  async function raiseRfq(lineId: string, fields: RfqLineFieldKey[], remark?: string) {
    setBusy(true);
    try {
      const created = await createRfqFromLine(lineId, fields, remark);
      await refresh();
      void navigate({ to: "/app/rfqs/$rfqId", params: { rfqId: created.rfq.id } });
    } catch (err) {
      toast.error("The RFQ was not created", {
        description: err instanceof ApiError ? err.message : "Could not raise the RFQ.",
        duration: Infinity,
      });
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      await refresh();
      setCancelFor(null);
      setReason("");
      setLostOpen(false);
      setLostReason("");
    } catch (err) {
      toast.error("That action failed", {
        description: err instanceof ApiError ? err.message : "Please try again.",
        duration: Infinity,
      });
    } finally {
      setBusy(false);
    }
  }

  function openRaise(lineId: string) {
    setActiveLineId(lineId);
    setRfqFor(lineId);
    setCancelFor(null);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.requestAnimationFrame(() => {
      document.getElementById(`line-${lineId}`)?.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "center",
      });
    });
  }

  const lines = enquiry.data?.enquiry.lines ?? [];
  const shownLineId =
    lines.find((line) => line.id === activeLineId)?.id ??
    (lines.find((line) => !line.cancelledAt) ?? lines[0])?.id ??
    null;
  const rfqRows = rfqQuery.data?.rfqs ?? [];

  const summaries = useMemo(() => {
    const map: Record<string, LineRfqSummary | undefined> = {};
    for (const line of lines) map[line.id] = summariseRfqs(line.id, rfqRows);
    return map;
  }, [lines, rfqRows]);

  const hintLines = useMemo(
    () =>
      lines.filter((line) => {
        const facts = lineRfqFacts(line, summaries[line.id]);
        return !line.cancelledAt && !facts.hasRfq && Boolean(line.requiredStartDate);
      }),
    [lines, summaries],
  );

  const hintKey = hintLines
    .map((line) => {
      const window = lineWindow(line);
      return `${line.id}:${window?.from ?? ""}:${window?.to ?? ""}`;
    })
    .join("|");

  const hints = useQuery({
    // The recommendation engine's own best-fit list (exact type, capacity
    // within 50 t, status Available, free for the whole hire window), so this
    // count matches Create RFQ and Find cranes.
    queryKey: ["enquiry-availability", "recommended", params.enquiryId, hintKey],
    enabled: hintLines.length > 0,
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      const result: Record<string, number> = {};
      const counts = await Promise.all(
        hintLines.map(async (line) => {
          const { recommendations } = await lineRecommendations(line.id, "technical");
          return [line.id, recommendationCranes(recommendations).length] as const;
        }),
      );
      for (const [lineId, count] of counts) result[lineId] = count;
      return result;
    },
  });

  if (enquiry.isPending) {
    return <LoadingPage />;
  }

  if (enquiry.isError) {
    return (
      <div className="space-y-3">
        <Alert tone="error" title="Could not load this enquiry">
          The enquiry did not come back. Check the connection and try again.
        </Alert>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => void enquiry.refetch()}
        >
          Retry
        </button>
      </div>
    );
  }

  const data = enquiry.data.enquiry;
  const city = siteCity(data);
  const overview = enquiryOverview(data, rfqRows);
  const cancelTarget = data.lines.find((line) => line.id === cancelFor) ?? null;
  const isLost = data.overallStatus === "LOST";
  // A fully finalised enquiry is a settled record: every line has an outcome,
  // so like a lost one it can no longer be edited or added to.
  const isFinalised = data.overallStatus === "FULLY_FINALISED";
  const isLocked = isLost || isFinalised;
  // Losing the enquiry would cancel a booked line's RFQ and strand its crane,
  // so the server refuses it; the button goes too.
  const hasBookedLine = data.lines.some((line) => lineStatusOf(line) === "Booked");

  return (
    <div className={enquiryPageClass(theme, "enq-detail font-[450]")}>
      {/* ------------------------------------------------ slim header */}
      <header className="pb-4">
        <div className="mx-auto flex w-full max-w-[1400px] items-center justify-between gap-3">
          <PageBackButton className="text-slate-400 hover:text-white" />
          <div className="flex items-center gap-2">
            {!isLost && !hasBookedLine ? (
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px] text-red-600"
                onClick={() => {
                  setLostReason("");
                  setLostOpen(true);
                }}
              >
                <CircleAlert className="size-4" aria-hidden />
                {ENQUIRY_LOST_ACTION.button}
              </button>
            ) : null}
            {isLocked ? null : (
              <Link
                to="/app/enquiries/$enquiryId/edit"
                params={{ enquiryId: data.id }}
                className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
              >
                <Pencil className="size-4" aria-hidden />
                Edit enquiry
              </Link>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1400px] space-y-4">
        {/* ================================ enquiry overview (above the lines) */}
        <EnquiryOverviewCard enquiry={data} overview={overview} />

        {/* ==================== the enquiry's shared terms (header level) */}
        <HeaderTermsCard enquiry={data} />

        {/* =========================================== requirements */}
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-3 px-1">
            <h2 className="text-[15px] 2xl:text-[16px] font-medium tracking-[0.1em] text-slate-400 uppercase">
              Crane requirements
            </h2>
            {data.lines.length > 0 ? (
              <p className="text-[15px] 2xl:text-[16px] text-slate-500">
                {data.lines.length} {plural(data.lines.length, "line")}
              </p>
            ) : null}
          </div>

          {data.lines.length === 0 ? (
            <section
              className="overflow-hidden rounded-lg border border-ink-800 bg-ink-900"
              aria-label="Crane requirements"
            >
              <EmptyState
                icon={<ListPlus className="size-4" aria-hidden />}
                title="No lines yet"
                description="Add the cranes this enquiry needs, then raise an RFQ from each line."
                action={
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Link
                      to="/app/enquiries/$enquiryId/lines/new"
                      params={{ enquiryId: data.id }}
                      className="btn-primary"
                    >
                      <Plus className="size-4" aria-hidden />
                      Add line
                    </Link>
                    <EnquiryBulkLines enquiryId={data.id} enquiryNo={data.enquiryNo} />
                  </div>
                }
              />
            </section>
          ) : (
            <div className="space-y-3">
              {/* One line at a time: pick it from the tabs instead of scrolling. */}
              <div
                role="tablist"
                aria-label="Crane lines"
                className="flex flex-wrap gap-2"
              >
                {data.lines.map((line) => {
                  const selected = line.id === shownLineId;
                  const lineStatus = lineStatusOf(line);
                  return (
                    <button
                      key={line.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`line-${line.id}`}
                      onClick={() => setActiveLineId(line.id)}
                      className={cn(
                        "flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-[14px] font-medium whitespace-nowrap transition-colors 2xl:text-[15px]",
                        selected
                          ? "border-emerald-600 bg-emerald-500/10 text-white"
                          : "border-ink-800 text-slate-600 hover:border-ink-700 hover:text-white",
                        line.cancelledAt && "opacity-60",
                      )}
                    >
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          lineStatusDot(lineStatus),
                        )}
                        aria-hidden
                      />
                      <span className={cn("font-mono text-[13px] 2xl:text-[14px]", selected ? "text-emerald-600" : "text-slate-500")}>
                        {formatItemLabel(line.lineNo)}
                      </span>
                      {lineTitle(line).replace(/^Item \d+ · /, "")}
                    </button>
                  );
                })}
              </div>
              {data.lines.filter((line) => line.id === shownLineId).map((line) => {
                const summary = summaries[line.id];
                const facts = lineRfqFacts(line, summary);
                const stage = lineStage(line);
                const status = lineStatusOf(line);
                const actions = lineActions(line, facts);
                const sentence = rfqSentence(facts);
                const keyFacts = lineKeyFacts(line, city, facts.hasRfq);
                const groups = requirementGroups(line);
                const window = lineWindow(line);
                const hint = hints.data?.[line.id];

                return (
                  <article
                    key={line.id}
                    id={`line-${line.id}`}
                    role="tabpanel"
                    aria-labelledby={`line-title-${line.id}`}
                    className={cn(
                      "scroll-mt-40 rounded-lg border border-ink-800 bg-ink-900",
                      stage.cancelled && "opacity-60",
                    )}
                  >
                    <div className="space-y-4 px-5 pt-4 pb-4 sm:px-6">
                      {/* title row */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <span
                            className="mt-0.5 inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md border border-ink-700 bg-ink-950 px-1.5 text-[14px] 2xl:text-[15px] font-semibold text-slate-700"
                            aria-hidden
                          >
                            {line.lineNo}
                          </span>
                          <div className="min-w-0">
                            <h3
                              id={`line-title-${line.id}`}
                              className="text-[17px] 2xl:text-[18px] leading-snug font-semibold text-white"
                            >
                              {lineTitle(line)}
                            </h3>
                            {/* City, duration and lift are in the facts below; not repeated here. */}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <StatusPill tone={LINE_STATUS_TONES[status]}>{status}</StatusPill>
                          {!stage.cancelled && status !== "Booked" ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void navigate({
                                    to: "/app/enquiries/lines/$lineId/edit",
                                    params: { lineId: line.id },
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-md border border-ink-800 bg-ink-900 px-2.5 py-1 text-[15px] 2xl:text-[16px] font-medium text-slate-700 transition-colors hover:border-ink-700 hover:text-white"
                              >
                                <Pencil className="size-3.5" aria-hidden />
                                Edit line
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelFor(line.id);
                                  setReason("");
                                  setRfqFor(null);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-md border border-red-500/30 px-2.5 py-1 text-[15px] 2xl:text-[16px] font-medium text-red-600 transition-colors hover:bg-red-500/10"
                              >
                                <X className="size-3.5" aria-hidden />
                                Cancel line
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>

                      {/* key facts */}
                      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-ink-800 bg-ink-800 sm:grid-cols-3 lg:grid-cols-4">
                        {keyFacts.map((fact) => (
                          <div key={fact.label} className="min-w-0 bg-ink-900 px-3.5 py-2.5">
                            <dt className="enq-label">{fact.label}</dt>
                            <dd className="enq-value truncate">{fact.value}</dd>
                            {fact.note ? (
                              <p
                                className={cn(
                                  "mt-0.5 flex items-center gap-1 text-[14px] 2xl:text-[15px]",
                                  fact.tone === "amber"
                                    ? "font-medium text-amber-600"
                                    : fact.tone === "red"
                                      ? "font-medium text-red-600"
                                      : "text-slate-500",
                                )}
                              >
                                {fact.tone && fact.tone !== "default" ? (
                                  <TriangleAlert className="size-3 shrink-0" aria-hidden />
                                ) : null}
                                {fact.note}
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </dl>

                      {/* application */}
                      {line.applicationDescription ? (
                        <div>
                          <p className="text-[14px] 2xl:text-[15px] font-medium tracking-[0.1em] text-slate-400 uppercase">
                            Application
                          </p>
                          <p className="mt-1 max-w-3xl text-[15px] 2xl:text-[16px] leading-relaxed whitespace-pre-wrap text-slate-800">
                            {line.applicationDescription}
                          </p>
                        </div>
                      ) : null}

                      {/* progress */}
                      {stage.cancelled ? (
                        <p className="flex items-start gap-1.5 text-[15px] 2xl:text-[16px] text-slate-600">
                          <X className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                          <span>
                            Cancelled on {formatLongDate(line.cancelledAt)}
                            {line.cancelReason ? `: ${line.cancelReason}` : ""}
                          </span>
                        </p>
                      ) : (
                        <LineStepper index={stage.index} completed={stage.completed} />
                      )}

                      {hint !== undefined && window ? (
                        <p
                          className={cn(
                            "flex items-start gap-2 rounded-md border px-3 py-2 text-[15px] 2xl:text-[16px]",
                            hint > 0
                              ? "border-emerald-500/30 bg-emerald-500/10 text-slate-800"
                              : "border-amber-500/30 bg-amber-500/10 text-slate-800",
                          )}
                        >
                          {hint > 0 ? (
                            <CircleCheck
                              className="mt-0.5 size-4 shrink-0 text-emerald-600"
                              aria-hidden
                            />
                          ) : (
                            <CircleAlert
                              className="mt-0.5 size-4 shrink-0 text-amber-600"
                              aria-hidden
                            />
                          )}
                          <span>
                            {hint > 0
                              ? `${hint} ${plural(hint, "crane")} ${hint === 1 ? "fits" : "fit"} and ${
                                  hint === 1 ? "is" : "are"
                                } free ${formatShortDay(window.from)} – ${formatShortDay(window.to)}`
                              : `No crane fits and is free ${formatShortDay(window.from)} – ${formatShortDay(window.to)}`}
                            {" · "}
                            <Link
                              to="/app/bookings"
                              search={availabilitySearch(line)}
                              className="font-medium text-accent-400 transition-colors hover:text-accent-300"
                            >
                              Check availability
                            </Link>
                          </span>
                        </p>
                      ) : null}

                      {groups.length > 0 ? (
                        <details className="group">
                          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-[15px] 2xl:text-[16px] font-medium text-slate-600 transition-colors hover:text-white [&::-webkit-details-marker]:hidden">
                            <ChevronDown
                              className="size-3.5 transition-transform group-open:rotate-180"
                              aria-hidden
                            />
                            All requirements
                          </summary>
                          <div className="mt-3 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                            {groups.map((group) => (
                              <section
                                key={group.title}
                                className="min-w-0 border-t border-ink-700 pt-3"
                              >
                                <h4 className="flex items-center gap-2 text-[16px] 2xl:text-[17px] font-semibold text-white">
                                  <span
                                    className="size-1.5 shrink-0 rounded-full bg-accent-500"
                                    aria-hidden
                                  />
                                  {group.title}
                                </h4>
                                <dl className="mt-2.5 space-y-2">
                                  {group.items.map((item) => (
                                    <div
                                      key={item.label}
                                      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-ink-800/70 pb-2 last:border-b-0 last:pb-0"
                                    >
                                      <dt className="min-w-0 text-[14px] 2xl:text-[15px] leading-5 font-semibold text-slate-600">
                                        {item.label}
                                        {item.internal ? (
                                          <span className="ml-1.5 rounded border border-ink-700 px-1 py-px text-[14px] 2xl:text-[15px] tracking-wide text-slate-500 uppercase">
                                            Internal
                                          </span>
                                        ) : null}
                                      </dt>
                                      <dd className="enq-value min-w-0 flex-1 text-right whitespace-pre-wrap">
                                        {item.value}
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              </section>
                            ))}
                          </div>
                        </details>
                      ) : null}
                    </div>

                    {/* row toolbar: where the RFQ stands, and what to do next */}
                    {stage.cancelled ? null : (
                      // Sticks to the bottom of the screen while the line scrolls, so the
                      // RFQ state and the next action stay in view.
                      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-b-lg border-t border-ink-800 bg-ink-950 px-5 py-2.5 sm:px-6">
                        <p className="flex min-w-0 items-center gap-2 text-[15px] 2xl:text-[16px] text-slate-600">
                          <FileText className="size-4 shrink-0 text-slate-500" aria-hidden />
                          <span className="min-w-0">
                            {sentence ? (
                              <>
                                {sentence.count > 1 ? `${sentence.count} RFQs raised · ` : null}
                                {sentence.rfqId ? (
                                  <Link
                                    to="/app/rfqs/$rfqId"
                                    params={{ rfqId: sentence.rfqId }}
                                    className="font-medium text-slate-800 underline decoration-ink-700 underline-offset-2 transition-colors hover:text-white"
                                  >
                                    {sentence.number ?? "Open RFQ"}
                                  </Link>
                                ) : (
                                  sentence.number
                                )}
                                {sentence.status ? ` ${sentence.status}` : ""}
                                {sentence.detail ? ` · ${sentence.detail}` : ""}
                                {sentence.count > 1 ? (
                                  <>
                                    {" · "}
                                    <Link
                                      to="/app/rfqs"
                                      search={{ q: data.enquiryNo }}
                                      className="font-medium text-accent-400 transition-colors hover:text-accent-300"
                                    >
                                      All RFQs
                                    </Link>
                                  </>
                                ) : null}
                              </>
                            ) : (
                              "No RFQ yet · raise one to invite vendors"
                            )}
                          </span>
                        </p>

                        {actions.primary || actions.secondary.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {actions.secondary.map((action) => (
                              <LineActionButton
                                key={action.kind}
                                action={action}
                                line={line}
                                enquiry={data}
                                onRaise={openRaise}
                                variant="secondary"
                              />
                            ))}
                            {actions.primary ? (
                              <LineActionButton
                                action={actions.primary}
                                line={line}
                                enquiry={data}
                                onRaise={openRaise}
                              />
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )}

                    {stage.cancelled ? null : (
                      <RfqFieldsScreen
                        open={rfqFor === line.id}
                        line={line}
                        site={siteLine(data)}
                        title="Raise RFQ"
                        lineLabel={lineShort(line)}
                        pending={busy}
                        onConfirm={(keys, remark) => void raiseRfq(line.id, keys, remark)}
                        onClose={() => setRfqFor(null)}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCancelFor(null);
            setReason("");
          }
        }}
        title="Cancel line"
        description={
          cancelTarget
            ? `${lineTitle(cancelTarget)} will be removed from sourcing.`
            : undefined
        }
        viewportClassName="items-center p-4"
        className="h-auto max-h-[88vh] max-w-[520px] rounded-2xl border font-sans"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
              onClick={() => {
                setCancelFor(null);
                setReason("");
              }}
            >
              Keep line
            </button>
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[15px] 2xl:!text-[16px]"
              disabled={!cancelTarget || busy || reason.trim().length < 3}
              onClick={() => {
                if (!cancelTarget) return;
                void run(() => cancelLine(cancelTarget.id, reason.trim()));
              }}
            >
              Cancel line
            </button>
          </div>
        }
      >
        <label htmlFor="cancel-reason" className="field-label">
          Why is this line being cancelled?
        </label>
        <textarea
          id="cancel-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          autoFocus
          className="field-input mt-1 resize-y"
        />
        <p className="mt-2 text-[15px] 2xl:text-[16px] text-slate-500">
          The line is hidden from sourcing. Raised RFQs stay as they are.
        </p>
      </Dialog>

      <Dialog
        open={lostOpen}
        onOpenChange={(open) => {
          if (!open) {
            setLostOpen(false);
            setLostReason("");
          }
        }}
        title={ENQUIRY_LOST_ACTION.title}
        description={ENQUIRY_LOST_ACTION.description}
        viewportClassName="items-center p-4"
        className="h-auto max-h-[88vh] max-w-[520px] rounded-2xl border font-sans"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
              onClick={() => {
                setLostOpen(false);
                setLostReason("");
              }}
            >
              {ENQUIRY_LOST_ACTION.keep}
            </button>
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[15px] 2xl:!text-[16px] text-red-600"
              disabled={busy || lostReason.trim().length < 3}
              onClick={() => {
                if (lostReason.trim().length < 3) return;
                void run(() => markEnquiryLost(data.id, lostReason.trim()));
              }}
            >
              {ENQUIRY_LOST_ACTION.confirm}
            </button>
          </div>
        }
      >
        <label htmlFor="lost-reason" className="field-label">
          {ENQUIRY_LOST_ACTION.reasonLabel} <span className="text-red-600">*</span>
        </label>
        <textarea
          id="lost-reason"
          value={lostReason}
          onChange={(event) => setLostReason(event.target.value)}
          rows={3}
          autoFocus
          className="field-input mt-1 resize-y"
        />
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

const OVERALL_TONE: Record<EnquiryOverallStatus, { dot: string; text: string }> = {
  // The same colours as the Enquiries list, so a status reads the same on both.
  RECEIVED_PENDING_SOURCING: { dot: "bg-amber-500", text: "text-amber-600" },
  PARTIALLY_QUOTED: { dot: "bg-sky-500", text: "text-sky-600" },
  PARTIALLY_FINALISED: { dot: "bg-violet-500", text: "text-violet-600" },
  FULLY_FINALISED: { dot: "bg-emerald-500", text: "text-emerald-600" },
  LOST: { dot: "bg-slate-400", text: "text-slate-500" },
};

/**
 * The terms and scopes the enquiry header shares across every line (moved up
 * from the line items on 2026-12-22). Rendered once, above the line cards,
 * because every line of the enquiry carries the same values.
 */
function HeaderTermsCard({ enquiry }: { enquiry: EnquiryDetail }) {
  const groups = headerTermGroups(enquiry);
  if (groups.length === 0) return null;
  return (
    <section
      aria-label="Scope and terms"
      className="overflow-hidden rounded-lg border border-ink-800 bg-ink-900"
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 sm:px-6 [&::-webkit-details-marker]:hidden">
          <span className="text-[15px] 2xl:text-[16px] font-medium tracking-[0.1em] text-slate-400 uppercase">
            Scope &amp; terms
          </span>
          <span className="inline-flex items-center gap-1.5 text-[15px] 2xl:text-[16px] font-medium text-slate-600 transition-colors group-open:text-white">
            Applies to every line
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
          </span>
        </summary>
        <div className="grid gap-5 border-t border-ink-800 px-5 py-4 sm:grid-cols-2 sm:px-6 xl:grid-cols-3">
          {groups.map((group) => (
            <section key={group.title} className="min-w-0">
              <h4 className="flex items-center gap-2 text-[16px] 2xl:text-[17px] font-semibold text-white">
                <span className="size-1.5 shrink-0 rounded-full bg-accent-500" aria-hidden />
                {group.title}
              </h4>
              <dl className="mt-2.5 space-y-2">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-ink-800/70 pb-2 last:border-b-0 last:pb-0"
                  >
                    <dt className="min-w-0 text-[14px] 2xl:text-[15px] leading-5 font-semibold text-slate-600">
                      {item.label}
                    </dt>
                    <dd className="enq-value min-w-0 flex-1 text-right whitespace-pre-wrap">
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </details>
    </section>
  );
}

/**
 * The enquiry as a whole, above the lines: which enquiry, who and where it is
 * for, how far sourcing has got, and what is about to go late. None of this is
 * repeated on a line card.
 */
function EnquiryOverviewCard({
  enquiry,
  overview,
}: {
  enquiry: EnquiryDetail;
  overview: EnquiryOverview;
}) {
  const tone = OVERALL_TONE[enquiry.overallStatus];
  const total = enquiry.lines.length;
  const stats: Array<{
    icon: ReactNode;
    label: string;
    value: string;
    note?: string | null;
    tone?: "default" | "amber" | "red";
  }> = [
    {
      icon: <MapPin className="size-4" aria-hidden />,
      label: "Ship-to",
      value: siteLine(enquiry),
      note: null,
    },
    {
      icon: <Layers className="size-4" aria-hidden />,
      label: "Crane lines",
      value: `${overview.activeLines} ${plural(overview.activeLines, "line")}`,
      note:
        overview.cancelledLines > 0
          ? `${overview.cancelledLines} cancelled`
          : overview.needRfq > 0
            ? `${overview.needRfq} still ${overview.needRfq === 1 ? "needs" : "need"} an RFQ`
            : total > 0
              ? "All lines have an RFQ"
              : null,
      tone: overview.needRfq > 0 && overview.cancelledLines === 0 ? "amber" : "default",
    },
    {
      icon: <FileText className="size-4" aria-hidden />,
      label: "RFQs",
      value: overview.rfqCount === 0 ? "None raised" : `${overview.rfqCount} raised`,
      note:
        overview.rfqCount === 0
          ? null
          : [
              overview.draftRfqs > 0 ? `${overview.draftRfqs} draft` : null,
              overview.sentRfqs > 0
                ? `${overview.sentRfqs} sent to ${overview.vendorsInvited} ${plural(
                    overview.vendorsInvited,
                    "vendor",
                  )}`
                : null,
            ]
              .filter(Boolean)
              .join(" · "),
    },
    {
      icon: <Inbox className="size-4" aria-hidden />,
      label: "Quotes received",
      value: String(overview.quotesReceived),
      note:
        overview.quotesReceived === 0 && overview.sentRfqs > 0 ? "Waiting on vendors" : null,
    },
    {
      icon: <CalendarDays className="size-4" aria-hidden />,
      label: "Next start",
      value: overview.nextStart ? formatLongDate(overview.nextStart.day) : "—",
      note: overview.nextStart ? overview.nextStart.relative : "No open lines",
      tone: overview.nextStart?.tone ?? "default",
    },
  ];

  return (
    <section
      aria-label="Enquiry summary"
      className="overflow-hidden rounded-lg border border-ink-800 bg-ink-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-5 pt-4 pb-4 sm:px-6">
        <div className="min-w-0">
          <p className="text-[14px] 2xl:text-[15px] font-medium tracking-[0.1em] text-slate-400 uppercase">
            Enquiry
          </p>
          <h1 className="mt-0.5 text-[22px] 2xl:text-[24px] leading-tight font-semibold text-white">
            {enquiry.enquiryNo}
          </h1>
          <p className="mt-1 text-[15px] 2xl:text-[16px] text-slate-600">
            Raised {formatLongDate(enquiry.createdAt)}
            <span aria-hidden> · </span>
            Enquiry date {formatLongDate(enquiry.enquiryDate)}
            <span aria-hidden> · </span>
            Updated {formatDateTime(enquiry.updatedAt)}
          </p>
        </div>
        <span
          className={cn("inline-flex items-center gap-1.5 text-[15px] 2xl:text-[16px] font-medium", tone.text)}
        >
          <span className={cn("size-2 shrink-0 rounded-full", tone.dot)} aria-hidden />
          {ENQUIRY_STATUS_LABELS[enquiry.overallStatus]}
        </span>
      </div>

      <dl className="flex flex-wrap border-t border-ink-800">
        {stats.map((stat) => (
          <div key={stat.label} className="min-w-0 flex-1 basis-1/2 border-b border-ink-800 bg-ink-900 px-5 py-3 sm:px-6 md:basis-1/3 xl:basis-1/5">
            <dt className="enq-label flex items-center gap-1.5">
              {stat.icon}
              {stat.label}
            </dt>
            <dd className="enq-value truncate">{stat.value}</dd>
            {stat.note ? (
              <p
                className={cn(
                  "mt-0.5 flex items-center gap-1 text-[14px] 2xl:text-[15px]",
                  stat.tone === "amber"
                    ? "font-medium text-amber-600"
                    : stat.tone === "red"
                      ? "font-medium text-red-600"
                      : "text-slate-500",
                )}
              >
                {stat.tone && stat.tone !== "default" ? (
                  <TriangleAlert className="size-3 shrink-0" aria-hidden />
                ) : null}
                {stat.note}
              </p>
            ) : null}
          </div>
        ))}
      </dl>

    </section>
  );
}

/** The four progress steps of one line, with the current one marked. */
function LineStepper({ index, completed }: { index: number; completed: boolean }) {
  return (
    <ol
      className="flex items-center"
      aria-label={`Progress: ${LINE_STEPS[Math.max(index, 0)]}`}
    >
      {LINE_STEPS.map((step, i) => {
        const done = completed || i < index;
        const current = !completed && i === index;
        return (
          <li
            key={step}
            aria-current={current ? "step" : undefined}
            className={cn("flex items-center", i < LINE_STEPS.length - 1 && "flex-1")}
          >
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-[14px] 2xl:text-[15px] font-semibold",
                  done
                    ? "border-emerald-500 bg-emerald-500 text-white"
                    : current
                      ? "border-accent-500 bg-ink-900 text-accent-500 ring-2 ring-accent-500/20"
                      : "border-ink-700 bg-ink-900 text-slate-500",
                )}
                aria-hidden
              >
                {done ? <Check className="size-3" /> : i + 1}
              </span>
              <span
                className={cn(
                  "text-[15px] 2xl:text-[16px] whitespace-nowrap",
                  current ? "font-semibold text-white" : done ? "text-slate-700" : "text-slate-500",
                )}
              >
                {step}
              </span>
            </span>
            {i < LINE_STEPS.length - 1 ? (
              <span
                className={cn(
                  "mx-3 h-px min-w-4 flex-1",
                  i < index || completed ? "bg-emerald-500" : "bg-ink-700",
                )}
                aria-hidden
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function LineActionButton({
  action,
  line,
  enquiry,
  onRaise,
  variant = "primary",
  className,
}: {
  action: LineActionDescriptor;
  line: EnquiryLine;
  enquiry: EnquiryDetail;
  onRaise: (lineId: string) => void;
  variant?: "primary" | "secondary";
  className?: string;
}) {
  const classes = cn(
    variant === "primary" ? "btn-primary" : "btn-secondary",
    "!py-1.5 !text-[15px] 2xl:!text-[16px]",
    className,
  );

  if (action.kind === "raise") {
    return (
      <button type="button" className={classes} onClick={() => onRaise(line.id)}>
        {action.label}
      </button>
    );
  }

  if (action.kind === "open" && action.rfqId) {
    return (
      <Link to="/app/rfqs/$rfqId" params={{ rfqId: action.rfqId }} className={classes}>
        {action.label}
      </Link>
    );
  }

  if (action.kind === "find") {
    return (
      <Link to="/app/discovery" search={discoverySearch(enquiry, line)} className={classes}>
        <Compass className="size-3.5" aria-hidden />
        {action.label}
      </Link>
    );
  }

  if (action.kind === "availability") {
    return (
      <Link to="/app/bookings" search={availabilitySearch(line)} className={classes}>
        {action.label}
      </Link>
    );
  }

  return null;
}

function LoadingPage() {
  const { theme } = useTheme();
  return (
    <div className={enquiryPageClass(theme)} role="status" aria-live="polite">
      <span className="sr-only">Loading enquiry</span>

      <div className="flex items-center justify-between pb-4">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-7 w-24" />
      </div>

      <div className="space-y-3">
        {[0, 1].map((row) => (
          <div
            key={row}
            className="space-y-3 rounded-lg border border-ink-800 bg-ink-900 p-5"
          >
            <Skeleton className="h-5 w-64" />
            <Skeleton className="h-3 w-80" />
            <Skeleton className="h-5 w-full max-w-md" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** "03-Dec" from a YYYY-MM-DD day, for the fit-and-free hint. */
function formatShortDay(day: string): string {
  return formatDateShort(day);
}

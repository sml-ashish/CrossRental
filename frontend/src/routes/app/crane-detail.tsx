import { useState, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CalendarDays, FileText, Pencil } from "lucide-react";
import { getCraneProfile } from "@/lib/craneProfile";
import { CRANE_STATUS_LABELS, openLoadChart, type CraneStatus } from "@/lib/fleet";
import { DAY_STATE_LABELS, type CalendarDayState } from "@/lib/calendar";
import { collapseDays, formatDay, formatSpan } from "@/lib/availability";
import { formatDate } from "@/lib/enquiries";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/theme";
import { workspacePageClass } from "@/lib/enquiryLayout";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import type { CraneReservation } from "@/lib/craneProfile";

/**
 * Crane detail (P4, BPD 6.11), internal only.
 *
 * The fleet read already carries the crane's own fields; this adds the booking
 * calendar, the maintenance flags and the next date the crane is free. The page
 * is laid out like the enquiry workspace: one ruled specification sheet, with
 * the time-sensitive facts in a companion rail.
 */

const STATUS_DOT: Record<string, string> = {
  AVAILABLE: "bg-emerald-500",
  ENGAGED: "bg-amber-500",
  UNDER_MAINTENANCE: "bg-red-500",
  DEPLOYED: "bg-blue-500",
  BOOKED: "bg-blue-500",
  HIRED: "bg-blue-500",
};

const DAY_TONE: Record<CalendarDayState, string> = {
  FREE: "bg-emerald-500/70",
  RESERVED: "bg-blue-500",
  HIRED: "bg-blue-600",
  BLOCKED: "bg-amber-500",
  UNAVAILABLE: "bg-red-500",
};

export function CraneDetailPage() {
  const { craneId } = useParams({ from: "/app/cranes/$craneId" });
  const { theme } = useTheme();

  const profile = useQuery({
    queryKey: ["crane-profile", craneId],
    queryFn: () => getCraneProfile(craneId),
  });
  const [openingChart, setOpeningChart] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  async function viewChart() {
    setOpeningChart(true);
    setChartError(null);
    try {
      await openLoadChart(craneId);
    } catch {
      setChartError("The load chart could not be opened.");
    } finally {
      setOpeningChart(false);
    }
  }

  if (profile.isPending) {
    return (
      <div className={workspacePageClass(theme)}>
        <div className="enq-card mx-auto grid min-h-[240px] w-full max-w-[1240px] place-items-center">
          <Spinner />
        </div>
      </div>
    );
  }
  if (profile.isError) {
    return (
      <div className={workspacePageClass(theme)}>
        <div className="enq-card mx-auto w-full max-w-[1240px] p-5">
          <Alert tone="error">Could not load that crane.</Alert>
        </div>
      </div>
    );
  }

  const { crane, calendar, maintenanceFlags, nextAvailableDate, reservations } =
    profile.data.profile;
  const days = calendar.cranes[0]?.days ?? [];
  const segments = collapseDays(days);
  const craneType = crane.typeOfCrane?.name ?? crane.typeOfCraneCode;

  return (
    <div className={workspacePageClass(theme)}>
      <div className="mx-auto w-full max-w-[1240px]">
        <header className="mb-4">
          <div className="flex items-center justify-between gap-3">
            <PageBackButton className="text-slate-400 hover:text-white" />
            <Link
              to="/app/fleet/$craneId/edit"
              params={{ craneId }}
              className="btn-secondary !py-1.5 !text-[14px]"
            >
              <Pencil className="size-4" aria-hidden />
              Edit crane
            </Link>
          </div>
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-[13px] tracking-[0.12em] text-slate-500 uppercase">
                Crane profile
              </p>
              <h1 className="enq-serif mt-1 text-[30px] leading-tight font-semibold text-white">
                {crane.serialRegistrationNo}
              </h1>
              <p className="mt-1.5 text-[15px] text-slate-500">
                {crane.vendorName ? (
                  <Link
                    to="/app/vendors/$vendorId"
                    params={{ vendorId: crane.vendorId }}
                    className="font-medium text-slate-600 transition-colors hover:text-white"
                  >
                    {crane.vendorName}
                  </Link>
                ) : (
                  "The vendor"
                )}{" "}
                · {craneType} · {crane.capacityT} t
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-ink-800 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-600">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    STATUS_DOT[crane.currentStatus] ?? "bg-slate-500",
                  )}
                  aria-hidden
                />
                {CRANE_STATUS_LABELS[crane.currentStatus as CraneStatus] ?? crane.currentStatus}
              </span>
              {!crane.isActive ? <MetaChip tone="neutral">Deactivated</MetaChip> : null}
              {crane.approvalStatus === "PENDING" ? (
                <MetaChip tone="amber">Awaiting approval</MetaChip>
              ) : null}
            </div>
          </div>
        </header>

        {maintenanceFlags.length > 0 ? (
          <div className="mb-4 flex flex-wrap items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-4 py-3">
            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold tracking-[0.12em] text-amber-700 uppercase">
                Flags
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[14px] text-slate-600">
                {maintenanceFlags.map((flag) => (
                  <li key={flag.code}>
                    <span className="font-medium text-white">{flag.label}</span>
                    {flag.detail ? <span className="text-slate-500"> — {flag.detail}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(300px,0.8fr)]">
          <section className="enq-card overflow-hidden">
            <DetailSection index="01" title="Specification">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-3">
                <Fact label="Type" value={craneType} />
                <Fact label="Capacity" value={`${crane.capacityT} t`} />
                <Fact label="Make" value={crane.make} />
                <Fact label="Model" value={crane.model} />
                <Fact label="Year of manufacture" value={String(crane.yom)} />
                <Fact
                  label="Main boom"
                  value={crane.mainBoomM !== null ? `${crane.mainBoomM} m` : ""}
                />
                <Fact
                  label="Fixed jib"
                  value={crane.fixedJibM !== null ? `${crane.fixedJibM} m` : ""}
                />
                <Fact
                  label="Luffing jib"
                  value={crane.luffingJibM !== null ? `${crane.luffingJibM} m` : ""}
                />
                <Fact
                  label="Wind jib"
                  value={crane.windJibM !== null ? `${crane.windJibM} m` : ""}
                />
                <Fact
                  label="Coordinates"
                  value={
                    crane.latitude !== null && crane.longitude !== null
                      ? `${crane.latitude}, ${crane.longitude}`
                      : ""
                  }
                  mono
                />

                <div className="min-w-0 border-t border-ink-800 pt-3 sm:col-span-3">
                  <dt className="text-[13px] font-semibold tracking-[0.1em] text-slate-500 uppercase">
                    Load chart
                  </dt>
                  <dd className="mt-1.5 flex flex-wrap items-center gap-2">
                    {crane.loadChart ? (
                      <button
                        type="button"
                        onClick={() => void viewChart()}
                        disabled={openingChart}
                        className="inline-flex items-center gap-1.5 rounded-md border border-ink-800 bg-ink-900 px-2.5 py-1.5 text-[14px] font-medium text-slate-600 transition-colors hover:border-ink-700 hover:text-white disabled:opacity-60"
                      >
                        <FileText className="size-3.5" aria-hidden />
                        {openingChart ? "Opening…" : crane.loadChart.fileName}
                        <ArrowUpRight className="size-3" aria-hidden />
                      </button>
                    ) : (
                      <span className="text-[15px] text-slate-500">None on file</span>
                    )}
                    {chartError ? (
                      <span className="text-[13px] text-red-700">{chartError}</span>
                    ) : null}
                  </dd>
                </div>
              </dl>
            </DetailSection>

            <DetailSection index="02" title="Location and availability">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-3">
                <Fact label="Current location" value={crane.currentLocation} />
                <Fact label="State" value={crane.state?.name ?? crane.stateCode} />
                <Fact
                  label="Status"
                  value={
                    CRANE_STATUS_LABELS[crane.currentStatus as CraneStatus] ?? crane.currentStatus
                  }
                />
                <Fact
                  label="Available from"
                  value={crane.availableFrom ? formatDate(crane.availableFrom) : ""}
                />
                <Fact
                  label="Expected ready"
                  value={crane.expectedReadyDate ? formatDate(crane.expectedReadyDate) : ""}
                />
                <Fact
                  label="Next available"
                  value={nextAvailableDate ? formatDate(nextAvailableDate) : "No date recorded"}
                />
                <Fact
                  label="Data confirmed"
                  value={`${formatDate(crane.statusUpdatedAt)} · ${crane.freshness.daysSinceUpdate} day(s) ago`}
                  wide
                />
              </dl>
            </DetailSection>
          </section>

          <section className="enq-card self-start overflow-hidden">
            <div className="border-b border-ink-800 px-5 py-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold text-white">Availability</h2>
                <CalendarDays className="size-4 text-slate-500" aria-hidden />
              </div>
              <p className="enq-label mt-3">Next free date</p>
              <p className="enq-serif mt-1 text-[24px] leading-tight text-white">
                {nextAvailableDate ? formatDate(nextAvailableDate) : "Not recorded"}
              </p>
            </div>

            {days.length === 0 ? (
              <p className="px-5 py-4 text-[14px] text-slate-500">No calendar days to show.</p>
            ) : (
              <div className="px-5 py-4">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-[13px] font-semibold tracking-[0.12em] text-slate-500 uppercase">
                    Next 90 days
                  </p>
                  <p className="font-mono text-[13px] text-slate-500">
                    {formatDay(days[0]!.date)} – {formatDay(days[days.length - 1]!.date)}
                  </p>
                </div>
                <div
                  className="mt-2 flex h-3 gap-0.5 overflow-hidden rounded-[5px] bg-ink-800"
                  role="img"
                  aria-label="Booking calendar for the next 90 days"
                >
                  {segments.map((segment) => (
                    <span
                      key={`${segment.start}-${segment.state}-${segment.reservationId ?? "none"}`}
                      title={`${DAY_STATE_LABELS[segment.state] ?? segment.state} · ${formatSpan(segment.start, segment.end)}`}
                      className={cn("h-full", DAY_TONE[segment.state])}
                      style={{ flexGrow: segment.days, flexBasis: 0 }}
                    />
                  ))}
                </div>
                <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-slate-500">
                  {(Object.keys(DAY_STATE_LABELS) as CalendarDayState[]).map((state) => (
                    <span key={state} className="inline-flex items-center gap-1.5">
                      <span
                        className={cn("size-2 rounded-sm", DAY_TONE[state])}
                        aria-hidden
                      />
                      {DAY_STATE_LABELS[state]}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-ink-800">
              <p className="px-5 pt-3 text-[13px] font-semibold tracking-[0.12em] text-slate-500 uppercase">
                Reservations
              </p>
              {reservations.length === 0 ? (
                <p className="px-5 py-3 text-[14px] text-slate-500">No reservations in this window.</p>
              ) : (
                <ul className="mt-1 divide-y divide-ink-800">
                  {reservations.map((reservation) => (
                    <ReservationRow key={reservation.id} reservation={reservation} />
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function ReservationRow({ reservation }: { reservation: CraneReservation }) {
  const booked = reservation.type === "BOOKED";
  return (
    <li className="flex items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <p className="text-[15px] font-medium text-white">
          {booked ? "Booked" : "Blocked"}
          {reservation.badge ? ` · ${reservation.badge}` : ""}
        </p>
        <p className="mt-0.5 font-mono text-[13px] tracking-tight text-slate-500">
          {formatDate(reservation.startDate)} → {formatDate(reservation.endDate)}
        </p>
      </div>
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[13px] font-medium",
          booked
            ? "border-blue-500/30 bg-blue-500/10 text-blue-700"
            : "border-amber-500/30 bg-amber-500/10 text-amber-700",
        )}
      >
        <span className={cn("size-1.5 rounded-full", booked ? "bg-blue-500" : "bg-amber-500")} aria-hidden />
        {reservation.status}
      </span>
    </li>
  );
}

function DetailSection({
  index,
  title,
  description,
  children,
}: {
  index: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-ink-800 px-5 py-4 first:border-t-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <span className="font-mono text-[13px] text-slate-500">{index}</span>
          <h2 className="text-[15px] font-semibold text-white">{title}</h2>
        </div>
        {description ? <p className="text-[13px] text-slate-500">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Fact({
  label,
  value,
  mono,
  wide,
}: {
  label: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
}) {
  return (
    <div className={cn("min-w-0 border-t border-ink-800 pt-3", wide && "sm:col-span-2")}>
      <dt className="enq-label">{label}</dt>
      <dd className={cn("enq-value", mono && "enq-value-mono")}>{value || "—"}</dd>
    </div>
  );
}

function MetaChip({
  children,
  mono,
  tone = "neutral",
}: {
  children: ReactNode;
  mono?: boolean;
  tone?: "neutral" | "amber";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-1 text-[13px] font-medium",
        mono && "font-mono tracking-tight",
        tone === "neutral"
          ? "border-ink-800 bg-ink-850 text-slate-500"
          : "border-amber-500/30 bg-amber-500/10 text-amber-700",
      )}
    >
      {children}
    </span>
  );
}

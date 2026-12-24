import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { getUpcomingReservations, type UpcomingReservation } from "@/lib/fleet";
import { formatInr } from "@/lib/quotations";
import { formatItemReference } from "@/lib/format";
import { formatDate } from "@/lib/enquiries";
import { cn } from "@/lib/cn";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

/**
 * What holds this crane from today on: awarded bookings and blocked periods,
 * soonest first. Shared by SML's crane page and the vendor's own crane page;
 * the server leaves out the enquiry for a vendor.
 */

const STATE_STYLE: Record<UpcomingReservation["state"], { label: string; className: string }> = {
  ongoing: { label: "On hire now", className: "bg-blue-500/15 text-blue-600" },
  upcoming: { label: "Upcoming", className: "bg-ink-850 text-slate-500" },
};

export function CraneReservationsSection({ craneId, index }: { craneId: string; index?: string }) {
  const reservations = useQuery({
    queryKey: ["crane-upcoming-reservations", craneId],
    queryFn: () => getUpcomingReservations(craneId),
  });
  const list = reservations.data?.reservations ?? [];

  return (
    <section className="enq-card mt-4 overflow-hidden">
      <div className="flex items-baseline justify-between gap-2 border-b border-ink-800 px-5 py-4">
        <div className="flex items-baseline gap-2.5">
          {index ? <span className="font-mono text-[13px] text-slate-500">{index}</span> : null}
          <h2 className="text-[15px] font-semibold text-white">Future reservations</h2>
          {list.length > 0 ? <span className="text-[14px] text-slate-500 tabular-nums">{list.length}</span> : null}
        </div>
        <CalendarClock className="size-4 text-slate-500" aria-hidden />
      </div>

      {reservations.isPending ? (
        <div className="grid min-h-[100px] place-items-center">
          <Spinner />
        </div>
      ) : reservations.isError ? (
        <div className="p-4">
          <Alert tone="error">Could not load this crane's reservations.</Alert>
        </div>
      ) : list.length === 0 ? (
        <p className="px-5 py-6 text-[15px] text-slate-500">Nothing is booked or blocked on this crane from today on.</p>
      ) : (
        <ul className="divide-y divide-ink-800">
          {list.map((row) => (
            <ReservationRow key={row.id} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ReservationRow({ row }: { row: UpcomingReservation }) {
  const state = STATE_STYLE[row.state];
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 text-[15px]">
      <span className="min-w-[220px] font-mono text-[14px] text-slate-600">
        {formatDate(row.startDate)} → {formatDate(row.endDate)}
      </span>
      {row.type === "BLOCKED" ? (
        <span className="min-w-[180px] font-semibold text-white">Blocked</span>
      ) : (
        <span className="min-w-[180px]">
          {row.rfq ? (
            <Link
              to="/app/rfqs/$rfqId"
              params={{ rfqId: row.rfq.id }}
              className="font-semibold text-white tabular-nums hover:underline"
            >
              {row.rfq.rfqNumber}
            </Link>
          ) : (
            <span className="font-semibold text-white">Booked</span>
          )}
          {row.enquiry ? (
            <Link
              to="/app/enquiries/$enquiryId"
              params={{ enquiryId: row.enquiry.id }}
              className="block text-[13px] text-slate-500 tabular-nums hover:underline"
            >
              {formatItemReference(row.enquiry.enquiryNo, row.enquiry.lineNo)}
            </Link>
          ) : null}
        </span>
      )}
      <span className="min-w-[160px] text-slate-700">
        {row.rfq ? (
          <>
            {row.rfq.siteLocation}
            {row.rfq.siteStateName ? <span className="text-slate-500">, {row.rfq.siteStateName}</span> : null}
          </>
        ) : (
          <span className="text-slate-500">{row.type === "BLOCKED" ? "Not available for hire" : "—"}</span>
        )}
      </span>
      <span className="min-w-[160px] text-slate-700 tabular-nums">
        {row.rentalRate !== null ? (
          <>
            {formatInr(row.rentalRate, 0)}
            <span className="text-[14px] text-slate-500"> / {row.rateBasis === "PER_DAY" ? "day" : "month"}</span>
          </>
        ) : null}
      </span>
      <span className={cn("ml-auto rounded-md px-2 py-0.5 text-[13px] font-semibold", state.className)}>
        {state.label}
      </span>
    </li>
  );
}

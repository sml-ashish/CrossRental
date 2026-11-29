import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, CheckCircle2, Inbox, Plus } from "lucide-react";
import {
  getVendorDashboard,
  type DashboardAwaitingRfq,
  type DashboardDueCrane,
  type VendorDashboard,
} from "@/lib/dashboard";
import {
  confirmCraneAccurate,
  CRANE_STATUS_LABELS,
  isBusyStatus,
  isSystemLocked,
  listCranes,
  quickUpdateCrane,
  VENDOR_STATUSES,
  type Crane,
} from "@/lib/fleet";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";
import {
  craneRowName,
  craneSerial,
  deadlineInfo,
  dueReason,
  fleetStats,
  formatCapacity,
  greetingFor,
  isFirstTime,
  placeLabel,
  quoteStatusText,
  requirementTitle,
  statusSentence,
  suggestCranes,
  type CraneSuggestion,
  type FleetStats,
} from "@/lib/vendor-dashboard";
import { Alert } from "@/components/ui/alert";
import { Badge, statusTone } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";

/**
 * The vendor's landing workspace.
 *
 * The screen answers three questions, in this order: what can I still quote on,
 * which of my cranes need a check, and how am I doing. Every number comes from
 * the dashboard response; nothing here recalculates a total the server already
 * owns. RFQ deadlines lead the page, and there is no side rail: no hire-date
 * list, no finding checklist and no changes SML made on the vendor's behalf.
 */

interface VendorContactSummary {
  name: string;
  receivesRfqs: boolean;
}

interface VendorSummary {
  name: string;
  contacts: VendorContactSummary[];
}

const ROW_BUTTON = "btn-secondary !py-1.5 !text-[13px]";
const QUIET_LINK =
  "inline-flex items-center gap-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

export function VendorDashboardPage() {
  const { theme } = useTheme();
  const { user } = useAuth();
  const now = useMinuteTick();

  const dashboard = useQuery({
    queryKey: ["vendor-dashboard"],
    queryFn: getVendorDashboard,
  });

  // The quote panel uses the same key, so a crane confirmed here also refreshes
  // the picker there.
  const cranes = useQuery({
    queryKey: ["cranes"],
    queryFn: () => listCranes(),
    staleTime: 60_000,
  });

  const vendor = useQuery({
    queryKey: ["vendors", "me"],
    queryFn: () =>
      api<{ vendor: VendorSummary }>("/vendors/me").then((response) => response.vendor),
    staleTime: 5 * 60_000,
  });

  const data = dashboard.data;
  const craneList = cranes.data?.cranes ?? null;

  const bookedCraneIds = useMemo(
    () => new Set((data?.fleet.bookings.cranes ?? []).map((booking) => booking.craneId)),
    [data],
  );
  const craneById = useMemo(
    () => new Map((craneList ?? []).map((crane) => [crane.id, crane])),
    [craneList],
  );

  if (dashboard.isLoading) {
    return (
      <div className={enquiryPageClass(theme)}>
        <div
          className="enq-card flex items-center gap-2 px-5 py-4 text-[14px] text-slate-500"
          aria-busy="true"
        >
          <Spinner /> Loading your dashboard
        </div>
      </div>
    );
  }

  if (dashboard.error) {
    return (
      <div className={enquiryPageClass(theme)}>
        <Alert tone="error" title="Could not load your dashboard">
          {(dashboard.error as Error).message}
        </Alert>
      </div>
    );
  }

  if (!data) return null;

  const vendorName = vendor.data?.name ?? user?.vendorName;
  const firstTime = isFirstTime(data);
  const summary = statusSentence(data);

  return (
    <div className={enquiryPageClass(theme)}>
      <section className="enq-card overflow-hidden">
        <header className="border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-5 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                {greetingFor()}, {vendorName ?? "there"}
              </h1>
              <div className="mt-2">
                <StatusPill tone={summary.tone === "green" ? "emerald" : "amber"}>
                  {summary.text}
                </StatusPill>
              </div>
            </div>

            {!firstTime ? (
              <Link
                to="/app/fleet/new"
                search={{ duplicate: undefined, vendorId: undefined }}
                className="btn-secondary !py-1.5 !text-[14px]"
              >
                <Plus className="size-4" aria-hidden />
                Add a crane
              </Link>
            ) : null}
          </div>
        </header>

        {firstTime ? (
          <FirstTimeState
            data={data}
            cranes={craneList}
            contacts={vendor.data?.contacts ?? null}
          />
        ) : (
          <div className="divide-y divide-ink-800">
            <QuoteSection
              data={data}
              cranes={craneList}
              bookedCraneIds={bookedCraneIds}
              now={now}
            />
            <FleetSection
              data={data}
              cranes={craneList}
              craneById={craneById}
              bookedCraneIds={bookedCraneIds}
            />
            <RecordSection data={data} />
          </div>
        )}
      </section>
    </div>
  );
}

/** Countdowns must not go stale while the tab sits open. */
function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function WorkspaceSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="enq-serif text-[20px] leading-tight font-semibold text-white">{title}</h2>
          {description ? (
            <p className="mt-1 text-[14px] leading-5 text-slate-500">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      <div className="mt-4 min-w-0">{children}</div>
    </section>
  );
}

function QuoteSection({
  data,
  cranes,
  bookedCraneIds,
  now,
}: {
  data: VendorDashboard;
  cranes: Crane[] | null;
  bookedCraneIds: ReadonlySet<string>;
  now: number;
}) {
  const rows = [...data.rfqs.awaitingResponse].sort(
    (a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime(),
  );
  const open = rows.filter((row) => !deadlineInfo(row.deadline, now).closed);
  const closed = rows.filter((row) => deadlineInfo(row.deadline, now).closed);

  return (
    <WorkspaceSection
      title="Quote requests"
      description="Open requests, nearest deadline first."
      action={
        <Link to="/app/rfqs" className={QUIET_LINK}>
          All RFQs
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      }
    >
      {open.length === 0 && closed.length === 0 ? (
        <div className="flex items-start gap-3 border-y border-ink-800 py-6">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink-800 text-slate-500">
            <Inbox className="size-4" strokeWidth={1.5} aria-hidden />
          </span>
          <div>
            <p className="text-[14px] text-slate-300">No RFQs waiting for you.</p>
            <p className="mt-0.5 text-[13px] text-slate-500">
              We'll email you when one arrives.
            </p>
            <Link to="/app/rfqs" className={cn(QUIET_LINK, "mt-2")}>
              See all RFQs
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </div>
        </div>
      ) : (
        <>
          {open.length > 0 ? (
            <ul className="divide-y divide-ink-800 border-y border-ink-800">
              {open.map((row) => (
                <li key={row.rfqId} className="py-4">
                  <QuoteRow
                    row={row}
                    cranes={cranes}
                    bookedCraneIds={bookedCraneIds}
                    now={now}
                  />
                </li>
              ))}
            </ul>
          ) : null}

          {closed.length > 0 ? (
            <details className="group mt-4 border-t border-ink-800 pt-3">
              <summary className="cursor-pointer text-[13px] font-medium text-slate-500 transition-colors hover:text-slate-300">
                Closed requests ({closed.length})
              </summary>
              <ul className="mt-2 divide-y divide-ink-800">
                {closed.map((row) => (
                  <li key={row.rfqId} className="py-4">
                    <QuoteRow
                      row={row}
                      cranes={cranes}
                      bookedCraneIds={bookedCraneIds}
                      now={now}
                    />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </WorkspaceSection>
  );
}

function QuoteRow({
  row,
  cranes,
  bookedCraneIds,
  now,
}: {
  row: DashboardAwaitingRfq;
  cranes: Crane[] | null;
  bookedCraneIds: ReadonlySet<string>;
  now: number;
}) {
  const deadline = deadlineInfo(row.deadline, now);
  const suggestion = suggestCranes(cranes, row, bookedCraneIds);
  const hasQuote = row.liveQuotationCount > 0 || row.responseStatus === "QUOTED";
  const canQuote =
    !deadline.closed &&
    (row.responseStatus === "PENDING" || row.responseStatus === "QUOTED");

  const tone: StatusPillTone =
    deadline.tone === "closed" ? "muted" : deadline.tone === "soon" ? "amber" : "blue";

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/app/rfqs/$rfqId"
            params={{ rfqId: row.rfqId }}
            className="text-[16px] font-medium text-white transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
          >
            {requirementTitle(row)}
          </Link>
          <StatusPill tone={tone}>{deadline.label}</StatusPill>
        </div>
        <p className="mt-1 text-[14px] text-slate-300">
          {placeLabel(row.siteLocation, row.siteStateName)}
        </p>
        <p className="enq-value-mono mt-0.5 text-[13px]">{row.rfqNumber}</p>
        <p className="mt-2 text-[14px] text-slate-500">{quoteStatusText(row)}</p>
        {suggestion && !deadline.closed ? (
          <p className="mt-1 text-[13px] text-slate-500">{suggestionText(suggestion)}</p>
        ) : null}
      </div>

      {canQuote ? (
        <Link
          to="/app/rfqs/$rfqId"
          params={{ rfqId: row.rfqId }}
          className="btn-primary shrink-0 !py-1.5 !text-[13px]"
        >
          {hasQuote ? "Edit quote" : "Send quote"}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : (
        <Link to="/app/rfqs/$rfqId" params={{ rfqId: row.rfqId }} className={cn(QUIET_LINK, "shrink-0")}>
          View RFQ
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  );
}

function suggestionText(suggestion: CraneSuggestion): string {
  if (suggestion.cranes.length === 0) {
    return "None of your cranes are free right now. You can still quote.";
  }

  const label = (crane: { serial: string; capacityT: number }) =>
    `${crane.serial} (${formatCapacity(crane.capacityT)} t)`;

  if (suggestion.cranes.length === 1) {
    return `Your crane ${label(suggestion.cranes[0]!)} looks suitable.`;
  }

  const shown = suggestion.cranes.slice(0, 2).map(label);
  const extra = suggestion.cranes.length - shown.length;
  const suffix = extra > 0 ? ` and ${extra} more` : "";
  return `${suggestion.cranes.length} of your cranes look suitable: ${shown.join(", ")}${suffix}.`;
}

function FleetSection({
  data,
  cranes,
  craneById,
  bookedCraneIds,
}: {
  data: VendorDashboard;
  cranes: Crane[] | null;
  craneById: ReadonlyMap<string, Crane>;
  bookedCraneIds: ReadonlySet<string>;
}) {
  const stats = fleetStats(data, cranes);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Crane | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <>
      <WorkspaceSection
        title="Your cranes"
        description="SML searches by availability, so keep these current."
        action={
          <Link to="/app/fleet" className={QUIET_LINK}>
            My fleet
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        }
      >
        <FleetSummary stats={stats} />

        {notice ? (
          <p
            role="status"
            className="mt-3 flex items-center gap-2 text-[13px] font-medium text-emerald-600"
          >
            <Check className="size-3.5 shrink-0" aria-hidden />
            {notice}
          </p>
        ) : null}

        {data.fleet.totalCranes === 0 ? null : data.fleet.dueForUpdate.length === 0 ? (
          <p className="mt-3 flex items-center gap-2 text-[14px] text-slate-500">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />
            Every crane is up to date.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-800 border-t border-ink-800">
            {data.fleet.dueForUpdate.map((row) => (
              <li key={row.craneId}>
                <QuickCheckRow
                  row={row}
                  crane={craneById.get(row.craneId)}
                  booked={bookedCraneIds.has(row.craneId)}
                  onUpdate={setEditing}
                  onResult={setNotice}
                />
              </li>
            ))}
          </ul>
        )}
      </WorkspaceSection>

      {editing ? (
        <UpdateCraneDialog
          crane={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => setNotice(message)}
        />
      ) : null}
    </>
  );
}

function FleetSummary({ stats }: { stats: FleetStats }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[14px] text-slate-500">
      <span>
        <span className="enq-value-mono text-[16px] text-white tabular-nums">{stats.total}</span>{" "}
        {stats.total === 1 ? "crane" : "cranes"}
      </span>

      {stats.segments.map((segment) => (
        <span key={segment.key} className="inline-flex items-center gap-1.5">
          <span className={cn("size-1.5 rounded-full", segment.dot)} aria-hidden />
          <span className="enq-value-mono text-white tabular-nums">{segment.count}</span>{" "}
          {segment.label}
        </span>
      ))}

      {stats.needCheck > 0 ? (
        <Link to="/app/fleet" className="inline-flex items-center gap-1.5 text-amber-600 hover:text-amber-500">
          <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
          <span className="tabular-nums">{stats.needCheck}</span> to check
        </Link>
      ) : null}
    </div>
  );
}

function QuickCheckRow({
  row,
  crane,
  booked,
  onUpdate,
  onResult,
}: {
  row: DashboardDueCrane;
  crane?: Crane;
  booked: boolean;
  onUpdate: (crane: Crane) => void;
  onResult: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);

  const reason = dueReason(row);
  const name = craneRowName(row, crane);
  const serial = crane?.serialRegistrationNo ?? craneSerial(row.label);
  const locked = crane ? isSystemLocked(crane) || booked : booked;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["vendor-dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["cranes"] });
    void queryClient.invalidateQueries({ queryKey: ["fleet"] });
  };

  const confirm = useMutation({
    mutationFn: () => confirmCraneAccurate(row.craneId),
    onSuccess: () => {
      setError(null);
      setUpdated(true);
      onResult(`${serial} is up to date.`);
      refresh();
    },
    onError: (cause: unknown) =>
      setError(cause instanceof Error ? cause.message : "That update could not be saved."),
  });

  useEffect(() => {
    if (!updated) return;
    const timer = window.setTimeout(() => setUpdated(false), 4_000);
    return () => window.clearTimeout(timer);
  }, [updated]);

  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[15px] font-medium text-white">{name}</p>
          {crane ? (
            <Badge tone={statusTone(crane.currentStatus)}>
              {CRANE_STATUS_LABELS[crane.currentStatus] ??
                crane.currentStatus.replaceAll("_", " ").toLowerCase()}
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-[13px] leading-5 text-slate-500">
          {reason.lead}
          {reason.details.length > 0 ? ` ${reason.details.join(" ")}` : ""}
        </p>
        {error ? (
          <p role="alert" className="mt-1 text-[13px] text-red-600">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {updated ? (
          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-600">
            <Check className="size-3.5" aria-hidden />
            Saved
          </span>
        ) : null}

        <button
          type="button"
          className={ROW_BUTTON}
          onClick={() => confirm.mutate()}
          disabled={confirm.isPending}
        >
          {confirm.isPending ? "Saving…" : "Still correct"}
        </button>

        {!locked && crane ? (
          <button type="button" className={ROW_BUTTON} onClick={() => onUpdate(crane)}>
            Update
          </button>
        ) : null}

        {!crane ? (
          <Link
            to="/app/fleet/$craneId/edit"
            params={{ craneId: row.craneId }}
            className={ROW_BUTTON}
          >
            Open crane
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * A lapsed availability date is why the row is here. Showing it again invites a
 * save the backend will refuse, so the field starts empty with the rule beside
 * it saying what is needed.
 */
function initialAvailableFrom(crane: Crane): string {
  if (!crane.availableFrom) return "";
  const stored = crane.availableFrom.slice(0, 10);
  return stored >= localToday() ? stored : "";
}

function UpdateCraneDialog({
  crane,
  onClose,
  onSaved,
}: {
  crane: Crane;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<string>(() =>
    (VENDOR_STATUSES as readonly string[]).includes(crane.currentStatus)
      ? crane.currentStatus
      : "AVAILABLE",
  );
  const [availableFrom, setAvailableFrom] = useState(() => initialAvailableFrom(crane));
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      if (isBusyStatus(status) && !availableFrom) {
        throw new Error("Give the date this crane becomes available.");
      }
      return quickUpdateCrane(crane.id, {
        currentStatus: status,
        currentLocation: crane.currentLocation,
        stateCode: crane.stateCode,
        availableFrom: isBusyStatus(status) ? availableFrom : null,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vendor-dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["cranes"] });
      void queryClient.invalidateQueries({ queryKey: ["fleet"] });
      onSaved(`${crane.serialRegistrationNo} updated.`);
      onClose();
    },
    onError: (cause: unknown) =>
      setError(cause instanceof Error ? cause.message : "That update could not be saved."),
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Update ${crane.serialRegistrationNo}`}
      description="The change is saved to your fleet immediately."
      className="sm:max-w-[520px]"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-secondary !py-1.5 !text-[13px]"
            onClick={onClose}
            disabled={save.isPending}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary !py-1.5 !text-[13px]"
            onClick={() => save.mutate()}
            disabled={save.isPending}
          >
            {save.isPending ? <Spinner /> : null}
            Save update
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Status" htmlFor="vendor-crane-status">
          <Select
            id="vendor-crane-status"
            value={status}
            onChange={setStatus}
            placeholder="Choose status"
            options={VENDOR_STATUSES.map((value) => ({
              value,
              label: CRANE_STATUS_LABELS[value],
            }))}
          />
        </Field>

        <Field
          label="Available from"
          htmlFor="vendor-crane-available"
          hint={
            status === "DEPLOYED"
              ? "Required. Deployed also moves the crane to its enquiry's job site."
              : "Required when the status is Engaged."
          }
        >
          <input
            id="vendor-crane-available"
            type="date"
            className="field-input"
            min={localToday()}
            value={availableFrom}
            onChange={(event) => setAvailableFrom(event.target.value)}
          />
        </Field>

        {error ? (
          <Alert tone="error" title="That update was not saved">
            {error}
          </Alert>
        ) : null}
      </div>
    </Dialog>
  );
}

function RecordSection({ data }: { data: VendorDashboard }) {
  return (
    <WorkspaceSection
      title="Your record"
      description="From quotations you have submitted."
      action={
        <Link to="/app/quotes" className={QUIET_LINK}>
          Quotations
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      }
    >
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
        <Fact label="Quotes sent" value={String(data.quotations.submittedCount)} />
        <Fact label="Won" value={String(data.quotations.awardedCount)} />
        <Fact label="Rejected" value={String(data.quotations.rejectedCount)} />
      </dl>
    </WorkspaceSection>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-t border-ink-800 pt-2.5">
      <dt className="enq-label">{label}</dt>
      <dd className="enq-value enq-value-mono mt-1 text-[16px] tabular-nums">{value}</dd>
    </div>
  );
}

function FirstTimeState({
  data,
  cranes,
  contacts,
}: {
  data: VendorDashboard;
  cranes: Crane[] | null;
  contacts: { receivesRfqs: boolean }[] | null;
}) {
  const locationsDone =
    data.fleet.totalCranes > 0 &&
    cranes !== null &&
    cranes.every((crane) => !crane.locationUnverified);
  const contactsDone = contacts !== null && contacts.some((contact) => contact.receivesRfqs);
  const fleetDone = data.fleet.totalCranes > 0;

  const steps = [
    {
      key: "fleet",
      title: "Add your fleet",
      description: "List the cranes you want SML to sell.",
      done: fleetDone,
      to: "/app/fleet/new",
      search: { duplicate: undefined, vendorId: undefined },
      linkLabel: "Add a crane",
    },
    {
      key: "locations",
      title: "Pin each crane's location",
      description: "A pin helps SML show your crane to nearby jobs.",
      done: locationsDone,
      to: "/app/fleet",
      search: undefined,
      linkLabel: "Open My fleet",
    },
    {
      key: "contacts",
      title: "Add RFQ contacts",
      description: "Ask SML to add who should receive new enquiries by email.",
      done: contactsDone,
      to: "/app/profile",
      search: undefined,
      linkLabel: "View contacts",
    },
  ];

  return (
    <WorkspaceSection
      title="Get started"
      description="Three steps, and SML sales can start sending you work."
    >
      <ol className="divide-y divide-ink-800">
        {steps.map((step, index) => (
          <li key={step.key} className="flex gap-3 py-4 first:pt-0 last:pb-0">
            <span className="mt-0.5 flex w-5 shrink-0 justify-center text-[13px] font-medium text-slate-500">
              {step.done ? <Check className="size-4 text-emerald-600" aria-hidden /> : `${index + 1}.`}
            </span>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-[15px] font-medium text-white">
                {step.title}
                {step.done ? (
                  <span className="text-[13px] font-medium text-emerald-600">Done</span>
                ) : null}
              </p>
              <p className="mt-0.5 text-[14px] leading-5 text-slate-500">{step.description}</p>
              {!step.done ? (
                <Link
                  to={step.to}
                  search={step.search}
                  className={cn(QUIET_LINK, "mt-2")}
                >
                  {step.linkLabel}
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-[13px] leading-5 text-slate-500">
        Need a hand? Reply to the welcome email from SML.
      </p>
    </WorkspaceSection>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronRight,
  Mail,
  Plus,
  Sparkles,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { SendChannelPicker, useSendChannels } from "@/components/send-channel-picker";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import {
  createRfqFromLine,
  listRaisableLines,
  type RaisableLine,
} from "@/lib/enquiries";
import { craneTypeLabel, formatCapacityT, formatItemReference, siteLabel } from "@/lib/format";
import {
  checkCraneRequirementDistance,
  checkCraneWindowAvailability,
  type RequirementDistance,
  type WindowAvailability,
} from "@/lib/craneProfile";
import {
  listApprovedVendors,
  listRfqs,
  RFQ_STATUS_LABELS,
  sendRfq,
  type RfqListRow,
} from "@/lib/rfqs";
import { durationLabel, formatStartShort } from "@/lib/rfq-display";
import { formatKm } from "@/lib/discovery";
import {
  matchLine,
  matchRfq,
  sortByFit,
  type CraneMatch,
  type FreeWindow,
  type MatchLevel,
  type MatchReason,
  type MatchCrane,
} from "@/lib/craneRfqMatch";

/**
 * "Request this crane" and "Start an RFQ" open this one window.
 *
 * The crane is already found, so the only useful question left is which live
 * requirement it can be offered against. Every row is an RFQ that has not sent
 * yet or a line with no RFQ, sorted by how well this crane fits and explained in
 * plain words. Fit is a hint, never a gate — the server still owns every rule
 * about what may be sent.
 *
 * Vendor-safe fields only: enquiry number/line, crane type and capacity, site
 * city and state, required start and duration. The optional line fields are
 * chosen in the picker on each line card; the customer, the address, the budget
 * and the Sales Partner never enter this component.
 */

export type RequestCraneTarget = MatchCrane;

export interface RequestCraneDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  crane: RequestCraneTarget;
  /** Calendar only: the free run for this crane inside the period on screen. */
  freeWindow?: FreeWindow;
  /**
   * Calendar only: what is in the way when the crane has no free day in the
   * period at all. Without it the header would claim availability is merely
   * "not recorded", which is a different and misleading thing.
   */
  availabilityNote?: string;
}

type RfqRow = {
  kind: "rfq";
  key: string;
  rfq: RfqListRow;
  match: CraneMatch;
  requiredStartDate: string | null;
};

type LineRow = {
  kind: "line";
  key: string;
  line: RaisableLine;
  match: CraneMatch;
  requiredStartDate: string | null;
};

function rfqPillTone(status: RfqListRow["status"]): StatusPillTone {
  switch (status) {
    case "OPEN":
      return "blue";
    case "AWARDED":
      return "emerald";
    case "CANCELLED":
      return "muted";
    default:
      return "neutral";
  }
}

const LEVEL_LABEL: Record<MatchLevel, string> = {
  best: "Best match",
  possible: "Possible match",
};

const LEVEL_TONE: Record<MatchLevel, { text: string; dot: string }> = {
  best: { text: "text-emerald-600", dot: "bg-emerald-500" },
  possible: { text: "text-blue-600", dot: "bg-blue-500" },
};

function FitBadge({ level }: { level: MatchLevel }) {
  const tone = LEVEL_TONE[level];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", tone.text)}>
      {level === "best" ? <Sparkles className="size-3.5" aria-hidden /> : null}
      <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden />
      {LEVEL_LABEL[level]}
    </span>
  );
}

function ReasonItem({ reason }: { reason: MatchReason }) {
  return (
    <li className="flex items-start gap-2 text-[14px] leading-5">
      {reason.ok ? (
        <Check className="mt-1 size-3.5 shrink-0 text-emerald-500" aria-hidden />
      ) : (
        <AlertTriangle className="mt-1 size-3.5 shrink-0 text-amber-500" aria-hidden />
      )}
      <span className={reason.ok ? "text-slate-500" : "text-amber-600"}>{reason.text}</span>
    </li>
  );
}

function ReasonList({ match }: { match: CraneMatch }) {
  const shown = match.reasons.slice(0, 3);
  const rest = match.reasons.slice(3);
  if (match.reasons.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1.5">
      {shown.map((reason, index) => (
        <ReasonItem key={`${index}-${reason.text}`} reason={reason} />
      ))}
      {rest.length > 0 ? (
        <li>
          <details className="group">
            <summary className="list-none text-[13px] text-slate-500 transition-colors hover:text-white [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
                {moreChecksLabel(rest.length)}
              </span>
            </summary>
            <ul className="mt-1.5 space-y-1.5 border-l border-ink-800 pl-3">
              {rest.map((reason, index) => (
                <ReasonItem key={`${index}-${reason.text}`} reason={reason} />
              ))}
            </ul>
          </details>
        </li>
      ) : null}
    </ul>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="enq-label">{label}</dt>
      <dd className="enq-value truncate" title={value}>
        {value}
      </dd>
    </div>
  );
}

/** "1 more check" / "3 more checks", with the locale's own plural rule. */
function moreChecksLabel(count: number): string {
  return new Intl.PluralRules("en").select(count) === "one" ? `${count} more check` : `${count} more checks`;
}

function distanceFact(distance?: RequirementDistance): string {
  if (!distance || distance.km === null || !Number.isFinite(distance.km)) return "—";
  return `${distance.approximate ? "≈" : ""}${formatKm(distance.km)}`;
}

/** A row is a ruled band on the sheet, not another card inside the dialog. */
function RowShell({
  match,
  children,
  header,
}: {
  match: CraneMatch;
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article className="border-t border-ink-800 py-4 first:border-t-0 first:pt-0">
      {header}
      <ReasonList match={match} />
      {children}
    </article>
  );
}

function RfqCard({
  row,
  vendorName,
  vendorBlocked,
  sendPending,
  sendDisabled,
  sentNumber,
  distance,
  onSend,
}: {
  row: RfqRow;
  vendorName: string;
  vendorBlocked: boolean;
  sendPending: boolean;
  sendDisabled: boolean;
  sentNumber?: string;
  distance?: RequirementDistance;
  onSend: () => void;
}) {
  const { rfq, match } = row;
  const disabledReason = vendorBlocked
    ? "This vendor is not approved or is inactive."
    : rfq.status === "DRAFT"
      ? `Send ${rfq.rfqNumber} to ${vendorName} with this crane tagged. The vendor is added to the draft.`
      : `Send ${rfq.rfqNumber} to ${vendorName} with this crane tagged.`;

  return (
    <RowShell
      match={match}
      header={
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono text-[15px] font-medium text-white">{rfq.rfqNumber}</span>
              <StatusPill tone={rfqPillTone(rfq.status)}>{RFQ_STATUS_LABELS[rfq.status]}</StatusPill>
              <FitBadge level={match.level} />
            </div>
            <p className="mt-1.5 truncate text-[14px] text-slate-500">
              {formatItemReference(rfq.enquiryNo, rfq.lineNo)}
            </p>
          </div>
        </div>
      }
    >
      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-5">
        <Fact
          label="Crane"
          value={`${craneTypeLabel(rfq.craneTypeRef?.name ?? rfq.craneType)} · ${formatCapacityT(rfq.capacityT)}`}
        />
        <Fact label="Site" value={siteLabel(rfq)} />
        <Fact
          label="Required start"
          value={formatStartShort(rfq.requiredStartDate)}
        />
        <Fact label="Duration" value={durationLabel(rfq.durationValue, rfq.durationUnit)} />
        <Fact label="Distance" value={distanceFact(distance)} />
      </dl>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {sentNumber ? (
          // The toast has said what was sent; the card only stops a second send.
          <button type="button" className="btn-secondary !py-2 !text-[14px]" disabled>
            <Check className="size-3.5" aria-hidden />
            Sent to {vendorName}
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary !py-2 !text-[14px]"
            onClick={onSend}
            disabled={vendorBlocked || sendPending || sendDisabled}
            title={disabledReason}
          >
            {sendPending ? <Spinner /> : <Mail className="size-3.5" aria-hidden />}
            {sendPending ? "Sending…" : `Send RFQ to ${vendorName}`}
          </button>
        )}
      </div>
    </RowShell>
  );
}

function LineCard({
  row,
  vendorName,
  craneLine,
  vendorBlocked,
  pending,
  createDisabled,
  distance,
  onCreate,
}: {
  row: LineRow;
  vendorName: string;
  craneLine: string;
  vendorBlocked: boolean;
  pending: boolean;
  createDisabled: boolean;
  distance?: RequirementDistance;
  onCreate: (fields: RfqLineFieldKey[], remark: string | undefined, tagCrane: boolean) => void;
}) {
  const { line, match } = row;
  const [fieldsOpen, setFieldsOpen] = useState(false);
  // Ticked again each time the window opens, as the field list is.
  const [tagCrane, setTagCrane] = useState(true);

  return (
    <RowShell
      match={match}
      header={
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono text-[15px] font-medium text-white">
                {formatItemReference(line.enquiryNo, line.lineNo)}
              </span>
              <FitBadge level={match.level} />
              {line.rfqCount > 0 ? (
                <span className="inline-flex items-center rounded-full border border-ink-800 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-600">
                  Re-tender · {line.rfqCount} RFQ{line.rfqCount === 1 ? "" : "s"} already
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 truncate text-[14px] text-slate-500">No RFQ raised on this line yet</p>
          </div>
        </div>
      }
    >
      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-5">
        <Fact
          label="Crane"
          value={`${craneTypeLabel(line.craneTypeName)} · ${formatCapacityT(line.capacityT)}`}
        />
        <Fact
          label="Site"
          value={siteLabel({
            siteLocation: line.shipToCity,
            siteState: line.siteStateName ? { name: line.siteStateName } : null,
          })}
        />
        <Fact
          label="Required start"
          value={formatStartShort(line.requiredStartDate)}
        />
        <Fact
          label="Duration"
          value={
            line.durationValue !== null && line.durationUnit
              ? durationLabel(line.durationValue, line.durationUnit)
              : "—"
          }
        />
        <Fact label="Distance" value={distanceFact(distance)} />
      </dl>

      <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-3">
        <button
          type="button"
          className="btn-primary ml-auto !py-2 !text-[14px]"
          onClick={() => setFieldsOpen(true)}
          disabled={vendorBlocked || pending || createDisabled}
          title={
            vendorBlocked
              ? "This vendor is not approved or is inactive."
              : "Choose the line fields and whether to tag this crane. The RFQ is created and sent to this vendor."
          }
        >
          {pending ? <Spinner /> : <Plus className="size-3.5" aria-hidden />}
          {pending ? "Creating…" : `Create RFQ and invite ${vendorName}`}
        </button>
      </div>


      <RfqFieldsScreen
        open={fieldsOpen}
        lineId={line.id}
        title={`Create RFQ and invite ${vendorName}`}
        lineLabel={`${formatItemReference(line.enquiryNo, line.lineNo)} · ${craneTypeLabel(line.craneTypeName)}${
          line.capacityT === null ? "" : ` · ${formatCapacityT(line.capacityT)}`
        }`}
        confirmLabel="Create RFQ and invite"
        pending={pending}
        extra={
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-ink-800 bg-ink-900 px-3 py-2.5 text-[14px] text-slate-700">
            <input
              type="checkbox"
              checked={tagCrane}
              disabled={pending}
              onChange={(event) => setTagCrane(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-accent-500"
            />
            <span>
              <span className="font-semibold">Tag this crane</span>
              <span className="mt-0.5 block text-[14px] text-slate-700">{craneLine}</span>
              <span className="mt-0.5 block text-[13px] text-slate-600">
                {vendorName} sees its tagged crane first. Untick to send without tagging.
              </span>
            </span>
          </label>
        }
        onConfirm={(keys, remark) => {
          setFieldsOpen(false);
          onCreate(keys, remark, tagCrane);
        }}
        onClose={() => {
          setFieldsOpen(false);
          setTagCrane(true);
        }}
      />
    </RowShell>
  );
}

function SectionHeading({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count: number;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-800 pb-3">
      <div className="min-w-0">
        <h3 id={id} className="enq-form-section-title">{title}</h3>
        {children ? (
          <p className="mt-2 text-[14px] leading-5 text-slate-500">{children}</p>
        ) : null}
      </div>
      <span className="font-mono text-[13px] text-slate-600 tabular-nums">{count}</span>
    </div>
  );
}

function RowsSkeleton() {
  return (
    <div aria-hidden>
      {[0, 1, 2].map((index) => (
        <div key={index} className="border-t border-ink-800 py-4 first:border-t-0 first:pt-0">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-20" />
          </div>
          <Skeleton className="mt-3 h-3 w-48" />
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
          </div>
          <Skeleton className="mt-4 h-8 w-40" />
        </div>
      ))}
    </div>
  );
}

function availabilityText(
  crane: RequestCraneTarget,
  freeWindow?: FreeWindow,
  availabilityNote?: string,
): string | null {
  if (availabilityNote) return availabilityNote;
  if (freeWindow) {
    return freeWindow.to
      ? `Free ${formatStartShort(freeWindow.from)} – ${formatStartShort(freeWindow.to)}`
      : `Free from ${formatStartShort(freeWindow.from)}`;
  }
  // An AVAILABLE crane has no release date. The whole-window answer belongs to
  // the server check below, so the header stays quiet rather than claiming the
  // crane has no availability.
  return crane.availableFrom ? `Free from ${formatStartShort(crane.availableFrom)}` : null;
}

export function RequestCraneDialog({
  open,
  onOpenChange,
  crane,
  freeWindow,
  availabilityNote,
}: RequestCraneDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [sentByRfq, setSentByRfq] = useState<Record<string, string>>({});
  const { channels, setChannels, whatsappEnabled } = useSendChannels();

  // The discovery card is reused when a different crane is selected, so no
  // transient state may follow the window from one crane to the next: a "Sent"
  // confirmation belongs to the vendor it was sent to.
  useEffect(() => {
    setSentByRfq({});
  }, [crane.craneId, crane.vendorId]);

  // The same unfiltered read the tracking screen and the vendor picker use, so
  // opening this window never adds a request of its own.
  const rfqsQuery = useQuery({
    queryKey: ["rfqs", "summary"],
    queryFn: () => listRfqs({}),
    enabled: open,
  });

  const linesQuery = useQuery({
    queryKey: ["raisable-lines", "request-crane"],
    queryFn: () => listRaisableLines(),
    enabled: open,
  });

  // The same approved list the RFQ picker reads. If this vendor is missing from
  // it, the server would refuse every send anyway, so the dialog says so once
  // and disables the actions rather than letting each row fail separately.
  const approvedQuery = useQuery({
    queryKey: ["rfq-approved-vendors", ""],
    queryFn: () => listApprovedVendors(),
    enabled: open,
  });

  const vendorBlocked =
    approvedQuery.isSuccess &&
    !approvedQuery.data.vendors.some((vendor) => vendor.id === crane.vendorId);

  const rows = useMemo(() => {
    const rfqs = (rfqsQuery.data?.rfqs ?? []).filter(
      (rfq) => rfq.status === "DRAFT" || rfq.status === "OPEN",
    );

    const rfqRows: RfqRow[] = rfqs.map((rfq) => ({
      kind: "rfq",
      key: `rfq-${rfq.id}`,
      rfq,
      match: matchRfq(crane, rfq, freeWindow),
      requiredStartDate: rfq.requiredStartDate,
    }));

    // A line already backing one of those RFQs is not offered again. Re-tenders
    // (rfqCount > 0 on a closed line) still are, and say so on the row. Older
    // RFQs can lack `enquiryLineId`, so the enquiry number and line are matched
    // too.
    const lineIdsWithRfq = new Set(
      rfqs.map((rfq) => rfq.enquiryLineId).filter((id): id is string => Boolean(id)),
    );
    const enquiryLinesWithRfq = new Set(rfqs.map((rfq) => `${rfq.enquiryNo}|${rfq.lineNo}`));

    const lineRows: LineRow[] = (linesQuery.data?.lines ?? [])
      .filter(
        (line) =>
          !lineIdsWithRfq.has(line.id) &&
          !enquiryLinesWithRfq.has(`${line.enquiryNo}|${line.lineNo}`),
      )
      .map((line) => ({
        kind: "line",
        key: `line-${line.id}`,
        line,
        match: matchLine(crane, line, freeWindow),
        requiredStartDate: line.requiredStartDate,
      }));

    return {
      openRfqs: sortByFit(rfqRows.filter((row) => row.match.eligible)),
      lines: sortByFit(lineRows.filter((row) => row.match.eligible)),
    };
  }, [crane, freeWindow, linesQuery.data, rfqsQuery.data]);

  // The full-window answer is server-owned: one read per requirement, not a
  // local guess from a single "available from" date.
  const availabilityQueries = useQueries({
    queries: useMemo(
      () => [
        ...rows.openRfqs.map((row) => ({
          queryKey: ["crane-availability", crane.craneId, "rfq", row.rfq.id],
          queryFn: () => checkCraneWindowAvailability(crane.craneId, { rfqId: row.rfq.id }),
          enabled: open && Boolean(row.rfq.requiredStartDate),
          staleTime: 5 * 60_000,
          retry: false,
        })),
        ...rows.lines.map((row) => ({
          queryKey: ["crane-availability", crane.craneId, "line", row.line.id],
          queryFn: () => checkCraneWindowAvailability(crane.craneId, { lineId: row.line.id }),
          enabled: open && Boolean(row.line.requiredStartDate),
          staleTime: 5 * 60_000,
          retry: false,
        })),
      ],
      [crane.craneId, open, rows],
    ),
  });

  const availabilityByRow = useMemo(() => {
    const map = new Map<string, WindowAvailability>();
    [...rows.openRfqs, ...rows.lines].forEach((row, index) => {
      const availability = availabilityQueries[index]?.data?.availability;
      if (availability) map.set(row.key, availability);
    });
    return map;
  }, [availabilityQueries, rows]);

  // Road distance is measured per requirement, not once from the discovery
  // line: each RFQ and line can name a different site.
  const distanceQueries = useQueries({
    queries: useMemo(
      () => [
        ...rows.openRfqs.map((row) => ({
          queryKey: ["crane-route-distance", crane.craneId, "rfq", row.rfq.id],
          queryFn: () => checkCraneRequirementDistance(crane.craneId, { rfqId: row.rfq.id }),
          enabled: open,
          staleTime: 30 * 60_000,
          retry: false,
        })),
        ...rows.lines.map((row) => ({
          queryKey: ["crane-route-distance", crane.craneId, "line", row.line.id],
          queryFn: () => checkCraneRequirementDistance(crane.craneId, { lineId: row.line.id }),
          enabled: open,
          staleTime: 30 * 60_000,
          retry: false,
        })),
      ],
      [crane.craneId, open, rows],
    ),
  });

  const distanceByRow = useMemo(() => {
    const map = new Map<string, RequirementDistance>();
    [...rows.openRfqs, ...rows.lines].forEach((row, index) => {
      const distance = distanceQueries[index]?.data?.distance;
      if (distance) map.set(row.key, distance);
    });
    return map;
  }, [distanceQueries, rows]);

  const visibleRows = useMemo(
    () => ({
      openRfqs: sortByFit(
        rows.openRfqs.map((row) => ({
          ...row,
          match: matchRfq(
            crane,
            row.rfq,
            freeWindow,
            availabilityByRow.get(row.key),
            distanceByRow.get(row.key),
          ),
        })),
      ),
      lines: sortByFit(
        rows.lines.map((row) => ({
          ...row,
          match: matchLine(
            crane,
            row.line,
            freeWindow,
            availabilityByRow.get(row.key),
            distanceByRow.get(row.key),
          ),
        })),
      ),
    }),
    [availabilityByRow, crane, distanceByRow, freeWindow, rows],
  );

  // Every result of sending is a toast: it never moves the user off this window, and a
  // failure stays up until it is closed.
  const openRfqAction = (rfqId: string) => ({
    label: "Open",
    onClick: () => void navigate({ to: "/app/rfqs/$rfqId", params: { rfqId } }),
  });
  const failToast = (title: string, text: string, rfqId?: string) =>
    toast.error(title, {
      description: text,
      duration: Infinity,
      ...(rfqId ? { action: openRfqAction(rfqId) } : {}),
    });

  const send = useMutation({
    mutationFn: (rfq: RfqListRow) =>
      sendRfq(rfq.id, [crane.vendorId], channels, [crane.craneId]),
    onSuccess: (response, rfq) => {
      if (response.result.sent > 0) {
        setSentByRfq((previous) => ({ ...previous, [rfq.id]: rfq.rfqNumber }));
        toast.success(`${rfq.rfqNumber} sent to ${crane.vendorName}`, {
          description: `${formatItemReference(rfq.enquiryNo, rfq.lineNo)} · ${craneRef} tagged`,
          action: openRfqAction(rfq.id),
        });
      } else {
        failToast(
          `${rfq.rfqNumber} was not sent to ${crane.vendorName}`,
          "The message could not be delivered. Check the vendor’s email address.",
          rfq.id,
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["rfqs"] });
      void queryClient.invalidateQueries({ queryKey: ["raisable-lines"] });
    },
    onError: (error, rfq) => {
      failToast(
        `${rfq.rfqNumber} was not sent to ${crane.vendorName}`,
        error instanceof Error ? error.message : "The RFQ could not be sent.",
        rfq.id,
      );
    },
  });

  const raise = useMutation({
    mutationFn: async ({
      line,
      fields,
      remark,
      tagCrane,
    }: {
      line: RaisableLine;
      fields: RfqLineFieldKey[];
      remark?: string;
      tagCrane: boolean;
    }) => {
      const created = await createRfqFromLine(line.id, fields, remark);
      // Floated straight away to this crane's vendor, with the crane tagged. If
      // the send fails the RFQ already exists, so it is kept as a draft.
      try {
        const { result } = await sendRfq(
          created.rfq.id,
          [crane.vendorId],
          channels,
          tagCrane ? [crane.craneId] : undefined,
        );
        return { created, delivered: result.sent > 0, failure: null as string | null, line, tagCrane };
      } catch (error) {
        return {
          created,
          delivered: false,
          failure: error instanceof Error ? error.message : "The RFQ could not be sent.",
          line,
          tagCrane,
        };
      }
    },
    onSuccess: ({ created, delivered, failure, line, tagCrane }) => {
      void queryClient.invalidateQueries({ queryKey: ["rfqs"] });
      void queryClient.invalidateQueries({ queryKey: ["raisable-lines"] });
      void queryClient.invalidateQueries({ queryKey: ["enquiries"] });
      const rfqId = created.rfq.id;
      const rfqNumber = created.rfq.rfqNumber;
      const forLine = formatItemReference(line.enquiryNo, line.lineNo);
      if (delivered) {
        setSentByRfq((previous) => ({ ...previous, [rfqId]: rfqNumber }));
        toast.success(`${rfqNumber} sent to ${crane.vendorName}`, {
          description: `${forLine} · ${tagCrane ? `${craneRef} tagged` : "no crane tagged"}`,
          action: openRfqAction(rfqId),
        });
        return;
      }
      failToast(
        `${rfqNumber} was created but not sent to ${crane.vendorName}`,
        `${failure ?? "The message could not be delivered. Check the vendor’s email address."} It is saved as a draft for ${forLine}.`,
        rfqId,
      );
    },
    onError: (error) => {
      failToast("The RFQ was not created", error instanceof Error ? error.message : "The RFQ could not be created.");
    },
  });

  const loading = rfqsQuery.isLoading || linesQuery.isLoading;
  const nothingToDo =
    rfqsQuery.isSuccess &&
    linesQuery.isSuccess &&
    visibleRows.openRfqs.length === 0 &&
    visibleRows.lines.length === 0;
  const blockedReason = vendorBlocked
    ? "This vendor is not approved or is inactive, so no RFQ can be sent."
    : null;

  const headerAvailability = availabilityText(crane, freeWindow, availabilityNote);
  // The crane this window is about, as the first thing in it.
  const where = [crane.currentLocation, crane.stateName].filter(Boolean).join(", ");
  const capacityText = formatCapacityT(crane.capacityT);
  // One line: who and which unit first, then what it is and where, with availability last,
  // so a narrow window cuts that off first.
  const headerLine = [
    crane.vendorName,
    crane.equipmentNumber,
    `${craneTypeLabel(crane.typeOfCraneName)} · ${capacityText}`,
    where,
    headerAvailability,
  ]
    .filter(Boolean)
    .join(" · ");
  // The crane named in a confirmation.
  const craneRef = [crane.equipmentNumber, `${craneTypeLabel(crane.typeOfCraneName)} ${capacityText}`].filter(Boolean).join(" · ");
  // Which crane a tag refers to, in the words the window header uses.
  const craneLine = [
    `${craneTypeLabel(crane.typeOfCraneName)} · ${capacityText}`,
    `Equipment no. ${crane.equipmentNumber || "not recorded"}`,
    `${crane.currentLocation}, ${crane.stateName}`,
  ].join(" · ");

  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Link
        to="/app/cranes/$craneId"
        params={{ craneId: crane.craneId }}
        onClick={() => onOpenChange(false)}
        className="btn-secondary !py-2 !text-[14px]"
      >
        <ArrowUpRight className="size-3.5" aria-hidden />
        Open crane
      </Link>
    </div>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        <span className="font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
          Start an RFQ
        </span>
      }
      description={
        <span
          className="mt-1 block truncate text-[18px] leading-snug font-semibold text-white"
          title={headerLine}
        >
          {headerLine}
        </span>
      }
      className="sm:max-w-[900px]"
      footer={footer}
      closeLabel="Close request window"
    >
      <div className="space-y-5">
        {!vendorBlocked && !nothingToDo ? (
          <SendChannelPicker
            channels={channels}
            setChannels={setChannels}
            whatsappEnabled={whatsappEnabled}
          />
        ) : null}

        {vendorBlocked ? (
          <Alert title="This vendor cannot be invited">
            The crane&rsquo;s vendor is not approved or is inactive. Approve the vendor
            before sending an RFQ to it. The rows below still show how the crane fits.
          </Alert>
        ) : null}

        {rfqsQuery.isError ? (
          <Alert title="Could not load open RFQs">
            {(rfqsQuery.error as Error).message}
          </Alert>
        ) : null}
        {linesQuery.isError ? (
          <Alert title="Could not load enquiry items">
            {(linesQuery.error as Error).message}
          </Alert>
        ) : null}

        {loading ? (
          <RowsSkeleton />
        ) : nothingToDo ? (
          <EmptyState
            icon={<Mail className="size-5" aria-hidden />}
            title="Nothing to send this crane to yet"
            description="There are no open RFQs and no enquiry items waiting for an RFQ. Open the crane’s own screen instead."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link
                  to="/app/cranes/$craneId"
                  params={{ craneId: crane.craneId }}
                  onClick={() => onOpenChange(false)}
                  className="btn-secondary !py-2 !text-[14px]"
                >
                  <ArrowUpRight className="size-3.5" aria-hidden />
                  Open crane
                </Link>
              </div>
            }
          />
        ) : (
          <>
            <section aria-labelledby="request-open-rfqs">
              <SectionHeading
                id="request-open-rfqs"
                title="Open RFQs"
                count={visibleRows.openRfqs.length}
              >
                Sending an RFQ here sends it to {crane.vendorName} straight away and tags this crane.
              </SectionHeading>
              <div className="mt-4">
                {visibleRows.openRfqs.length === 0 ? (
                  <p className="py-4 text-[14px] text-slate-500">
                    No open RFQ is a good fit for this crane.
                  </p>
                ) : (
                  visibleRows.openRfqs.map((row) => (
                    <RfqCard
                      key={row.key}
                      row={row}
                      vendorName={crane.vendorName}
                      vendorBlocked={vendorBlocked}
                      sendPending={send.isPending && send.variables?.id === row.rfq.id}
                      sendDisabled={channels.length === 0}
                      sentNumber={sentByRfq[row.rfq.id]}
                      distance={distanceByRow.get(row.key)}
                      onSend={() => send.mutate(row.rfq)}
                    />
                  ))
                )}
              </div>
            </section>

            <section aria-labelledby="request-lines">
              <SectionHeading
                id="request-lines"
                title="Items that need an RFQ"
                count={visibleRows.lines.length}
              >
                Creating an RFQ here sends it to {crane.vendorName} straight away. You choose whether to tag this crane.
              </SectionHeading>
              <div className="mt-4">
                {visibleRows.lines.length === 0 ? (
                  <p className="py-4 text-[14px] text-slate-500">
                    No enquiry item without an RFQ is a good fit.
                  </p>
                ) : (
                  visibleRows.lines.map((row) => (
                    <LineCard
                      key={row.key}
                      row={row}
                      vendorName={crane.vendorName}
                      craneLine={craneLine}
                      vendorBlocked={vendorBlocked}
                      pending={raise.isPending && raise.variables?.line.id === row.line.id}
                      createDisabled={channels.length === 0}
                      distance={distanceByRow.get(row.key)}
                      onCreate={(fields, remark, tagCrane) => raise.mutate({ line: row.line, fields, remark, tagCrane })}
                    />
                  ))
                )}
              </div>
            </section>

            {blockedReason ? <p className="text-[13px] text-slate-500">{blockedReason}</p> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}


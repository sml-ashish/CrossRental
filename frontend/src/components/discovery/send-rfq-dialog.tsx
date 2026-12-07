import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import { ApiError } from "@/lib/api";
import { createRfqFromLine, type LineRfqCoverage } from "@/lib/enquiries";
import { listApprovedVendors, sendRfq, type SendResult } from "@/lib/rfqs";
import {
  listDistanceLabel,
  RECOMMENDATION_COPY,
  updatedLabel,
  type RecommendationCrane,
} from "@/lib/discovery";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import { RemindVendorButton } from "@/components/remind-vendor-button";

/**
 * Send an RFQ to the vendors that own the cranes ticked in the recommendation
 * list.
 *
 * The RFQ itself is always raised from the enquiry line (the backend prefills
 * the core requirement; the chosen fields are sent) and then dispatched to the
 * chosen vendors by id. Picking a crane picks its vendor: a
 * vendor with three ticked cranes gets one RFQ, not three, and a vendor with no
 * ticked crane is never contacted.
 *
 * A line has at most one live RFQ. Once it has one, the dialog adds to it
 * instead of raising another (see `AddToRfqDialog`).
 */

export interface SendRfqDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lineId: string;
  lineLabel: string;
  cranes: RecommendationCrane[];
  /**
   * How the cranes were chosen, for the copy: ticked by hand ("selected"), or
   * every crane on the filtered recommendation list ("recommended").
   */
  craneScope?: "selected" | "recommended";
  /** Called after a successful send so the screen can clear its ticks. */
  onSent: () => void;
  /** What the line's live RFQ already covers; with an RFQ the dialog adds to it. */
  coverage: LineRfqCoverage | null;
}

interface VendorGroup {
  vendorId: string;
  vendorName: string;
  cranes: RecommendationCrane[];
}

function groupByVendor(cranes: RecommendationCrane[]): VendorGroup[] {
  const map = new Map<string, VendorGroup>();
  for (const crane of cranes) {
    const group = map.get(crane.vendorId);
    if (group) group.cranes.push(crane);
    else map.set(crane.vendorId, { vendorId: crane.vendorId, vendorName: crane.vendorName, cranes: [crane] });
  }
  return [...map.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

export function SendRfqDialog(props: SendRfqDialogProps) {
  // The RFQ this dialog just raised shows up in the coverage straight away; the
  // dialog keeps showing that raise's outcome instead of switching to "add".
  const [raisedHere, setRaisedHere] = useState(false);
  useEffect(() => {
    if (props.open) setRaisedHere(false);
  }, [props.open, props.lineId]);
  const rfq = props.coverage?.rfq;
  return rfq && props.coverage && !raisedHere ? (
    <AddToRfqDialog {...props} coverage={props.coverage} rfq={rfq} />
  ) : (
    <RaiseRfqDialog {...props} onRaised={() => setRaisedHere(true)} />
  );
}

function RaiseRfqDialog({
  open,
  onOpenChange,
  lineId,
  lineLabel,
  cranes,
  craneScope = "selected",
  onSent,
  onRaised,
}: SendRfqDialogProps & { onRaised: () => void }) {
  const queryClient = useQueryClient();
  const vendors = useMemo(() => groupByVendor(cranes), [cranes]);
  /** Email every approved vendor instead of only the vendors of the ticked cranes. */
  const [allApproved, setAllApproved] = useState(false);
  /** Tag the ticked cranes against the RFQ. Off, and ignored, for "all approved vendors". */
  const [tagCranes, setTagCranes] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set once the RFQ exists, so a failed send is retried without a duplicate. */
  const [rfq, setRfq] = useState<{ id: string; rfqNumber: string } | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);

  // A fresh dialog is a fresh RFQ.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setRfq(null);
    setResult(null);
    // Every approved vendor is always an explicit opt-in, never the default.
    setAllApproved(false);
    setTagCranes(true);
  }, [open, lineId]);

  async function submit(fieldKeys?: RfqLineFieldKey[], remark?: string) {
    if (!rfq && !fieldKeys) return;
    setBusy(true);
    setError(null);
    try {
      let target = rfq;
      if (!target) {
        const created = await createRfqFromLine(lineId, fieldKeys, remark);
        target = { id: created.rfq.id, rfqNumber: created.rfq.rfqNumber };
        setRfq(target);
        onRaised();
      }
      // Email is the only channel.
      const vendorIds = allApproved
        ? (await listApprovedVendors("")).vendors.map((vendor) => vendor.id)
        : vendors.map((vendor) => vendor.vendorId);
      if (vendorIds.length === 0) throw new ApiError(400, "no_vendors", "No approved vendors to send to.");
      // Sending to every approved vendor goes out untagged; a send to the ticked
      // cranes' vendors tags those cranes when the box is on.
      const craneIds = !allApproved && tagCranes ? cranes.map((crane) => crane.craneId) : undefined;
      const sent = await sendRfq(target.id, vendorIds, ["EMAIL"], craneIds);
      setResult(sent.result);
      await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
      onSent();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send the RFQ.");
      // Someone else may have raised the line's RFQ meanwhile (409): refetching
      // the coverage switches this dialog to adding to it.
      if (err instanceof ApiError && err.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ["enquiries", "line-rfq-coverage", lineId] });
      }
    } finally {
      setBusy(false);
    }
  }

  const done = result !== null;

  const sectionTitle = "enq-form-section-title";
  const optionBox =
    "flex cursor-pointer items-start gap-2.5 rounded-md border border-ink-800 bg-ink-900 px-3 py-2.5 text-[14px] text-slate-700";

  // The one window: choose recipients and fields together, then raise and email
  // in a single confirmation. The result replaces the body in place.
  return (
    <RfqFieldsScreen
      open={open}
      lineId={lineId}
      title="Raise RFQ"
      lineLabel={
        allApproved
          ? `${lineLabel} · every approved vendor, by email`
          : `${lineLabel} · ${vendors.length} vendor${vendors.length === 1 ? "" : "s"}, ${cranes.length} ${craneScope} crane${cranes.length === 1 ? "" : "s"}`
      }
      confirmLabel={
        busy
          ? "Sending…"
          : rfq
            ? "Retry sending"
            : allApproved
              ? "Raise and email every approved vendor"
              : `Raise and email ${vendors.length} vendor${vendors.length === 1 ? "" : "s"}`
      }
      pending={busy}
      locked={Boolean(rfq)}
      confirmDisabled={!allApproved && vendors.length === 0}
      error={error}
      errorTitle={rfq ? `${rfq.rfqNumber} was created but not sent` : "Could not send"}
      onConfirm={(keys, remark) => void submit(keys, remark)}
      onClose={() => onOpenChange(false)}
      extra={
        <section aria-label="Recipients" className="space-y-2">
          <h3 className={sectionTitle}>Send to</h3>
          <label className={optionBox}>
            <input
              type="checkbox"
              checked={allApproved}
              disabled={Boolean(rfq) || busy}
              onChange={(event) => setAllApproved(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-accent-500"
            />
            <span>
              <span className="font-semibold">Send to all approved vendors</span>
              <span className="mt-0.5 block text-[13px] text-slate-600">
                {craneScope === "recommended"
                  ? "Emails every approved vendor, not just the ones with recommended cranes."
                  : "Emails every approved vendor, not just the ones with ticked cranes."}
              </span>
            </span>
          </label>

          {!allApproved && cranes.length > 0 ? (
            <label className={optionBox}>
              <input
                type="checkbox"
                checked={tagCranes}
                disabled={Boolean(rfq) || busy}
                onChange={(event) => setTagCranes(event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-accent-500"
              />
              <span>
                <span className="font-semibold">
                  Tag the {cranes.length} {craneScope} crane{cranes.length === 1 ? "" : "s"}
                </span>
                <span className="mt-0.5 block text-[13px] text-slate-600">
                  Each vendor sees its tagged cranes first. Untick to send without tagging.
                </span>
              </span>
            </label>
          ) : null}

          {vendors.length > 0 ? (
            <div className={allApproved ? "opacity-60" : undefined}>
              <p className="mt-1 enq-form-section-title">
                Selected vendor{vendors.length === 1 ? "" : "s"} ({vendors.length})
                {allApproved ? " · included in all approved" : ""}
              </p>
              <ul className="mt-1.5 divide-y divide-ink-800 rounded-md border border-ink-800 bg-ink-900">
                {vendors.map((vendor) => (
                  <li key={vendor.vendorId} className="px-3 py-2">
                    <p className="text-[14px] font-medium text-white">{vendor.vendorName}</p>
                    <p className="mt-0.5 text-[13px] text-slate-600">
                      {vendor.cranes
                        .map(
                          (crane) =>
                            `${crane.serialRegistrationNo} (${Math.round(crane.capacityT)} t)`,
                        )
                        .join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      }
      outcome={
        done ? (
          <Alert
            tone={result.sent > 0 ? "success" : "error"}
            title={`${rfq?.rfqNumber ?? "RFQ"}: sent to ${result.sent} vendor${result.sent === 1 ? "" : "s"}`}
          >
            {result.sent > 0
              ? "The vendors have been emailed and can quote from their portal."
              : "No vendor could be emailed. Check the vendor contact details and retry."}
          </Alert>
        ) : undefined
      }
      outcomeFooter={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="btn-secondary !py-2 !text-[14px]"
          >
            Close
          </button>
          {rfq ? (
            <Link
              to="/app/rfqs/$rfqId"
              params={{ rfqId: rfq.id }}
              className="btn-primary !py-2 !text-[14px]"
            >
              Open {rfq.rfqNumber}
            </Link>
          ) : null}
        </div>
      }
    />
  );
}

const OPEN_FOR_SENDING = new Set(["DRAFT", "OPEN"]);

const STATE_LABEL = {
  asked: "Awaiting quote",
  quoted: "Quoted",
  awarded: "Awarded",
  closed: "Closed · no quote",
} as const;
const STATE_TONE: Record<keyof typeof STATE_LABEL, BadgeTone> = {
  asked: "blue",
  quoted: "emerald",
  awarded: "purple",
  closed: "neutral",
};

/** What one confirm sends to the line's existing RFQ, worked out from its coverage. */
interface AddPlan {
  /** Vendors not yet on the RFQ, with the cranes they are asked for. */
  newVendors: VendorGroup[];
  /** Vendors already on the RFQ, with the cranes tagged next to their earlier ones. */
  newCranes: VendorGroup[];
  /** Cranes already asked on this RFQ: listed, never asked twice. */
  skipped: Array<{ crane: RecommendationCrane; state: keyof typeof STATE_LABEL }>;
}

function planAdd(cranes: RecommendationCrane[], coverage: LineRfqCoverage): AddPlan {
  const stateOf = new Map(coverage.cranes.map((row) => [row.craneId, row.state]));
  const onRfq = new Set(coverage.recipients.map((row) => row.vendorId));
  const skipped: AddPlan["skipped"] = [];
  const sendable: RecommendationCrane[] = [];
  for (const crane of cranes) {
    const state = stateOf.get(crane.craneId);
    if (state) skipped.push({ crane, state });
    else sendable.push(crane);
  }
  const groups = groupByVendor(sendable);
  return {
    newVendors: groups.filter((group) => !onRfq.has(group.vendorId)),
    newCranes: groups.filter((group) => onRfq.has(group.vendorId)),
    skipped,
  };
}

/**
 * One crane in the confirm, with what the user checks before emailing: size,
 * make and model, how far it is from the site, where it is, when the vendor
 * last confirmed it, and any warning. `state` marks a crane already asked.
 */
function CraneRow({
  crane,
  state,
}: {
  crane: RecommendationCrane;
  state?: keyof typeof STATE_LABEL;
}) {
  const specs = [[crane.make, crane.model].filter(Boolean).join(" "), crane.yom ? String(crane.yom) : null]
    .filter(Boolean)
    .join(" · ");
  const place = `${crane.currentLocation}${crane.stateName ? `, ${crane.stateName}` : ""}`;
  const warnings = [
    crane.belowRequiredCapacity ? RECOMMENDATION_COPY.belowCapacity : null,
    crane.locationUnverified ? "Location unverified" : null,
  ].filter((w): w is string => Boolean(w));
  return (
    <li className={cn("flex items-start gap-3 px-3 py-2.5", state && "opacity-75")}>
      <span className="flex size-10 shrink-0 flex-col items-center justify-center rounded-lg border border-ink-700 bg-ink-850 text-white">
        <span className="text-[14px] leading-none font-semibold tabular-nums">
          {Math.round(crane.capacityT)}
        </span>
        <span className="mt-0.5 text-[10px] font-semibold tracking-[0.14em] text-slate-500">TON</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-[14px] font-semibold text-white">
            {crane.serialRegistrationNo}
          </span>
          {state ? (
            <Badge tone={STATE_TONE[state]} className="shrink-0 px-2 py-0 text-[12px]">
              {STATE_LABEL[state]}
            </Badge>
          ) : (
            <span className="shrink-0 text-[14px] font-semibold text-white tabular-nums">
              {listDistanceLabel(crane)}
            </span>
          )}
        </span>
        <span className="block truncate text-[13px] text-slate-600">
          {specs || "Make and model not set"} · {place}
        </span>
        <span className={cn("block text-[12px]", crane.stale ? "text-amber-700" : "text-slate-500")}>
          {updatedLabel(crane)}
        </span>
        {warnings.length > 0 ? (
          <span className="mt-1 flex flex-wrap gap-1">
            {warnings.map((warning) => (
              <Badge key={warning} tone="amber" className="px-2 py-0 text-[12px]">
                {warning}
              </Badge>
            ))}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/**
 * The line already has its one RFQ: a short confirm that adds the chosen cranes
 * to it. A new vendor is invited; a vendor already on it gets the new crane
 * tagged next to its earlier ones and is emailed again; a crane already asked is
 * listed and not sent. Vendors with nothing new are never re-emailed. Only a
 * Draft or Open RFQ takes additions.
 */
function AddToRfqDialog({
  open,
  onOpenChange,
  lineId,
  lineLabel,
  cranes,
  craneScope = "selected",
  onSent,
  coverage,
  rfq,
}: SendRfqDialogProps & { coverage: LineRfqCoverage; rfq: NonNullable<LineRfqCoverage["rfq"]> }) {
  const queryClient = useQueryClient();
  const livePlan = useMemo(() => planAdd(cranes, coverage), [cranes, coverage]);
  /** Also invite every approved vendor not yet on the RFQ, untagged. */
  const [allApproved, setAllApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The plan as sent: the coverage refetch afterwards must not rewrite the outcome. */
  const [sentPlan, setSentPlan] = useState<{ plan: AddPlan; extra: number; result: SendResult } | null>(null);

  useEffect(() => {
    if (!open) return;
    setAllApproved(false);
    setError(null);
    setSentPlan(null);
  }, [open, lineId]);

  const plan = sentPlan?.plan ?? livePlan;
  const sendableVendors = [...plan.newVendors, ...plan.newCranes];
  const canSend = OPEN_FOR_SENDING.has(rfq.status);
  /** Every chosen crane is already on the RFQ: nothing to add, only to remind. */
  const nothingNew = sendableVendors.length === 0;
  const confirmDisabled = busy || !canSend || (nothingNew && !allApproved);
  const addedCount = sendableVendors.reduce((sum, group) => sum + group.cranes.length, 0);
  const confirmLabel = busy
    ? "Adding…"
    : nothingNew
      ? "Invite approved vendors"
      : `Add ${addedCount} crane${addedCount === 1 ? "" : "s"} to ${rfq.rfqNumber}`;
  /** The serials each vendor was already asked for on this RFQ. */
  const askedSerials = (vendorId: string) =>
    coverage.cranes.filter((row) => row.vendorId === vendorId).map((row) => row.serialRegistrationNo);
  const skippedByVendor = groupByVendor(plan.skipped.map((row) => row.crane));
  const stateOfCrane = new Map(plan.skipped.map((row) => [row.crane.craneId, row.state]));
  const lastRemindedAt = (vendorId: string) =>
    coverage.recipients.find((row) => row.vendorId === vendorId)?.lastRemindedAt ?? null;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const onRfq = new Set(coverage.recipients.map((row) => row.vendorId));
      const vendorIds = new Set(sendableVendors.map((group) => group.vendorId));
      let extra = 0;
      if (allApproved) {
        for (const vendor of (await listApprovedVendors("")).vendors) {
          if (onRfq.has(vendor.id) || vendorIds.has(vendor.id)) continue;
          vendorIds.add(vendor.id);
          extra += 1;
        }
      }
      if (vendorIds.size === 0) {
        throw new ApiError(400, "no_vendors", "Every approved vendor is already on this RFQ.");
      }
      // The new cranes are always tagged: tagging is what puts a crane on the RFQ.
      const craneIds = sendableVendors.flatMap((group) => group.cranes.map((crane) => crane.craneId));
      const sent = await sendRfq(rfq.id, [...vendorIds], ["EMAIL"], craneIds);
      setSentPlan({ plan: livePlan, extra, result: sent.result });
      await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
      onSent();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not add to the RFQ.");
    } finally {
      setBusy(false);
    }
  }

  const sectionTitle = "enq-form-section-title";
  const list = "divide-y divide-ink-800 overflow-hidden rounded-lg border border-ink-800 bg-ink-900";
  const openLink = (
    <Link to="/app/rfqs/$rfqId" params={{ rfqId: rfq.id }} className="btn-secondary !py-2 !text-[14px]">
      Open {rfq.rfqNumber}
    </Link>
  );

  /** One vendor and its cranes, under a line that says what happens to it. */
  function vendorBlock(group: VendorGroup, isNew: boolean) {
    return (
      <div key={group.vendorId} className={list}>
        <div className="flex items-baseline justify-between gap-3 px-3 py-2">
          <p className="min-w-0 truncate text-[14px] font-semibold text-white">{group.vendorName}</p>
          <p className="min-w-0 truncate text-right text-[12px] text-slate-500">
            {isNew
              ? "New to this RFQ · first invite"
              : `Already asked for ${askedSerials(group.vendorId).join(", ") || "other cranes"} · this crane is new`}
          </p>
        </div>
        <ul className="divide-y divide-ink-800">
          {group.cranes.map((crane) => (
            <CraneRow key={crane.craneId} crane={crane} />
          ))}
        </ul>
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={nothingNew && !sentPlan ? `Already on ${rfq.rfqNumber}` : `Add to ${rfq.rfqNumber}`}
      description={
        nothingNew && !sentPlan
          ? `${lineLabel} · every ${craneScope} crane has already been asked on ${rfq.rfqNumber}. Remind a vendor whose quote is still awaited.`
          : `${lineLabel} already has ${rfq.rfqNumber}. New cranes are added to it, not to a new RFQ.`
      }
      className="sm:max-w-[560px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          {sentPlan ? (
            <>
              <button type="button" onClick={() => onOpenChange(false)} className="btn-secondary !py-2 !text-[14px]">
                Close
              </button>
              <Link to="/app/rfqs/$rfqId" params={{ rfqId: rfq.id }} className="btn-primary !py-2 !text-[14px]">
                Open {rfq.rfqNumber}
              </Link>
            </>
          ) : (
            <>
              {canSend && (!nothingNew || allApproved) ? (
                <>
                  {openLink}
                  <button
                    type="button"
                    disabled={confirmDisabled}
                    onClick={() => void submit()}
                    className="btn-primary !py-2 !text-[14px] disabled:opacity-50"
                  >
                    {confirmLabel}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" onClick={() => onOpenChange(false)} className="btn-secondary !py-2 !text-[14px]">
                    Close
                  </button>
                  <Link to="/app/rfqs/$rfqId" params={{ rfqId: rfq.id }} className="btn-primary !py-2 !text-[14px]">
                    Open {rfq.rfqNumber}
                  </Link>
                </>
              )}
            </>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {sentPlan ? (
          <Alert
            tone={sentPlan.result.sent > 0 ? "success" : "error"}
            title={`${rfq.rfqNumber}: emailed ${sentPlan.result.sent} vendor${sentPlan.result.sent === 1 ? "" : "s"}`}
          >
            {sentPlan.result.sent > 0
              ? "The new cranes are on the RFQ and the vendors can quote for them from their portal."
              : "No vendor could be emailed. Check the vendor contact details and retry from the RFQ."}
            {sentPlan.extra > 0
              ? ` ${sentPlan.extra} more approved vendor${sentPlan.extra === 1 ? " was" : "s were"} invited.`
              : ""}
          </Alert>
        ) : !canSend ? (
          <Alert tone="error" title={`${rfq.rfqNumber} is ${rfq.status.toLowerCase()}`}>
            Cranes can only be added while the RFQ is Draft or Open. Nothing will be sent.
          </Alert>
        ) : error ? (
          <Alert tone="error" title="Could not add to the RFQ">
            {error}
          </Alert>
        ) : null}

        {nothingNew ? null : (
        <dl className="grid grid-cols-3 gap-2">
          {[
            ["Vendors emailed", sendableVendors.length],
            ["Cranes added", addedCount],
            ["Already asked", plan.skipped.length],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-ink-800 bg-ink-900 px-3 py-2">
              <dt className="text-[12px] text-slate-500">{label}</dt>
              <dd className="text-[18px] leading-tight font-semibold text-white tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        )}

        {sendableVendors.length > 0 ? (
          <section className="space-y-2">
            <h3 className={sectionTitle}>{sentPlan ? "Added" : "Will be added"}</h3>
            {plan.newVendors.map((group) => vendorBlock(group, true))}
            {plan.newCranes.map((group) => vendorBlock(group, false))}
          </section>
        ) : null}

        {skippedByVendor.length > 0 ? (
          <section className="space-y-2">
            <h3 className={sectionTitle}>Already asked on {rfq.rfqNumber} · not sent again</h3>
            {skippedByVendor.map((group) => {
              // A reminder is only for cranes still waiting on this vendor.
              const awaiting = group.cranes.some((crane) => stateOfCrane.get(crane.craneId) === "asked");
              return (
                <div key={group.vendorId} className={list}>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2">
                    <p className="min-w-0 truncate text-[14px] font-semibold text-white">{group.vendorName}</p>
                    {awaiting && canSend && !sentPlan ? (
                      <RemindVendorButton
                        rfqId={rfq.id}
                        vendorId={group.vendorId}
                        vendorName={group.vendorName}
                        lastRemindedAt={lastRemindedAt(group.vendorId)}
                      />
                    ) : null}
                  </div>
                  <ul className="divide-y divide-ink-800">
                    {group.cranes.map((crane) => (
                      <CraneRow key={crane.craneId} crane={crane} state={stateOfCrane.get(crane.craneId)} />
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        ) : null}

        {canSend && !sentPlan ? (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-ink-800 bg-ink-900 px-3 py-2.5 text-[14px] text-slate-700">
            <input
              type="checkbox"
              checked={allApproved}
              disabled={busy}
              onChange={(event) => setAllApproved(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-accent-500"
            />
            <span>
              <span className="font-semibold">Also invite every approved vendor</span>
              <span className="mt-0.5 block text-[13px] text-slate-600">
                Only vendors not yet on {rfq.rfqNumber} are emailed, without tagged cranes.
              </span>
            </span>
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import { ApiError } from "@/lib/api";
import { createRfqFromLine } from "@/lib/enquiries";
import { listApprovedVendors, sendRfq, type SendResult } from "@/lib/rfqs";
import type { RecommendationCrane } from "@/lib/discovery";

/**
 * Send an RFQ to the vendors that own the cranes ticked in the recommendation
 * list.
 *
 * The RFQ itself is always raised from the enquiry line (the backend prefills
 * the core requirement; the chosen fields are sent) and then dispatched to the
 * chosen vendors by id. Picking a crane picks its vendor: a
 * vendor with three ticked cranes gets one RFQ, not three, and a vendor with no
 * ticked crane is never contacted.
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

export function SendRfqDialog({
  open,
  onOpenChange,
  lineId,
  lineLabel,
  cranes,
  craneScope = "selected",
  onSent,
}: SendRfqDialogProps) {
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

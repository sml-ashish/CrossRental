import { Badge, type BadgeTone } from "@/components/ui/badge";
import { RemindVendorButton } from "@/components/remind-vendor-button";
import type { RfqDetail, RfqThread } from "@/lib/rfqs";
import { formatDateTime } from "@/lib/format";
import { CraneCode } from "@/components/ui/crane-code";

/**
 * The vendors already on the RFQ, each with the cranes it was asked for and
 * how far each has got, so the user can see who still owes a quote and remind
 * them. A vendor is remindable while any of its cranes awaits its quote; the
 * server enforces that and the 24 h cooldown.
 */

type CraneState = "asked" | "quoted" | "awarded" | "closed";

const LABEL: Record<CraneState, string> = {
  asked: "Awaiting quote",
  quoted: "Quoted",
  awarded: "Awarded",
  closed: "Closed · no quote",
};

const TONE: Record<CraneState, BadgeTone> = {
  asked: "blue",
  quoted: "emerald",
  awarded: "purple",
  closed: "neutral",
};

/** The same reading as the server's reminder and Find cranes' coverage. */
function stateOf(thread: RfqThread): CraneState {
  if (thread.status === "AWARDED") return "awarded";
  if (thread.offerCount > 0) return "quoted";
  if (thread.status === "CLOSED") return "closed";
  return "asked";
}

export function InvitedVendorsSection({
  rfq,
  canRemind,
}: {
  rfq: RfqDetail;
  /** The RFQ takes reminders (Draft/Open) and the user holds `rfq:remind`. */
  canRemind: boolean;
}) {
  return (
    <ul className="divide-y divide-ink-800">
      {rfq.recipients.map((recipient) => {
        const threads = rfq.threads.filter((thread) => thread.vendorId === recipient.vendorId);
        const awaiting = threads.some((thread) => stateOf(thread) === "asked");
        return (
          <li key={recipient.vendorId} className="px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-white">{recipient.vendorName}</p>
                <p className="text-[13px] text-slate-500">
                  {recipient.firstViewedAt
                    ? `Opened ${formatDateTime(recipient.firstViewedAt)}`
                    : "Not opened yet"}
                </p>
              </div>
              {canRemind && awaiting ? (
                <RemindVendorButton
                  rfqId={rfq.id}
                  vendorId={recipient.vendorId}
                  vendorName={recipient.vendorName}
                  lastRemindedAt={recipient.lastRemindedAt}
                />
              ) : null}
            </div>
            {threads.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {threads.map((thread) => {
                  const state = stateOf(thread);
                  return (
                    <li key={thread.threadId} className="flex items-baseline justify-between gap-3 text-[14px]">
                      <span className="min-w-0 truncate text-slate-700">
                        <span className="font-medium text-white"><CraneCode code={thread.craneCode} />{thread.craneSerial}</span>
                        <span className="text-slate-500"> · {thread.craneLabel}</span>
                      </span>
                      <Badge tone={TONE[state]} className="shrink-0 px-2 py-0 text-[12px]">
                        {LABEL[state]}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-1 text-[13px] text-slate-500">No crane tagged · may quote any crane in its fleet</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

import { Badge } from "@/components/ui/badge";
import { RemindVendorButton } from "@/components/remind-vendor-button";
import type { RfqDetail, RfqThread } from "@/lib/rfqs";
import { formatDateTime } from "@/lib/format";
import { CraneCode } from "@/components/ui/crane-code";
import { threadStatusLabel, threadStatusTone } from "@/lib/thread-display";

/**
 * The vendors already on the RFQ, each with the cranes it was asked for and
 * how far each has got, so the user can see who still owes a quote and remind
 * them. A vendor is remindable while any of its cranes awaits its quote; the
 * server enforces that and the 24 h cooldown.
 */

type CraneState = "asked" | "quoted" | "awarded" | "closed";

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
        const waFailures: Array<{ key: string; label: string; error: string | null; toPhone?: string }> = [
          ...(recipient.whatsappDelivery?.status === "failed"
            ? [{
                key: "rfq_invite",
                label: "Invite",
                error: recipient.whatsappDelivery.error,
                toPhone: recipient.whatsappDelivery.toPhone,
              }]
            : []),
          ...(recipient.whatsappNotifications ?? []).map((n) => ({
            key: n.kind,
            label: n.label,
            error: n.error,
            toPhone: n.toPhone,
          })),
        ];
        return (
          <li key={recipient.vendorId} className="px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-white">
                  {recipient.vendorName}
                  {recipient.inviteDelivery === "failed" ? (
                    <Badge
                      tone="red"
                      className="ml-2 px-2 py-0 text-[12px] align-middle"
                      title={recipient.inviteError ?? undefined}
                    >
                      Not delivered
                    </Badge>
                  ) : null}
                  {waFailures.map((f) => (
                    <Badge
                      key={f.key}
                      tone="red"
                      className="ml-2 px-2 py-0 text-[12px] align-middle"
                      title={f.error ?? undefined}
                    >
                      WhatsApp {f.label.toLowerCase()} failed
                    </Badge>
                  ))}
                  {recipient.vendorResponse?.status === 'NOT_AVAILABLE' ? (
                    <Badge tone="amber" className="ml-2 px-2 py-0 text-[12px] align-middle" title={recipient.vendorResponse.reason ?? undefined}>Not available</Badge>
                  ) : null}
                </p>
                <p className="text-[13px] text-slate-500">
                  {recipient.inviteDelivery === "failed"
                    ? "Invitation email could not be delivered"
                    : recipient.firstViewedAt
                      ? `Opened ${formatDateTime(recipient.firstViewedAt)}`
                      : "Not opened yet"}
                  {recipient.whatsappDelivery ? ` · WhatsApp ${recipient.whatsappDelivery.status}` : ''}
                  {recipient.vendorResponse?.status === 'NOT_AVAILABLE' ? ` · Not available${recipient.vendorResponse.reason ? `: ${recipient.vendorResponse.reason}` : ''}` : ''}
                </p>
                {waFailures.length > 0 ? (
                  <div className="mt-1 space-y-0.5 text-[12px] text-red-600">
                    {waFailures.map((f) => (
                      <p key={f.key}>
                        WhatsApp {f.label.toLowerCase()} not delivered{f.toPhone ? ` to ${f.toPhone}` : ""}
                        {f.error ? `: ${f.error}` : ""}
                      </p>
                    ))}
                    <p className="text-slate-500">Email notifications are sent separately and are not affected.</p>
                  </div>
                ) : null}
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
                  return (
                    <li key={thread.threadId} className="flex items-baseline justify-between gap-3 text-[14px]">
                      <span className="min-w-0 truncate text-slate-700">
                        <span className="font-medium text-white"><CraneCode code={thread.craneCode} />{thread.craneSerial}</span>
                        <span className="text-slate-500"> · {thread.craneLabel}</span>
                      </span>
                      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                        {thread.whatsappDelivery ? (
                          <Badge
                            tone="red"
                            className="px-2 py-0 text-[12px]"
                            title={thread.whatsappDelivery.error ?? undefined}
                          >
                            WhatsApp {thread.whatsappDelivery.label.toLowerCase()} failed
                          </Badge>
                        ) : null}
                        <Badge tone={threadStatusTone(thread.status)} className="px-2 py-0 text-[12px]">
                          {threadStatusLabel(thread.status, thread.latestOfferedBy, thread.closedReason)}
                        </Badge>
                      </span>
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

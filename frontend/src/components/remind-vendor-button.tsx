import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { nextReminderAt, remindVendor } from "@/lib/rfqs";
import { cn } from "@/lib/cn";

/**
 * "Remind vendor": emails one vendor on an RFQ about the cranes it has not
 * quoted yet. Used on Find cranes (Add to RFQ dialog) and on the RFQ page.
 *
 * The server decides what is remindable and enforces the 24 h cooldown; this
 * button only mirrors the cooldown from `lastRemindedAt` so it is not offered
 * when it would be refused.
 */

const dateTime = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function RemindVendorButton({
  rfqId,
  vendorId,
  vendorName,
  lastRemindedAt,
  className,
}: {
  rfqId: string;
  vendorId: string;
  vendorName: string;
  lastRemindedAt: string | null;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const remind = useMutation({
    mutationFn: () => remindVendor(rfqId, vendorId),
    onError: (error) =>
      toast.error(error instanceof ApiError ? error.message : "Could not send the reminder."),
    onSuccess: async (data) => {
      if (data.result.sent) toast.success(`Reminder sent to ${vendorName}`);
      else toast.error("Reminder not delivered. Check the vendor's email.");
      // Coverage (Find cranes) lives under "enquiries"; the RFQ page under "rfq".
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["enquiries"] }),
        queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] }),
      ]);
    },
  });

  const next = nextReminderAt(lastRemindedAt);
  // The outcome of a click is a toast; this line only says when it was last sent.
  const note =
    next && lastRemindedAt
      ? `Reminded ${dateTime.format(new Date(lastRemindedAt))} · again after ${dateTime.format(next)}`
      : lastRemindedAt
        ? `Last reminded ${dateTime.format(new Date(lastRemindedAt))}`
        : null;

  return (
    <span className={cn("flex flex-wrap items-center justify-end gap-x-2 gap-y-1", className)}>
      {note ? (
        <span className="text-[12px] text-slate-500">
          {note}
        </span>
      ) : null}
      {!remind.isSuccess ? (
        <button
          type="button"
          onClick={() => remind.mutate()}
          disabled={remind.isPending || next !== null}
          aria-label={`Remind ${vendorName} to quote`}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-ink-700 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-700 transition-colors hover:bg-ink-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <BellRing className="size-3.5" aria-hidden />
          {remind.isPending ? "Sending…" : "Remind vendor"}
        </button>
      ) : null}
    </span>
  );
}

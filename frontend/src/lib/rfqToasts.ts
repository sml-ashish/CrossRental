import { toast } from "sonner";

/**
 * The result of sending an RFQ, as a toast. A send never moves the user off the
 * screen they were on: the toast says what happened and offers a way to the RFQ.
 * A failure stays up until it is closed.
 */
export function toastSendResult(input: {
  rfqNumber: string;
  sent: number;
  /** Vendors not emailed again because the RFQ had already reached them. */
  skipped?: number;
  /** Extra detail appended to the success text. */
  note?: string;
  onOpen?: () => void;
}): void {
  const action = input.onOpen ? { label: "Open", onClick: input.onOpen } : undefined;
  const skipped = input.skipped ?? 0;
  const already = skipped > 0 ? ` ${skipped} vendor${skipped === 1 ? " already had" : "s already had"} this RFQ and ${skipped === 1 ? "was" : "were"} not emailed again.` : "";
  if (input.sent === 0 && skipped > 0) {
    toast.info(`${input.rfqNumber}: nobody new to email`, {
      description: `${skipped} vendor${skipped === 1 ? " already has" : "s already have"} this RFQ, so nothing was sent.`,
      action,
    });
    return;
  }
  if (input.sent > 0) {
    const vendors = new Intl.PluralRules("en").select(input.sent) === "one" ? "vendor" : "vendors";
    toast.success(`${input.rfqNumber} sent to ${input.sent} ${vendors}`, {
      description: `The vendors have been emailed and can quote from their portal.${input.note ?? ""}${already}`,
      action,
    });
    return;
  }
  toast.error(`${input.rfqNumber} was not sent`, {
    description: "No vendor could be emailed. Check the vendor contact details and retry from the RFQ.",
    duration: Infinity,
    action,
  });
}

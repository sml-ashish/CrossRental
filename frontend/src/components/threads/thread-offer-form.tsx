import { formatCalendarDate, formatInr } from "@/lib/format";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Construction,
  Download,
  Lock,
  MapPin,
  Paperclip,
  Receipt,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Field, TextArea } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { DiscardDialog } from "@/components/ui/discard-dialog";
import { OfferFieldsForm, offerFormFrom, toOfferFields, type OfferFormValues } from "@/components/threads/offer-fields";
import { OfferPreview, WarningList } from "@/components/threads/preview";
import { ApiError } from "@/lib/api";
import { uploadLoadChart } from "@/lib/fleet";
import { cn } from "@/lib/cn";
import { VENDOR_RESPONSE_COPY } from "@/lib/vendor-rfq-display";
import {
  CHANNEL_LABELS,
  closedReasonLabel,
  distanceLabel,
  offerDate,
  offerPartyLabel,
  threadStatusLabel,
  threadStatusTone,
} from "@/lib/thread-display";
import {
  acceptThreadOffer,
  closeThreadOffer,
  declineThreadOffer,
  downloadQuotationAttachment,
  expectedVersionOf,
  postThreadOffer,
  previewThreadOffer,
  rejectThreadOffer,
  uploadQuoteDocument,
  withdrawThreadOffer,
  type OfferAction,
  type OfferChannel,
  type ThreadAction,
  type ThreadDetail,
  type ThreadPreview,
  type ThreadStatus,
  type ThreadSummary,
} from "@/lib/threads";

type ThreadView = ThreadDetail["thread"];
type Actor = "SML" | "VENDOR";

export const OFFER_ACTIONS: ReadonlySet<ThreadAction> = new Set([
  "send_quote",
  "update_offer",
  "counter",
  "edit_counter",
  "log_vendor_offer",
]);

export const CLOSE_ACTIONS: ReadonlySet<ThreadAction> = new Set([
  "reject",
  "close",
  "withdraw",
  "decline",
]);

const ACTION_LABELS: Record<ThreadAction, string> = {
  send_quote: "Send quote",
  update_offer: "Update offer",
  counter: "Counter",
  edit_counter: "Edit counter",
  log_vendor_offer: "Log vendor offer",
  accept: "Accept & award",
  reject: "Reject",
  withdraw: "Withdraw",
  decline: "Decline",
  close: "Withdraw crane from RFQ",
};

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong. Please try again.";
}

export function ThreadStatusChip({
  status,
  offeredBy,
  closedReason,
}: {
  status: ThreadStatus;
  /** Who put the standing offer on the thread: a counter reads "Countered". */
  offeredBy?: "SML" | "VENDOR" | null;
  closedReason?: string | null;
}) {
  return (
    <Badge tone={threadStatusTone(status)}>
      {threadStatusLabel(status, offeredBy, closedReason)}
    </Badge>
  );
}

/**
 * The crane under discussion. Every write form repeats the serial/registration
 * number so a vendor or SML can see exactly which machine they are pricing,
 * countering or accepting, even when several threads are open at once.
 */
function CraneIdentity({ thread }: { thread: ThreadSummary }) {
  return (
    <p className="mt-1 text-[14px] 2xl:text-[15px] text-slate-500">
      <span className="tabular-nums text-slate-700">{thread.serialRegistrationNo}</span>
      <span className="mx-1">·</span>
      {thread.craneLabel}
    </p>
  );
}

/** Vendor-facing response language. Totals and status come from the server. */
export function vendorThreadSentence(thread: ThreadSummary): string {
  const offer = thread.currentOffer;
  if (thread.status === "AWARDED") return "This crane was awarded. Read-only.";
  if (thread.status === "CLOSED") return "This quote is closed. Read-only.";
  if (thread.status === "VENDOR_ACCEPTED") {
    return "You accepted SML's counter. SML will confirm the award from here.";
  }
  if (offer?.offeredBy === "SML") {
    return VENDOR_RESPONSE_COPY.counterReceived(offer.totalQuotedValue);
  }
  if (thread.status === "WAITING_FOR_VENDOR") return VENDOR_RESPONSE_COPY.sendQuote;
  return "Waiting for SML to respond";
}

const RATE_SUFFIX: Record<string, string> = { PER_DAY: "/ day", PER_MONTH: "/ month" };

/** Who made an offer, as a small round icon: SML (building) in brand red, the vendor (crane) in slate. */
function PartyMark({ party, size = "md" }: { party: "Vendor" | "SML"; size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold",
        size === "sm" ? "size-7" : "size-9",
        party === "SML" ? "bg-red-500/10 text-red-600 ring-1 ring-red-500/20" : "bg-slate-500/10 text-slate-700 ring-1 ring-slate-500/20",
      )}
    >
      {party === "SML" ? (
        <Building2 className={size === "sm" ? "size-3.5" : "size-4"} />
      ) : (
        <Construction className={size === "sm" ? "size-3.5" : "size-4"} />
      )}
    </span>
  );
}

/** Change against the previous offer: down is good for SML, so it reads green. */
function Delta({ now, before }: { now: number; before: number | null }) {
  if (before === null || before === now) return null;
  const down = now < before;
  const Icon = down ? ArrowDownRight : ArrowUpRight;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[12px] font-medium tabular-nums 2xl:text-[13px]",
        down ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-600",
      )}
    >
      <Icon className="size-3" aria-hidden />{formatInr(Math.abs(now - before))} {down ? "lower" : "higher"} than the previous offer
    </span>
  );
}

export function ThreadCurrentOffer({ thread, actor }: { thread: ThreadView; actor?: Actor }) {
  const offer = thread.currentOffer;
  // A quote closed before anyone priced it has nothing to wait for: say why it
  // closed instead of promising an offer that will never come.
  if (!offer && (thread.status === "CLOSED" || thread.status === "AWARDED")) {
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-ink-950/50 px-5 py-4">
        <span className="grid size-10 place-items-center rounded-full bg-ink-800 text-slate-500">
          <Lock className="size-4.5" strokeWidth={1.75} aria-hidden />
        </span>
        <div>
          <p className="text-[15px] font-medium text-white 2xl:text-[16px]">Closed without an offer</p>
          <p className="text-[14px] text-slate-500 2xl:text-[15px]">
            {closedReasonLabel(thread.closedReason) ?? "This crane quote is closed."}
          </p>
        </div>
      </div>
    );
  }
  if (!offer) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-dashed border-ink-700 px-5 py-6">
        <span className="grid size-10 place-items-center rounded-full bg-ink-800 text-slate-500">
          <Receipt className="size-5" strokeWidth={1.5} aria-hidden />
        </span>
        <div>
          <p className="text-[15px] font-medium text-white 2xl:text-[16px]">No offer yet</p>
          <p className="text-[14px] text-slate-500 2xl:text-[15px]">The first price on this crane will appear here.</p>
        </div>
      </div>
    );
  }

  const party = offerPartyLabel(offer.offeredBy, offer.onBehalfOfVendor) as "Vendor" | "SML";
  const previous = [...thread.offers]
    .filter((entry) => entry.version < offer.version)
    .sort((x, y) => y.version - x.version)[0];
  const rows: Array<[string, string]> = [
    ["Rental", `${formatInr(offer.rentalRate)} ${RATE_SUFFIX[offer.rateBasis] ?? ""}`],
    ["Mobilisation", `${formatInr(offer.mobilisationCharges)}`],
    ["Demobilisation", `${formatInr(offer.demobilisationCharges)}`],
  ];

  return (
    <section className="overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_-18px_rgba(16,24,40,0.2)]">
      {/* Hero: the number that matters, who sent it and when. */}
      <div className="relative bg-gradient-to-br from-red-500/[0.06] via-transparent to-transparent px-5 pt-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[13px] font-medium tracking-[0.06em] text-slate-500 uppercase 2xl:text-[14px]">Current offer</p>
          <div className="flex items-center gap-1.5">
            <ThreadStatusChip
              status={thread.status}
              offeredBy={offer?.offeredBy}
              closedReason={thread.closedReason}
            />
            <span className="rounded-full bg-ink-800 px-2 py-0.5 text-[12px] font-medium text-slate-600 tabular-nums 2xl:text-[13px]">
              v{offer.version}
            </span>
            {actor === "VENDOR" && thread.status === "WAITING_FOR_VENDOR" && offer.offeredBy === "SML" ? (
              <span className="text-[12px] text-slate-500">· your reply needed</span>
            ) : null}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[34px] leading-none font-semibold tracking-tight text-white tabular-nums 2xl:text-[38px]">
            {formatInr(offer.totalQuotedValue)}
          </p>
          <Delta now={offer.totalQuotedValue} before={previous ? previous.totalQuotedValue : null} />
        </div>
        <div className="mt-3 flex items-center gap-2.5">
          <PartyMark party={party} size="sm" />
          <p className="text-[14px] text-slate-600 2xl:text-[15px]">
            <span className="font-medium text-slate-700">
              {offer.onBehalfOfVendor ? "Logged by SML" : party === "SML" ? "SML" : "Vendor"}
            </span>
            <span className="mx-1.5 text-slate-400">·</span>
            {offerDate(offer.submittedAt)}
            {offer.onBehalfOfVendor && offer.channel ? (
              <>
                <span className="mx-1.5 text-slate-400">·</span>
                via {CHANNEL_LABELS[offer.channel]}
                {offer.receivedAt ? ` · received ${offerDate(offer.receivedAt)}` : ""}
              </>
            ) : null}
          </p>
        </div>
        {offer.attachments.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Paperclip className="size-4 text-slate-500" aria-hidden />
            {offer.attachments.map((attachment) => (
              <button
                key={attachment.id}
                type="button"
                onClick={() =>
                  void downloadQuotationAttachment(thread.id, attachment).catch(() =>
                    toast.error("The attachment could not be downloaded."),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-ink-700 bg-ink-900 px-2.5 py-1 text-[13px] font-medium text-slate-600 transition-colors hover:border-ink-600 hover:text-white"
              >
                <Download className="size-3.5" aria-hidden />
                {attachment.fileName}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Breakdown, read like a receipt. */}
      <dl className="divide-y divide-ink-800 border-t border-ink-800 px-5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-[14px] text-slate-500 2xl:text-[15px]">{label}</dt>
            <dd className="text-[15px] font-medium text-slate-700 tabular-nums 2xl:text-[16px]">{value}</dd>
          </div>
        ))}
      </dl>

      {/* Terms as chips, so they scan at a glance. */}
      <div className="flex flex-wrap gap-2 border-t border-ink-800 px-5 py-3.5">
        <span className={CHIP}>
          <Receipt className="size-3.5" aria-hidden />
          {offer.taxBasis === "INCLUSIVE_OF_GST" ? "Inclusive of GST" : "Exclusive of GST"}
        </span>
        {/* Only the vendor confirms availability; an SML counter does not. */}
        {party === "SML" ? null : <span
          className={cn(
            CHIP,
            offer.availabilityConfirmed
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
              : "border-amber-500/30 bg-amber-500/10 text-amber-600",
          )}
        >
          {offer.availabilityConfirmed ? (
            <CheckCircle2 className="size-3.5" aria-hidden />
          ) : (
            <AlertCircle className="size-3.5" aria-hidden />
          )}
          {offer.availabilityConfirmed ? "Availability confirmed" : "Availability not confirmed"}
        </span>}
        {offer.distanceToSiteKm !== null ? (
          <span className={CHIP}>
            <MapPin className="size-3.5" aria-hidden />
            {distanceLabel(offer.distanceToSiteKm)} to {siteName(thread.rfq?.siteLocation)}
          </span>
        ) : null}
      </div>

      {offer.message || offer.deviationText || offer.calculationNote || offer.warnings?.length ? (
        <div className="space-y-3 border-t border-ink-800 px-5 py-4">
          {offer.message ? (
            <div className="flex gap-2.5">
              <PartyMark party={party} size="sm" />
              <p className="rounded-2xl rounded-tl-sm bg-ink-850 px-3.5 py-2.5 text-[15px] leading-relaxed text-slate-700 2xl:text-[16px]">
                {offer.message}
              </p>
            </div>
          ) : null}
          {offer.deviationText ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5">
              <p className="text-[13px] font-medium text-amber-600 2xl:text-[14px]">
                {offer.offeredBy === "SML" ? "SML note" : "Deviation from SML's terms"}
              </p>
              <p className="mt-0.5 text-[14px] leading-relaxed text-slate-700 2xl:text-[15px]">{offer.deviationText}</p>
            </div>
          ) : null}
          {offer.calculationNote ? (
            <p className="text-[13px] leading-relaxed text-slate-500 2xl:text-[14px]">
              <span className="font-medium text-slate-600">How the total is worked out: </span>
              {offer.calculationNote}
            </p>
          ) : null}
          <WarningList warnings={offer.warnings} />
        </div>
      ) : null}
    </section>
  );
}

/** The site city as people say it ("Ahmedabad", not "AHMEDABAD"); "site" if unknown. */
function siteName(location: string | null | undefined): string {
  const text = location?.trim();
  if (!text) return "site";
  return text.toLowerCase().replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

const CHIP =
  "inline-flex items-center gap-1.5 rounded-full border border-ink-800 bg-ink-950/60 px-2.5 py-1 text-[13px] font-medium text-slate-600 2xl:text-[14px]";

/** Every earlier offer, newest first, as a timeline with the change each one made. */
export function ThreadHistory({ thread }: { thread: ThreadView }) {
  const byVersion = [...thread.offers].sort((x, y) => y.version - x.version);
  const older = byVersion.filter((offer) => !offer.isLatest);
  const priceBefore = (version: number) =>
    byVersion.find((entry) => entry.version < version)?.totalQuotedValue ?? null;
  const finished = thread.status === "CLOSED" || thread.status === "AWARDED";

  // Nothing to list: no offers at all, or a finished quote with only one.
  if (thread.offers.length === 0 || (finished && older.length === 0)) return null;

  return (
    <section>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-[16px] font-medium text-white 2xl:text-[17px]">Offer history</h3>
        <span className="text-[14px] text-slate-500 tabular-nums 2xl:text-[15px]">
          {thread.offers.length} offer{thread.offers.length === 1 ? "" : "s"}
        </span>
      </div>
      {older.length === 0 ? (
        <p className="rounded-xl bg-ink-950/50 px-4 py-3 text-[14px] text-slate-500 2xl:text-[15px]">
          No earlier offers. Every revision and counter will be listed here.
        </p>
      ) : (
        <ol className="relative space-y-3 before:absolute before:top-4 before:bottom-4 before:left-[17px] before:w-px before:bg-ink-800">
          {older.map((offer) => {
            const party = offerPartyLabel(offer.offeredBy, offer.onBehalfOfVendor) as "Vendor" | "SML";
            return (
              <li key={offer.id} className="relative flex gap-3">
                <PartyMark party={party} />
                <div className="min-w-0 flex-1 rounded-xl border border-ink-800 bg-ink-900 px-4 py-3 transition-colors hover:border-ink-700">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p className="text-[14px] text-slate-500 2xl:text-[15px]">
                      <span className="font-medium text-slate-700">
                        {offer.onBehalfOfVendor
                          ? "Logged by SML"
                          : party === "SML"
                            ? "SML countered"
                            : offer.version === 1
                              ? "Vendor quoted"
                              : "Vendor revised"}
                      </span>
                      <span className="mx-1.5 text-slate-400">·</span>v{offer.version}
                    </p>
                    <p className="text-[13px] text-slate-500 2xl:text-[14px]">{offerDate(offer.submittedAt)}</p>
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-2">
                    <p className="text-[17px] font-semibold text-white tabular-nums 2xl:text-[18px]">
                      {formatInr(offer.totalQuotedValue)}
                    </p>
                    <Delta now={offer.totalQuotedValue} before={priceBefore(offer.version)} />
                  </div>
                  {offer.message ? (
                    <p className="mt-1.5 text-[14px] leading-relaxed text-slate-600 2xl:text-[15px]">“{offer.message}”</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/**
 * Renders only actions the thread says are allowed. Offer actions open the
 * shared form; close actions open a short reason form; accept asks for confirm.
 */
/** What the panel says when nothing can be done on this crane quote. */
export function threadStatusNote(thread: ThreadView): string {
  return thread.status === "AWARDED"
    ? "This crane was awarded. Read-only."
    : thread.status === "VENDOR_ACCEPTED"
      ? "You accepted this counter. Awaiting SML's award decision."
      : "This quote is closed. Read-only.";
}

/**
 * The allowed actions as buttons. Picking one hands the action up; the form
 * itself is rendered by `ThreadActionForm` wherever the caller puts it.
 */
export function ThreadActionButtons({
  thread,
  actor,
  onPick,
  className,
  closeActions = "all",
}: {
  thread: ThreadView;
  actor: Actor;
  onPick: (action: ThreadAction) => void;
  className?: string;
  /** "none" keeps destructive close actions out of this group; "only" shows just those. */
  closeActions?: "all" | "only" | "none";
}) {
  const actions = thread.allowedActions;
  if (actions.length === 0) {
    return <p className={cn("text-[14px] 2xl:text-[15px] text-slate-500", className)}>{threadStatusNote(thread)}</p>;
  }
  // The offer actions lead; closing actions sit last and read as such.
  const ordered = [...actions].sort(
    (a, b) => Number(CLOSE_ACTIONS.has(a)) - Number(CLOSE_ACTIONS.has(b)),
  );
  const visible = ordered.filter((action) =>
    closeActions === "all"
      ? true
      : closeActions === "only"
        ? CLOSE_ACTIONS.has(action)
        : !CLOSE_ACTIONS.has(action),
  );
  if (visible.length === 0) return null;
  // SML's Accept & award runs the award: when that would be refused, the
  // button is disabled and the reason shown instead of failing after the click.
  const blocked = actor !== "VENDOR" ? thread.awardBlocker : null;
  return (
    <div className={className}>
      <div className="flex flex-wrap gap-2">
        {visible.map((action) => (
          <button
            key={action}
            type="button"
            disabled={action === "accept" && blocked !== null}
            title={action === "accept" && blocked ? blocked : undefined}
            className={cn(
              "min-h-9 px-3.5 py-1.5 text-[14px] 2xl:text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              action === "accept" || action === "send_quote" || action === "update_offer"
                ? "btn-primary btn-gradient"
                : CLOSE_ACTIONS.has(action)
                  ? "btn-secondary text-red-600"
                  : "btn-secondary",
            )}
            onClick={() => onPick(action)}
          >
            {action === "accept" && actor === "VENDOR" ? "Accept" : ACTION_LABELS[action]}
          </button>
        ))}
      </div>
      {blocked && actions.includes("accept") ? (
        <p className="mt-2 text-[14px] text-amber-700">Cannot award: {blocked}</p>
      ) : null}
    </div>
  );
}

/** The form for one picked action. */
export function ThreadActionForm({
  thread,
  actor,
  action,
  onCancel,
  onDone,
}: {
  thread: ThreadView;
  actor: Actor;
  action: ThreadAction;
  onCancel: () => void;
  onDone: () => void;
}) {
  if (OFFER_ACTIONS.has(action)) {
    return (
      <ThreadOfferForm
        key={action}
        thread={thread}
        action={action as OfferAction}
        actor={actor}
        onCancel={onCancel}
        onDone={onDone}
      />
    );
  }
  if (CLOSE_ACTIONS.has(action)) {
    return (
      <ThreadMessageForm
        key={action}
        thread={thread}
        action={action as Exclude<ThreadAction, OfferAction | "accept">}
        onCancel={onCancel}
        onDone={onDone}
      />
    );
  }
  return <ThreadAcceptForm thread={thread} actor={actor} onCancel={onCancel} onDone={onDone} />;
}

/**
 * One look for every action form in the panel: a white card with a soft
 * shadow, a header band naming the action and crane, the fields, and a footer
 * with Cancel and the primary action on the right.
 */
const FORM_SHELL =
  "overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_-16px_rgba(16,24,40,0.18)]";
const FORM_HEAD = "border-b border-ink-800 bg-ink-950/50 px-5 py-4";
const FORM_BODY = "space-y-4 px-5 py-5";
const FORM_FOOT =
  "flex flex-row-reverse flex-wrap items-center justify-start gap-2 border-t border-ink-800 bg-ink-950/50 px-5 py-3.5";

function ThreadOfferForm({
  thread,
  action,
  actor,
  onCancel,
  onDone,
}: {
  thread: ThreadView;
  action: OfferAction;
  actor: Actor;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [initialValues] = useState<OfferFormValues>(() =>
    offerFormFrom(thread.currentOffer),
  );
  const [values, setValues] = useState<OfferFormValues>(initialValues);
  const [preview, setPreview] = useState<ThreadPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** A quote on a crane with no load chart on file carries one; it is saved to the crane. */
  const [chart, setChart] = useState<File | null>(null);
  const [chartError, setChartError] = useState<string | null>(null);
  // Provenance of an offer SML logs on the vendor's behalf: how it was
  // received, when, and the vendor's quote document. Required by the server.
  const isLogVendorOffer = action === "log_vendor_offer";
  const [channel, setChannel] = useState<OfferChannel>("EMAIL");
  const [receivedAt, setReceivedAt] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [quoteDoc, setQuoteDoc] = useState<File | null>(null);
  const [quoteDocError, setQuoteDocError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty =
    JSON.stringify(values) !== JSON.stringify(initialValues) ||
    chart !== null ||
    (isLogVendorOffer && quoteDoc !== null);

  const terms = useMemo(() => toOfferFields(values), [values]);

  // Inline guard rails: the same bounds the server enforces (thread.rateLimits),
  // so an out-of-range rate never reaches a preview or a send, and the field
  // says why while it is being typed.
  const rateLimits = thread.rateLimits[values.rateBasis];
  const rateUnit = values.rateBasis === "PER_MONTH" ? "month" : "day";
  const fieldErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    const rate = Number(values.rentalRate);
    if (values.rentalRate.trim() === "") errors.rentalRate = "Enter the rental rate";
    else if (!Number.isFinite(rate) || rate <= 0)
      errors.rentalRate = "The rental rate must be greater than 0";
    else if (rate < rateLimits.min || rate > rateLimits.max)
      errors.rentalRate = `Enter a rate between ${formatInr(rateLimits.min)} and ${formatInr(rateLimits.max)} per ${rateUnit}`;
    const mobilisation = Number(values.mobilisationCharges || 0);
    if (!Number.isFinite(mobilisation) || mobilisation < 0)
      errors.mobilisationCharges = "Mobilisation charges cannot be negative";
    const demobilisation = Number(values.demobilisationCharges || 0);
    if (!Number.isFinite(demobilisation) || demobilisation < 0)
      errors.demobilisationCharges = "Demobilisation charges cannot be negative";
    return errors;
  }, [values, rateLimits, rateUnit]);

  const canPreview = Object.keys(fieldErrors).length === 0;

  // Counter price rules, mirrored from the server: a counter equal to the
  // vendor's standing offer is refused, and one above it must explain itself
  // in the message. The preview's total drives both checks live.
  const isCounterAction = action === "counter" || action === "edit_counter";
  const vendorOffer = isCounterAction
    ? thread.offers.find((offer) => offer.offeredBy === "VENDOR")
    : undefined;
  const counterTotal = preview?.totalQuotedValue ?? null;
  const counterEqual = Boolean(
    vendorOffer &&
      counterTotal !== null &&
      counterTotal === Number(vendorOffer.totalQuotedValue),
  );
  const counterAbove = Boolean(
    vendorOffer &&
      counterTotal !== null &&
      counterTotal > Number(vendorOffer.totalQuotedValue),
  );
  const counterReasonMissing = counterAbove && values.message.trim() === "";

  useEffect(() => {
    if (!canPreview) {
      setPreview(null);
      setPreviewing(false);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewing(true);
    const timer = window.setTimeout(() => {
      void previewThreadOffer(thread.id, terms)
        .then((response) => {
          if (cancelled) return;
          setPreview(response.result);
          setPreviewError(null);
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setPreview(null);
          setPreviewError(errorMessage(cause));
        })
        .finally(() => {
          if (!cancelled) setPreviewing(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canPreview, terms, thread.id]);

  const isSmlCounter =
    actor === "SML" && (action === "counter" || action === "edit_counter");
  const needsChart = !isSmlCounter && !thread.craneHasLoadChart;

  const submit = async () => {
    if (needsChart && !chart) {
      setChartError("Upload this crane's load chart (PDF, JPG or PNG) before quoting");
      return;
    }
    if (counterEqual && vendorOffer) {
      setError(
        new Error(
          `Same as current offer of ${formatInr(Number(vendorOffer.totalQuotedValue))} — change the rate before countering.`,
        ),
      );
      return;
    }
    if (counterReasonMissing) {
      setError(new Error("Explain why this counter is above the vendor's offer."));
      return;
    }
    if (isLogVendorOffer && !quoteDoc) {
      setQuoteDocError("Attach the vendor's quote document (PDF, JPG or PNG)");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (needsChart && chart) await uploadLoadChart(thread.craneId, chart);
      // A logged offer first uploads the vendor's quote document, then carries
      // its reference together with the channel and received time. The server
      // derives the offer's source from the channel.
      const attachment = isLogVendorOffer && quoteDoc
        ? (await uploadQuoteDocument(thread.id, quoteDoc)).attachment
        : undefined;
      await postThreadOffer(thread.id, {
        ...terms,
        action,
        expectedVersion: expectedVersionOf(thread),
        // Advisories are shown, never acknowledged (decided 2026-12-15).
        acknowledgeWarnings: true,
        onBehalfOfVendor: isLogVendorOffer,
        ...(isLogVendorOffer
          ? {
              channel,
              receivedAt: new Date(receivedAt).toISOString(),
              attachment,
            }
          : { source: "PORTAL" as const }),
      });
      onDone();
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className={FORM_SHELL}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {/* No header band: the panel title already names the crane, and the
          button that opened this form named the action. */}
      <div className={FORM_BODY}>

      {isSmlCounter ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[14px] 2xl:text-[15px] font-medium text-amber-800">
          If the vendor accepts, the quote comes back to SML for the final award decision.
        </p>
      ) : null}

      <OfferFieldsForm
        prefix={`thread-${thread.id}-${action}`}
        hideAvailability={isSmlCounter}
        values={values}
        onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
        rateHint={`Allowed: ${formatInr(rateLimits.min)} – ${formatInr(rateLimits.max)} per ${rateUnit}`}
        messageRequired={counterAbove}
        errorFor={(field) =>
          (field === "message" && counterReasonMissing
            ? "Explain why this counter is above the vendor's offer"
            : undefined) ??
          fieldErrors[field] ??
          (error instanceof ApiError ? error.fieldError(field) : undefined)
        }
      />

      {counterEqual && vendorOffer ? (
        <Alert title="Same as current offer">
          This counter totals {formatInr(counterTotal ?? 0)}, the same as the vendor's offer of{" "}
          {formatInr(Number(vendorOffer.totalQuotedValue))}. Change the rate before countering.
        </Alert>
      ) : null}

      {isLogVendorOffer ? (
        <div className="space-y-4 rounded-xl border border-ink-800 bg-ink-950/50 p-4">
          <p className="text-[14px] font-medium text-slate-700 2xl:text-[15px]">
            How the vendor&rsquo;s offer reached us
          </p>
          <Field label="Received via" htmlFor={`thread-${thread.id}-channel`} required>
            <select
              id={`thread-${thread.id}-channel`}
              value={channel}
              onChange={(event) => setChannel(event.target.value as OfferChannel)}
              className="block w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-[14px] text-white"
            >
              <option value="EMAIL">Email</option>
              <option value="PHONE">Phone</option>
              <option value="WHATSAPP">WhatsApp</option>
            </select>
          </Field>
          <Field label="Received at" htmlFor={`thread-${thread.id}-received`} required>
            <input
              id={`thread-${thread.id}-received`}
              type="datetime-local"
              value={receivedAt}
              onChange={(event) => setReceivedAt(event.target.value)}
              className="block w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-[14px] text-white"
            />
          </Field>
          <Field
            label="Vendor's quote document"
            htmlFor={`thread-${thread.id}-quote-doc`}
            required
            hint="The document the vendor sent — PDF, JPG or PNG."
            error={quoteDocError}
          >
            <input
              id={`thread-${thread.id}-quote-doc`}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png"
              className="block w-full text-[14px] text-slate-600 file:mr-3 file:rounded-md file:border file:border-ink-700 file:bg-ink-900 file:px-3 file:py-1.5 file:text-[14px] file:text-white"
              aria-invalid={quoteDocError ? true : undefined}
              onChange={(event) => {
                setQuoteDoc(event.target.files?.[0] ?? null);
                setQuoteDocError(null);
              }}
            />
          </Field>
        </div>
      ) : null}

      {needsChart ? (
        <Field
          label="Load chart"
          htmlFor={`thread-${thread.id}-${action}-chart`}
          required
          hint="This crane has no load chart on file. It is saved to the crane and used for this quote."
          error={chartError}
        >
          <input
            id={`thread-${thread.id}-${action}-chart`}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            className="block w-full text-[14px] text-slate-600 file:mr-3 file:rounded-md file:border file:border-ink-700 file:bg-ink-900 file:px-3 file:py-1.5 file:text-[14px] file:text-white"
            aria-invalid={chartError ? true : undefined}
            onChange={(event) => {
              setChart(event.target.files?.[0] ?? null);
              setChartError(null);
            }}
          />
        </Field>
      ) : null}

      <OfferPreview preview={preview} loading={previewing} error={previewError} />

      {error ? <Alert title="Offer not saved">{errorMessage(error)}</Alert> : null}

      </div>
      <div className={FORM_FOOT}>
        <button
          type="submit"
          className="btn-primary btn-gradient min-h-10 px-4 text-[15px] 2xl:text-[16px] disabled:cursor-not-allowed disabled:opacity-50"
          disabled={saving || previewing || !canPreview || !preview || counterEqual}
        >
          {saving ? <Spinner /> : null}
          {ACTION_LABELS[action]}
        </button>
        <button
          type="button"
          className="btn-secondary min-h-10 px-4 text-[15px] 2xl:text-[16px]"
          onClick={() => (dirty ? setConfirmDiscard(true) : onCancel())}
        >
          Cancel
        </button>
      </div>
      <DiscardDialog
        open={confirmDiscard}
        onKeepEditing={() => setConfirmDiscard(false)}
        onDiscard={onCancel}
      />
    </form>
  );
}

function ThreadMessageForm({
  thread,
  action,
  onCancel,
  onDone,
}: {
  thread: ThreadView;
  action: Exclude<ThreadAction, OfferAction | "accept">;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Rejecting, withdrawing, declining and closing a quote all need a recorded
  // reason — the server refuses these actions without one.
  const required = action === "reject" || action === "close" || action === "withdraw" || action === "decline";
  const dirty = reason.trim() !== "";
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const input = { expectedVersion: expectedVersionOf(thread), reason };
    try {
      if (action === "reject") await rejectThreadOffer(thread.id, input);
      else if (action === "withdraw") await withdrawThreadOffer(thread.id, input);
      else if (action === "decline") await declineThreadOffer(thread.id, input);
      else await closeThreadOffer(thread.id, input);
      onDone();
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className={FORM_SHELL}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className={FORM_HEAD}>
        <h3 className="text-[16px] font-medium 2xl:text-[17px] text-white">{ACTION_LABELS[action]}</h3>
        <CraneIdentity thread={thread} />
      </div>
      <div className={FORM_BODY}>
      <Field
        label={required ? "Reason" : "Message (optional)"}
        htmlFor={`thread-${thread.id}-${action}-reason`}
        required={required}
        error={error instanceof ApiError ? error.fieldError("reason") : undefined}
      >
        <TextArea
          id={`thread-${thread.id}-${action}-reason`}
          value={reason}
          onChange={setReason}
          rows={2}
        />
      </Field>
      {error ? <Alert title="Action not saved">{errorMessage(error)}</Alert> : null}
      </div>
      <div className={FORM_FOOT}>
        <button
          type="submit"
          className="btn-primary btn-gradient min-h-10 px-4 text-[15px] 2xl:text-[16px] disabled:opacity-50"
          disabled={saving || (required && !reason.trim())}
        >
          {saving ? <Spinner /> : null}
          {ACTION_LABELS[action]}
        </button>
        <button
          type="button"
          className="btn-secondary min-h-10 px-4 text-[15px] 2xl:text-[16px]"
          onClick={() => (dirty ? setConfirmDiscard(true) : onCancel())}
        >
          Cancel
        </button>
      </div>
      <DiscardDialog
        open={confirmDiscard}
        onKeepEditing={() => setConfirmDiscard(false)}
        onDiscard={onCancel}
      />
    </form>
  );
}

function ThreadAcceptForm({
  thread,
  actor,
  onCancel,
  onDone,
}: {
  thread: ThreadView;
  actor: Actor;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const dirty = confirmed || reason.trim() !== "";
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await acceptThreadOffer(thread.id, {
        expectedVersion: expectedVersionOf(thread),
        confirm: true,
        reason: reason || null,
      });
      onDone();
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className={FORM_SHELL}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className={FORM_HEAD}>
        <h3 className="text-[16px] font-medium 2xl:text-[17px] text-white">
          {actor === "VENDOR" ? "Accept counter" : "Accept & award"}
        </h3>
        <CraneIdentity thread={thread} />
      </div>
      <div className={FORM_BODY}>
      <p className="text-[14px] 2xl:text-[15px] leading-relaxed text-slate-500">
        {actor === "VENDOR"
          ? "Accepting confirms SML's counter. SML reviews the acceptance and makes the final award decision."
          : "Accepting this offer awards the crane and closes the other threads on this RFQ."}
      </p>
      {actor === "SML" && thread.currentOffer ? (
        // What the award commits, so SML confirms it knowingly.
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-ink-800 bg-ink-900 p-3 text-[14px]">
          <dt className="text-slate-500">Total</dt>
          <dd className="text-right font-medium text-white tabular-nums">{formatInr(thread.currentOffer.totalQuotedValue)}</dd>
          <dt className="text-slate-500">Rate</dt>
          <dd className="text-right text-white tabular-nums">
            {formatInr(thread.currentOffer.rentalRate)} / {thread.currentOffer.rateBasis === "PER_MONTH" ? "month" : "day"}
          </dd>
          {thread.rfq ? (
            <>
              <dt className="text-slate-500">Hire from</dt>
              <dd className="text-right text-white">{formatCalendarDate(thread.rfq.requiredStartDate)}</dd>
              <dt className="text-slate-500">Duration</dt>
              <dd className="text-right text-white">
                {thread.rfq.durationValue} {thread.rfq.durationUnit === "MONTHS" ? "month" : "day"}
                {thread.rfq.durationValue === 1 ? "" : "s"}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <Field label="Reason (optional)" htmlFor={`thread-${thread.id}-accept-reason`}>
        <TextArea
          id={`thread-${thread.id}-accept-reason`}
          value={reason}
          onChange={setReason}
          rows={2}
        />
      </Field>
      <Checkbox
        id={`thread-${thread.id}-accept-confirm`}
        checked={confirmed}
        onChange={setConfirmed}
        label={
          actor === "VENDOR"
            ? "I confirm I accept SML's counter"
            : "I confirm this offer should be accepted and awarded"
        }
      />
      {error ? <Alert title="Offer not accepted">{errorMessage(error)}</Alert> : null}
      </div>
      <div className={FORM_FOOT}>
        <button
          type="submit"
          className="btn-primary btn-gradient min-h-10 px-4 text-[15px] 2xl:text-[16px] disabled:opacity-50"
          disabled={saving || !confirmed}
        >
          {saving ? <Spinner /> : null}
          {actor === "VENDOR" ? "Accept" : "Confirm award"}
        </button>
        <button
          type="button"
          className="btn-secondary min-h-10 px-4 text-[15px] 2xl:text-[16px]"
          onClick={() => (dirty ? setConfirmDiscard(true) : onCancel())}
        >
          Cancel
        </button>
      </div>
      <DiscardDialog
        open={confirmDiscard}
        onKeepEditing={() => setConfirmDiscard(false)}
        onDiscard={onCancel}
      />
    </form>
  );
}


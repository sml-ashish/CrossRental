import { useEffect, useMemo, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Checkbox, Field, TextArea } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { OfferFieldsForm, offerFormFrom, toOfferFields, type OfferFormValues } from "@/components/threads/offer-fields";
import { OfferPreview, WarningList } from "@/components/threads/preview";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { VENDOR_RESPONSE_COPY } from "@/lib/vendor-rfq-display";
import {
  distanceLabel,
  inr,
  needsWarningAcknowledgement,
  offerDate,
  offerPartyLabel,
  shortOfferDate,
  THREAD_STATUS_LABELS,
  threadStatusTone,
} from "@/lib/thread-display";
import {
  acceptThreadOffer,
  closeThreadOffer,
  declineThreadOffer,
  expectedVersionOf,
  postThreadOffer,
  previewThreadOffer,
  rejectThreadOffer,
  withdrawThreadOffer,
  type OfferAction,
  type OfferWarning,
  type ThreadAction,
  type ThreadDetail,
  type ThreadPreview,
  type ThreadStatus,
  type ThreadSummary,
} from "@/lib/threads";

type ThreadView = ThreadDetail["thread"];
type Actor = "SML" | "VENDOR";

const OFFER_ACTIONS: ReadonlySet<ThreadAction> = new Set([
  "send_quote",
  "update_offer",
  "counter",
  "edit_counter",
  "log_vendor_offer",
]);

const CLOSE_ACTIONS: ReadonlySet<ThreadAction> = new Set([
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
  close: "Close quote",
};

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong. Please try again.";
}

export function ThreadStatusChip({ status }: { status: ThreadStatus }) {
  return <Badge tone={threadStatusTone(status)}>{THREAD_STATUS_LABELS[status]}</Badge>;
}

/**
 * The crane under discussion. Every write form repeats the serial/registration
 * number so a vendor or SML can see exactly which machine they are pricing,
 * countering or accepting, even when several threads are open at once.
 */
function CraneIdentity({ thread }: { thread: ThreadSummary }) {
  return (
    <p className="mt-1 text-[13px] text-slate-500">
      <span className="font-mono text-slate-300">{thread.serialRegistrationNo}</span>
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
    return VENDOR_RESPONSE_COPY.counterReceived(inr(offer.totalQuotedValue));
  }
  if (thread.status === "WAITING_FOR_VENDOR") return VENDOR_RESPONSE_COPY.sendQuote;
  return "Waiting for SML to respond";
}

export function ThreadCurrentOffer({ thread }: { thread: ThreadView }) {
  const offer = thread.currentOffer;
  if (!offer) {
    return (
      <div className="rounded-xl border border-dashed border-ink-800 px-4 py-3">
        <p className="enq-label">Current offer</p>
        <p className="mt-1 text-[14px] text-slate-500">No offer on this crane yet.</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-ink-800 bg-ink-900 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="enq-label">Current offer</p>
          <p className="mt-1 text-[26px] leading-8 font-semibold text-white tabular-nums">
            ₹{inr(offer.totalQuotedValue)}
          </p>
          <p className="mt-1 text-[13px] text-slate-500">
            {offerPartyLabel(offer.offeredBy, offer.onBehalfOfVendor)} · {offerDate(offer.submittedAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">v{offer.version}</Badge>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-ink-800 bg-ink-800 sm:grid-cols-4">
        <OfferFact label="Rate" value={`₹${inr(offer.rentalRate)}`} />
        <OfferFact
          label="Rate basis"
          value={offer.rateBasis === "PER_DAY" ? "Per day" : offer.rateBasis === "PER_MONTH" ? "Per month" : "Lump sum"}
        />
        <OfferFact
          label="Tax basis"
          value={offer.taxBasis === "INCLUSIVE_OF_GST" ? "Inclusive of GST" : "Exclusive of GST"}
        />
        <OfferFact label="Valid until" value={shortOfferDate(offer.validityDate)} />
        <OfferFact label="Mobilisation" value={`₹${inr(offer.mobilisationCharges)}`} />
        <OfferFact label="Demobilisation" value={`₹${inr(offer.demobilisationCharges)}`} />
        <OfferFact label="Distance" value={distanceLabel(offer.distanceToSiteKm)} />
        <OfferFact label="Availability" value={offer.availabilityConfirmed ? "Confirmed" : "Not confirmed"} />
      </div>
      {offer.message ? (
        <p className="mt-3 text-[14px] leading-relaxed text-slate-300">{offer.message}</p>
      ) : null}
      {offer.deviationText ? (
        <p className="mt-2 text-[13px] leading-relaxed text-slate-500">
          Deviations: {offer.deviationText}
        </p>
      ) : null}
      {offer.calculationNote ? (
        <p className="mt-2 text-[13px] leading-relaxed text-slate-500">{offer.calculationNote}</p>
      ) : null}
      <div className="mt-3">
        <WarningList warnings={offer.warnings} />
      </div>
    </div>
  );
}

function OfferFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-ink-900 px-3 py-2">
      <dt className="enq-label">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px] text-slate-900" title={value}>
        {value}
      </dd>
    </div>
  );
}

/** Every offer in the thread, newest first. Entries are shown as offers. */
export function ThreadHistory({ thread }: { thread: ThreadView }) {
  const older = thread.offers.filter((offer) => !offer.isLatest);
  return (
    <section className="border-t border-ink-800 pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[14px] font-semibold text-white">Offer history</h3>
        <span className="text-[13px] text-slate-500">
          {thread.offers.length} offer{thread.offers.length === 1 ? "" : "s"}
        </span>
      </div>
      {older.length === 0 ? (
        <p className="mt-2 text-[13px] text-slate-500">No earlier offers yet.</p>
      ) : (
        <ol className="mt-3 space-y-3 border-l border-ink-800 pl-4">
          {older.map((offer) => (
            <li key={offer.id} className="relative">
              <span className="absolute -left-[21px] top-2 size-2 rounded-full bg-ink-700" />
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="text-[14px] font-medium text-slate-900">
                  v{offer.version} · {offerPartyLabel(offer.offeredBy, offer.onBehalfOfVendor)}
                </p>
                <p className="text-[13px] text-slate-500">{offerDate(offer.submittedAt)}</p>
              </div>
              <p className="mt-1 text-[14px] text-slate-700 tabular-nums">
                ₹{inr(offer.totalQuotedValue)}
              </p>
              {offer.message ? (
                <p className="mt-1 text-[13px] leading-relaxed text-slate-500">{offer.message}</p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * Renders only actions the thread says are allowed. Offer actions open the
 * shared form; close actions open a short reason form; accept asks for confirm.
 */
export function ThreadActionBar({
  thread,
  actor,
  onDone,
  className,
}: {
  thread: ThreadView;
  actor: Actor;
  onDone: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState<ThreadAction | null>(null);
  const actions = thread.allowedActions;
  const actionLabel = (action: ThreadAction): string =>
    action === "accept" && actor === "VENDOR" ? "Accept" : ACTION_LABELS[action];

  if (actions.length === 0) {
    return (
      <p className={cn("text-[13px] text-slate-500", className)}>
        {thread.status === "AWARDED"
          ? "This crane was awarded. Read-only."
          : thread.status === "VENDOR_ACCEPTED"
            ? "You accepted this counter. Awaiting SML's award decision."
            : "This quote is closed. Read-only."}
      </p>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex flex-wrap gap-2">
        {actions.map((action) => (
          <button
            key={action}
            type="button"
            className={cn(
              "min-h-9 px-3 py-1.5 text-[13px] font-medium transition-colors",
              action === "accept"
                ? "btn-primary"
                : CLOSE_ACTIONS.has(action)
                  ? "btn-secondary text-red-600"
                  : "btn-secondary",
            )}
            onClick={() => setOpen((current) => (current === action ? null : action))}
          >
            {actionLabel(action)}
          </button>
        ))}
      </div>

      {open && OFFER_ACTIONS.has(open) ? (
        <ThreadOfferForm
          key={open}
          thread={thread}
          action={open as OfferAction}
          actor={actor}
          onCancel={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            onDone();
          }}
        />
      ) : null}

      {open && CLOSE_ACTIONS.has(open) ? (
        <ThreadMessageForm
          key={open}
          thread={thread}
          action={open as Exclude<ThreadAction, OfferAction | "accept">}
          onCancel={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            onDone();
          }}
        />
      ) : null}

      {open === "accept" ? (
        <ThreadAcceptForm
          thread={thread}
          actor={actor}
          onCancel={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            onDone();
          }}
        />
      ) : null}
    </div>
  );
}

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
  const [values, setValues] = useState<OfferFormValues>(() =>
    offerFormFrom(thread.currentOffer),
  );
  const [preview, setPreview] = useState<ThreadPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const terms = useMemo(() => toOfferFields(values), [values]);
  const canPreview =
    Number.isFinite(terms.rentalRate) &&
    terms.rentalRate > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(terms.validityDate);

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
          setAcknowledged(false);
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

  const warnings: OfferWarning[] = preview?.warnings ?? [];
  const needsAck = needsWarningAcknowledgement(warnings);
  const isSmlCounter =
    actor === "SML" && (action === "counter" || action === "edit_counter");

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await postThreadOffer(thread.id, {
        ...terms,
        action,
        expectedVersion: expectedVersionOf(thread),
        acknowledgeWarnings: acknowledged,
        onBehalfOfVendor: action === "log_vendor_offer",
        source: action === "log_vendor_offer" ? "MANUAL" : "PORTAL",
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
      className="space-y-4 rounded-xl border border-ink-800 bg-ink-850/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h3 className="text-[14px] font-semibold text-white">{ACTION_LABELS[action]}</h3>
        <p className="mt-1 text-[13px] text-slate-500">{thread.vendorName}</p>
        <CraneIdentity thread={thread} />
      </div>

      {isSmlCounter ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] font-medium text-amber-800">
          If the vendor accepts, the quote comes back to SML for the final award decision.
        </p>
      ) : null}

      <OfferFieldsForm
        prefix={`thread-${thread.id}-${action}`}
        values={values}
        onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
        errorFor={(field) => {
          if (error instanceof ApiError) return error.fieldError(field);
          return undefined;
        }}
      />

      <OfferPreview preview={preview} loading={previewing} error={previewError} />

      {needsAck ? (
        <Checkbox
          id={`thread-${thread.id}-${action}-warnings`}
          checked={acknowledged}
          onChange={setAcknowledged}
          label="I have read the server advisories on this offer"
        />
      ) : null}

      {error ? <Alert title="Offer not saved">{errorMessage(error)}</Alert> : null}

      <div className="flex flex-wrap gap-2 border-t border-ink-800 pt-3">
        <button
          type="submit"
          className="btn-primary min-h-10 px-4 text-[14px] disabled:cursor-not-allowed disabled:opacity-50"
          disabled={saving || previewing || !canPreview || !preview || (needsAck && !acknowledged)}
        >
          {saving ? <Spinner /> : null}
          {ACTION_LABELS[action]}
        </button>
        <button type="button" className="btn-secondary min-h-10 px-4 text-[14px]" onClick={onCancel}>
          Cancel
        </button>
      </div>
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
  const required = action === "reject";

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
      className="space-y-3 rounded-xl border border-ink-800 bg-ink-850/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h3 className="text-[14px] font-semibold text-white">{ACTION_LABELS[action]}</h3>
        <p className="mt-1 text-[13px] text-slate-500">{thread.vendorName}</p>
        <CraneIdentity thread={thread} />
      </div>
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
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn-primary min-h-10 px-4 text-[14px] disabled:opacity-50"
          disabled={saving || (required && !reason.trim())}
        >
          {saving ? <Spinner /> : null}
          {ACTION_LABELS[action]}
        </button>
        <button type="button" className="btn-secondary min-h-10 px-4 text-[14px]" onClick={onCancel}>
          Cancel
        </button>
      </div>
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
      className="space-y-3 rounded-xl border border-ink-800 bg-ink-850/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h3 className="text-[14px] font-semibold text-white">
          {actor === "VENDOR" ? "Accept counter" : "Accept & award"}
        </h3>
        <p className="mt-1 text-[13px] text-slate-500">{thread.vendorName}</p>
        <CraneIdentity thread={thread} />
      </div>
      <p className="text-[13px] leading-relaxed text-slate-500">
        {actor === "VENDOR"
          ? "Accepting confirms SML's counter. SML reviews the acceptance and makes the final award decision."
          : "Accepting this offer awards the crane and closes the other threads on this RFQ."}
      </p>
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
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn-primary min-h-10 px-4 text-[14px] disabled:opacity-50"
          disabled={saving || !confirmed}
        >
          {saving ? <Spinner /> : null}
          {actor === "VENDOR" ? "Accept" : "Confirm acceptance"}
        </button>
        <button type="button" className="btn-secondary min-h-10 px-4 text-[14px]" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}


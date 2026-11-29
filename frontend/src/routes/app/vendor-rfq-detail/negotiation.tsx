import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, TextArea } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { formatDateTime } from "@/lib/format";
import {
  inr,
  latestRound,
  NEGOTIATION_STATUS_LABELS_VENDOR,
  needsWarningAcknowledgement,
  timeLeft,
} from "@/lib/negotiation-display";
import {
  previewVendorCounter,
  vendorAccept,
  vendorCounter,
  vendorDecline,
  type NegotiationPreview,
  type NegotiationThread,
} from "@/lib/negotiations";
import {
  emptyOfferForm,
  OfferFieldsForm,
  toOfferFields,
  type OfferFormValues,
} from "@/components/negotiation/offer-fields";
import { OfferPreview } from "@/components/negotiation/preview";
import { OfferComparison } from "../rfq-detail/negotiations";
import { Fact, FactGrid } from "./workspace";

/**
 * The buyer's counter-offers on this RFQ, compared side by side with your quote.
 *
 * Threads are fetched once by the page so the tab, the status strip and this
 * list can never disagree. Every dialog here writes to the server and asks the
 * page to refresh; no offer total is calculated in the browser.
 */
export function VendorNegotiations({
  threads,
  submissionDeadline,
  onDone,
}: {
  threads: NegotiationThread[];
  submissionDeadline: string;
  onDone: () => void;
}) {
  const deadlinePassed = new Date(submissionDeadline).getTime() < Date.now();

  if (threads.length === 0) return null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
        <p className="enq-label">Negotiation threads</p>
        <p className="text-[13px] text-slate-500">
          {threads.length} thread{threads.length === 1 ? "" : "s"} on this RFQ
        </p>
      </div>
      <ul className="divide-y divide-ink-800">
        {threads.map((thread) => (
          <VendorThreadCard
            key={thread.negotiationId}
            thread={thread}
            deadlinePassed={deadlinePassed}
            onDone={onDone}
          />
        ))}
      </ul>
    </div>
  );
}

function statusToneOf(status: NegotiationThread["status"]): StatusPillTone {
  switch (status) {
    case "AWAITING_VENDOR":
      return "amber";
    case "AWAITING_SML":
      return "blue";
    case "AGREED":
      return "emerald";
    default:
      return "muted";
  }
}

function VendorThreadCard({
  thread,
  deadlinePassed,
  onDone,
}: {
  thread: NegotiationThread;
  deadlinePassed: boolean;
  onDone: () => void;
}) {
  const [dialog, setDialog] = useState<"counter" | "accept" | "decline" | null>(null);
  const latest = latestRound(thread.rounds);
  const base = thread.baseQuotation;
  const awaitingVendor = thread.status === "AWAITING_VENDOR";
  const canRespond = awaitingVendor && !deadlinePassed && !thread.deadlinePassed;
  const responseDue = latest?.respondBy;
  const done = () => {
    setDialog(null);
    onDone();
  };

  return (
    <li className="py-5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[18px] font-semibold text-white">{thread.craneLabel}</h3>
            <StatusPill tone={statusToneOf(thread.status)}>
              {NEGOTIATION_STATUS_LABELS_VENDOR[thread.status]}
            </StatusPill>
            {latest?.isFinal ? <StatusPill tone="neutral">Final round</StatusPill> : null}
          </div>
          <p className="mt-1 text-[13px] text-slate-500">
            Round {thread.currentRound} of {thread.maxRounds}
          </p>
        </div>

        <FactGrid className="w-full sm:w-auto sm:min-w-[360px] lg:grid-cols-2">
          <Fact
            label="Latest offer"
            value={`₹${inr(latest?.totalQuotedValue ?? base.totalQuotedValue)}`}
            mono
          />
          <Fact label="Your quote" value={`₹${inr(base.totalQuotedValue)}`} mono />
        </FactGrid>
      </div>

      {thread.status === "AGREED" && thread.agreedQuotation ? (
        <p className="mt-3 border-l-2 border-emerald-500/70 bg-emerald-500/5 px-3 py-2 text-[14px] font-medium text-emerald-600">
          Terms agreed at ₹{inr(thread.agreedQuotation.totalQuotedValue)}.
        </p>
      ) : null}
      {["DECLINED", "EXPIRED", "CANCELLED"].includes(thread.status) ? (
        <p className="mt-3 border-l-2 border-ink-700 bg-ink-900/40 px-3 py-2 text-[14px] text-slate-500">
          {thread.closedReason ?? "This negotiation is closed."}
        </p>
      ) : null}

      <div className="mt-4">
        <OfferComparison thread={thread} viewer="vendor" />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-ink-800 pt-3">
        <p className="text-[13px] text-slate-500">
          {awaitingVendor
            ? responseDue
              ? `Respond by ${formatDateTime(responseDue)} · ${timeLeft(responseDue) ?? ""}`
              : "Your response is needed"
            : thread.status === "AWAITING_SML"
              ? "Waiting for the buyer to respond"
              : "No action needed"}
        </p>
        {canRespond ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary min-h-10 px-3 py-1.5 text-[14px]"
              onClick={() => setDialog("decline")}
            >
              Decline
            </button>
            {thread.currentRound < thread.maxRounds ? (
              <button
                type="button"
                className="btn-secondary min-h-10 px-3 py-1.5 text-[14px]"
                onClick={() => setDialog("counter")}
              >
                Counter
              </button>
            ) : null}
            <button
              type="button"
              className="btn-primary min-h-10 px-3 py-1.5 text-[14px]"
              onClick={() => setDialog("accept")}
            >
              Accept offer
            </button>
          </div>
        ) : null}
      </div>

      {dialog === "counter" ? (
        <VendorCounterDialog thread={thread} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === "accept" ? (
        <VendorAcceptDialog thread={thread} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === "decline" ? (
        <VendorDeclineDialog thread={thread} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </li>
  );
}

/** The shared dialog shell keeps negotiation actions in the same visual language. */
function NegotiationDialog({
  title,
  description,
  onClose,
  children,
  actions,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        <span className="block">
          <span className="block text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
            Offer response
          </span>
          <span className="enq-serif mt-1 block text-[22px] leading-tight font-semibold text-white">
            {title}
          </span>
        </span>
      }
      description={description}
      className="sm:max-w-[760px]"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            className="btn-secondary min-h-10 px-4 py-1.5 text-[14px]"
            onClick={onClose}
          >
            Cancel
          </button>
          {actions}
        </div>
      }
    >
      {children}
    </Dialog>
  );
}

function VendorCounterDialog({
  thread,
  onClose,
  onDone,
}: {
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const latest = latestRound(thread.rounds);
  const base = thread.baseQuotation;
  const [form, setForm] = useState<OfferFormValues>(() =>
    emptyOfferForm({
      rentalRate: String(latest?.rentalRate ?? base.rentalRate),
      rateBasis: latest?.rateBasis ?? base.rateBasis,
      mobilisationCharges: String(latest?.mobilisationCharges ?? base.mobilisationCharges),
      demobilisationCharges: String(latest?.demobilisationCharges ?? base.demobilisationCharges),
      taxBasis: latest?.taxBasis ?? base.taxBasis,
      validityDate: (latest?.validityDate ?? base.validityDate).slice(0, 10),
      availableFrom: (latest?.availableFrom ?? base.availableFrom)?.slice(0, 10) ?? "",
      deviationText: latest?.deviationText ?? base.deviationText ?? "",
    }),
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<NegotiationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const requestId = useRef(0);

  const offer = toOfferFields(form);
  const offerKey = JSON.stringify(offer);

  useEffect(() => {
    const id = ++requestId.current;
    if (!offer.rentalRate || !offer.validityDate) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    setPreviewing(true);
    const timer = window.setTimeout(() => {
      previewVendorCounter(thread.negotiationId, offer)
        .then((response) => {
          if (id !== requestId.current) return;
          setPreview(response.preview);
          setPreviewError(null);
        })
        .catch((error: Error) => {
          if (id !== requestId.current) return;
          setPreview(null);
          setPreviewError(error.message);
        })
        .finally(() => {
          if (id === requestId.current) setPreviewing(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.negotiationId, offerKey]);

  const blocking = needsWarningAcknowledgement(preview?.warnings ?? []);
  const counter = useMutation({
    mutationFn: () =>
      vendorCounter(thread.negotiationId, {
        ...offer,
        expectedVersion: thread.version,
        acknowledgeWarnings: acknowledged,
      }),
    onSuccess: onDone,
  });

  const canSubmit =
    preview !== null &&
    !previewing &&
    Boolean(offer.rentalRate) &&
    Boolean(offer.validityDate) &&
    (!blocking || acknowledged) &&
    !counter.isPending;

  return (
    <NegotiationDialog
      title="Send a counter-offer"
      description="The buyer will see these terms as your latest offer. The total is calculated by SML."
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary min-h-10 px-4 py-1.5 text-[14px]"
          disabled={!canSubmit}
          onClick={() => counter.mutate()}
        >
          {counter.isPending ? <Spinner /> : null}
          Send counter
        </button>
      }
    >
      <div className="space-y-4">
        {thread.currentRound + 1 >= thread.maxRounds ? (
          <Alert tone="error" title="Final round">
            This is the last round. After this offer the buyer can only accept or reject.
          </Alert>
        ) : null}
        <OfferFieldsForm
          prefix="vendor-counter"
          values={form}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
        />
        <OfferPreview preview={preview} loading={previewing} error={previewError} />
        {blocking ? (
          <Checkbox
            id="vendor-ack-warnings"
            checked={acknowledged}
            onChange={setAcknowledged}
            label="I have reviewed the warnings above and want to send this offer anyway."
          />
        ) : null}
        {counter.isError ? (
          <Alert title="Counter not sent">{(counter.error as Error).message}</Alert>
        ) : null}
      </div>
    </NegotiationDialog>
  );
}

function VendorAcceptDialog({
  thread,
  onClose,
  onDone,
}: {
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const latest = latestRound(thread.rounds);
  const [confirm, setConfirm] = useState(false);
  const accept = useMutation({
    mutationFn: () =>
      vendorAccept(thread.negotiationId, { expectedVersion: thread.version, confirm: true }),
    onSuccess: onDone,
  });

  return (
    <NegotiationDialog
      title="Accept this offer"
      description="The buyer confirms the award after you accept."
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary min-h-10 px-4 py-1.5 text-[14px]"
          disabled={!confirm || accept.isPending}
          onClick={() => accept.mutate()}
        >
          {accept.isPending ? <Spinner /> : null}
          Confirm acceptance
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-[15px] leading-relaxed text-slate-500">
          Accepting ₹{inr(latest?.totalQuotedValue ?? 0)} agrees these terms. The buyer then
          confirms the award.
        </p>
        <div className="border-y border-ink-800 bg-ink-900/40 px-3.5 py-3">
          <Checkbox
            id="vendor-accept-confirm"
            checked={confirm}
            onChange={setConfirm}
            label="I have checked the offer terms and want to accept them."
          />
        </div>
        {accept.isError ? (
          <Alert title="Not accepted">{(accept.error as Error).message}</Alert>
        ) : null}
      </div>
    </NegotiationDialog>
  );
}

function VendorDeclineDialog({
  thread,
  onClose,
  onDone,
}: {
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const decline = useMutation({
    mutationFn: () =>
      vendorDecline(thread.negotiationId, {
        expectedVersion: thread.version,
        reason: reason.trim() || null,
      }),
    onSuccess: onDone,
  });

  return (
    <NegotiationDialog
      title="Decline this negotiation"
      description="Your original quotation remains on the RFQ."
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary min-h-10 px-4 py-1.5 text-[14px]"
          disabled={decline.isPending}
          onClick={() => decline.mutate()}
        >
          {decline.isPending ? <Spinner /> : null}
          Decline
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-[15px] leading-relaxed text-slate-500">
          Declining ends this negotiation. Your original quotation stays on the RFQ.
        </p>
        <Field label="Reason" htmlFor="vendor-decline-reason" hint="Optional.">
          <TextArea id="vendor-decline-reason" value={reason} onChange={setReason} rows={3} />
        </Field>
        {decline.isError ? (
          <Alert title="Not declined">{(decline.error as Error).message}</Alert>
        ) : null}
      </div>
    </NegotiationDialog>
  );
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Select, TextArea, TextInput } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  needsWarningAcknowledgement,
  inr,
  latestRound,
  timeLeft,
} from "@/lib/negotiation-display";
import {
  previewSmlCounter,
  smlAccept,
  smlCounter,
  smlReject,
  logVendorOffer,
  type NegotiationPreview,
  type NegotiationRound,
  type NegotiationStatus,
  type NegotiationThread,
} from "@/lib/negotiations";
import {
  emptyOfferForm,
  OfferFieldsForm,
  toOfferFields,
  type OfferFormValues,
} from "@/components/negotiation/offer-fields";
import { OfferPreview } from "@/components/negotiation/preview";

/**
 * Counter-quote threads for one RFQ (phase 1 + 2).
 *
 * SML starts a thread from a vendor's quotation (see `CounterButton` in the
 * quotations list) and then answers each vendor offer here. Every offer is a set
 * of structured terms; the server prices it and returns the total, so this
 * screen only ever displays a computed figure.
 */
export function NegotiationsSection({
  rfqId,
  negotiations,
  loading,
  canCounter,
  closed,
  deadlinePassed,
  submissionDeadline,
  onDone,
  onStartCounter,
}: {
  rfqId: string;
  negotiations: NegotiationThread[];
  loading: boolean;
  canCounter: boolean;
  closed: boolean;
  deadlinePassed: boolean;
  submissionDeadline: string;
  onDone: () => void;
  onStartCounter: () => void;
}) {
  const open = negotiations.filter((thread) =>
    ["AWAITING_VENDOR", "AWAITING_SML", "AGREED"].includes(thread.status),
  );
  const awaiting = negotiations.filter((thread) => thread.status === "AWAITING_SML").length;
  const agreed = negotiations.filter((thread) => thread.status === "AGREED").length;

  const nearDeadline = !closed && !deadlinePassed &&
    new Date(submissionDeadline).getTime() - Date.now() < 24 * 60 * 60 * 1000;

  return (
    <div className="space-y-4">
      {nearDeadline ? (
        <Alert tone="info" title="Deadline is close">
          Counter-offers and acceptances are blocked once the submission deadline passes. Extend the
          deadline if a negotiation still needs to finish.
        </Alert>
      ) : null}

      {deadlinePassed && open.length > 0 ? (
        <Alert tone="error" title="Submission deadline passed">
          These threads can no longer be answered. Extend the deadline to resume an agreed offer or
          an open negotiation.
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-ink-800 pb-2.5">
        <p className="enq-label">Negotiation threads</p>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-500">
          <span>
            {negotiations.length} thread{negotiations.length === 1 ? "" : "s"}
          </span>
          {awaiting > 0 ? <Badge tone="blue">{awaiting} awaiting your reply</Badge> : null}
          {agreed > 0 ? <Badge tone="emerald">{agreed} agreed</Badge> : null}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-[14px] text-slate-500">
          <Spinner /> Loading negotiations…
        </div>
      ) : negotiations.length === 0 ? (
        <div className="border-y border-ink-800 py-8 text-center">
          <p className="text-[16px] font-medium text-white">No counter-offers yet</p>
          <p className="mt-1 text-[14px] text-slate-500">
            Start one from a vendor's quotation in the Quotations tab when you want to negotiate the
            price or terms.
          </p>
          {canCounter && !closed && !deadlinePassed ? (
            <button
              type="button"
              className="btn-secondary mt-4 !py-2 !text-[14px]"
              onClick={onStartCounter}
            >
              Go to quotations
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="divide-y divide-ink-800 border-b border-ink-800">
          {negotiations.map((thread) => (
            <ThreadCard
              key={thread.negotiationId}
              rfqId={rfqId}
              thread={thread}
              canCounter={canCounter}
              closed={closed}
              deadlinePassed={deadlinePassed}
              submissionDeadline={submissionDeadline}
              onDone={onDone}
            />
          ))}
        </ul>
      )}
    </div>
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
          <span className="block font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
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
            className="btn-secondary !py-2 !text-[14px]"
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

function negotiationStatusLabel(status: NegotiationStatus): string {
  switch (status) {
    case "AWAITING_VENDOR":
      return "With vendor";
    case "AWAITING_SML":
      return "Your reply needed";
    case "AGREED":
      return "Agreed";
    case "DECLINED":
      return "Declined";
    case "EXPIRED":
      return "Expired";
    case "CANCELLED":
      return "Cancelled";
  }
}

function negotiationStatusTone(status: NegotiationStatus): StatusPillTone {
  switch (status) {
    case "AWAITING_VENDOR":
      return "amber";
    case "AWAITING_SML":
      return "blue";
    case "AGREED":
      return "emerald";
    case "DECLINED":
    case "EXPIRED":
    case "CANCELLED":
      return "muted";
  }
}

function ThreadCard({
  rfqId,
  thread,
  canCounter,
  closed,
  deadlinePassed,
  submissionDeadline,
  onDone,
}: {
  rfqId: string;
  thread: NegotiationThread;
  canCounter: boolean;
  closed: boolean;
  deadlinePassed: boolean;
  submissionDeadline: string;
  onDone: () => void;
}) {
  const [dialog, setDialog] = useState<"counter" | "accept" | "reject" | "log" | null>(null);
  const latest = latestRound(thread.rounds);
  const base = thread.baseQuotation;
  const awaitingSml = thread.status === "AWAITING_SML";

  const blockedReason = closed
    ? "This negotiation is closed."
    : deadlinePassed
      ? "The submission deadline has passed. Extend it to respond."
      : thread.deadlinePassed
        ? "This negotiation has expired."
        : null;
  const canRespond = canCounter && !blockedReason;

  const currentTotal = latest?.totalQuotedValue ?? base.totalQuotedValue;
  const saving = base.totalQuotedValue - currentTotal;
  const responseDue = latest?.respondBy;
  const warnings = latest?.warnings ?? [];

  const lastVendor = thread.rounds.filter((round) => round.offeredBy === "VENDOR").at(-1);
  const lastSml = thread.rounds.filter((round) => round.offeredBy === "SML").at(-1);
  const gap =
    lastVendor && lastSml
      ? Math.abs(lastVendor.totalQuotedValue - lastSml.totalQuotedValue)
      : null;

  const terms = latest ?? {
    rentalRate: base.rentalRate,
    rateBasis: base.rateBasis,
    taxBasis: base.taxBasis,
    validityDate: base.validityDate,
    availableFrom: base.availableFrom,
    mobilisationCharges: base.mobilisationCharges,
    demobilisationCharges: base.demobilisationCharges,
  };

  const prompt = !canCounter
    ? "Your account cannot negotiate."
    : blockedReason
      ? blockedReason
      : awaitingSml
        ? responseDue
          ? `Their latest offer needs your decision · Respond by ${formatDateTime(responseDue)} · ${timeLeft(responseDue) ?? ""}`
          : "Their latest offer needs your decision."
        : thread.status === "AWAITING_VENDOR"
          ? "Waiting for the vendor. Log an offer here if they sent it by phone, WhatsApp or email."
          : thread.status === "AGREED"
            ? "Terms agreed. Award the agreed version from the Quotations tab to confirm."
            : thread.closedReason ?? "No action needed.";

  return (
    <li className="py-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[18px] font-semibold text-white">
              {thread.vendorName ?? "Vendor"}
            </h3>
            <StatusPill tone={negotiationStatusTone(thread.status)}>
              {negotiationStatusLabel(thread.status)}
            </StatusPill>
            {latest?.isFinal ? <Badge tone="purple">Final round</Badge> : null}
          </div>
          <p className="mt-1 text-[13px] text-slate-500">
            {thread.craneLabel} · Round {thread.currentRound} of {thread.maxRounds}
          </p>
        </div>

        <dl className="text-right">
          <dt className="enq-label">Current total</dt>
          <dd className="enq-value enq-value-mono text-[24px]">{money(currentTotal)}</dd>
          <dd className="mt-0.5 text-[13px] text-slate-500">
            {saving === 0
              ? "Same as original"
              : saving > 0
                ? <span className="text-emerald-600">₹{inr(saving)} below original</span>
                : <span className="text-amber-600">₹{inr(Math.abs(saving))} above original</span>}
          </dd>
        </dl>
      </div>

      <div className="mt-3 border-y border-ink-800 bg-ink-900/40 px-3.5 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="enq-label">Current position</p>
          <p className="text-[13px] text-slate-500">{prompt}</p>
        </div>

        <div className="mt-1.5 flex flex-wrap gap-x-6 gap-y-1 text-[14px] text-slate-500">
          <span>
            Rate <strong className="enq-value-mono text-slate-300">{money(terms.rentalRate)}</strong> /{" "}
            {offerBasis(terms.rateBasis)}
          </span>
          <span>
            GST <strong className="text-slate-300">{taxLabel(terms.taxBasis)}</strong>
          </span>
          <span>
            Valid until <strong className="text-slate-300">{formatDate(terms.validityDate)}</strong>
          </span>
          <span>
            Mobilisation <strong className="enq-value-mono text-slate-300">{money(terms.mobilisationCharges)}</strong>
          </span>
          <span>
            Demobilisation <strong className="enq-value-mono text-slate-300">{money(terms.demobilisationCharges)}</strong>
          </span>
          {gap !== null ? (
            <span>
              Last gap <strong className="enq-value-mono text-slate-300">{money(gap)}</strong>
            </span>
          ) : null}
        </div>

        {thread.status === "AGREED" && thread.agreedQuotation ? (
          <p className="mt-1.5 text-[13px] text-emerald-600">
            Agreed at ₹{inr(thread.agreedQuotation.totalQuotedValue)} · v
            {thread.agreedQuotation.version}
          </p>
        ) : null}

        {warnings.length > 0 && thread.status !== "AGREED" ? (
          <ul className="mt-1.5 space-y-0.5" role="alert">
            {warnings.map((warning) => (
              <li key={warning.code} className="text-[13px] text-amber-600">
                • {warning.message}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          {thread.status === "AWAITING_VENDOR" && canRespond ? (
            <button
              type="button"
              className="btn-secondary !py-2 !text-[14px]"
              onClick={() => setDialog("log")}
            >
              Log an offer
            </button>
          ) : null}
          {awaitingSml && canRespond ? (
            <>
              <button
                type="button"
                className="btn-secondary !py-2 !text-[14px]"
                onClick={() => setDialog("reject")}
              >
                Reject
              </button>
              <button
                type="button"
                className="btn-secondary !py-2 !text-[14px]"
                onClick={() => setDialog("counter")}
              >
                Counter
              </button>
              <button
                type="button"
                className="btn-primary !py-2 !text-[14px]"
                onClick={() => setDialog("accept")}
              >
                Accept offer
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="mt-4">
        <p className="enq-label">Offer history</p>
        <OfferComparison thread={thread} />
      </div>

      {dialog === "counter" ? (
        <CounterDialog
          rfqId={rfqId}
          thread={thread}
          submissionDeadline={submissionDeadline}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            onDone();
          }}
        />
      ) : null}
      {dialog === "accept" ? (
        <AcceptDialog
          rfqId={rfqId}
          thread={thread}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            onDone();
          }}
        />
      ) : null}
      {dialog === "reject" ? (
        <RejectDialog
          rfqId={rfqId}
          thread={thread}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            onDone();
          }}
        />
      ) : null}
      {dialog === "log" ? (
        <LogOfferDialog
          rfqId={rfqId}
          thread={thread}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            onDone();
          }}
        />
      ) : null}
    </li>
  );
}

interface OfferColumn {
  key: string;
  title: string;
  subtitle: string;
  tone: "base" | "vendor" | "sml";
  isFinal: boolean;
  open: boolean;
  total: number;
  rentalRate: number;
  rateBasis: string;
  mobilisationCharges: number;
  demobilisationCharges: number;
  taxBasis: string;
  validityDate: string;
  availableFrom: string | null;
  note: string | null;
  warnings: NegotiationRound["warnings"];
}

const TONE_DOT: Record<OfferColumn["tone"], string> = {
  base: "bg-slate-500",
  vendor: "bg-amber-500",
  sml: "bg-blue-500",
};

const money = (value: number) => `₹${inr(value)}`;

function offerBasis(basis: string): string {
  return basis.replaceAll("_", " ").toLowerCase();
}

function taxLabel(basis: string): string {
  return basis === "INCLUSIVE_OF_GST" ? "Inclusive" : "Exclusive";
}

function OfferFact({
  label,
  value,
  changed,
}: {
  label: string;
  value: ReactNode;
  changed?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="enq-label">{label}</dt>
      <dd className={cn("enq-value enq-value-mono", changed && "text-amber-600")}>{value}</dd>
    </div>
  );
}

/**
 * A chronological offer timeline: what was offered, by whom, and what changed.
 * Full terms stay one click away so the thread reads as a conversation, not a
 * spreadsheet. Totals are always server-computed.
 */
export function OfferComparison({
  thread,
  viewer = "sml",
}: {
  thread: NegotiationThread;
  viewer?: "sml" | "vendor";
}) {
  const base = thread.baseQuotation;
  const baseColumn: OfferColumn = {
    key: "base",
    title: "Original quote",
    subtitle: `Vendor · v${base.version}`,
    tone: "base",
    isFinal: false,
    open: false,
    total: base.totalQuotedValue,
    rentalRate: base.rentalRate,
    rateBasis: base.rateBasis,
    mobilisationCharges: base.mobilisationCharges,
    demobilisationCharges: base.demobilisationCharges,
    taxBasis: base.taxBasis,
    validityDate: base.validityDate,
    availableFrom: base.availableFrom,
    note: base.deviationText,
    warnings: [],
  };

  const roundColumns: OfferColumn[] = thread.rounds.map((round): OfferColumn => ({
    key: round.roundId,
    title: `Round ${round.roundNumber}`,
    subtitle:
      round.offeredBy === "VENDOR"
        ? viewer === "vendor"
          ? "Your counter"
          : round.onBehalfOfVendor
            ? "Vendor (logged)"
            : "Vendor counter"
        : viewer === "vendor"
          ? "SML counter"
          : "Our counter",
    tone: round.offeredBy === "VENDOR" ? "vendor" : "sml",
    isFinal: round.isFinal,
    open: round.outcome === "OPEN",
    total: round.totalQuotedValue,
    rentalRate: round.rentalRate,
    rateBasis: round.rateBasis,
    mobilisationCharges: round.mobilisationCharges,
    demobilisationCharges: round.demobilisationCharges,
    taxBasis: round.taxBasis,
    validityDate: round.validityDate,
    availableFrom: round.availableFrom,
    note: round.message ?? round.deviationText,
    warnings: round.warnings,
  }));

  const columns = [baseColumn, ...roundColumns];

  return (
    <div className="mt-2">
      <ol className="border-l border-ink-800 pl-4">
        {columns.map((column, index) => {
          const previous = columns[index - 1];
          const diff = previous ? column.total - previous.total : 0;
          return (
            <li key={column.key} className="relative pb-3 last:pb-0">
              <span
                className={cn(
                  "absolute -left-[21px] top-1.5 size-2 rounded-full ring-2 ring-ink-850",
                  TONE_DOT[column.tone],
                )}
                aria-hidden
              />
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                  <p className="text-[14px] font-medium text-white">
                    {column.title}
                    <span className="font-normal text-slate-500"> · {column.subtitle}</span>
                  </p>
                  {column.open ? <Badge tone="blue">Current</Badge> : null}
                  {column.isFinal ? <Badge tone="purple">Final</Badge> : null}
                </div>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span className="enq-value enq-value-mono text-[17px]">{money(column.total)}</span>
                  {previous && diff !== 0 ? (
                    <span
                      className={cn(
                        "text-[13px] tabular-nums",
                        diff < 0 ? "text-emerald-600" : "text-amber-600",
                      )}
                    >
                      {diff < 0 ? "↓" : "↑"} {money(Math.abs(diff))}
                    </span>
                  ) : null}
                </div>
              </div>

              {column.note?.trim() ? (
                <p className="mt-0.5 text-[13px] leading-5 text-slate-500 whitespace-pre-wrap">
                  {column.note}
                </p>
              ) : null}
              {column.warnings.length > 0 ? (
                <p className="mt-0.5 text-[13px] leading-5 text-amber-600">
                  • {column.warnings.map((warning) => warning.message).join(" · ")}
                </p>
              ) : null}

              <details className="group mt-1">
                <summary className="w-fit cursor-pointer text-[13px] font-medium text-accent-400 underline-offset-2 hover:text-accent-500 hover:underline">
                  View terms
                </summary>
                <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-ink-800 pt-2 sm:grid-cols-3">
                  <OfferFact
                    label="Rate"
                    value={
                      <>
                        {money(column.rentalRate)}{" "}
                        <span className="text-[13px] font-normal text-slate-500">
                          / {offerBasis(column.rateBasis)}
                        </span>
                      </>
                    }
                    changed={Boolean(
                      previous &&
                        (column.rentalRate !== previous.rentalRate ||
                          column.rateBasis !== previous.rateBasis),
                    )}
                  />
                  <OfferFact
                    label="GST"
                    value={taxLabel(column.taxBasis)}
                    changed={Boolean(previous && column.taxBasis !== previous.taxBasis)}
                  />
                  <OfferFact
                    label="Mobilisation"
                    value={money(column.mobilisationCharges)}
                    changed={Boolean(
                      previous && column.mobilisationCharges !== previous.mobilisationCharges,
                    )}
                  />
                  <OfferFact
                    label="Demobilisation"
                    value={money(column.demobilisationCharges)}
                    changed={Boolean(
                      previous && column.demobilisationCharges !== previous.demobilisationCharges,
                    )}
                  />
                  <OfferFact
                    label="Valid until"
                    value={formatDate(column.validityDate)}
                    changed={Boolean(
                      previous &&
                        column.validityDate.slice(0, 10) !== previous.validityDate.slice(0, 10),
                    )}
                  />
                  <OfferFact
                    label="Available from"
                    value={column.availableFrom ? formatDate(column.availableFrom) : "—"}
                    changed={Boolean(
                      previous && (column.availableFrom ?? "") !== (previous.availableFrom ?? ""),
                    )}
                  />
                </dl>
              </details>
            </li>
          );
        })}
      </ol>

      <p className="mt-2 text-[13px] text-slate-500">
        {viewer === "vendor"
          ? "Blue: SML counters · Amber: your offers · ↓ lower · ↑ higher"
          : "Blue: our counters · Amber: vendor offers · ↓ lower · ↑ higher"}
      </p>
    </div>
  );
}

// --- counter dialog ---------------------------------------------------------

function toDateTimeLocal(value: number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultRespondBy(rfqDeadline: string): string {
  const now = Date.now();
  const twoDays = now + 2 * 24 * 60 * 60 * 1000;
  const cap = new Date(rfqDeadline).getTime();
  const capped = Number.isFinite(cap) ? Math.min(twoDays, cap - 60_000) : twoDays;
  return toDateTimeLocal(Math.max(now + 60_000, capped));
}

/**
 * A counter is a new offer, so its validity must cover the response window.
 * Inheriting a short-lived vendor quote here used to produce an offer that was
 * already expired by the time the vendor opened it.
 */
function counterValidityDate(preferred: string, rfqDeadline: string): string {
  const preferredDay = preferred.slice(0, 10);
  const deadlineDay = rfqDeadline.slice(0, 10);
  return preferredDay > deadlineDay ? preferredDay : deadlineDay;
}

function respondByInFuture(value: string): boolean {
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time > Date.now();
}

function CounterDialog({
  rfqId,
  thread,
  submissionDeadline,
  onClose,
  onDone,
}: {
  rfqId: string;
  thread: NegotiationThread;
  submissionDeadline: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const latest = latestRound(thread.rounds) ?? null;
  const base = thread.baseQuotation;
  const [form, setForm] = useState<OfferFormValues>(() =>
    emptyOfferForm({
      rentalRate: String(latest?.rentalRate ?? base.rentalRate),
      rateBasis: latest?.rateBasis ?? base.rateBasis,
      mobilisationCharges: String(latest?.mobilisationCharges ?? base.mobilisationCharges),
      demobilisationCharges: String(latest?.demobilisationCharges ?? base.demobilisationCharges),
      taxBasis: latest?.taxBasis ?? base.taxBasis,
      validityDate: counterValidityDate(
        (latest?.validityDate ?? base.validityDate).slice(0, 10),
        submissionDeadline,
      ),
      availableFrom: (latest?.availableFrom ?? base.availableFrom)?.slice(0, 10) ?? "",
      deviationText: latest?.deviationText ?? base.deviationText ?? "",
    }),
  );
  const [respondBy, setRespondBy] = useState(() => defaultRespondBy(submissionDeadline));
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
      previewSmlCounter(rfqId, base.quotationId, offer)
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
    // offerKey captures every field of the offer without retriggering on object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rfqId, base.quotationId, offerKey]);

  const warnings = preview?.warnings ?? [];
  const blocking = needsWarningAcknowledgement(warnings);

  const counter = useMutation({
    mutationFn: () =>
      smlCounter(rfqId, base.quotationId, {
        ...offer,
        expectedVersion: thread.version,
        acknowledgeWarnings: acknowledged,
        respondBy: new Date(respondBy).toISOString(),
      }),
    onSuccess: onDone,
  });

  const canSubmit =
    preview !== null &&
    !previewing &&
    Boolean(offer.rentalRate) &&
    Boolean(offer.validityDate) &&
    respondByInFuture(respondBy) &&
    (!blocking || acknowledged) &&
    !counter.isPending;

  const isFinalRound = thread.currentRound + 1 >= thread.maxRounds;

  return (
    <NegotiationDialog
      title={`Counter to ${thread.vendorName ?? "vendor"}`}
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary !py-2 !text-[14px]"
          disabled={!canSubmit}
          onClick={() => counter.mutate()}
        >
          {counter.isPending ? <Spinner /> : null}
          Send counter
        </button>
      }
    >
      <div className="space-y-4">
        {isFinalRound ? (
          <Alert tone="error" title="Final round">
            Round {thread.maxRounds} is the last round. After this offer the thread can only be
            accepted or rejected.
          </Alert>
        ) : null}

        <OfferFieldsForm
          prefix="sml-counter"
          values={form}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
          availabilityLabel="This offer confirms the crane is available for the full duration"
        />

        <Field
          label="Vendor must respond by"
          htmlFor="sml-respond-by"
          required
          hint="Choose a future time. Capped automatically at the RFQ deadline and the offer validity."
        >
          <TextInput
            id="sml-respond-by"
            type="datetime-local"
            min={toDateTimeLocal(Date.now())}
            value={respondBy}
            onChange={setRespondBy}
          />
        </Field>

        <OfferPreview preview={preview} loading={previewing} error={previewError} />

        {blocking ? (
          <Checkbox
            id="sml-ack-warnings"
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

// --- counter from a quotation (starts a new thread) -------------------------

/**
 * A button placed on each vendor quotation that starts (or continues) a
 * negotiation thread. The dialog owns its preview and submission.
 */
export function CounterButton({
  rfqId,
  quotation,
  submissionDeadline,
  disabled,
  disabledReason = "Only the latest submitted quotation can be countered",
  onBlocked,
  onDone,
}: {
  rfqId: string;
  quotation: {
    quotationId: string;
    vendorName: string;
    rentalRate: number;
    rateBasis: string;
    mobilisationCharges: number;
    demobilisationCharges: number;
    taxBasis: string;
    validityDate: string;
  };
  submissionDeadline: string;
  disabled?: boolean;
  disabledReason?: string;
  onBlocked?: (reason: string) => void;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const blockedReason = disabled ? disabledReason : null;
  return (
    <>
      <button
        type="button"
        className={cn(
          "btn-secondary px-3 py-2 text-[15px]",
          blockedReason && "cursor-not-allowed opacity-50",
        )}
        aria-disabled={Boolean(blockedReason)}
        title={blockedReason ? `Blocked — ${blockedReason}` : undefined}
        onClick={() => {
          if (blockedReason) {
            onBlocked?.(blockedReason);
            return;
          }
          setOpen(true);
        }}
      >
        Counter
      </button>
      {open ? (
        <CounterFromQuoteDialog
          rfqId={rfqId}
          quotation={quotation}
          submissionDeadline={submissionDeadline}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      ) : null}
    </>
  );
}

function CounterFromQuoteDialog({
  rfqId,
  quotation,
  submissionDeadline,
  onClose,
  onDone,
}: {
  rfqId: string;
  quotation: {
    quotationId: string;
    vendorName: string;
    rentalRate: number;
    rateBasis: string;
    mobilisationCharges: number;
    demobilisationCharges: number;
    taxBasis: string;
    validityDate: string;
  };
  submissionDeadline: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [form, setForm] = useState<OfferFormValues>(() =>
    emptyOfferForm({
      rentalRate: String(quotation.rentalRate),
      rateBasis: quotation.rateBasis,
      mobilisationCharges: String(quotation.mobilisationCharges),
      demobilisationCharges: String(quotation.demobilisationCharges),
      taxBasis: quotation.taxBasis,
      validityDate: counterValidityDate(quotation.validityDate.slice(0, 10), submissionDeadline),
    }),
  );
  const [respondBy, setRespondBy] = useState(() => defaultRespondBy(submissionDeadline));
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
      return;
    }
    setPreviewing(true);
    const timer = window.setTimeout(() => {
      previewSmlCounter(rfqId, quotation.quotationId, offer)
        .then((response) => {
          if (id === requestId.current) {
            setPreview(response.preview);
            setPreviewError(null);
          }
        })
        .catch((error: Error) => {
          if (id === requestId.current) {
            setPreview(null);
            setPreviewError(error.message);
          }
        })
        .finally(() => {
          if (id === requestId.current) setPreviewing(false);
        });
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rfqId, quotation.quotationId, offerKey]);

  const blocking = needsWarningAcknowledgement(preview?.warnings ?? []);
  const counter = useMutation({
    mutationFn: () =>
      smlCounter(rfqId, quotation.quotationId, {
        ...offer,
        expectedVersion: 0,
        acknowledgeWarnings: acknowledged,
        respondBy: new Date(respondBy).toISOString(),
      }),
    onSuccess: onDone,
  });

  const canSubmit =
    preview !== null &&
    !previewing &&
    Boolean(offer.rentalRate) &&
    Boolean(offer.validityDate) &&
    respondByInFuture(respondBy) &&
    (!blocking || acknowledged) &&
    !counter.isPending;

  return (
    <NegotiationDialog
      title={`Counter to ${quotation.vendorName}`}
      description="Offer new terms instead of accepting this quotation outright."
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary !py-2 !text-[14px]"
          disabled={!canSubmit}
          onClick={() => counter.mutate()}
        >
          {counter.isPending ? <Spinner /> : null}
          Send counter
        </button>
      }
    >
      <div className="space-y-4">
        <OfferFieldsForm
          prefix="sml-new-counter"
          values={form}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
          availabilityLabel="This offer confirms the crane is available for the full duration"
        />
        <Field
          label="Vendor must respond by"
          htmlFor="sml-new-respond-by"
          required
          hint="Choose a future time. Capped automatically at the RFQ deadline and the offer validity."
        >
          <TextInput
            id="sml-new-respond-by"
            type="datetime-local"
            min={toDateTimeLocal(Date.now())}
            value={respondBy}
            onChange={setRespondBy}
          />
        </Field>
        <OfferPreview preview={preview} loading={previewing} error={previewError} />
        {blocking ? (
          <Checkbox
            id="sml-new-ack"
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

// --- accept / reject / log dialogs ------------------------------------------

function AcceptDialog({
  rfqId,
  thread,
  onClose,
  onDone,
}: {
  rfqId: string;
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const latest = latestRound(thread.rounds);
  const [confirm, setConfirm] = useState(false);
  const accept = useMutation({
    mutationFn: () =>
      smlAccept(rfqId, thread.negotiationId, {
        expectedVersion: thread.version,
        confirm: true,
      }),
    onSuccess: onDone,
  });

  return (
    <NegotiationDialog
      title="Accept this offer"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary !py-2 !text-[14px]"
          disabled={!confirm || accept.isPending}
          onClick={() => accept.mutate()}
        >
          {accept.isPending ? <Spinner /> : null}
          Confirm acceptance
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-[14px] text-slate-500">
          Accepting ₹{inr(latest?.totalQuotedValue ?? 0)} creates an agreed quotation version. It does
          not award the work — award it from the Quotations tab afterwards.
        </p>
        <Checkbox
          id="sml-accept-confirm"
          checked={confirm}
          onChange={setConfirm}
          label="I have checked the offer terms and want to accept them."
        />
        {accept.isError ? <Alert title="Not accepted">{(accept.error as Error).message}</Alert> : null}
      </div>
    </NegotiationDialog>
  );
}

function RejectDialog({
  rfqId,
  thread,
  onClose,
  onDone,
}: {
  rfqId: string;
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const reject = useMutation({
    mutationFn: () =>
      smlReject(rfqId, thread.negotiationId, {
        expectedVersion: thread.version,
        reason,
      }),
    onSuccess: onDone,
  });

  return (
    <NegotiationDialog
      title="Reject this counter"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary !py-2 !text-[14px]"
          disabled={!reason.trim() || reject.isPending}
          onClick={() => reject.mutate()}
        >
          {reject.isPending ? <Spinner /> : null}
          Reject counter
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-[14px] text-slate-500">
          Rejecting ends this negotiation. The vendor's original quotation stays on the RFQ.
        </p>
        <Field label="Reason" htmlFor="sml-reject-reason" required>
          <TextArea
            id="sml-reject-reason"
            value={reason}
            onChange={setReason}
            rows={3}
            placeholder="Why this counter cannot be accepted"
          />
        </Field>
        {reject.isError ? <Alert title="Not rejected">{(reject.error as Error).message}</Alert> : null}
      </div>
    </NegotiationDialog>
  );
}

function LogOfferDialog({
  rfqId,
  thread,
  onClose,
  onDone,
}: {
  rfqId: string;
  thread: NegotiationThread;
  onClose: () => void;
  onDone: () => void;
}) {
  const base = thread.baseQuotation;
  const [form, setForm] = useState<OfferFormValues>(() =>
    emptyOfferForm({
      rentalRate: String(base.rentalRate),
      rateBasis: base.rateBasis,
      mobilisationCharges: String(base.mobilisationCharges),
      demobilisationCharges: String(base.demobilisationCharges),
      taxBasis: base.taxBasis,
      validityDate: base.validityDate.slice(0, 10),
    }),
  );
  const [channel, setChannel] = useState("PHONE");
  const [note, setNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<NegotiationPreview | null>(null);
  const requestId = useRef(0);
  const offer = toOfferFields(form);
  const offerKey = JSON.stringify(offer);

  useEffect(() => {
    const id = ++requestId.current;
    if (!offer.rentalRate || !offer.validityDate) return;
    previewSmlCounter(rfqId, base.quotationId, offer)
      .then((response) => {
        if (id === requestId.current) setPreview(response.preview);
      })
      .catch(() => {
        if (id === requestId.current) setPreview(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rfqId, base.quotationId, offerKey]);

  const blocking = needsWarningAcknowledgement(preview?.warnings ?? []);
  const log = useMutation({
    mutationFn: () =>
      logVendorOffer(rfqId, thread.negotiationId, {
        ...offer,
        channel: channel as "PHONE" | "EMAIL" | "WHATSAPP" | "PORTAL",
        note,
        expectedVersion: thread.version,
        acknowledgeWarnings: acknowledged,
      }),
    onSuccess: onDone,
  });

  return (
    <NegotiationDialog
      title="Log an offer received offline"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn-primary !py-2 !text-[14px]"
          disabled={
            !preview || !offer.rentalRate || !note.trim() || (blocking && !acknowledged) || log.isPending
          }
          onClick={() => log.mutate()}
        >
          {log.isPending ? <Spinner /> : null}
          Log offer
        </button>
      }
    >
      <div className="space-y-4">
        <p className="text-[14px] text-slate-500">
          Record an offer the vendor sent by phone, WhatsApp or email. SML can then respond to it in
          this thread.
        </p>
        <OfferFieldsForm
          prefix="sml-log"
          values={form}
          onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
          availabilityLabel="The vendor confirmed the crane is available for the full duration"
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Channel" htmlFor="sml-log-channel" required>
            <Select
              id="sml-log-channel"
              value={channel}
              onChange={setChannel}
              options={[
                { value: "PHONE", label: "Phone" },
                { value: "WHATSAPP", label: "WhatsApp" },
                { value: "EMAIL", label: "Email" },
                { value: "PORTAL", label: "Portal" },
              ]}
            />
          </Field>
          <Field label="Note" htmlFor="sml-log-note" required>
            <TextInput id="sml-log-note" value={note} onChange={setNote} />
          </Field>
        </div>
        <OfferPreview preview={preview} loading={false} />
        {blocking ? (
          <Checkbox
            id="sml-log-ack"
            checked={acknowledged}
            onChange={setAcknowledged}
            label="I have reviewed the warnings above and want to log this offer anyway."
          />
        ) : null}
        {log.isError ? (
          <Alert title="Not logged">{(log.error as Error).message}</Alert>
        ) : null}
      </div>
    </NegotiationDialog>
  );
}

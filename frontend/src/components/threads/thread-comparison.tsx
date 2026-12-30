import { craneStatusLabel } from "@/lib/craneStatus";
import { formatCapacityT, formatInr } from "@/lib/format";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Plus } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/data-table";
import { Spinner } from "@/components/ui/spinner";
import {
  CLOSE_ACTIONS,
  OFFER_ACTIONS,
  ThreadActionButtons,
  ThreadActionForm,
  ThreadCurrentOffer,
  ThreadHistory,
  ThreadStatusChip,
} from "@/components/threads/thread-offer-form";
import {
  distanceLabel,
  offerPartyLabel,
  shortOfferDate,
} from "@/lib/thread-display";
import {
  getThread,
  listQuoteCranes,
  listRfqThreads,
  startRfqThread,
  type QuoteCrane,
  type ThreadAction,
  type TaxBasis,
  type ThreadSummary,
} from "@/lib/threads";
import { CraneCode, craneCodeText } from "@/components/ui/crane-code";

const TAX_LABELS: Record<TaxBasis, string> = {
  INCLUSIVE_OF_GST: "Incl. GST",
  EXCLUSIVE_OF_GST: "Excl. GST",
};

export type ThreadActor = "SML" | "VENDOR";

/** Every fixed word on this surface lives here. Counts and offers stay server-owned. */
const QUOTATIONS_COPY = {
  loading: "Loading quotations…",
  loadError: "Could not load quotations.",
  of: " of ",
  quotedSuffix: (count: number) =>
    `crane quote${count === 1 ? "" : "s"} with an offer`,
  emptyTitle: "No quotations yet",
  emptyBody: "Crane quotes appear here as vendors quote each crane.",
  emptyVendorTitle: "Nothing to quote yet",
  emptyVendorBody: "SML has not sent this RFQ with crane candidates yet.",
  emptyVendorOpenTitle: "No crane quotes yet",
  emptyVendorOpenBody:
    "Quote a crane SML tagged below, or pick another crane from your fleet.",
  columns: {
    vendor: "Vendor",
    crane: "Crane",
    currentTotal: "Current total",
    offeredBy: "Offered by",
    status: "Status",
    lastActivity: "Last activity",
    distance: "Distance",
  },
  loadingThread: "Loading this crane quote…",
  close: "Close",
  openLabel: "Open this crane quote",
  addQuote: "Quote another crane",
  addTitle: "Quote another crane",
  addDescription:
    "Pick a crane from your fleet to start a new quote. Cranes of a different type than the RFQ require are disabled.",
  addCrane: "Crane",
  addPlaceholder: "Select a crane",
  addLoading: "Loading cranes…",
  addEmpty: "Every active crane in your fleet is already in this RFQ.",
  addAction: "Start quote",
  addError: "Could not start this crane quote.",
} as const;

function basisLabel(thread: ThreadSummary): string {
  const offer = thread.currentOffer;
  if (!offer) return "—";
  // The figure above is the hire total, so the caption names the rate it came
  // from ("₹4,00,000 / month") rather than reading as "total per month".
  const unit = offer.rateBasis === "PER_MONTH" ? "month" : "day";
  return `Total · ${formatInr(offer.rentalRate)} / ${unit} · ${TAX_LABELS[offer.taxBasis]}`;
}

/**
 * The one comparison surface, read by both audiences.
 *
 * Every row is a server-owned thread; totals, authors, statuses and actions are
 * read from the API, never recomputed here. SML sees every vendor's thread and
 * awards; a vendor sees only its own and can answer or accept. The dialog is the
 * same, so the words and buttons cannot drift between the two portals.
 */
export function ThreadComparisonSection({
  rfqId,
  actor,
  initialThreadId,
  onDone,
  renderBeforeOffer,
  canQuoteAnother = false,
}: {
  rfqId: string;
  actor: ThreadActor;
  /** A thread linked from a notification email opens without another click. */
  initialThreadId?: string;
  onDone: () => void;
  /** Vendor-only: the first-quote location check sits above the offer. */
  renderBeforeOffer?: (thread: ThreadSummary) => ReactNode;
  /** Vendor-only: the RFQ is still open for a crane the vendor chose itself. */
  canQuoteAnother?: boolean;
}) {
  const [activeThread, setActiveThread] = useState<ThreadSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const openedLinkedThread = useRef(false);
  const threads = useQuery({
    queryKey: ["rfq-threads", rfqId],
    queryFn: () => listRfqThreads(rfqId),
  });

  useEffect(() => {
    if (!initialThreadId || openedLinkedThread.current) return;
    const linked = threads.data?.threads.find((thread) => thread.id === initialThreadId);
    if (linked) {
      openedLinkedThread.current = true;
      setActiveThread(linked);
    }
  }, [initialThreadId, threads.data]);

  if (threads.isLoading) {
    return (
      <div className="flex items-center gap-2 py-6 text-[14px] 2xl:text-[15px] text-slate-500">
        <Spinner /> {QUOTATIONS_COPY.loading}
      </div>
    );
  }
  if (threads.error || !threads.data) {
    return (
      <p className="py-6 text-[15px] 2xl:text-[16px] text-red-600">
        {(threads.error as Error)?.message ?? QUOTATIONS_COPY.loadError}
      </p>
    );
  }

  const { threads: all, quotedCount, threadCount } = threads.data;
  const isSml = actor === "SML";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 pb-3">
        <p className="text-[15px] 2xl:text-[16px] text-slate-500">
          <span className="tabular-nums font-medium text-white">{quotedCount}</span>
          {QUOTATIONS_COPY.of}
          <span className="tabular-nums font-medium text-white">{threadCount}</span>{" "}
          {QUOTATIONS_COPY.quotedSuffix(threadCount)}
        </p>
        {!isSml && canQuoteAnother ? (
          <button
            type="button"
            className="btn-secondary inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-[14px] 2xl:text-[15px]"
            onClick={() => setAdding(true)}
          >
            <Plus className="size-3.5" aria-hidden />
            {QUOTATIONS_COPY.addQuote}
          </button>
        ) : null}
      </div>

      {all.length === 0 ? (
        <div className="border-y border-ink-800 py-8 text-center">
          <p className="text-[16px] 2xl:text-[17px] font-medium text-white">
            {isSml
              ? QUOTATIONS_COPY.emptyTitle
              : canQuoteAnother
                ? QUOTATIONS_COPY.emptyVendorOpenTitle
                : QUOTATIONS_COPY.emptyVendorTitle}
          </p>
          <p className="mt-1 text-[14px] 2xl:text-[15px] text-slate-500">
            {isSml
              ? QUOTATIONS_COPY.emptyBody
              : canQuoteAnother
                ? QUOTATIONS_COPY.emptyVendorOpenBody
                : QUOTATIONS_COPY.emptyVendorBody}
          </p>
        </div>
      ) : (
        <Table>
          <THead>
            <tr>
              {isSml ? <TH>{QUOTATIONS_COPY.columns.vendor}</TH> : null}
              <TH>{QUOTATIONS_COPY.columns.crane}</TH>
              <TH>{QUOTATIONS_COPY.columns.currentTotal}</TH>
              <TH>{QUOTATIONS_COPY.columns.offeredBy}</TH>
              <TH>{QUOTATIONS_COPY.columns.status}</TH>
              <TH>{QUOTATIONS_COPY.columns.lastActivity}</TH>
              <TH>{QUOTATIONS_COPY.columns.distance}</TH>
            </tr>
          </THead>
          <TBody>
            {all.map((thread) => (
              <TR
                key={thread.id}
                onClick={() => setActiveThread(thread)}
                ariaLabel={`${QUOTATIONS_COPY.openLabel}: ${thread.craneLabel}`}
              >
                {isSml ? (
                  <TD>
                    <button
                      type="button"
                      className="text-left font-medium text-white underline-offset-2 hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        setActiveThread(thread);
                      }}
                    >
                      {thread.vendorName}
                    </button>
                  </TD>
                ) : null}
                <TD>
                  <span className="block tabular-nums text-[15px] 2xl:text-[16px] font-medium text-white">
                    <CraneCode code={thread.craneCode} />{thread.serialRegistrationNo}
                  </span>
                  <span className="mt-0.5 block text-[14px] 2xl:text-[15px] text-slate-500">
                    {thread.craneLabel}
                  </span>
                </TD>
                <TD>
                  <span className="font-medium text-white tabular-nums">
                    {thread.currentOffer ? `${formatInr(thread.currentOffer.totalQuotedValue)}` : "—"}
                  </span>
                  <span className="mt-0.5 block text-[14px] 2xl:text-[15px] text-slate-500">
                    {basisLabel(thread)}
                  </span>
                </TD>
                <TD>
                  {thread.currentOffer
                    ? thread.currentOffer.onBehalfOfVendor
                      ? "Logged by SML"
                      : offerPartyLabel(thread.currentOffer.offeredBy, false)
                    : "—"}
                </TD>
                <TD>
                  <ThreadStatusChip
                    status={thread.status}
                    offeredBy={thread.currentOffer?.offeredBy}
                    closedReason={thread.closedReason}
                  />
                  {isSml && thread.whatsappDelivery ? (
                    <span className="mt-1 block">
                      <Badge
                        tone="red"
                        className="px-2 py-0 text-[12px]"
                        title={thread.whatsappDelivery.error ?? undefined}
                      >
                        WhatsApp {thread.whatsappDelivery.label.toLowerCase()} failed
                      </Badge>
                    </span>
                  ) : null}
                </TD>
                <TD>{shortOfferDate(thread.lastActivityAt)}</TD>
                <TD>{distanceLabel(thread.distanceToSiteKm)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      {activeThread ? (
        <ThreadDialog
          thread={activeThread}
          actor={actor}
          renderBeforeOffer={renderBeforeOffer}
          onClose={() => setActiveThread(null)}
          onDone={() => {
            void threads.refetch();
            onDone();
          }}
        />
      ) : null}

      {adding ? (
        <AddCraneDialog
          rfqId={rfqId}
          existingCraneIds={all.map((thread) => thread.craneId)}
          onClose={() => setAdding(false)}
          onStarted={(thread) => {
            setAdding(false);
            setActiveThread(thread);
            void threads.refetch();
            onDone();
          }}
        />
      ) : null}
    </div>
  );
}

function ThreadDialog({
  thread,
  actor,
  renderBeforeOffer,
  onClose,
  onDone,
}: {
  thread: ThreadSummary;
  actor: ThreadActor;
  renderBeforeOffer?: (thread: ThreadSummary) => ReactNode;
  onClose: () => void;
  onDone: () => void;
}) {
  const detail = useQuery({
    queryKey: ["thread", thread.id],
    queryFn: () => getThread(thread.id),
  });
  // The panel shows either the quote (offer + history) or one action's form,
  // never the form tucked under the history.
  const [action, setAction] = useState<ThreadAction | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const autoOpened = useRef(false);

  // A crane the vendor has not priced yet opens straight on the quote form.
  useEffect(() => {
    const loaded = detail.data?.thread;
    if (!loaded || autoOpened.current) return;
    autoOpened.current = true;
    if (actor === "VENDOR" && !loaded.currentOffer && loaded.allowedActions.includes("send_quote")) {
      setAction("send_quote");
    }
  }, [detail.data, actor]);

  useEffect(() => {
    topRef.current?.scrollIntoView({ block: "start" });
  }, [action]);

  const loaded = detail.data?.thread;
  const hasCloseActions = Boolean(
    loaded && loaded.allowedActions.some((action) => CLOSE_ACTIONS.has(action)),
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        <span className="block">
          <span className="enq-serif mt-1 block text-[22px] leading-tight font-medium 2xl:text-[24px] text-white">
            {actor === "SML" ? thread.vendorName : craneCodeText(thread.craneCode, thread.serialRegistrationNo)}
          </span>
          <span className="mt-1 block text-[14px] 2xl:text-[15px] font-normal text-slate-500">
            {actor === "SML" ? (
              <>
                <span className="tabular-nums text-slate-700"><CraneCode code={thread.craneCode} />{thread.serialRegistrationNo}</span>
                <span className="mx-1">·</span>
                {thread.craneLabel}
              </>
            ) : (
              thread.craneLabel
            )}
          </span>
        </span>
      }
      // A side panel rather than a centred modal: the quote list stays in view
      // on the left, and the offer, history and reply read top to bottom.
      viewportClassName="sm:items-stretch sm:justify-end sm:p-0"
      className="transition-transform duration-200 ease-out data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full motion-reduce:transition-none sm:h-[100dvh] sm:max-h-[100dvh] sm:max-w-[760px] sm:rounded-none sm:border-0 sm:border-l 2xl:max-w-[840px]"
      footer={
        // One way out of the panel: while a form is open its own Cancel /
        // Submit take over, so the footer (and its Close) stays out of the way.
        loaded && !action ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ThreadActionButtons thread={loaded} actor={actor} onPick={setAction} closeActions="none" />
            <button type="button" className="btn-secondary !py-2 !text-[15px] 2xl:text-[16px]" onClick={onClose}>
              {QUOTATIONS_COPY.close}
            </button>
          </div>
        ) : undefined
      }
    >
      <div ref={topRef} className="scroll-mt-4" />
      {loaded && actor === "SML" && loaded.whatsappDelivery ? (
        <div className="mb-4">
          <Alert
            tone="error"
            title={`WhatsApp ${loaded.whatsappDelivery.label.toLowerCase()} notification failed`}
          >
            {loaded.whatsappDelivery.error ? <p>{loaded.whatsappDelivery.error}</p> : null}
            <p className="mt-1 text-[13px]">The email notification is sent separately and is not affected.</p>
          </Alert>
        </div>
      ) : null}
      {detail.isLoading || !loaded ? (
        <div className="flex items-center gap-2 py-6 text-[14px] 2xl:text-[15px] text-slate-500">
          <Spinner /> {QUOTATIONS_COPY.loadingThread}
        </div>
      ) : detail.error ? (
        <p className="text-[15px] 2xl:text-[16px] text-red-600">{(detail.error as Error).message}</p>
      ) : action ? (
        <div className="space-y-4">
          {loaded.currentOffer ? (
            <button
              type="button"
              onClick={() => setAction(null)}
              className="inline-flex items-center gap-1 text-[14px] font-medium text-slate-600 transition-colors hover:text-white 2xl:text-[15px]"
            >
              <ArrowLeft className="size-4" aria-hidden /> Back to the offer
            </button>
          ) : null}
          {renderBeforeOffer?.(loaded)}
          <ThreadActionForm
            thread={loaded}
            actor={actor}
            action={action}
            onCancel={() => setAction(null)}
            onDone={() => {
              setAction(null);
              void detail.refetch();
              onDone();
            }}
          />
          {/* The drawer auto-opens the quote form for a crane not yet priced,
              which hides the Decline button kept with the close actions. A
              vendor who cannot quote gets the way out right inside the form. */}
          {actor === "VENDOR" && OFFER_ACTIONS.has(action) && loaded.allowedActions.includes("decline") ? (
            <button
              type="button"
              onClick={() => setAction("decline")}
              className="text-[14px] font-medium text-red-600 transition-colors hover:text-red-500 2xl:text-[15px]"
            >
              Can’t quote this crane? Decline it
            </button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-5">
          {renderBeforeOffer?.(loaded)}
          <ThreadCurrentOffer thread={loaded} actor={actor} />
          <ThreadHistory thread={loaded} />
          {loaded && !action && hasCloseActions ? (
            <div className="mt-6 border-t border-ink-800 pt-4">
              <p className="text-[13px] font-medium text-slate-500">Quote actions</p>
              <div className="mt-2">
                <ThreadActionButtons thread={loaded} actor={actor} onPick={setAction} closeActions="only" />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function craneOptionLabel(crane: QuoteCrane): string {
  const type = crane.typeOfCraneName || crane.typeOfCraneCode;
  const owner = crane.isOwn ? "" : ` · ${crane.vendorName}`;
  const base = `${craneCodeText(crane.craneCode, crane.serialRegistrationNo)} · ${type} · ${formatCapacityT(crane.capacityT)} · ${crane.currentLocation} · ${craneStatusLabel(crane.currentStatus)}${owner}`;
  // Every crane is listed (decided 2026-12-14); one that cannot be quoted yet says so.
  const blocked =
    crane.blockers.some((b) => b.code === "CRANE_TYPE_DIFFERS")
      ? " · different type, can't be quoted"
      : crane.blockers.length > 0
        ? " · update its status to quote"
        : "";
  return `${base}${blocked}`;
}

/**
 * The vendor's crane picker. Cranes SML tagged for this RFQ already have a
 * quote thread (created when the RFQ was sent) and appear in the table above,
 * so this list shows only the vendor's remaining fleet. Cranes whose type
 * differs from the RFQ requirement are disabled — they can never be quoted.
 */
function AddCraneDialog({
  rfqId,
  existingCraneIds,
  onClose,
  onStarted,
}: {
  rfqId: string;
  existingCraneIds: string[];
  onClose: () => void;
  onStarted: (thread: ThreadSummary) => void;
}) {
  const [craneId, setCraneId] = useState("");
  const fleet = useQuery({
    queryKey: ["rfq-quote-cranes", rfqId],
    queryFn: () => listQuoteCranes(rfqId),
  });
  const start = useMutation({
    mutationFn: () => startRfqThread(rfqId, craneId),
    onSuccess: (data) => onStarted(data.thread),
  });

  const candidates = (fleet.data?.cranes ?? []).filter(
    (crane) => !existingCraneIds.includes(crane.id),
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        <span className="block">
          <span className="enq-serif block text-[22px] leading-tight font-medium 2xl:text-[24px] text-white">
            {QUOTATIONS_COPY.addTitle}
          </span>
          <span className="mt-1 block text-[16px] 2xl:text-[17px] leading-5 font-normal text-slate-500">
            {QUOTATIONS_COPY.addDescription}
          </span>
        </span>
      }
      className="sm:max-w-[560px]"
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!craneId || start.isPending) return;
          start.mutate();
        }}
      >
        {fleet.isLoading ? (
          <div className="flex items-center gap-2 py-4 text-[14px] 2xl:text-[15px] text-slate-500">
            <Spinner /> {QUOTATIONS_COPY.addLoading}
          </div>
        ) : candidates.length === 0 ? (
          <p className="border-y border-ink-800 py-6 text-center text-[15px] 2xl:text-[16px] text-slate-500">
            {QUOTATIONS_COPY.addEmpty}
          </p>
        ) : (
          <Field label={QUOTATIONS_COPY.addCrane} htmlFor="quote-another-crane" required>
            <Select
              id="quote-another-crane"
              value={craneId}
              onChange={setCraneId}
              options={candidates.map((crane) => ({
                value: crane.id,
                label: craneOptionLabel(crane),
                disabled: crane.blockers.some((b) => b.code === "CRANE_TYPE_DIFFERS"),
              }))}
              placeholder={QUOTATIONS_COPY.addPlaceholder}
            />
          </Field>
        )}

        {start.error ? (
          <Alert title={QUOTATIONS_COPY.addError}>
            {start.error instanceof Error ? start.error.message : QUOTATIONS_COPY.addError}
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2 border-t border-ink-800 pt-3">
          <button
            type="submit"
            className="btn-primary min-h-10 px-4 text-[15px] 2xl:text-[16px] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!craneId || start.isPending || candidates.length === 0}
          >
            {start.isPending ? <Spinner /> : null}
            {QUOTATIONS_COPY.addAction}
          </button>
          <button
            type="button"
            className="btn-secondary min-h-10 px-4 text-[15px] 2xl:text-[16px]"
            onClick={onClose}
          >
            {QUOTATIONS_COPY.close}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

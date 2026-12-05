import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, MapPin, Send } from "lucide-react";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import { useLineRecommendations } from "@/components/discovery/recommendation-panel";
import { Dialog } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "@/lib/api";
import { createRfqFromLine, type EnquiryLine } from "@/lib/enquiries";
import { sendRfq, type SendResult } from "@/lib/rfqs";
import {
  formatKm,
  orderedRecommendationCranes,
  RECOMMENDATION_COPY,
  type RecommendationCrane,
} from "@/lib/discovery";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import { craneTypeLabel } from "@/lib/format";
import { cn } from "@/lib/cn";

/**
 * Create RFQ, in two steps, from an enquiry line.
 *
 *   1. Fields: which optional line fields go to vendors (the shared field
 *      screen), plus a note.
 *   2. Cranes: the recommendation engine's best-fit cranes for the line. The
 *      cranes ticked decide the vendors: one RFQ per vendor, however many of its
 *      cranes are ticked, and those cranes are tagged on the RFQ.
 *
 * Nothing is created until the last button. If the RFQ is created but the send
 * fails, the retry reuses it instead of creating a second one.
 */
export function CreateRfqWizard({
  line,
  onClose,
}: {
  /** The line to raise from; null keeps the wizard closed. */
  line: EnquiryLine | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<"fields" | "cranes">("fields");
  const [fields, setFields] = useState<{ keys: RfqLineFieldKey[]; remark?: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rfq, setRfq] = useState<{ id: string; rfqNumber: string } | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);

  // Start over for each line the wizard is opened on.
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const lineId = line?.id ?? null;
  if (lineId !== openedFor) {
    setOpenedFor(lineId);
    setStep("fields");
    setFields(null);
    setPicked(new Set());
    setBusy(false);
    setError(null);
    setRfq(null);
    setResult(null);
  }

  const recommendations = useLineRecommendations(lineId, "technical");
  const cranes = useMemo(
    () => orderedRecommendationCranes(recommendations.data?.recommendations, "best"),
    [recommendations.data],
  );
  const chosen = cranes.filter((crane) => picked.has(crane.craneId));
  const vendorIds = [...new Set(chosen.map((crane) => crane.vendorId))];

  const lineLabel = line
    ? `Line ${line.lineNo} · ${craneTypeLabel(line.craneTypeName)}${line.capacityT !== null ? ` · ${line.capacityT} t` : ""}`
    : undefined;

  function toggle(craneId: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(craneId)) next.delete(craneId);
      else next.add(craneId);
      return next;
    });
  }

  async function send() {
    if (!line || !fields || vendorIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      let target = rfq;
      if (!target) {
        const created = await createRfqFromLine(line.id, fields.keys, fields.remark);
        target = { id: created.rfq.id, rfqNumber: created.rfq.rfqNumber };
        setRfq(target);
      }
      const sent = await sendRfq(
        target.id,
        vendorIds,
        ["EMAIL"],
        chosen.map((crane) => crane.craneId),
      );
      setResult(sent.result);
      await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send the RFQ.");
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <>
      <RfqFieldsScreen
        open={Boolean(line) && step === "fields"}
        line={line}
        eyebrow="Step 1 of 2 · Fields"
        title="Create RFQ"
        lineLabel={lineLabel}
        initialKeys={fields?.keys ?? null}
        confirmLabel="Next: choose cranes"
        onConfirm={(keys, remark) => {
          setFields({ keys, remark });
          setStep("cranes");
        }}
        onClose={close}
      />

      <Dialog
        open={Boolean(line) && step === "cranes"}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={
          <span className="block">
            <span className="block font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
              Step 2 of 2 · Cranes
            </span>
            <span className="enq-serif mt-1 block text-[22px] leading-tight font-semibold text-white">
              Create RFQ
            </span>
          </span>
        }
        description={lineLabel ? <span className="text-[14px] text-slate-500">{lineLabel}</span> : undefined}
        className="sm:h-[min(700px,86vh)] sm:max-w-[960px] sm:rounded-2xl"
        footer={
          result ? (
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={onClose} className="btn-secondary !py-2 !text-[14px]">
                Close
              </button>
              {rfq ? (
                <Link
                  to="/app/rfqs/$rfqId"
                  params={{ rfqId: rfq.id }}
                  className="btn-primary btn-gradient !py-2 !text-[14px]"
                >
                  Open {rfq.rfqNumber}
                </Link>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[14px] text-slate-500" aria-live="polite">
                {chosen.length === 0
                  ? "Tick the cranes to send this RFQ to."
                  : `${chosen.length} crane${chosen.length === 1 ? "" : "s"} from ${vendorIds.length} vendor${vendorIds.length === 1 ? "" : "s"}. Each vendor gets one email.`}
              </p>
              <div className="flex gap-2 sm:justify-end">
                <button
                  type="button"
                  onClick={() => setStep("fields")}
                  disabled={busy || Boolean(rfq)}
                  className="btn-secondary flex-1 !py-2 !text-[14px] sm:flex-none"
                >
                  <ArrowLeft className="size-4" aria-hidden />
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={busy || vendorIds.length === 0}
                  className="btn-primary btn-gradient flex-1 !py-2 !text-[14px] sm:flex-none"
                >
                  {busy ? <Spinner /> : <Send className="size-4" aria-hidden />}
                  {busy
                    ? "Sending…"
                    : rfq
                      ? "Retry sending"
                      : `Send RFQ to ${vendorIds.length} vendor${vendorIds.length === 1 ? "" : "s"}`}
                </button>
              </div>
            </div>
          )
        }
      >
        {result ? (
          <Alert
            tone={result.sent > 0 ? "success" : "error"}
            title={`${rfq?.rfqNumber ?? "RFQ"}: sent to ${result.sent} vendor${result.sent === 1 ? "" : "s"}`}
          >
            {result.sent > 0
              ? "The vendors have been emailed and can quote from their portal."
              : "No vendor could be emailed. Check the vendor contact details and retry from the RFQ."}
          </Alert>
        ) : (
          <div className="space-y-4">
            {error ? (
              <Alert title={rfq ? `${rfq.rfqNumber} was created but not sent` : "Could not send"}>{error}</Alert>
            ) : null}

            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="enq-form-section-title">Recommended cranes</h3>
              <p className="text-[13px] text-slate-500">
                {RECOMMENDATION_COPY.sorts.best.label}: {RECOMMENDATION_COPY.sorts.best.hint}
              </p>
            </div>

            {recommendations.isPending ? (
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-[76px] w-full rounded-xl" />
                ))}
              </div>
            ) : recommendations.isError ? (
              <Alert title="Recommendations could not be loaded">
                Try again in a moment, or raise the RFQ from Find cranes.
              </Alert>
            ) : cranes.length === 0 ? (
              <p className="rounded-xl border border-dashed border-ink-700 px-4 py-8 text-center text-[14px] text-slate-500">
                No crane matches this line yet. Check the crane type, capacity and dates on the line.
              </p>
            ) : (
              <ul className="space-y-2">
                {cranes.map((crane) => (
                  <CraneOption
                    key={crane.craneId}
                    crane={crane}
                    selected={picked.has(crane.craneId)}
                    disabled={busy || Boolean(rfq)}
                    onToggle={() => toggle(crane.craneId)}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}

function CraneOption({
  crane,
  selected,
  disabled,
  onToggle,
}: {
  crane: RecommendationCrane;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const km = crane.distanceKm !== null && crane.distanceKm > 0 ? `${crane.distanceApproximate ? "≈" : ""}${formatKm(crane.distanceKm)}` : null;
  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        disabled={disabled}
        onClick={onToggle}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors disabled:cursor-not-allowed",
          selected ? "border-accent-500 bg-accent-500/5" : "border-ink-800 hover:border-ink-700",
        )}
      >
        <span
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-md border",
            selected ? "border-accent-500 bg-accent-500 text-[#fff]" : "border-ink-700",
          )}
          aria-hidden
        >
          {selected ? <Check className="size-3.5" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[15px] font-semibold text-white">
              {craneTypeLabel(crane.typeOfCraneName)} · {Math.round(crane.capacityT)} t
            </span>
            {crane.belowRequiredCapacity ? (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[12px] font-medium text-amber-700">
                {RECOMMENDATION_COPY.belowCapacity}
              </span>
            ) : null}
            {!crane.availableInTime ? (
              <span className="rounded-full bg-ink-850 px-2 py-0.5 text-[12px] font-medium text-slate-600">
                Busy at start
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-[14px] text-slate-600">
            {crane.vendorName}
            <span aria-hidden> · </span>
            <span className="font-mono text-[13px]">{crane.serialRegistrationNo}</span>
            {crane.make || crane.model ? ` · ${[crane.make, crane.model].filter(Boolean).join(" ")}` : ""}
            {crane.yom ? ` · ${crane.yom}` : ""}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-[15px] font-semibold text-white tabular-nums">{km ?? "—"}</span>
          <span className="flex items-center justify-end gap-1 text-[13px] text-slate-500">
            <MapPin className="size-3" aria-hidden />
            {crane.currentLocation || crane.stateName}
          </span>
        </span>
      </button>
    </li>
  );
}

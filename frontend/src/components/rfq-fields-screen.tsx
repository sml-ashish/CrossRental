import { useId, useMemo, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import {
  RFQ_LINE_FIELD_KEYS,
  groupRfqLineFields,
  rfqLineFieldOptions,
  type RfqLineFieldKey,
} from "@/lib/rfqLineFields";
import { useRfqLineFieldSelection } from "@/components/rfq-line-field-picker";
import type { EnquiryLine } from "@/lib/enquiries";
import { Dialog } from "@/components/ui/dialog";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { craneTypeLabel, formatCalendarDate } from "@/lib/format";
import { durationLabel } from "@/lib/rfq-display";
import { cn } from "@/lib/cn";

/**
 * The "choose what goes into the RFQ" screen.
 *
 * Every path that raises an RFQ from an enquiry line opens this first. It lists
 * each field the line has filled in as a ticked checkbox (all ticked to start),
 * with a running count and Select all / Clear. It also lists which core facts
 * are always sent, so one confirmation raises the RFQ. Editing a draft opens
 * the same window, with the draft's saved selection as the starting point.
 *
 * Only the ticked keys are handed to `onConfirm`; the backend still owns the
 * allow-list and re-checks them.
 */

export interface RfqFieldsScreenProps {
  open: boolean;
  onClose: () => void;
  /**
   * The ticked field keys, in the canonical field order, and the optional
   * remark (trimmed; `undefined` when left empty).
   */
  onConfirm: (keys: RfqLineFieldKey[], remark?: string) => void;
  title: string;
  /** Small overline above the title; "RFQ details" by default. */
  eyebrow?: string;
  /** One line naming the enquiry line, shown under the title. */
  lineLabel?: string;
  /** A full line when the caller already has it; otherwise `lineId` is fetched. */
  line?: EnquiryLine | null;
  lineId?: string | null;
  /** Draft editing opens with this saved selection instead of all populated fields. */
  initialKeys?: readonly RfqLineFieldKey[] | null;
  /** Hide the note box: editing a draft changes only the field selection. */
  hideNote?: boolean;
  confirmLabel?: string;
  pendingLabel?: string;
  pending?: boolean;
  error?: string | null;
  /** Heading for `error`; defaults to "The RFQ was not created". */
  errorTitle?: string;
  /** Extra settings above the note, in the left pane (e.g. who it goes to). */
  extra?: ReactNode;
  /** Freezes every input once the RFQ exists, so a retry cannot change it. */
  locked?: boolean;
  /** Blocks the confirm button for a reason the caller owns. */
  confirmDisabled?: boolean;
  /**
   * Replaces the whole body once the RFQ has been sent, with `outcomeFooter`
   * as its footer, so the result appears in this same window.
   */
  outcome?: ReactNode;
  outcomeFooter?: ReactNode;
}

const REMARK_MAX = 1000;

/** The core facts every RFQ carries. Values are shown only when the line has them. */
function alwaysSent(line: EnquiryLine | null): Array<{ label: string; value?: string }> {
  return [
    { label: "Crane type", value: line ? craneTypeLabel(line.craneTypeName) : undefined },
    {
      label: "Capacity",
      value: line && line.capacityT !== null ? `${line.capacityT} t` : undefined,
    },
    { label: "Site" },
    {
      label: "Start date",
      value: line?.requiredStartDate ? formatCalendarDate(line.requiredStartDate) : undefined,
    },
    {
      label: "Duration",
      value:
        line && line.durationValue !== null && line.durationUnit
          ? durationLabel(line.durationValue, line.durationUnit)
          : undefined,
    },
  ];
}

export function RfqFieldsScreen({
  open,
  onClose,
  onConfirm,
  title,
  eyebrow = "RFQ details",
  lineLabel,
  line: providedLine,
  lineId,
  initialKeys,
  hideNote = false,
  confirmLabel = "Create RFQ",
  pendingLabel = "Creating…",
  pending = false,
  error = null,
  errorTitle = "The RFQ was not created",
  extra,
  locked = false,
  confirmDisabled = false,
  outcome,
  outcomeFooter,
}: RfqFieldsScreenProps) {
  // Each time the screen opens it starts from its defaults again: every field
  // ticked when raising, or the draft's saved selection when editing. The
  // session number is bumped during render (not in an effect) so the first
  // painted frame already has the fresh starting point.
  const [wasOpen, setWasOpen] = useState(open);
  const [session, setSession] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSession((value) => value + 1);
  }

  const selection = useRfqLineFieldSelection({
    lineId,
    line: providedLine,
    enabled: open,
    resetKey: String(session),
    initialKeys,
  });
  const { line, keys, toggle, reset } = selection;

  const options = useMemo(() => (line ? rfqLineFieldOptions(line) : []), [line]);
  const groups = useMemo(() => groupRfqLineFields(options), [options]);
  const total = options.length;
  const selectedSet = useMemo(() => new Set(keys), [keys]);
  const selectedCount = options.filter((field) => selectedSet.has(field.key)).length;

  const ready = selection.ready && !selection.loading && !selection.error;
  const frozen = pending || locked;
  const canConfirm = ready && !pending && !confirmDisabled;

  // Cleared with the rest of the selection each time the screen opens.
  const [remarkState, setRemarkState] = useState({ session: -1, text: "" });
  const remark = remarkState.session === session ? remarkState.text : "";
  const remarkId = useId();

  function clearAll() {
    // `toggle` is a functional update, so clearing one-by-one is safe in a batch.
    for (const key of keys) toggle(key);
  }

  function confirm() {
    if (!canConfirm) return;
    const picked = new Set(keys);
    const note = remark.trim();
    onConfirm(RFQ_LINE_FIELD_KEYS.filter((key) => picked.has(key)), note || undefined);
  }

  /** Tick or untick a whole group at once (the group header checkbox). */
  function toggleGroup(fields: Array<{ key: RfqLineFieldKey }>) {
    const allOn = fields.every((field) => selectedSet.has(field.key));
    for (const field of fields) {
      if (allOn || !selectedSet.has(field.key)) toggle(field.key);
    }
  }

  const sectionTitle = "enq-form-section-title";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title={
        <span className="block">
          <span className="block font-mono text-[13px] font-medium tracking-[0.12em] text-slate-500 uppercase">
            {eyebrow}
          </span>
          <span className="enq-serif mt-1 block text-[22px] leading-tight font-semibold text-white">
            {title}
          </span>
        </span>
      }
      description={
        lineLabel ? <span className="text-[14px] text-slate-500">{lineLabel}</span> : undefined
      }
      className="sm:h-[min(700px,86vh)] sm:max-w-[960px] sm:rounded-2xl"
      bodyClassName="!p-0 lg:!overflow-y-hidden"
      footer={
        outcome ? (
          outcomeFooter
        ) : (
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[14px] text-slate-500" aria-live="polite">
              {ready
                ? total === 0
                  ? "Only the core requirement will be sent."
                  : selectedCount === 0
                    ? "No optional fields ticked — only the core requirement will be sent."
                    : `${selectedCount} optional field${selectedCount === 1 ? "" : "s"} will be sent.`
                : ""}
            </p>
            <div className="flex gap-2 sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                disabled={pending}
                className="btn-secondary flex-1 !py-2 !text-[14px] sm:flex-none"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={!canConfirm}
                className="btn-primary flex-1 !py-2 !text-[14px] sm:flex-none"
              >
                {pending ? <Spinner /> : null}
                {pending ? pendingLabel : confirmLabel}
              </button>
            </div>
          </div>
        )
      }
    >
      {outcome ? (
        <div className="px-4 py-4 sm:px-6">{outcome}</div>
      ) : (
        /* Left rail: the RFQ's own settings. Right: the fields being copied. */
        <div className="grid lg:h-full lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="space-y-5 border-b border-ink-800 bg-ink-950 px-4 py-4 sm:px-5 lg:overflow-y-auto lg:border-r lg:border-b-0">
            {error ? <Alert title={errorTitle}>{error}</Alert> : null}

            {extra ? <div className="border-b border-ink-800 pb-4">{extra}</div> : null}

            {hideNote ? (
              <p className="text-[13px] leading-5 text-slate-500">
                Only the optional fields on the right can change. Everything else is a snapshot of
                the enquiry line.
              </p>
            ) : (
              <section aria-label="Note to vendors" className="min-w-0">
                <div className="enq-form-section-head">
                  <label htmlFor={remarkId} className={sectionTitle}>
                    Note to vendors
                  </label>
                  <span className="font-mono text-[13px] text-slate-600 tabular-nums">
                    {remark.length}/{REMARK_MAX}
                  </span>
                </div>
                <textarea
                  id={remarkId}
                  value={remark}
                  rows={3}
                  maxLength={REMARK_MAX}
                  disabled={frozen}
                  placeholder="Anything else the vendors should know"
                  onChange={(event) => setRemarkState({ session, text: event.target.value })}
                  className="field-input min-h-[80px] w-full resize-y px-3 py-2 text-[14px]"
                />
                <p className="mt-1.5 text-[14px] leading-5 text-slate-500">Shown to vendors.</p>
              </section>
            )}

            <section aria-label="Always sent" className="border-t border-ink-800 pt-4">
              <h3 className={sectionTitle}>Always sent</h3>
              <ul className="mt-2 space-y-1.5 border-t border-ink-800 pt-2">
                {alwaysSent(line).map((item) => (
                  <li key={item.label} className="flex items-start gap-2 text-[14px]">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-500" aria-hidden />
                    <span className="min-w-0 break-words text-slate-600">
                      {item.label}
                      {item.value ? <span className="text-slate-700"> · {item.value}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <section
            aria-label="Fields to send in the RFQ"
            className="min-w-0 bg-ink-900 px-4 py-4 sm:px-6 lg:overflow-y-auto"
          >
            <div className="enq-form-section-head border-b border-ink-800 pb-3">
              <h3 className={sectionTitle}>Fields to send</h3>
              {ready && total > 0 ? (
                <div className="flex items-center gap-3">
                  <span
                    className="font-mono text-[13px] text-slate-600 tabular-nums"
                    aria-live="polite"
                  >
                    {selectedCount} of {total}
                  </span>
                  <button
                    type="button"
                    onClick={reset}
                    disabled={frozen || selectedCount === total}
                    className="text-[14px] font-medium text-accent-400 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={clearAll}
                    disabled={frozen || selectedCount === 0}
                    className="text-[14px] font-medium text-accent-400 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Clear
                  </button>
                </div>
              ) : null}
            </div>

            {selection.error ? (
              <Alert title="Could not load this line">
                Check your connection and try again.
                <button
                  type="button"
                  onClick={selection.retry}
                  className="mt-1 block font-medium underline underline-offset-2"
                >
                  Retry
                </button>
              </Alert>
            ) : selection.loading ? (
              <p className="flex items-center gap-2 py-4 text-[14px] text-slate-600" role="status">
                <Spinner /> Loading the line&rsquo;s fields…
              </p>
            ) : !line ? (
              <p className="py-4 text-[14px] text-slate-600">Choose a line to see its fields.</p>
            ) : total === 0 ? (
              <p className="py-4 text-[14px] text-slate-600">
                This line has no optional fields filled in, so only the core requirement will be
                sent.
              </p>
            ) : (
              <div className="space-y-2 pt-3">
                {groups.map((group) => {
                  const groupSelected = group.fields.filter((f) => selectedSet.has(f.key)).length;
                  const allOn = groupSelected === group.fields.length;
                  return (
                    <div
                      key={group.group}
                      role="group"
                      aria-label={group.group}
                      className="border-t border-ink-800 pt-2 first:border-t-0 first:pt-0"
                    >
                      <label className="flex cursor-pointer items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={allOn}
                          ref={(el) => {
                            if (el) el.indeterminate = groupSelected > 0 && !allOn;
                          }}
                          disabled={frozen}
                          onChange={() => toggleGroup(group.fields)}
                          aria-label={`Select every field in ${group.group}`}
                          className="size-4 shrink-0 accent-accent-500"
                        />
                        <span className="text-[14px] font-medium text-white">{group.group}</span>
                        <span className="ml-auto font-mono text-[13px] text-slate-600 tabular-nums">
                          {groupSelected}/{group.fields.length}
                        </span>
                      </label>
                      <div className="mt-1 space-y-0.5 pl-6">
                        {group.fields.map((field) => {
                          const checked = selectedSet.has(field.key);
                          return (
                            <label
                              key={field.key}
                              className={cn(
                                "flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-[14px] leading-5 transition-colors hover:bg-ink-850",
                                checked && "bg-accent-500/[0.05]",
                                frozen && "cursor-not-allowed opacity-60",
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={frozen}
                                onChange={() => toggle(field.key)}
                                className="mt-0.5 size-4 shrink-0 accent-accent-500"
                              />
                              <span className="min-w-0 flex-1 break-words">
                                <span className="font-medium text-slate-800">{field.label}</span>
                                {field.value ? (
                                  <span className="ml-1.5 text-slate-600">{field.value}</span>
                                ) : null}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}

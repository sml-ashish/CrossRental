import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { FileUp, Upload, X } from "lucide-react";
import { uploadLoadChart, type Crane } from "@/lib/fleet";
import { matchChartFile } from "@/lib/chartMatch";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { CraneCode } from "@/components/ui/crane-code";

/**
 * Attaching load charts in bulk (SML for a vendor, or a vendor for its own
 * fleet when `vendorId` is left out), matched to the fleet in the
 * browser and uploaded through the existing single-chart endpoint.
 *
 * The design is deliberately a **review step, not a fire-and-forget import**:
 * file names are matched to serial numbers as a suggestion, every row can be
 * reassigned or left out, and nothing is uploaded until the user presses the
 * button. A wrong chart on the wrong crane is worse than no chart.
 *
 * There is no batch endpoint. Each selected file is a normal
 * `POST /cranes/:craneId/load-chart` call, so type validation, scoping, storage
 * layout, replacement cleanup and audit are the same code as attaching one chart
 * by hand. Three uploads run at a time and each row reports its own outcome; one
 * bad file never stops the rest.
 *
 * One chart per crane is a portal rule, not a UI preference, but one chart may
 * serve many cranes: a file can be assigned to several cranes and is uploaded once
 * for each. If two selected files point at the same crane the later one is skipped
 * for that crane rather than silently replacing the one that just uploaded.
 * Replacing an existing chart is possible but flagged in the row before the upload
 * starts.
 */

const MAX_FILES_PER_BATCH = 250;
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPTED = /\.(pdf|jpe?g|png)$/i;
const CONCURRENCY = 3;

type RowStatus = "ready" | "uploading" | "uploaded" | "partial" | "failed" | "skipped";

interface ChartRow {
  id: string;
  file: File;
  /** Every crane this chart goes to. */
  craneIds: string[];
  selected: boolean;
  status: RowStatus;
  message: string | null;
  /** How many cranes the chart reached, failed for or was skipped for, once uploaded. */
  attached: number;
  failed: number;
  skipped: number;
}

let rowSequence = 0;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function badgeFor(row: ChartRow, hasChart: boolean): { tone: BadgeTone; label: string } {
  switch (row.status) {
    case "uploading":
      return { tone: "blue", label: "Uploading" };
    case "uploaded":
      return { tone: "emerald", label: "Uploaded" };
    case "partial":
      return { tone: "amber", label: "Partly uploaded" };
    case "failed":
      return { tone: "red", label: "Failed" };
    case "skipped":
      return { tone: "amber", label: "Skipped" };
    case "ready":
      if (row.craneIds.length === 0) {
        if (row.message?.includes("cranes match this name")) {
          return { tone: "amber", label: "Ambiguous" };
        }
        if (row.message?.startsWith("Matches the deactivated")) {
          return { tone: "amber", label: "Deactivated" };
        }
        return { tone: "neutral", label: "Unmatched" };
      }
      if (!row.selected) return { tone: "neutral", label: "Excluded" };
      return hasChart
        ? { tone: "amber", label: "Will replace" }
        : { tone: "emerald", label: "Ready" };
  }
}

/**
 * The right-hand pane: every active crane as a tick box for the selected file,
 * with a search box, "select all shown" and the chosen cranes as removable chips.
 */
function CraneChooser({
  options,
  value,
  onChange,
  disabled,
}: {
  options: Crane[];
  value: string[];
  onChange: (craneIds: string[]) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const chosen = options.filter((crane) => value.includes(crane.id));
  const shown = options.filter((crane) =>
    `${crane.craneCode} ${crane.serialRegistrationNo} ${crane.make} ${crane.model} ${crane.currentLocation ?? ""}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  const allShownChosen = shown.length > 0 && shown.every((crane) => value.includes(crane.id));

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-slate-900">
            {chosen.length === 0 ? "No cranes chosen" : `${chosen.length} crane${chosen.length === 1 ? "" : "s"} chosen`}
          </p>
          {disabled || chosen.length === 0 ? null : (
            <button type="button" className="text-xs font-medium text-accent-400 hover:text-accent-500" onClick={() => onChange([])}>
              Clear all
            </button>
          )}
        </div>
        {chosen.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {chosen.map((crane) => (
              <li
                key={crane.id}
                className="inline-flex items-center gap-1 rounded-full border border-ink-700 bg-ink-850 py-1 pr-1.5 pl-2.5 text-xs text-slate-700"
              >
                <span className="font-mono"><CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}</span>
                {disabled ? null : (
                  <button
                    type="button"
                    className="rounded-full p-0.5 text-slate-400 hover:bg-ink-800 hover:text-slate-700"
                    onClick={() => toggle(crane.id)}
                    aria-label={`Remove ${crane.serialRegistrationNo}`}
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search serial, make, model or location"
          aria-label="Search cranes"
          className="field-input h-9 min-w-0 flex-1 px-2 text-sm"
        />
        {disabled ? null : (
          <button
            type="button"
            className="btn-secondary !py-1.5 !text-[13px]"
            disabled={shown.length === 0}
            onClick={() =>
              onChange(
                allShownChosen
                  ? value.filter((id) => !shown.some((crane) => crane.id === id))
                  : [...new Set([...value, ...shown.map((crane) => crane.id)])],
              )
            }
          >
            {allShownChosen ? "Unselect shown" : `Select all shown (${shown.length})`}
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-slate-500">No crane matches that search.</p>
      ) : (
        <ul className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((crane) => {
            const on = value.includes(crane.id);
            return (
              <li key={crane.id}>
                <label
                  className={cn(
                    "flex h-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-colors",
                    on ? "border-accent-500/70 bg-accent-500/5" : "border-ink-800 hover:bg-ink-850",
                    disabled && "cursor-default opacity-70",
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 rounded border-slate-300"
                    checked={on}
                    disabled={disabled}
                    onChange={() => toggle(crane.id)}
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-mono text-[13px] font-medium text-slate-900">
                      <CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}
                    </span>
                    <span className="block truncate text-xs text-slate-600">
                      {crane.make} {crane.model}
                    </span>
                    {crane.loadChart ? <span className="block text-xs text-amber-600">Already has a chart</span> : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Runs `worker` over items with a small concurrency limit, preserving order of completion. */
async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  });
  await Promise.all(runners);
}

export function BulkLoadCharts({
  vendorId,
  cranes,
}: {
  /** Left out on the vendor's own fleet page. */
  vendorId?: string;
  /** The whole fleet, unfiltered, so every file can be matched. */
  cranes: Crane[];
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ChartRow[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  const activeCranes = useMemo(
    () => cranes.filter((crane) => crane.isActive),
    [cranes],
  );
  const craneById = useMemo(
    () => new Map(activeCranes.map((crane) => [crane.id, crane])),
    [activeCranes],
  );

  const activeRow = rows.find((row) => row.id === activeId) ?? null;
  const selected = rows.filter((row) => row.status === "ready" && row.selected && row.craneIds.length > 0);
  const selectedCranes = selected.reduce((total, row) => total + row.craneIds.length, 0);
  const done = rows.filter((row) => ["uploaded", "partial", "failed", "skipped"].includes(row.status));
  const uploadedCount = rows.reduce((total, row) => total + row.attached, 0);
  const failedCount = rows.reduce((total, row) => total + row.failed, 0);
  const skippedCount = rows.reduce((total, row) => total + row.skipped, 0);

  function reset() {
    setRows([]);
    setActiveId(null);
    setAddError(null);
    setFinished(false);
    if (inputRef.current) inputRef.current.value = "";
  }

  function close() {
    if (uploading) return;
    setOpen(false);
    reset();
  }

  function addFiles(files: File[]) {
    setFinished(false);
    setAddError(null);

    const remaining = MAX_FILES_PER_BATCH - rows.length;
    if (remaining <= 0) {
      setAddError(`A batch holds at most ${MAX_FILES_PER_BATCH} files. Upload this set first.`);
      return;
    }
    const accepted = files.slice(0, remaining);
    if (files.length > remaining) {
      setAddError(
        `Only the first ${remaining} files were added — a batch holds at most ${MAX_FILES_PER_BATCH}.`,
      );
    }

    const next: ChartRow[] = accepted.map((file) => {
      rowSequence += 1;
      const id = `chart-${rowSequence}`;

      if (!ACCEPTED.test(file.name)) {
        return {
          id,
          file,
          craneIds: [],
          selected: false,
          status: "failed",
          attached: 0,
          failed: 0,
          skipped: 0,
          message: "Only PDF, JPG and PNG load charts can be attached.",
        };
      }
      if (file.size > MAX_BYTES) {
        return {
          id,
          file,
          craneIds: [],
          selected: false,
          status: "failed",
          attached: 0,
          failed: 0,
          skipped: 0,
          message: `Larger than 10 MB (${formatSize(file.size)}).`,
        };
      }

      const match = matchChartFile(file.name, cranes);
      if (match.kind === "matched") {
        const hasChart = Boolean(match.crane.loadChart);
        return {
          id,
          file,
          craneIds: [match.crane.id],
          selected: !hasChart,
          status: "ready",
          attached: 0,
          failed: 0,
          skipped: 0,
          message: hasChart
            ? "This crane already has a chart — tick the row only if you mean to replace it"
            : match.how === "exact"
              ? "Matched on the serial number"
              : "Matched on the serial number at the start of the file name",
        };
      }
      if (match.kind === "ambiguous") {
        return {
          id,
          file,
          craneIds: [],
          selected: false,
          status: "ready",
          attached: 0,
          failed: 0,
          skipped: 0,
          message: `${match.candidates.length} cranes match this name — choose one`,
        };
      }
      if (match.kind === "inactive") {
        return {
          id,
          file,
          craneIds: [],
          selected: false,
          status: "ready",
          attached: 0,
          failed: 0,
          skipped: 0,
          message: `Matches the deactivated crane ${match.crane.serialRegistrationNo} — choose an active one`,
        };
      }
      return {
        id,
        file,
        craneIds: [],
        selected: false,
        status: "ready",
        attached: 0,
        failed: 0,
        skipped: 0,
        message: "No crane serial matched this file name — choose one",
      };
    });

    setRows((previous) => [...previous, ...next]);
    setActiveId((current) => current ?? next[0]?.id ?? null);
  }

  function assign(rowId: string, craneIds: string[]) {
    setRows((previous) =>
      previous.map((row) =>
        row.id === rowId
          ? {
              ...row,
              craneIds,
              selected: craneIds.length > 0,
              message:
                craneIds.length === 0
                  ? "No crane chosen"
                  : craneIds.some((id) => craneById.get(id)?.loadChart)
                    ? "A chosen crane already has a chart; uploading replaces it"
                    : null,
            }
          : row,
      ),
    );
  }

  function toggle(rowId: string) {
    setRows((previous) =>
      previous.map((row) =>
        row.id === rowId ? { ...row, selected: !row.selected } : row,
      ),
    );
  }

  function remove(rowId: string) {
    setRows((previous) => previous.filter((row) => row.id !== rowId));
    setActiveId((current) => (current === rowId ? null : current));
  }

  async function startUpload() {
    if (uploading) return;

    // One chart per crane: the first selected file for a crane wins, the rest are
    // reported instead of quietly overwriting it.
    const claimedBy = new Map<string, string>();
    const queue: Array<{ row: ChartRow; craneId: string }> = [];
    const skippedFor = new Map<string, string[]>();
    for (const row of selected) {
      for (const craneId of row.craneIds) {
        const serial = craneById.get(craneId)?.serialRegistrationNo ?? craneId;
        if (claimedBy.has(craneId)) {
          skippedFor.set(row.id, [...(skippedFor.get(row.id) ?? []), serial]);
          continue;
        }
        claimedBy.set(craneId, row.id);
        queue.push({ row, craneId });
      }
    }

    // What each file achieved so far, and how many of its uploads are still to run.
    const progress = new Map<
      string,
      { attached: number; replaced: number; failed: Array<{ serial: string; reason: string }>; left: number }
    >();
    for (const { row } of queue) {
      const entry = progress.get(row.id) ?? { attached: 0, replaced: 0, failed: [], left: 0 };
      entry.left += 1;
      progress.set(row.id, entry);
    }

    // A file whose every crane was already taken has nothing to upload.
    const untouched = selected.filter((row) => !progress.has(row.id));
    if (untouched.length > 0) {
      setRows((previous) =>
        previous.map((row) =>
          untouched.some((item) => item.id === row.id)
            ? {
                ...row,
                status: "skipped",
                selected: false,
                skipped: row.craneIds.length,
                message: `Another file in this batch is already assigned to ${skippedFor.get(row.id)?.join(", ")} — one chart per crane`,
              }
            : row,
        ),
      );
    }

    setUploading(true);
    try {
      await runPool(queue, CONCURRENCY, async ({ row, craneId }) => {
        const crane = craneById.get(craneId);
        const hadChart = Boolean(crane?.loadChart);
        setRows((previous) =>
          previous.map((item) => (item.id === row.id ? { ...item, status: "uploading" } : item)),
        );
        const entry = progress.get(row.id)!;
        try {
          await uploadLoadChart(craneId, row.file);
          entry.attached += 1;
          if (hadChart) entry.replaced += 1;
        } catch (error) {
          entry.failed.push({
            serial: crane?.serialRegistrationNo ?? craneId,
            reason: error instanceof Error ? error.message : "The chart could not be uploaded",
          });
        }
        entry.left -= 1;
        if (entry.left > 0) return;

        // This file's last crane has finished: say how it went.
        const skippedSerials = skippedFor.get(row.id) ?? [];
        const parts: string[] = [];
        if (entry.attached > 0) {
          parts.push(`Attached to ${entry.attached} crane${entry.attached === 1 ? "" : "s"}`);
          if (entry.replaced > 0) parts.push(`replaced ${entry.replaced} earlier chart${entry.replaced === 1 ? "" : "s"}`);
        }
        if (entry.failed.length > 0) {
          parts.push(`failed for ${entry.failed.map((item) => item.serial).join(", ")}: ${entry.failed[0]!.reason}`);
        }
        if (skippedSerials.length > 0) {
          parts.push(`skipped ${skippedSerials.join(", ")} (already taken by another file in this batch)`);
        }
        setRows((previous) =>
          previous.map((item) =>
            item.id === row.id
              ? {
                  ...item,
                  status: entry.failed.length === 0 ? "uploaded" : entry.attached > 0 ? "partial" : "failed",
                  selected: false,
                  attached: entry.attached,
                  failed: entry.failed.length,
                  skipped: skippedSerials.length,
                  message: parts.join("; "),
                }
              : item,
          ),
        );
      });
    } finally {
      setUploading(false);
      setFinished(true);
      void queryClient.invalidateQueries({
        queryKey: vendorId ? ["fleet", "list", "vendor", vendorId] : ["fleet"],
      });
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn-secondary px-3 py-2 text-sm"
        onClick={() => setOpen(true)}
      >
        <FileUp className="size-4" aria-hidden />
        Attach charts
      </button>

      <BaseDialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <BaseDialog.Portal>
          <BaseDialog.Backdrop className="fixed inset-0 z-[80] bg-black/50 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
          {/* A wide panel from the right, so a file's cranes have room to be chosen. */}
          <BaseDialog.Popup className="fixed inset-y-0 right-0 z-[81] flex w-full flex-col border-l border-ink-800 bg-ink-900 text-neutral-200 shadow-2xl outline-none transition-transform duration-300 ease-out-strong data-[ending-style]:translate-x-full data-[ending-style]:duration-200 data-[starting-style]:translate-x-full sm:w-[min(1040px,70vw)]">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <BaseDialog.Title className="text-base font-semibold text-slate-900">Attach load charts</BaseDialog.Title>
                <p className="mt-0.5 text-xs text-slate-500">
                  Charts are matched to cranes by serial number. One chart can go to several cranes.
                  Review every match before uploading — nothing is attached until you press the button.
                </p>
              </div>
              <button
                type="button"
                onClick={close}
                disabled={uploading}
                className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-ink-800 hover:text-slate-700 disabled:opacity-40"
                aria-label="Close"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            {addError || activeCranes.length === 0 || finished ? (
              <div className="shrink-0 space-y-2 border-b border-ink-800 px-5 py-3">
                {addError ? <Alert tone="info" title="Some files were not added">{addError}</Alert> : null}
                {activeCranes.length === 0 ? (
                  <Alert tone="info" title={vendorId ? "This vendor has no active cranes" : "You have no active cranes yet"}>
                    Add or reactivate a crane before attaching load charts.
                  </Alert>
                ) : null}
                {finished ? (
                  <Alert
                    tone={failedCount > 0 ? "info" : "success"}
                    title={`Upload finished — attached to ${uploadedCount} crane${uploadedCount === 1 ? "" : "s"}`}
                  >
                    {failedCount > 0 || skippedCount > 0
                      ? `${failedCount} failed, ${skippedCount} skipped. The reason is under each file name. Fix those files and add them again.`
                      : "Every chart marked for upload was attached to its cranes."}
                  </Alert>
                ) : null}
              </div>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {/* ------------------------------------------------ files */}
              <div className="flex max-h-[45%] min-h-0 flex-col border-b border-ink-800 md:max-h-none md:w-[22rem] md:shrink-0 md:border-r md:border-b-0">
                <div className="shrink-0 p-4">
                  <div
                    className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-ink-900/60 px-4 py-5 text-center"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (uploading) return;
                      addFiles(Array.from(event.dataTransfer.files));
                    }}
                  >
                    <p className="text-sm text-slate-600">Drop PDF, JPG or PNG charts here, or</p>
                    <button
                      type="button"
                      className="btn-secondary px-3 py-2 text-sm"
                      onClick={() => inputRef.current?.click()}
                      disabled={uploading}
                    >
                      <FileUp className="size-4" aria-hidden />
                      Choose files
                    </button>
                    <p className="text-xs text-slate-500">
                      Name a file after a crane serial (for example <span className="font-mono">ISO-SERIAL-A.pdf</span>) to
                      match it automatically. Up to 250 files, 10 MB each.
                    </p>
                    <input
                      ref={inputRef}
                      type="file"
                      multiple
                      accept=".pdf,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(event) => {
                        addFiles(Array.from(event.target.files ?? []));
                        event.target.value = "";
                      }}
                    />
                  </div>
                </div>

                {rows.length === 0 ? (
                  <p className="px-4 pb-4 text-sm text-slate-500">No files added yet. Choose a batch to see the matches.</p>
                ) : (
                  <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
                    {rows.map((row) => {
                      const hasChart = row.craneIds.some((id) => Boolean(craneById.get(id)?.loadChart));
                      const badge = badgeFor(row, hasChart);
                      const locked = uploading || row.status !== "ready";
                      return (
                        <li
                          key={row.id}
                          className={cn(
                            "flex items-start gap-2.5 rounded-lg border p-3 transition-colors",
                            row.id === activeId ? "border-accent-500/70 bg-ink-850" : "border-ink-800 hover:bg-ink-850",
                          )}
                        >
                          <input
                            type="checkbox"
                            className="mt-1 size-4 shrink-0 rounded border-slate-300"
                            checked={row.selected}
                            disabled={locked || row.craneIds.length === 0}
                            onChange={() => toggle(row.id)}
                            aria-label={`Include ${row.file.name}`}
                          />
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setActiveId(row.id)}>
                            <span className="block truncate text-sm font-medium text-slate-900" title={row.file.name}>
                              {row.file.name}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                              <span>{formatSize(row.file.size)}</span>
                              <span>
                                {row.craneIds.length === 0
                                  ? "No cranes"
                                  : `${row.craneIds.length} crane${row.craneIds.length === 1 ? "" : "s"}`}
                              </span>
                              <Badge tone={badge.tone}>{badge.label}</Badge>
                            </span>
                            {/* Only what happened to the file: an upload result or why it was refused. */}
                            {row.message && row.status !== "ready" ? (
                              <span className="mt-1 block text-xs text-slate-600">{row.message}</span>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-ink-800 hover:text-slate-700 disabled:opacity-40"
                            onClick={() => remove(row.id)}
                            disabled={locked}
                            aria-label={`Remove ${row.file.name}`}
                          >
                            <X className="size-3.5" aria-hidden />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* --------------------------------------- cranes for the file */}
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5">
                {activeRow ? (
                  <div className="space-y-5">
                    <div>
                      <p className="text-xs tracking-[0.08em] text-slate-500 uppercase">Choose the cranes for</p>
                      <h3 className="mt-1 truncate text-lg font-semibold text-slate-900" title={activeRow.file.name}>
                        {activeRow.file.name}
                      </h3>
                      <p className="mt-0.5 text-sm text-slate-500">
                        {formatSize(activeRow.file.size)} · one chart can go to as many cranes as you tick.
                      </p>
                    </div>
                    <CraneChooser
                      key={activeRow.id}
                      options={activeCranes}
                      value={activeRow.craneIds}
                      onChange={(craneIds) => assign(activeRow.id, craneIds)}
                      disabled={uploading || activeRow.status !== "ready"}
                    />
                  </div>
                ) : (
                  <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-slate-500">
                    {rows.length === 0
                      ? "Add files on the left, then choose the cranes each one belongs to here."
                      : "Choose a file on the left to pick its cranes."}
                  </div>
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <p className="text-xs text-slate-500">
                {selected.length > 0
                  ? `${selected.length} file${selected.length === 1 ? "" : "s"} marked, for ${selectedCranes} crane${selectedCranes === 1 ? "" : "s"}`
                  : "No charts marked"}
                {uploading ? ` · ${done.length} finished` : ""}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary px-3 py-2 text-sm"
                  onClick={close}
                  disabled={uploading}
                >
                  {finished ? "Done" : "Cancel"}
                </button>
                <button
                  type="button"
                  className="btn-primary px-3 py-2 text-sm"
                  onClick={startUpload}
                  disabled={uploading || finished || selected.length === 0}
                >
                  {uploading ? <Spinner /> : <Upload className="size-4" aria-hidden />}
                  {uploading
                    ? "Uploading…"
                    : selected.length > 0
                      ? `Attach to ${selectedCranes} crane${selectedCranes === 1 ? "" : "s"}`
                      : "Upload charts"}
                </button>
              </div>
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      </BaseDialog.Root>
    </>
  );
}

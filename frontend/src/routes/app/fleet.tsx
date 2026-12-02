import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Pencil, Plus, Search, X } from "lucide-react";
import {
  confirmCraneAccurate,
  deactivateCrane,
  downloadLoadChart,
  fetchReferenceData,
  isSystemLocked,
  listCranes,
  previewLocationFromLink,
  quickUpdateCrane,
  reactivateCrane,
  uploadLoadChart,
  type Crane,
  type QuickUpdate,
} from "@/lib/fleet";
import {
  CRANE_STATUS_PILL_TONES,
  CRANE_STATUS_VALUES,
  craneStatusCompactLabel,
  craneStatusLabel,
  isAvailableLikeStatus,
  isBusyStatus,
  isMaintenanceStatus,
  type CraneStatus,
} from "@/lib/craneStatus";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select, TextInput } from "@/components/ui/form";
import { Menu, type MenuItem as MenuItemSpec } from "@/components/ui/menu";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/**
 * The vendor's fleet workspace.
 *
 * One ruled report surface: what each crane is, what it is doing, where it is,
 * and how recently that was checked. The vendor's five statuses are changed in
 * place; Deployed is a flag on a reserved crane and moves it to the booked
 * enquiry's site. Anything that needs a full form goes to the crane form.
 *
 * Deactivated cranes are fetched with the list so the toggle can say how many
 * there are; the toggle itself only filters the view.
 */

type StatusChip = "all" | CraneStatus;
type SortKey = "check" | "name" | "capacity" | "status";
type TodoFilter = "missing-chart" | "needs-check" | "no-pin" | null;

const STATUS_CHIPS: ReadonlyArray<{ value: StatusChip; label: string }> = [
  { value: "all", label: "All" },
  ...CRANE_STATUS_VALUES.map((status) => ({
    value: status,
    label: craneStatusCompactLabel(status),
  })),
];

const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "check", label: "Check first" },
  { value: "name", label: "Name" },
  { value: "capacity", label: "Capacity" },
  { value: "status", label: "Status" },
];

const STATUS_TONES: Record<CraneStatus, StatusPillTone> = CRANE_STATUS_PILL_TONES;

const TH =
  "px-3 py-2.5 text-left text-[13px] font-semibold tracking-[0.08em] text-slate-600 uppercase whitespace-nowrap";

const ROW_LINK =
  "rounded-sm text-[13px] font-medium text-accent-400 transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getDate()} ${date.toLocaleString("en-GB", { month: "short" })}`;
}

function confirmedLabel(days: number): string {
  if (days <= 0) return "Confirmed today";
  return `Confirmed ${days} ${days === 1 ? "day" : "days"} ago`;
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .map((word) =>
      word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(" ");
}

function craneName(crane: Crane): string {
  const name = `${crane.make} ${crane.model}`.trim();
  return name.length > 0 ? name : crane.serialRegistrationNo;
}

function detailLine(crane: Crane): string {
  const type = crane.typeOfCrane?.name ?? "Crane";
  return `${crane.capacityT} t · ${type} · ${crane.yom}`;
}

function availabilityPassed(crane: Crane): boolean {
  if (!isBusyStatus(crane.currentStatus) || !crane.availableFrom) return false;
  return crane.availableFrom.slice(0, 10) < todayKey();
}

/** Stale, due, or an availability date that has gone by while still reserved. */
function needsStatusCheck(crane: Crane): boolean {
  return (
    crane.isActive &&
    (crane.freshness.stale || crane.freshness.dueForUpdate || availabilityPassed(crane))
  );
}

function attentionScore(crane: Crane): number {
  let score = 0;
  if (needsStatusCheck(crane)) score += 4;
  if (!crane.loadChart) score += 2;
  if (crane.locationUnverified) score += 1;
  if (!crane.isActive) score += 1;
  return score;
}

function matchesTodo(crane: Crane, todo: TodoFilter): boolean {
  if (todo === null) return true;
  if (todo === "missing-chart") return crane.loadChart === null;
  if (todo === "needs-check") return needsStatusCheck(crane);
  return crane.locationUnverified;
}

function matchesStatusChip(crane: Crane, chip: StatusChip): boolean {
  if (chip === "all") return true;
  return crane.currentStatus === chip;
}

function sortCranes(cranes: Crane[], sort: SortKey): Crane[] {
  const sorted = [...cranes];
  sorted.sort((left, right) => {
    if (sort === "capacity") return right.capacityT - left.capacityT;
    if (sort === "status") {
      return (
        craneStatusLabel(left.currentStatus).localeCompare(
          craneStatusLabel(right.currentStatus),
        ) || craneName(left).localeCompare(craneName(right))
      );
    }
    if (sort === "check") {
      return (
        attentionScore(right) - attentionScore(left) ||
        craneName(left).localeCompare(craneName(right))
      );
    }
    return craneName(left).localeCompare(craneName(right));
  });
  return sorted;
}

interface CraneActions {
  busy: boolean;
  onQuickUpdate: (crane: Crane, input: QuickUpdate) => Promise<void>;
  onConfirm: (crane: Crane) => void;
  onConfirmLocation: (crane: Crane) => void;
  onDuplicate: (crane: Crane) => void;
  onDeactivate: (crane: Crane) => void;
  onReactivate: (crane: Crane) => void;
  onUploadChart: (crane: Crane, file: File) => void;
  onDownloadChart: (crane: Crane) => void;
}

export function FleetPage() {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ strict: false }) as { notice?: string };

  const [statusChip, setStatusChip] = useState<StatusChip>("all");
  const [typeOfCraneCode, setTypeOfCraneCode] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [query, setQuery] = useState("");
  const [todo, setTodo] = useState<TodoFilter>(null);
  const [sort, setSort] = useState<SortKey>("check");
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(search.notice ?? null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [confirmAllOpen, setConfirmAllOpen] = useState(false);
  const [deactivating, setDeactivating] = useState<Crane | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const reference = useQuery({
    queryKey: ["fleet", "reference-data"],
    queryFn: fetchReferenceData,
    staleTime: 5 * 60_000,
  });

  const serverStatus =
    statusChip === "all" ? "" : statusChip;

  const fleet = useQuery({
    queryKey: ["fleet", "list", serverStatus, typeOfCraneCode, stateCode, query, true],
    queryFn: () =>
      listCranes({
        status: serverStatus,
        typeOfCraneCode,
        stateCode,
        search: query,
        includeInactive: true,
      }),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fleet"] });

  const confirmAccurate = useRowAction({
    onDone: refresh,
    onError: setActionError,
    onSuccess: setNotice,
  });
  const deactivate = useRowAction({
    onDone: refresh,
    onError: setActionError,
    onSuccess: setNotice,
  });
  const reactivate = useRowAction({
    onDone: refresh,
    onError: setActionError,
    onSuccess: setNotice,
  });
  const quickUpdate = useMutation({
    mutationFn: ({ craneId, input }: { craneId: string; input: QuickUpdate }) =>
      quickUpdateCrane(craneId, input),
    onSuccess: () => {
      setActionError(null);
      void refresh();
    },
  });
  const uploadChart = useMutation({
    mutationFn: ({ craneId, file }: { craneId: string; file: File }) =>
      uploadLoadChart(craneId, file),
    onSuccess: () => {
      setActionError(null);
      setNotice("Load chart uploaded.");
      void refresh();
    },
    onError: (error: unknown) =>
      setActionError(error instanceof Error ? error.message : "The upload failed."),
  });

  const busy =
    confirmAccurate.isPending ||
    deactivate.isPending ||
    reactivate.isPending ||
    quickUpdate.isPending ||
    uploadChart.isPending ||
    confirmingAll;

  const allCranes = fleet.data?.cranes ?? [];
  const activeCranes = allCranes.filter((crane) => crane.isActive);
  const inactiveCount = allCranes.length - activeCranes.length;
  const shownCranes = showDeactivated ? allCranes : activeCranes;

  const needChartCount = activeCranes.filter((crane) => !crane.loadChart).length;
  const needCheckCranes = activeCranes.filter(needsStatusCheck);
  const noPinCount = activeCranes.filter((crane) => crane.locationUnverified).length;

  const availableCount = activeCranes.filter((c) => isAvailableLikeStatus(c.currentStatus)).length;
  const reservedCount = activeCranes.filter((c) => isBusyStatus(c.currentStatus)).length;
  const maintenanceCount = activeCranes.filter((c) => isMaintenanceStatus(c.currentStatus)).length;

  const chipCounts = Object.fromEntries([
    ["all", activeCranes.length],
    ...CRANE_STATUS_VALUES.map((status) => [status, 0]),
  ]) as Record<StatusChip, number>;
  for (const crane of activeCranes) {
    chipCounts[crane.currentStatus] += 1;
  }

  const hasFilters =
    searchText.trim() !== "" ||
    statusChip !== "all" ||
    typeOfCraneCode !== "" ||
    stateCode !== "" ||
    todo !== null;

  const visibleCranes = sortCranes(
    shownCranes.filter(
      (crane) => matchesStatusChip(crane, statusChip) && matchesTodo(crane, todo),
    ),
    sort,
  );

  const clearFilters = () => {
    setSearchText("");
    setQuery("");
    setStatusChip("all");
    setTypeOfCraneCode("");
    setStateCode("");
    setTodo(null);
  };

  const confirmAll = async () => {
    if (needCheckCranes.length === 0) return;
    const count = needCheckCranes.length;
    setConfirmingAll(true);
    setActionError(null);
    const results = await Promise.allSettled(
      needCheckCranes.map((crane) => confirmCraneAccurate(crane.id)),
    );
    const failed: Crane[] = [];
    results.forEach((result, index) => {
      const crane = needCheckCranes[index];
      if (result.status === "rejected" && crane) failed.push(crane);
    });
    await refresh();
    setConfirmAllOpen(false);
    if (failed.length === 0) setNotice(`${count} confirmed`);
    else setActionError(`Could not confirm ${failed.map((c) => c.serialRegistrationNo).join(", ")}.`);
    setConfirmingAll(false);
  };

  const actions: CraneActions = {
    busy,
    onQuickUpdate: (crane, input) =>
      quickUpdate.mutateAsync({ craneId: crane.id, input }).then(() => undefined),
    onConfirm: (crane) =>
      confirmAccurate.mutate({
        run: () => confirmCraneAccurate(crane.id),
        success: "Current status confirmed.",
      }),
    onConfirmLocation: (crane) =>
      confirmAccurate.mutate({
        run: () => confirmCraneAccurate(crane.id),
        success: "Current location confirmed.",
      }),
    onDuplicate: (crane) =>
      void navigate({
        to: "/app/fleet/new",
        search: { duplicate: crane.id, vendorId: undefined },
      }),
    onDeactivate: (crane) =>
      deactivate.mutate({
        run: () => deactivateCrane(crane.id),
        success: "Crane deactivated.",
      }),
    onReactivate: (crane) =>
      reactivate.mutate({
        run: () => reactivateCrane(crane.id),
        success: "Crane reactivated.",
      }),
    onUploadChart: (crane, file) => uploadChart.mutate({ craneId: crane.id, file }),
    onDownloadChart: (crane) => {
      void downloadLoadChart(crane).catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : "The download failed."),
      );
    },
  };

  const addCrane = () =>
    void navigate({
      to: "/app/fleet/new",
      search: { duplicate: undefined, vendorId: undefined },
    });

  return (
    <div className={enquiryPageClass(theme)}>
      <section className="enq-card overflow-hidden">
        <header className="border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-4 sm:px-6">
          <PageBackButton className="!text-[13px] text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                My fleet
              </h1>
              <p className="mt-1 text-[14px] text-slate-500">
                Keep each crane current so SML can offer it to customers.
              </p>
            </div>
            <button type="button" className="btn-primary !py-1.5 !text-[14px]" onClick={addCrane}>
              <Plus className="size-4" aria-hidden />
              Add crane
            </button>
          </div>

          <dl className="mt-4 grid gap-x-6 gap-y-3 border-t border-ink-800 pt-3 sm:grid-cols-5">
            <Fact label="Active" value={String(activeCranes.length)} />
            <Fact label="Available" value={String(availableCount)} />
            <Fact label="Reserved" value={String(reservedCount)} />
            <Fact label="Maintenance" value={String(maintenanceCount)} />
            <Fact label="Deactivated" value={String(inactiveCount)} />
          </dl>

          <div
            role="tablist"
            aria-label="Crane status"
            className="-mx-1 mt-4 flex gap-5 overflow-x-auto border-b border-ink-800 px-1"
          >
            {STATUS_CHIPS.map((chip) => {
              const active = statusChip === chip.value;
              return (
                <button
                  key={chip.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusChip(chip.value)}
                  className={cn(
                    "shrink-0 border-b-2 pt-1 pb-2.5 text-[14px] leading-5 whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500",
                    active
                      ? "-mb-px border-accent-500 text-white"
                      : "border-transparent text-slate-500 hover:text-slate-300",
                  )}
                >
                  {chip.label}
                  <span
                    className={cn(
                      "ml-1.5 text-[13px] tabular-nums",
                      active ? "text-slate-400" : "text-slate-600",
                    )}
                  >
                    {chipCounts[chip.value]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="flex min-w-[220px] flex-1 flex-col gap-1">
              <label htmlFor="fleet-search" className="enq-label">
                Search
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500"
                  aria-hidden
                />
                <input
                  id="fleet-search"
                  type="search"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="Name, serial, make, model or place"
                  className="field-input h-9 w-full py-0 pr-9 pl-9 text-[14px]"
                />
                {searchText ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText("");
                      setQuery("");
                    }}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-slate-500 transition-colors hover:text-white"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="flex min-w-[160px] flex-col gap-1">
              <label htmlFor="fleet-type" className="enq-label">
                Type
              </label>
              <Select
                id="fleet-type"
                value={typeOfCraneCode}
                onChange={setTypeOfCraneCode}
                options={(reference.data?.craneTypes ?? []).map((type) => ({
                  value: type.code,
                  label: type.name,
                }))}
                placeholder="Any type"
              />
            </div>

            <div className="flex min-w-[160px] flex-col gap-1">
              <label htmlFor="fleet-state" className="enq-label">
                State
              </label>
              <Select
                id="fleet-state"
                value={stateCode}
                onChange={setStateCode}
                options={(reference.data?.states ?? []).map((state) => ({
                  value: state.code,
                  label: state.name,
                }))}
                placeholder="Any state"
              />
            </div>

            <button
              type="button"
              aria-pressed={showDeactivated}
              onClick={() => setShowDeactivated((show) => !show)}
              className={cn(
                "btn-secondary !h-9 !py-0 !text-[14px]",
                showDeactivated && "!border-accent-500/60 !text-white",
              )}
            >
              Deactivated ({inactiveCount})
            </button>

            <div className="flex min-w-[160px] flex-col gap-1">
              <label htmlFor="fleet-sort" className="enq-label">
                Sort
              </label>
              <select
                id="fleet-sort"
                value={sort}
                onChange={(event) => setSort(event.target.value as SortKey)}
                className="field-input h-9 px-2 text-[14px]"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="btn-secondary !h-9 !py-0 !text-[14px]"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </header>

        {notice || actionError ? (
          <div className="space-y-2 px-5 pt-4 sm:px-6">
            {notice ? (
              <div className="flex items-start gap-3">
                <Alert tone="success" title="Fleet">
                  {notice}
                </Alert>
                <button
                  type="button"
                  aria-label="Dismiss message"
                  onClick={() => setNotice(null)}
                  className="mt-1 rounded p-1 text-slate-500 transition-colors hover:text-white"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : null}
            {actionError ? (
              <div className="flex items-start gap-3">
                <Alert tone="error" title="Could not update the fleet">
                  {actionError}
                </Alert>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setActionError(null)}
                  className="mt-1 rounded p-1 text-slate-500 transition-colors hover:text-white"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {!fleet.isLoading &&
        !fleet.isError &&
        activeCranes.length > 0 &&
        (needChartCount > 0 || needCheckCranes.length > 0 || noPinCount > 0) ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-5 py-3 sm:px-6">
            <span className="enq-label mr-1">To do</span>
            {needChartCount > 0 ? (
              <TodoChip
                active={todo === "missing-chart"}
                onClick={() =>
                  setTodo((current) => (current === "missing-chart" ? null : "missing-chart"))
                }
              >
                {needChartCount} {needChartCount === 1 ? "needs" : "need"} a load chart
              </TodoChip>
            ) : null}
            {needCheckCranes.length > 0 ? (
              <TodoChip
                active={todo === "needs-check"}
                onClick={() =>
                  setTodo((current) => (current === "needs-check" ? null : "needs-check"))
                }
              >
                {needCheckCranes.length}{" "}
                {needCheckCranes.length === 1 ? "needs" : "need"} a status check
              </TodoChip>
            ) : null}
            {noPinCount > 0 ? (
              <TodoChip
                active={todo === "no-pin"}
                onClick={() => setTodo((current) => (current === "no-pin" ? null : "no-pin"))}
              >
                {noPinCount} {noPinCount === 1 ? "has" : "have"} no map pin
              </TodoChip>
            ) : null}
            {needCheckCranes.length > 0 ? (
              <button
                type="button"
                onClick={() => setConfirmAllOpen(true)}
                disabled={busy}
                className="btn-secondary !py-1 !text-[13px]"
              >
                Confirm all
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="min-w-0">
          {fleet.isLoading ? (
            <FleetSkeleton />
          ) : fleet.isError ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load your fleet">
                {(fleet.error as Error).message}
              </Alert>
              <button
                type="button"
                onClick={() => void fleet.refetch()}
                className="btn-secondary mt-3 !py-1.5 !text-[14px]"
              >
                Retry
              </button>
            </div>
          ) : allCranes.length === 0 && !hasFilters ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Plus className="size-5" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-4 text-[15px] text-slate-300">
                Add your first crane so SML can offer it to customers.
              </p>
              <button type="button" className="btn-primary mt-5 !text-[14px]" onClick={addCrane}>
                <Plus className="size-4" aria-hidden />
                Add crane
              </button>
            </div>
          ) : visibleCranes.length === 0 ? (
            <div className="mx-auto max-w-sm px-6 py-20 text-center">
              <p className="text-[15px] text-slate-300">No cranes match these filters.</p>
              {hasFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className={cn(ROW_LINK, "mt-3")}
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="hidden lg:block">
                <table className="w-full border-collapse text-[15px]">
                  <caption className="sr-only">Cranes in your fleet.</caption>
                  <thead className="border-b border-ink-800 bg-ink-900">
                    <tr>
                      <th scope="col" className={cn(TH, "pl-6")}>
                        Crane
                      </th>
                      <th scope="col" className={TH}>
                        Status
                      </th>
                      <th scope="col" className={TH}>
                        Location
                      </th>
                      <th scope="col" className={TH}>
                        Confirmed
                      </th>
                      <th scope="col" className={TH}>
                        Load chart
                      </th>
                      <th scope="col" className={TH}>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink-800">
                    {visibleCranes.map((crane) => (
                      <FleetRow
                        key={crane.id}
                        crane={crane}
                        actions={actions}
                        onDeactivate={setDeactivating}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-ink-800 lg:hidden">
                {visibleCranes.map((crane) => (
                  <MobileFleetRow
                    key={crane.id}
                    crane={crane}
                    actions={actions}
                    onDeactivate={setDeactivating}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      {confirmAllOpen && needCheckCranes.length > 0 ? (
        <ConfirmAllDialog
          cranes={needCheckCranes}
          busy={confirmingAll}
          onClose={() => setConfirmAllOpen(false)}
          onConfirm={() => void confirmAll()}
        />
      ) : null}

      {deactivating ? (
        <DeactivateDialog
          crane={deactivating}
          onClose={() => setDeactivating(null)}
          onConfirm={() => {
            actions.onDeactivate(deactivating);
            setDeactivating(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * One row action, with the same success and failure handling for each.
 *
 * Kept as a hook rather than four copies of a mutation so a refusal — the 409
 * on a crane SML has booked, say — is reported the same way everywhere.
 */
function useRowAction({
  onDone,
  onSuccess,
  onError,
}: {
  onDone: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}) {
  return useMutation({
    mutationFn: (input: { run: () => Promise<unknown>; success: string }) =>
      input.run().then(() => input.success),
    onSuccess: (message: string) => {
      onError("");
      onSuccess(message);
      onDone();
    },
    onError: (error: unknown) => {
      onSuccess("");
      onError(error instanceof Error ? error.message : "That action could not be completed.");
    },
  });
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-t border-ink-800 pt-2.5">
      <dt className="enq-label">{label}</dt>
      <dd className="enq-value enq-value-mono mt-1 text-[16px] tabular-nums">{value}</dd>
    </div>
  );
}

function CellFact({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="enq-label">{label}</dt>
      <dd className="mt-1.5">{children}</dd>
    </div>
  );
}

function TodoChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-full border px-2.5 py-1 text-[13px] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
        active
          ? "border-amber-500/40 bg-amber-500/15 text-amber-600"
          : "border-ink-700 bg-ink-850 text-slate-400 hover:text-slate-200",
      )}
    >
      {children}
    </button>
  );
}

function LocationCell({ crane }: { crane: Crane }) {
  return (
    <div className="min-w-0">
      <p className="text-[15px] text-slate-300">
        {crane.currentLocation}
        {crane.state ? `, ${titleCase(crane.state.name)}` : ""}
      </p>
      {crane.locationUnverified ? (
        <p className="mt-0.5 text-[13px] text-amber-600">No map pin</p>
      ) : null}
    </div>
  );
}

const PINCODE_RE = /^[1-9]\d{5}$/;

/**
 * The Location cell: where the crane is, plus the two things a vendor does
 * with it — confirm it is still right, or change it. Confirm re-stamps the
 * crane as checked without touching any data; Update opens a dialog for the
 * city, state and pincode (or a pasted Google Maps link). Cranes on an SML
 * contract are read-only.
 */
function LocationControl({ crane, actions }: { crane: Crane; actions: CraneActions }) {
  const reference = useQuery({
    queryKey: ["fleet", "reference-data"],
    queryFn: fetchReferenceData,
    staleTime: 5 * 60_000,
  });
  const [editor, setEditor] = useState(false);
  const [city, setCity] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [pincode, setPincode] = useState("");
  // Set only when a Google Maps link supplied it; a hand-typed address leaves
  // the pin to the server so a stale pin is never saved against a new address.
  const [pin, setPin] = useState<{ latitude: number; longitude: number } | null>(null);
  const [mapsLink, setMapsLink] = useState("");
  const [linkNote, setLinkNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);

  if (isSystemLocked(crane)) {
    return (
      <div title="Deployed to the booked enquiry site; turn off Deployed in the status editor to move it">
        <LocationCell crane={crane} />
      </div>
    );
  }

  const states = (reference.data?.states ?? []).map((state) => ({
    value: state.code,
    label: state.name,
  }));
  const pincodeValid = PINCODE_RE.test(pincode.trim());
  const canSave = city.trim().length >= 3 && stateCode !== "" && pincodeValid;

  const openEditor = () => {
    setCity(crane.currentLocation ?? "");
    setStateCode(crane.stateCode ?? "");
    setPincode(crane.pincode ?? "");
    setPin(null);
    setMapsLink("");
    setLinkNote(null);
    setError(null);
    setUpdated(false);
    setEditor(true);
  };

  const fillFromLink = async () => {
    setReading(true);
    setLinkNote(null);
    try {
      const { location } = await previewLocationFromLink(mapsLink.trim());
      if (location.currentLocation) setCity(location.currentLocation);
      if (location.stateCode) setStateCode(location.stateCode);
      if (location.pincode) setPincode(location.pincode);
      if (location.latitude !== null && location.longitude !== null) {
        setPin({ latitude: location.latitude, longitude: location.longitude });
      }
      setLinkNote({
        text: location.note ?? "Filled from the link. Check the details.",
        failed: false,
      });
    } catch (caught) {
      setLinkNote({
        text: caught instanceof Error ? caught.message : "That link could not be read.",
        failed: true,
      });
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // A quick update validates the whole status/location pair, so the status
      // goes across unchanged. A busy crane needs an availability date of today
      // or later; a stale one is refreshed rather than failing a pure location fix.
      const storedFrom = crane.availableFrom?.slice(0, 10) ?? "";
      const availableFrom = isBusyStatus(crane.currentStatus)
        ? !storedFrom || storedFrom < todayKey()
          ? todayKey()
          : storedFrom
        : null;
      await actions.onQuickUpdate(crane, {
        currentStatus: crane.currentStatus,
        currentLocation: city.trim(),
        stateCode,
        pincode: pincode.trim() || null,
        ...(pin ?? {}),
        availableFrom,
        expectedReadyDate: crane.expectedReadyDate ?? null,
      });
      setUpdated(true);
      setEditor(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the location.");
    } finally {
      setSaving(false);
    }
  };

  // Nothing to confirm without a city and state; the vendor has to add them.
  const storedPincode = crane.pincode?.trim() ?? "";
  const canConfirm =
    Boolean(crane.currentLocation?.trim()) &&
    Boolean(crane.stateCode?.trim()) &&
    (storedPincode === "" || PINCODE_RE.test(storedPincode));

  return (
    <div className="min-w-0">
      <LocationCell crane={crane} />
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        {canConfirm ? (
          <button
            type="button"
            onClick={() => actions.onConfirmLocation(crane)}
            disabled={actions.busy}
            className={ROW_LINK}
          >
            Confirm
          </button>
        ) : null}
        <button type="button" onClick={openEditor} className={ROW_LINK}>
          Update
        </button>
        {updated && !editor ? <span className="text-emerald-600">Updated</span> : null}
      </div>

      {editor ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(false);
          }}
          title={`Update location · ${craneName(crane)}`}
          description="Set the city, state and pincode, or fill them from a Google Maps link."
          className="sm:max-w-[560px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[13px]"
                onClick={() => setEditor(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[13px]"
                onClick={() => void save()}
                disabled={saving || !canSave}
              >
                {saving ? <Spinner /> : null}
                Save location
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <Field label="Google Maps link" htmlFor={`map-link-${crane.id}`} hint="Optional.">
              <div className="flex gap-2">
                <TextInput
                  id={`map-link-${crane.id}`}
                  value={mapsLink}
                  onChange={(value) => {
                    setMapsLink(value);
                    setLinkNote(null);
                  }}
                  placeholder="https://maps.app.goo.gl/…"
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => void fillFromLink()}
                  disabled={reading || mapsLink.trim() === ""}
                  className="btn-secondary shrink-0 !py-1.5 !text-[13px]"
                >
                  {reading ? <Spinner /> : null}
                  Fill
                </button>
              </div>
            </Field>

            {linkNote ? (
              <p className={cn("text-[13px]", linkNote.failed ? "text-red-600" : "text-slate-500")}>
                {linkNote.text}
              </p>
            ) : null}

            <Field label="City / location" htmlFor={`loc-city-${crane.id}`} required>
              <TextInput
                id={`loc-city-${crane.id}`}
                value={city}
                onChange={setCity}
                placeholder="e.g. Indore"
              />
            </Field>

            <Field label="State" htmlFor={`loc-state-${crane.id}`} required>
              <Select
                id={`loc-state-${crane.id}`}
                value={stateCode}
                onChange={setStateCode}
                options={states}
                placeholder="Select a state"
              />
            </Field>

            <Field
              label="Pincode"
              htmlFor={`loc-pincode-${crane.id}`}
              required
              error={pincode.trim() !== "" && !pincodeValid ? "Enter a valid six-digit pincode." : null}
            >
              <TextInput
                id={`loc-pincode-${crane.id}`}
                value={pincode}
                onChange={setPincode}
                inputMode="numeric"
                placeholder="6 digits"
              />
            </Field>

            {error ? (
              <Alert tone="error" title="Location not updated">
                {error}
              </Alert>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function FreshnessCell({
  crane,
  busy,
  onConfirm,
}: {
  crane: Crane;
  busy: boolean;
  onConfirm: () => void;
}) {
  if (needsStatusCheck(crane)) {
    const days = crane.freshness.daysSinceUpdate;
    return (
      <div className="min-w-0">
        <StatusPill tone="amber">Check due</StatusPill>
        <p className="mt-1 text-[13px] text-slate-500">
          Not confirmed for {days} {days === 1 ? "day" : "days"}
        </p>
        <button type="button" onClick={onConfirm} disabled={busy} className={cn(ROW_LINK, "mt-1")}>
          Confirm
        </button>
      </div>
    );
  }

  return <span className="text-[14px] text-slate-500">{confirmedLabel(crane.freshness.daysSinceUpdate)}</span>;
}

function LoadChartCell({
  crane,
  onUpload,
  onDownload,
}: {
  crane: Crane;
  onUpload: (file: File) => void;
  onDownload: () => void;
}) {
  if (crane.loadChart) {
    return (
      <button
        type="button"
        onClick={onDownload}
        title={`Download ${crane.loadChart.fileName}`}
        className={cn(ROW_LINK, "inline-flex items-center gap-1.5")}
      >
        <Check className="size-3.5 text-emerald-600" aria-hidden />
        Load chart
      </button>
    );
  }

  return (
    <label
      className={cn(
        "inline-flex cursor-pointer items-center rounded-sm text-[13px] font-medium text-slate-500 transition-colors",
        "hover:text-accent-400 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-500",
      )}
    >
      Add chart
      <input
        type="file"
        className="sr-only"
        accept=".pdf,.png,.jpg,.jpeg"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onUpload(file);
          event.target.value = "";
        }}
      />
    </label>
  );
}

function StatusControl({ crane, actions }: { crane: Crane; actions: CraneActions }) {
  const [editor, setEditor] = useState(false);
  const [draftStatus, setDraftStatus] = useState<string>(crane.currentStatus);
  const [draftDeployed, setDraftDeployed] = useState(crane.isDeployed);
  const [draftFrom, setDraftFrom] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = craneStatusLabel(crane.currentStatus);
  const tone = STATUS_TONES[crane.currentStatus];

  const openEditor = () => {
    setDraftStatus(crane.currentStatus);
    setDraftDeployed(crane.isDeployed);
    setDraftFrom(crane.availableFrom ? crane.availableFrom.slice(0, 10) : "");
    setError(null);
    setEditor(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await actions.onQuickUpdate(crane, {
        currentStatus: draftStatus,
        currentLocation: crane.currentLocation,
        stateCode: crane.stateCode,
        availableFrom: isBusyStatus(draftStatus) ? draftFrom || null : null,
        expectedReadyDate: crane.expectedReadyDate ?? null,
        isDeployed: isBusyStatus(draftStatus) && draftDeployed,
      });
      setEditor(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the status.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-label={`Change status for ${craneName(crane)}`}
        onClick={openEditor}
        className="inline-flex items-center gap-1 rounded-sm transition-colors hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
      >
        <StatusPill tone={tone}>{label}</StatusPill>
        <ChevronDown className="size-3.5 text-slate-500" aria-hidden />
      </button>

      {crane.isDeployed ? (
        <p className="mt-1 text-[13px] text-slate-500">Deployed to {crane.currentLocation}</p>
      ) : null}
      {crane.availableFrom && isBusyStatus(crane.currentStatus) ? (
        <p className="mt-1 text-[13px] text-slate-500">From {formatDate(crane.availableFrom)}</p>
      ) : null}

      {editor ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(false);
          }}
          title={`Update status · ${craneName(crane)}`}
          description="The change is saved to your fleet immediately."
          className="sm:max-w-[480px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[13px]"
                onClick={() => setEditor(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[13px]"
                onClick={() => void save()}
                disabled={saving}
              >
                {saving ? <Spinner /> : null}
                Save status
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <Field label="Status" htmlFor={`crane-status-${crane.id}`}>
              <Select
                id={`crane-status-${crane.id}`}
                value={draftStatus}
                onChange={setDraftStatus}
                options={CRANE_STATUS_VALUES.map((status) => ({
                  value: status,
                  label: craneStatusLabel(status),
                }))}
                placeholder="Choose status"
              />
            </Field>

            {isBusyStatus(draftStatus) ? (
              <label className="flex items-start gap-2 text-[13px] text-slate-700">
                <input
                  type="checkbox"
                  checked={draftDeployed}
                  onChange={(event) => setDraftDeployed(event.target.checked)}
                  className="mt-0.5 size-4 accent-accent-500"
                />
                <span>
                  Deployed to the booked enquiry site
                  <span className="mt-0.5 block text-[13px] text-slate-500">
                    Turns on only for a reserved crane and moves the crane to the enquiry's city and state.
                  </span>
                </span>
              </label>
            ) : null}

            {isBusyStatus(draftStatus) ? (
              <Field
                label="Available from"
                htmlFor={`crane-available-${crane.id}`}
                hint="Required for Reserved."
              >
                <TextInput
                  id={`crane-available-${crane.id}`}
                  type="date"
                  value={draftFrom}
                  onChange={setDraftFrom}
                />
              </Field>
            ) : null}

            {error ? (
              <Alert tone="error" title="Status not updated">
                {error}
              </Alert>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function RowMenu({
  crane,
  actions,
  onDeactivate,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
}) {
  const navigate = useNavigate();
  const items: MenuItemSpec[] = [
    {
      label: "Edit",
      icon: <Pencil className="size-4" aria-hidden />,
      onSelect: () =>
        void navigate({ to: "/app/fleet/$craneId/edit", params: { craneId: crane.id } }),
    },
    {
      label: "Duplicate",
      icon: <Copy className="size-4" aria-hidden />,
      onSelect: () => actions.onDuplicate(crane),
    },
    {
      label: "Confirm current status",
      icon: <Check className="size-4" aria-hidden />,
      onSelect: () => actions.onConfirm(crane),
      disabled: actions.busy,
    },
    crane.isActive
      ? { label: "Deactivate", tone: "danger", onSelect: () => onDeactivate(crane) }
      : { label: "Reactivate", onSelect: () => actions.onReactivate(crane) },
  ];

  return <Menu label={`Actions for ${craneName(crane)}`} items={items} />;
}

function CraneIdentity({ crane }: { crane: Crane }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/app/fleet/$craneId/edit"
          params={{ craneId: crane.id }}
          className="text-[16px] font-medium text-white transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
        >
          {craneName(crane)}
        </Link>
        {!crane.isActive ? (
          <StatusPill tone="muted">Deactivated</StatusPill>
        ) : null}
      </div>
      <p className="mt-1 text-[14px] text-slate-400">{detailLine(crane)}</p>
      <p className="enq-value-mono mt-0.5 text-[13px]">{crane.serialRegistrationNo}</p>
    </div>
  );
}

function FleetRow({
  crane,
  actions,
  onDeactivate,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
}) {
  return (
    <tr className={cn(!crane.isActive && "opacity-60")}>
      <td className="px-3 py-4 pl-6 align-top">
        <CraneIdentity crane={crane} />
      </td>
      <td className="px-3 py-4 align-top">
        <StatusControl crane={crane} actions={actions} />
      </td>
      <td className="px-3 py-4 align-top">
        <LocationControl crane={crane} actions={actions} />
      </td>
      <td className="px-3 py-4 align-top">
        <FreshnessCell
          crane={crane}
          busy={actions.busy}
          onConfirm={() => actions.onConfirm(crane)}
        />
      </td>
      <td className="px-3 py-4 align-top">
        <LoadChartCell
          crane={crane}
          onUpload={(file) => actions.onUploadChart(crane, file)}
          onDownload={() => actions.onDownloadChart(crane)}
        />
      </td>
      <td className="px-3 py-4 text-right align-top">
        <RowMenu crane={crane} actions={actions} onDeactivate={onDeactivate} />
      </td>
    </tr>
  );
}

function MobileFleetRow({
  crane,
  actions,
  onDeactivate,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
}) {
  return (
    <div className={cn("px-5 py-4 sm:px-6", !crane.isActive && "opacity-60")}>
      <div className="flex items-start justify-between gap-3">
        <CraneIdentity crane={crane} />
        <RowMenu crane={crane} actions={actions} onDeactivate={onDeactivate} />
      </div>
      <dl className="mt-4 grid gap-x-6 gap-y-4 border-t border-ink-800 pt-4 sm:grid-cols-2">
        <CellFact label="Status">
          <StatusControl crane={crane} actions={actions} />
        </CellFact>
        <CellFact label="Load chart">
          <LoadChartCell
            crane={crane}
            onUpload={(file) => actions.onUploadChart(crane, file)}
            onDownload={() => actions.onDownloadChart(crane)}
          />
        </CellFact>
        <CellFact label="Location" className="sm:col-span-2">
          <LocationControl crane={crane} actions={actions} />
        </CellFact>
        <CellFact label="Confirmed" className="sm:col-span-2">
          <FreshnessCell
            crane={crane}
            busy={actions.busy}
            onConfirm={() => actions.onConfirm(crane)}
          />
        </CellFact>
      </dl>
    </div>
  );
}

function ConfirmAllDialog({
  cranes,
  busy,
  onClose,
  onConfirm,
}: {
  cranes: Crane[];
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const shown = cranes.slice(0, 6).map((crane) => crane.serialRegistrationNo);
  const extra = cranes.length - shown.length;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Confirm crane details"
      description="This re-stamps the status and location as checked. It does not change either value."
      className="sm:max-w-[520px]"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-secondary !py-1.5 !text-[13px]"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary !py-1.5 !text-[13px]"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? <Spinner /> : null}
            Confirm {cranes.length} {cranes.length === 1 ? "crane" : "cranes"}
          </button>
        </div>
      }
    >
      <p className="text-[15px] leading-6 text-slate-400">
        Confirm that the status and location are still right for these cranes.
      </p>
      <ul className="mt-3 enq-value-mono space-y-1 text-[13px]">
        {shown.map((serial) => (
          <li key={serial}>{serial}</li>
        ))}
        {extra > 0 ? <li>and {extra} more</li> : null}
      </ul>
    </Dialog>
  );
}

function DeactivateDialog({
  crane,
  onClose,
  onConfirm,
}: {
  crane: Crane;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Deactivate ${craneName(crane)}?`}
      description="It stays in your records and can be reactivated later. SML will stop offering it."
      className="sm:max-w-[480px]"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary !py-1.5 !text-[13px]" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary !py-1.5 !text-[13px]" onClick={onConfirm}>
            Deactivate
          </button>
        </div>
      }
    >
      <p className="enq-value-mono text-[13px]">{crane.serialRegistrationNo}</p>
    </Dialog>
  );
}

function FleetSkeleton() {
  return (
    <div className="divide-y divide-ink-800 border-t border-ink-800" aria-busy="true" aria-label="Loading cranes">
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="flex animate-pulse items-center gap-8 px-6 py-5 motion-reduce:animate-none">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-44 rounded bg-ink-800" />
            <div className="h-3 w-28 rounded bg-ink-800" />
          </div>
          <div className="hidden h-6 w-24 rounded-full bg-ink-800 lg:block" />
          <div className="hidden h-3 w-40 rounded bg-ink-800 lg:block" />
          <div className="hidden h-3 w-28 rounded bg-ink-800 lg:block" />
          <div className="hidden h-3 w-20 rounded bg-ink-800 lg:block" />
        </div>
      ))}
    </div>
  );
}

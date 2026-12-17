import { formatCalendarDate } from "@/lib/format";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  EMPTY_ENQUIRY_FORM,
  addLine,
  createEnquiry,
  emptyLine,
  enquiryToForm,
  getEnquiry,
  getLine,
  lineToForm,
  updateEnquiry,
  updateLine,
  type EnquiryForm,
  type EnquiryLineForm,
  lineStatusFromTrail,
} from "@/lib/enquiries";
import { fetchReferenceData, type ReferenceOption } from "@/lib/fleet";
import { ApiError } from "@/lib/api";
import { Alert } from "@/components/ui/alert";
import {
  FormMeta,
  FormSection,
  FormShell,
  FormStatusShell,
  FormTabs,
  type FormStep,
} from "@/components/ui/form-sheet";
import { cn } from "@/lib/cn";
import { Spinner } from "@/components/ui/spinner";
import {
  Field,
  Select,
  TextArea,
  TextInput,
} from "@/components/ui/form";

/**
 * Enquiry intake, one group of information at a time.
 *
 * The form is split into tabs (site, crane & lift, schedule, scope & terms,
 * review) instead of one long scroll. On the line tabs a row of line chips
 * picks which crane requirement is being edited, so each screen stays short.
 * Create and edit share the same fields; cancelled lines are left out and
 * raised RFQs are untouched.
 */

type LineGroupKey = "crane" | "schedule" | "terms";

const ENQUIRY_STEPS = ["site", "crane", "schedule", "terms", "review"] as const;
type EnquiryStep = (typeof ENQUIRY_STEPS)[number];

export function EnquiryFormPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false }) as { enquiryId?: string };
  const editing = Boolean(params.enquiryId);

  const reference = useQuery({
    queryKey: ["reference-data"],
    queryFn: fetchReferenceData,
  });
  const existing = useQuery({
    queryKey: ["enquiry", params.enquiryId],
    queryFn: () => getEnquiry(params.enquiryId as string),
    enabled: editing,
  });

  const [form, setForm] = useState<EnquiryForm>(EMPTY_ENQUIRY_FORM);
  const [lines, setLines] = useState<EnquiryLineForm[]>([emptyLine()]);
  /** An id means an existing line; null means a line added on this screen. */
  const [lineIds, setLineIds] = useState<Array<string | null>>([null]);
  /** The values loaded from the server, used to skip unchanged line writes. */
  const [originalLines, setOriginalLines] = useState<EnquiryLineForm[]>([emptyLine()]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState(0);
  const [activeLine, setActiveLine] = useState(0);
  /** Field messages. Header fields by name; line fields as "<line index>.<field>". */
  const [errors, setErrors] = useState<Record<string, string>>({});

  if (editing && existing.data && !loaded) {
    const active = existing.data.enquiry.lines.filter((line) => !line.cancelledAt);
    setForm(enquiryToForm(existing.data.enquiry));
    setLines(active.map(lineToForm));
    setLineIds(active.map((line) => line.id));
    setOriginalLines(active.map(lineToForm));
    setLoaded(true);
  }

  // Lines whose crane is booked (they read "Booked"). The server refuses to
  // change them, or the site their crane is going to, so the form does too.
  const bookedLineIds = useMemo(
    () =>
      new Set(
        (existing.data?.enquiry.lines ?? [])
          .filter((line) => lineStatusFromTrail(line.trailStatus) === "Booked")
          .map((line) => line.id),
      ),
    [existing.data],
  );
  const siteLocked = editing && bookedLineIds.size > 0;

  const set = <K extends keyof EnquiryForm>(key: K, value: EnquiryForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    clearErrors([key]);
  };

  function clearErrors(keys: string[]) {
    setErrors((prev) => {
      if (!keys.some((key) => key in prev)) return prev;
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  }

  /**
   * Checks the given steps. A line already saved and left untouched is skipped
   * when editing, so an older enquiry with a gap in it can still be saved.
   * `step` and `line` say where the first problem is.
   */
  function check(ids: EnquiryStep[]) {
    const found: Record<string, string> = {};
    let failStep: number | null = null;
    let failLine = 0;
    for (const id of ids) {
      const index = ENQUIRY_STEPS.indexOf(id);
      if (id === "site") {
        const own = siteErrors(form);
        Object.assign(found, own);
        if (failStep === null && Object.keys(own).length > 0) failStep = index;
      } else if (id === "crane" || id === "schedule") {
        lines.forEach((line, i) => {
          if (editing && lineIds[i] && sameLineForm(originalLines[i], line)) return;
          const own = lineErrors(line, id, editing && lineIds[i] ? originalLines[i] : undefined);
          for (const [key, message] of Object.entries(own)) found[`${i}.${key}`] = message;
          if (failStep === null && Object.keys(own).length > 0) {
            failStep = index;
            failLine = i;
          }
        });
      }
    }
    return { found, failStep, failLine };
  }

  /** Moves to `target`; going forward on a new enquiry stops at the first earlier step with a problem (a line added later can leave a gap behind). */
  function goTo(target: number) {
    if (editing || target <= step) {
      setStep(target);
      return;
    }
    const result = check(ENQUIRY_STEPS.slice(0, target) as unknown as EnquiryStep[]);
    if (result.failStep === null) {
      setStep(target);
      return;
    }
    setErrors((prev) => ({ ...prev, ...result.found }));
    setStep(result.failStep);
    setActiveLine(result.failLine);
  }

  const lastStep = ENQUIRY_STEPS.length - 1;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    // Enter in a field on an earlier tab moves on rather than creating the enquiry.
    if (!editing && step < lastStep) {
      goTo(step + 1);
      return;
    }
    setError(null);
    const result = check(["site", "crane", "schedule"]);
    if (result.failStep !== null) {
      setErrors(result.found);
      setStep(result.failStep);
      setActiveLine(result.failLine);
      setError("Some required details are missing or not valid. They are marked below.");
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const enquiryId = params.enquiryId as string;
        await updateEnquiry(enquiryId, form);

        // Only write lines the user actually changed. New rows are inserted;
        // existing rows keep their id so an RFQ already raised from the line
        // is never touched by this screen.
        for (let index = 0; index < lines.length; index += 1) {
          const lineId = lineIds[index];
          const line = lines[index];
          if (!line) continue;
          if (lineId) {
            if (!sameLineForm(originalLines[index], line)) {
              await updateLine(lineId, line);
            }
          } else {
            await addLine(enquiryId, line);
          }
        }

        await queryClient.invalidateQueries({ queryKey: ["enquiry", enquiryId] });
        await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
        await queryClient.invalidateQueries({ queryKey: ["raisable-lines"] });
        void navigate({
          to: "/app/enquiries/$enquiryId",
          params: { enquiryId },
        });
      } else {
        const created = await createEnquiry(form, lines);
        await queryClient.invalidateQueries({ queryKey: ["enquiries"] });
        void navigate({
          to: "/app/enquiries/$enquiryId",
          params: { enquiryId: created.enquiry.id },
        });
      }
    } catch (err) {
      if (err instanceof ApiError && err.details.length > 0) {
        // Put each server message under its field when it names one.
        const mapped: Record<string, string> = {};
        for (const detail of err.details) {
          const match = /^lines(?:\.|\[)(\d+)(?:\]\.?|\.)(\w+)$/.exec(detail.path);
          mapped[match ? `${match[1]}.${match[2]}` : detail.path] = detail.message;
        }
        setErrors(mapped);
        setError(`${err.message}: ${err.details.map((d) => d.message).join(" · ")}`);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not save the enquiry.");
      }
    } finally {
      setSaving(false);
    }
  }

  if (editing && existing.isPending) {
    return (
      <FormStatusShell>
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      </FormStatusShell>
    );
  }
  if (editing && existing.isError) {
    return (
      <FormStatusShell>
        <Alert tone="error">Could not load that enquiry.</Alert>
      </FormStatusShell>
    );
  }
  // Reached by a link: the server refuses to change a lost enquiry.
  if (editing && existing.data?.enquiry.overallStatus === "LOST") {
    return (
      <FormStatusShell>
        <Alert tone="info">This enquiry is lost, so it can no longer be edited.</Alert>
      </FormStatusShell>
    );
  }

  const u = (key: keyof EnquiryForm) => ({
    value: form[key] as string,
    onChange: (value: string) => set(key, value as never),
  });

  const states = reference.data?.states ?? [];
  const craneTypes = reference.data?.craneTypes ?? [];
  const craneName = (code: string) => craneTypes.find((c) => c.code === code)?.name ?? "";
  const lineReady = (line: EnquiryLineForm) => Boolean(line.craneTypeCode && line.capacityT);

  /** Every field of one line, grouped like the tabs, for the review step. */
  const reviewGroups = (line: EnquiryLineForm) => [
    {
      title: "Crane & lift",
      step: 1,
      note: "",
      rows: [
        ["Crane type", craneName(line.craneTypeCode)],
        ["Crane model", line.craneModel],
        ["YOM", line.yom],
        ["Capacity", line.capacityT ? `${line.capacityT} t` : ""],
        ["Weight to be lifted", line.liftLoadT ? `${line.liftLoadT} t` : ""],
        ["Height to be lifted", line.liftHeightM ? `${line.liftHeightM} m` : ""],
        ["Application", line.applicationDescription],
        ["Configuration", line.craneConfiguration],
      ],
    },
    {
      title: "Schedule",
      step: 2,
      note: "",
      rows: [
        ["Required start", line.requiredStartDate ? formatCalendarDate(line.requiredStartDate) : ""],
        ["Duration", line.durationValue ? `${line.durationValue} ${line.durationUnit === "MONTHS" ? "months" : "days"}` : ""],
        ["Working days / month", line.workingDaysPerMonth],
      ],
    },
    {
      title: "Scope & terms",
      step: 3,
      note: `${TERM_KEYS.filter((key) => Boolean(line[key])).length} of ${TERM_KEYS.length} filled`,
      rows: [
        ["OT charges", line.otCharges],
        ["Breakdown charges", line.breakdownTerms],
        ["Diesel scope", line.dieselScope],
        ["Working hours (per day)", line.workingHoursPerDay],
        ["Shift", line.shift],
        ["Crane age criterion", line.craneAgeCriteriaYears ? `${line.craneAgeCriteriaYears} years` : ""],
        ["Support crane", line.supportCraneScope],
        ["Steel mats / ground prep", line.steelMatsGroundPrepScope],
        ["EHS / HR requirements", line.ehsHrCompliance],
        ["Insurance coverage", line.insuranceTerms],
        ["Additional manpower", line.additionalManpowerScope],
        ["Right of way (ROW)", line.rowScope],
      ],
    },
  ] satisfies Array<{ title: string; step: number; note: string; rows: Array<[string, string]> }>;

  const steps: FormStep[] = [
    { id: "site", label: "Site", done: Boolean(form.siteStateCode && form.shipToCity) },
    {
      id: "crane",
      label: "Crane & lift",
      done: lines.length > 0 && lines.every(lineReady),
      hint: `${lines.length} ${lines.length === 1 ? "line" : "lines"}`,
    },
    { id: "schedule", label: "Schedule", done: lines.length > 0 && lines.every(scheduleReady) },
    { id: "terms", label: "Scope & terms", hint: "Optional" },
    { id: "review", label: "Review" },
  ];
  const current: EnquiryStep = ENQUIRY_STEPS[step] ?? "site";
  const lineIndex = Math.min(activeLine, Math.max(0, lines.length - 1));

  function addNewLine() {
    setLines((prev) => [...prev, emptyLine()]);
    setLineIds((prev) => [...prev, null]);
    setOriginalLines((prev) => [...prev, emptyLine()]);
    setActiveLine(lines.length);
    if (current === "site" || current === "review") setStep(1);
  }

  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
    setLineIds((prev) => prev.filter((_, i) => i !== index));
    setOriginalLines((prev) => prev.filter((_, i) => i !== index));
    setActiveLine((prev) => Math.max(0, prev > index ? prev - 1 : Math.min(prev, lines.length - 2)));
    setErrors({});
  }

  const lineChips = (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {lines.map((line, index) => {
        const selected = index === lineIndex;
        const name = craneName(line.craneTypeCode);
        const removable = lines.length > 1 && !lineIds[index];
        return (
          <span
            key={lineIds[index] ?? `new-${index}`}
            className={cn(
              "inline-flex items-center rounded-lg border text-[14px] transition-colors",
              selected ? "border-accent-500 bg-accent-500/10 text-white" : "border-ink-800 text-slate-600 hover:border-ink-700 hover:text-white",
            )}
          >
            <button type="button" onClick={() => setActiveLine(index)} className="flex items-center gap-2 py-1.5 pr-2 pl-3" aria-pressed={selected}>
              <span className={cn("font-mono text-[12px]", selected ? "text-accent-500" : "text-slate-500")}>L{index + 1}</span>
              <span className="font-medium">
                {name || "New line"}
                {line.capacityT ? ` · ${line.capacityT} t` : ""}
              </span>
              {!lineReady(line) || !scheduleReady(line) ? <span className="size-1.5 rounded-full bg-amber-500" title="Required fields missing" aria-hidden /> : null}
            </button>
            {removable ? (
              <button
                type="button"
                onClick={() => removeLine(index)}
                className="mr-1 grid size-6 place-items-center rounded-md text-slate-500 hover:bg-ink-850 hover:text-red-600"
                aria-label={`Remove line ${index + 1}`}
                title="Remove this line"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </span>
        );
      })}
      <button type="button" onClick={addNewLine} className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-ink-700 px-3 py-1.5 text-[14px] font-medium text-slate-600 hover:text-white">
        <Plus className="size-4" aria-hidden />
        Add line
      </button>
    </div>
  );

  const activeLineForm = lines[lineIndex];
  const activeLineId = lineIds[lineIndex];
  const lineEditor = (group: LineGroupKey) =>
    activeLineId && bookedLineIds.has(activeLineId) ? (
      <p className="text-[14px] text-slate-500">
        A crane is booked on line {lineIndex + 1}, so it can no longer be changed.
      </p>
    ) : activeLineForm ? (
      <LineFields
        key={`${lineIds[lineIndex] ?? `new-${lineIndex}`}-${group}`}
        idPrefix={`line-${lineIndex}`}
        value={activeLineForm}
        onChange={(next) => {
          setLines((prev) => prev.map((l, i) => (i === lineIndex ? next : l)));
          clearErrors((Object.keys(next) as Array<keyof EnquiryLineForm>).filter((k) => next[k] !== activeLineForm[k]).map((k) => `${lineIndex}.${k}`));
        }}
        errors={Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(`${lineIndex}.`)).map(([k, v]) => [k.slice(String(lineIndex).length + 1), v]))}
        craneTypes={craneTypes}
        title={`Line ${lineIndex + 1}`}
        group={group}
      />
    ) : (
      <p className="text-[14px] text-slate-500">No active lines. Add the first crane requirement.</p>
    );

  const stateName = states.find((state: ReferenceOption) => state.code === form.siteStateCode)?.name;

  const actions = (
    <>
      {step > 0 ? (
        <button type="button" className="btn-secondary !py-2" onClick={() => setStep(step - 1)}>
          <ArrowLeft className="size-4" aria-hidden />
          Back
        </button>
      ) : null}
      {step < lastStep ? (
        <button
          type="button"
          className={editing ? "btn-secondary !py-2" : "btn-primary btn-gradient !py-2"}
          onClick={() => goTo(step + 1)}
        >
          Next: {steps[step + 1]?.label}
          <ArrowRight className="size-4" aria-hidden />
        </button>
      ) : null}
      {editing || step === lastStep ? (
        <button type="submit" className="btn-primary btn-gradient !py-2" disabled={saving}>
          {saving ? "Saving…" : editing ? "Save enquiry" : "Create enquiry"}
        </button>
      ) : null}
      <Link
        to={editing ? "/app/enquiries/$enquiryId" : "/app/enquiries"}
        params={editing ? { enquiryId: params.enquiryId as string } : {}}
        className="px-2 text-[14px] font-medium text-slate-500 hover:text-white"
      >
        Cancel
      </Link>
    </>
  );

  return (
    <FormShell
      title={editing ? "Edit enquiry" : "New enquiry"}
      description="Capture where the crane is needed and the requirements for each line. Vendor terms are chosen when the RFQ is raised."
      meta={
        <>
          <FormMeta>{editing ? "Editing" : "New record"}</FormMeta>
          {editing && existing.data ? <FormMeta mono>{existing.data.enquiry.enquiryNo}</FormMeta> : null}
          <FormMeta>
            {lines.length} {lines.length === 1 ? "line" : "lines"}
          </FormMeta>
        </>
      }
      tabs={<FormTabs steps={steps} active={step} onChange={goTo} />}
      error={error}
      onSubmit={onSubmit}
      submitLabel={editing ? "Save enquiry" : "Create enquiry"}
      saving={saving}
      actions={actions}
      note={editing ? "Existing RFQs are not changed." : `Step ${step + 1} of ${steps.length}`}
    >
      {current === "site" ? (
        <FormSection title="Where the crane is needed" aside="Enquiry details">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Enquiry date" htmlFor="enquiryDate">
              <TextInput id="enquiryDate" type="date" {...u("enquiryDate")} />
            </Field>
            <Field label="State" htmlFor="siteStateCode" required error={errors["siteStateCode"]}>
              <Select
                id="siteStateCode"
                invalid={Boolean(errors["siteStateCode"])}
                value={form.siteStateCode}
                onChange={(value) => set("siteStateCode", value)}
                options={states.map((s: ReferenceOption) => ({ value: s.code, label: s.name }))}
                disabled={siteLocked}
              />
            </Field>
            <Field
              label="City"
              htmlFor="shipToCity"
              required
              error={errors["shipToCity"]}
              hint={siteLocked ? "A crane is already booked for this site, so the site can't be changed." : undefined}
            >
              <TextInput
                id="shipToCity"
                invalid={Boolean(errors["shipToCity"])}
                disabled={siteLocked}
                {...u("shipToCity")}
              />
            </Field>
          </div>
        </FormSection>
      ) : null}

      {current === "crane" || current === "schedule" || current === "terms" ? (
        <FormSection
          title={current === "crane" ? "Crane & lift" : current === "schedule" ? "Schedule" : "Scope & terms"}
          aside={`Line ${lineIndex + 1} of ${lines.length}`}
        >
          {lineChips}
          {lineEditor(current)}
        </FormSection>
      ) : null}

      {current === "review" ? (
        <FormSection title="Review" aside={`Line ${lineIndex + 1} of ${lines.length}`}>
          <dl className="grid gap-x-6 gap-y-3 rounded-xl border border-ink-800 p-4 sm:grid-cols-3">
            {[
              ["Enquiry date", form.enquiryDate || "—"],
              ["State", stateName ?? "—"],
              ["City", form.shipToCity || "—"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-[13px] text-slate-500">{label}</dt>
                <dd className="text-[15px] font-medium text-white">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-6">{lineChips}</div>
          {activeLineForm ? (
            <div className="space-y-4">
              {reviewGroups(activeLineForm).map((group) => (
                <section key={group.title} className="rounded-xl border border-ink-800">
                  <header className="flex items-center justify-between gap-3 border-b border-ink-800 px-4 py-2.5">
                    <h3 className="text-[13px] font-semibold tracking-[0.12em] text-slate-500 uppercase 2xl:text-[14px]">
                      {group.title}
                      {group.note ? <span className="ml-2 font-medium tracking-normal normal-case">· {group.note}</span> : null}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setStep(group.step)}
                      className="inline-flex items-center gap-1.5 text-[14px] font-medium text-accent-400 hover:text-accent-500"
                    >
                      <Pencil className="size-3.5" aria-hidden />
                      Edit
                    </button>
                  </header>
                  <dl className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
                    {group.rows.map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-[13px] text-slate-500 2xl:text-[14px]">{label}</dt>
                        <dd className={cn("text-[15px] break-words 2xl:text-[16px]", value ? "font-medium text-white" : "text-slate-500")}>
                          {value || "—"}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          ) : null}
        </FormSection>
      ) : null}
    </FormShell>
  );
}

/** Scope and terms fields, counted on the review tab. */
const TERM_KEYS: Array<keyof EnquiryLineForm> = [
  "otCharges",
  "breakdownTerms",
  "dieselScope",
  "workingHoursPerDay",
  "shift",
  "craneAgeCriteriaYears",
  "supportCraneScope",
  "steelMatsGroundPrepScope",
  "ehsHrCompliance",
  "insuranceTerms",
  "additionalManpowerScope",
  "rowScope",
];

/** All line fields are strings after `lineToForm`, so a shallow compare is enough. */
/** The schedule fields are all required on a line. */
/** Same wording as the server, so a message reads the same wherever it comes from. */
function siteErrors(form: EnquiryForm): Record<string, string> {
  const out: Record<string, string> = {};
  if (!form.siteStateCode) out["siteStateCode"] = "Choose the state";
  if (form.shipToCity.trim().length < 2) out["shipToCity"] = "Enter the delivery city";
  return out;
}

/**
 * The same rules as the server (decided 2026-12-15): a real year no later than
 * this one, lift weight and height above 0, the lift within the required
 * capacity, and a new or changed start date of today or later. `original` is
 * the saved line when editing, so an unchanged past date keeps working.
 */
function lineErrors(
  line: EnquiryLineForm,
  group: "crane" | "schedule",
  original?: EnquiryLineForm,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (group === "crane") {
    if (!line.craneTypeCode) out["craneTypeCode"] = "Choose the crane type";
    if (!line.capacityT.trim()) out["capacityT"] = "Enter the required capacity in tonnes";
    else if (!(Number(line.capacityT) > 0)) out["capacityT"] = "Required capacity must be greater than 0";
    const yom = line.yom.trim();
    const thisYear = new Date().getFullYear();
    if (yom && (!/^\d{4}$/.test(yom) || Number(yom) < 1950 || Number(yom) > thisYear)) {
      out["yom"] = `Enter a year from 1950 to ${thisYear}`;
    }
    const lift = line.liftLoadT.trim();
    if (lift && !(Number(lift) > 0)) out["liftLoadT"] = "Weight to be lifted must be greater than 0";
    else if (lift && Number(line.capacityT) > 0 && Number(lift) > Number(line.capacityT)) {
      out["liftLoadT"] = "Weight to be lifted cannot exceed the required capacity";
    }
    const height = line.liftHeightM.trim();
    if (height && !(Number(height) > 0)) out["liftHeightM"] = "Height to be lifted must be greater than 0";
  } else {
    if (!line.requiredStartDate) out["requiredStartDate"] = "Enter the required start date";
    else if (
      line.requiredStartDate !== original?.requiredStartDate &&
      line.requiredStartDate < new Date().toLocaleDateString("en-CA")
    ) {
      out["requiredStartDate"] = "The required start date must be today or later";
    }
    if (!line.durationValue.trim()) out["durationValue"] = "Enter the duration";
    else if (!(Number(line.durationValue) > 0)) out["durationValue"] = "Duration must be greater than 0";
    if (!line.durationUnit) out["durationUnit"] = "Choose Days or Months";
    const days = line.workingDaysPerMonth.trim();
    if (!days) out["workingDaysPerMonth"] = "Enter the working days per month";
    else if (!Number.isInteger(Number(days))) out["workingDaysPerMonth"] = "Working days per month must be a whole number";
    else if (Number(days) < 1) out["workingDaysPerMonth"] = "Working days per month cannot be below 1";
    else if (Number(days) > 31) out["workingDaysPerMonth"] = "Working days per month cannot exceed 31";
  }
  return out;
}

function scheduleReady(line: EnquiryLineForm): boolean {
  return Boolean(
    line.requiredStartDate && line.durationValue.trim() && line.durationUnit && line.workingDaysPerMonth.trim(),
  );
}

function sameLineForm(original: EnquiryLineForm | undefined, current: EnquiryLineForm): boolean {
  if (!original) return false;
  return (Object.keys(current) as Array<keyof EnquiryLineForm>).every(
    (key) => original[key] === current[key],
  );
}

// --- single line screen -----------------------------------------------------

/** Add a line to an enquiry, or correct one. */
export function EnquiryLineEditorPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false }) as {
    enquiryId?: string;
    lineId?: string;
  };
  const editing = Boolean(params.lineId);

  const reference = useQuery({
    queryKey: ["reference-data"],
    queryFn: fetchReferenceData,
  });
  const existing = useQuery({
    queryKey: ["line", params.lineId],
    queryFn: () => getLine(params.lineId as string),
    enabled: editing,
  });

  const [line, setLine] = useState<EnquiryLineForm>(emptyLine());
  const [lineStep, setLineStep] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (editing && existing.data && !loaded) {
    setLine(lineToForm(existing.data.line));
    setLoaded(true);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      if (editing) {
        await updateLine(params.lineId as string, line);
        const enquiryId = existing.data?.line.enquiryId ?? params.enquiryId;
        await queryClient.invalidateQueries({ queryKey: ["line", params.lineId] });
        await queryClient.invalidateQueries({ queryKey: ["enquiry", enquiryId] });
        void navigate({
          to: "/app/enquiries/$enquiryId",
          params: { enquiryId: enquiryId as string },
        });
      } else {
        await addLine(params.enquiryId as string, line);
        await queryClient.invalidateQueries({ queryKey: ["enquiry", params.enquiryId] });
        void navigate({
          to: "/app/enquiries/$enquiryId",
          params: { enquiryId: params.enquiryId as string },
        });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the line.");
    } finally {
      setSaving(false);
    }
  }

  if (editing && existing.isPending) {
    return (
      <FormStatusShell>
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      </FormStatusShell>
    );
  }
  if (editing && existing.isError) {
    return (
      <FormStatusShell>
        <Alert tone="error">Could not load that line.</Alert>
      </FormStatusShell>
    );
  }
  // Reached by a link: a booked or cancelled line is not editable (the server
  // refuses it too), so say so instead of offering a form that cannot save.
  const loadedLine = existing.data?.line;
  if (editing && loadedLine && (loadedLine.cancelledAt || lineStatusFromTrail(loadedLine.trailStatus) === "Booked")) {
    return (
      <FormStatusShell>
        <Alert tone="info">
          {loadedLine.cancelledAt
            ? "This line is cancelled, so it can no longer be edited."
            : "A crane is booked on this line, so it can no longer be edited."}
        </Alert>
      </FormStatusShell>
    );
  }

  const enquiryId = existing.data?.line.enquiryId ?? params.enquiryId;

  return (
    <FormShell
      title={editing ? "Edit line item" : "Add line item"}
      description="One crane requirement and the terms that belong to it. Vendor-specific terms are agreed on the RFQ."
      meta={
        <>
          <FormMeta>{editing ? "Editing line" : "New line"}</FormMeta>
          {existing.data ? (
            <FormMeta mono>{existing.data.line.lineNo}</FormMeta>
          ) : null}
        </>
      }
      error={error}
      onSubmit={onSubmit}
      submitLabel={editing ? "Save line" : "Add line"}
      saving={saving}
      secondary={
        <Link
          to="/app/enquiries/$enquiryId"
          params={{ enquiryId: enquiryId as string }}
          className="btn-secondary !py-2"
        >
          Cancel
        </Link>
      }
      note={editing ? "Raised RFQs keep the terms they were sent with." : undefined}
      tabs={
        <FormTabs
          steps={[
            { id: "crane", label: "Crane & lift", done: Boolean(line.craneTypeCode && line.capacityT) },
            { id: "schedule", label: "Schedule", done: scheduleReady(line) },
            { id: "terms", label: "Scope & terms", hint: "Optional" },
          ]}
          active={lineStep}
          onChange={setLineStep}
        />
      }
    >
      <FormSection title={["Crane & lift", "Schedule", "Scope & terms"][lineStep] ?? "Line"} aside="Requirement">
        <LineFields
          key={lineStep}
          idPrefix="line"
          value={line}
          onChange={setLine}
          craneTypes={reference.data?.craneTypes ?? []}
          title="Line 1"
          group={(["crane", "schedule", "terms"] as const)[lineStep] ?? "crane"}
        />
      </FormSection>
    </FormShell>
  );
}

function LineGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="enq-form-group">
      <p className="enq-form-group-title">{title}</p>
      {children}
    </div>
  );
}

// --- the line fields (shared) ----------------------------------------------

function LineFields({
  idPrefix,
  title,
  value,
  onChange,
  onRemove,
  craneTypes,
  group,
  errors = {},
}: {
  idPrefix: string;
  title: string;
  value: EnquiryLineForm;
  onChange: (next: EnquiryLineForm) => void;
  onRemove?: () => void;
  craneTypes: ReferenceOption[];
  /** Show one group only (tabbed forms); all three when left out. */
  group?: LineGroupKey;
  /** Messages for this line's fields, by field name. */
  errors?: Record<string, string>;
}) {
  const set = <K extends keyof EnquiryLineForm>(key: K, v: EnquiryLineForm[K]) =>
    onChange({ ...value, [key]: v });
  const t = (key: keyof EnquiryLineForm) => ({
    value: value[key] as string,
    onChange: (v: string) => set(key, v as never),
  });

  const craneOptions = useMemo(
    () => craneTypes.map((c) => ({ value: c.code, label: c.name })),
    [craneTypes],
  );

  const craneName =
    craneOptions.find((option) => option.value === value.craneTypeCode)?.label ??
    "Crane requirement";

  const liftParts: string[] = [];
  if (value.liftLoadT) liftParts.push(`${value.liftLoadT} t`);
  if (value.liftHeightM) liftParts.push(`${value.liftHeightM} m`);

  const show = (key: LineGroupKey) => !group || group === key;
  // A plain function, not a component, so inputs keep focus while typing.
  const wrap = (heading: string, children: ReactNode) =>
    group ? <div>{children}</div> : <LineGroup title={heading}>{children}</LineGroup>;

  const fields = (
    <div className="min-w-0">
      {show("crane") ? (
        wrap("Crane & lift", <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Crane type" htmlFor={`${idPrefix}-type`} required error={errors["craneTypeCode"]}>
              <Select
                id={`${idPrefix}-type`}
                invalid={Boolean(errors["craneTypeCode"])}
                value={value.craneTypeCode}
                onChange={(v) => set("craneTypeCode", v)}
                options={craneOptions}
              />
            </Field>
            <Field label="Crane model" htmlFor={`${idPrefix}-model`}>
              <TextInput id={`${idPrefix}-model`} {...t("craneModel")} />
            </Field>
            <Field label="YOM" htmlFor={`${idPrefix}-yom`} error={errors["yom"]}>
              <TextInput
                id={`${idPrefix}-yom`}
                inputMode="numeric"
                invalid={Boolean(errors["yom"])}
                {...t("yom")}
                onChange={(v) => set("yom", v.replace(/\D/g, "").slice(0, 4))}
              />
            </Field>
            <Field label="Capacity (t)" htmlFor={`${idPrefix}-capacity`} required error={errors["capacityT"]}>
              <TextInput id={`${idPrefix}-capacity`} invalid={Boolean(errors["capacityT"])} inputMode="decimal" {...t("capacityT")} />
            </Field>
            <Field label="Weight to be lifted (t)" htmlFor={`${idPrefix}-lift`} error={errors["liftLoadT"]}>
              <TextInput id={`${idPrefix}-lift`} inputMode="decimal" invalid={Boolean(errors["liftLoadT"])} {...t("liftLoadT")} />
            </Field>
            <Field label="Height to be lifted (m)" htmlFor={`${idPrefix}-lift-height`} error={errors["liftHeightM"]}>
              <TextInput id={`${idPrefix}-lift-height`} inputMode="decimal" invalid={Boolean(errors["liftHeightM"])} {...t("liftHeightM")} />
            </Field>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Application description" htmlFor={`${idPrefix}-app`}>
              <TextArea id={`${idPrefix}-app`} rows={2} {...t("applicationDescription")} />
            </Field>
            <Field label="Crane configuration (e.g. MB 60 + FJ 12)" htmlFor={`${idPrefix}-config-name`}>
              <TextInput id={`${idPrefix}-config-name`} {...t("craneConfiguration")} />
            </Field>
          </div>
        </>)
      ) : null}

      {show("schedule") ? (
        wrap("Schedule", <>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Required start" htmlFor={`${idPrefix}-start`} required error={errors["requiredStartDate"]}>
              <TextInput id={`${idPrefix}-start`} invalid={Boolean(errors["requiredStartDate"])} type="date" {...t("requiredStartDate")} />
            </Field>
            <Field label="Duration" htmlFor={`${idPrefix}-dur`} required error={errors["durationValue"]}>
              <TextInput id={`${idPrefix}-dur`} invalid={Boolean(errors["durationValue"])} inputMode="decimal" {...t("durationValue")} />
            </Field>
            <Field label="Duration unit" htmlFor={`${idPrefix}-unit`} required error={errors["durationUnit"]}>
              <Select
                id={`${idPrefix}-unit`}
                invalid={Boolean(errors["durationUnit"])}
                value={value.durationUnit}
                onChange={(v) => set("durationUnit", v as EnquiryLineForm["durationUnit"])}
                options={[
                  { value: "DAYS", label: "Days" },
                  { value: "MONTHS", label: "Months" },
                ]}
                placeholder="Choose unit"
              />
            </Field>
            <Field label="Working days / month" htmlFor={`${idPrefix}-wdm`} required error={errors["workingDaysPerMonth"]}>
              <TextInput id={`${idPrefix}-wdm`} invalid={Boolean(errors["workingDaysPerMonth"])} inputMode="numeric" {...t("workingDaysPerMonth")} />
            </Field>
          </div>
        </>)
      ) : null}

      {show("terms") ? (
        wrap("Scope & terms", <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="OT charges" htmlFor={`${idPrefix}-ot`}>
              <TextInput id={`${idPrefix}-ot`} {...t("otCharges")} />
            </Field>
            <Field label="Breakdown charges" htmlFor={`${idPrefix}-bd`}>
              <TextInput id={`${idPrefix}-bd`} {...t("breakdownTerms")} />
            </Field>
            <Field label="Diesel scope" htmlFor={`${idPrefix}-diesel`}>
              <TextInput id={`${idPrefix}-diesel`} {...t("dieselScope")} />
            </Field>
            <Field label="Working hours (per day)" htmlFor={`${idPrefix}-hours`}>
              <TextInput id={`${idPrefix}-hours`} {...t("workingHoursPerDay")} />
            </Field>
            <Field label="Shift" htmlFor={`${idPrefix}-shift`}>
              <TextInput id={`${idPrefix}-shift`} {...t("shift")} />
            </Field>
            <Field label="Crane age criterion (years)" htmlFor={`${idPrefix}-age`}>
              <TextInput id={`${idPrefix}-age`} inputMode="numeric" {...t("craneAgeCriteriaYears")} />
            </Field>
            <Field label="Support crane" htmlFor={`${idPrefix}-support`}>
              <TextInput id={`${idPrefix}-support`} {...t("supportCraneScope")} />
            </Field>
            <Field label="Steel mats / ground prep" htmlFor={`${idPrefix}-mats`}>
              <TextInput id={`${idPrefix}-mats`} {...t("steelMatsGroundPrepScope")} />
            </Field>
            <Field label="EHS / HR requirements" htmlFor={`${idPrefix}-ehs`}>
              <TextInput id={`${idPrefix}-ehs`} {...t("ehsHrCompliance")} />
            </Field>
            <Field label="Insurance coverage" htmlFor={`${idPrefix}-ins`}>
              <TextInput id={`${idPrefix}-ins`} {...t("insuranceTerms")} />
            </Field>
            <Field label="Additional manpower" htmlFor={`${idPrefix}-manpower`}>
              <TextInput id={`${idPrefix}-manpower`} {...t("additionalManpowerScope")} />
            </Field>
            <Field label="Right of way (ROW)" htmlFor={`${idPrefix}-row`}>
              <TextInput id={`${idPrefix}-row`} {...t("rowScope")} />
            </Field>
          </div>
        </>)
      ) : null}
    </div>
  );

  // Tabbed: just the fields, the line chips above already name the line.
  if (group) return fields;

  return (
    <section className="enq-form-line">
      <div className="enq-form-rail">
        <span className="enq-form-rail-index">{title}</span>
        <span className="enq-form-rail-name">{craneName}</span>
        <span className="enq-form-rail-meta">
          {liftParts.length > 0
            ? liftParts.join(" · ")
            : value.capacityT
              ? `${value.capacityT} t capacity`
              : "Details to be added"}
        </span>
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="enq-form-remove"
            aria-label={`Remove ${title}`}
          >
            <Trash2 className="size-3.5" aria-hidden />
            Remove
          </button>
        ) : null}
      </div>

      {fields}
    </section>
  );
}

import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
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
} from "@/lib/enquiries";
import { fetchReferenceData, type ReferenceOption } from "@/lib/fleet";
import { ApiError } from "@/lib/api";
import { Alert } from "@/components/ui/alert";
import {
  FormMeta,
  FormSection,
  FormShell,
  FormStatusShell,
} from "@/components/ui/form-sheet";
import { Spinner } from "@/components/ui/spinner";
import {
  Field,
  Select,
  TextArea,
  TextInput,
} from "@/components/ui/form";

/**
 * Enquiry intake, redesigned as one worksheet.
 *
 * Create and edit share the same editable line fields: every active requirement
 * sits inline, with cancelled lines left out and raised RFQs untouched. The
 * screen is deliberately one sheet with ruled sections instead of a stack of
 * identical cards, so a long list of crane requirements still reads as one job.
 */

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

  if (editing && existing.data && !loaded) {
    const active = existing.data.enquiry.lines.filter((line) => !line.cancelledAt);
    setForm(enquiryToForm(existing.data.enquiry));
    setLines(active.map(lineToForm));
    setLineIds(active.map((line) => line.id));
    setOriginalLines(active.map(lineToForm));
    setLoaded(true);
  }

  const set = <K extends keyof EnquiryForm>(key: K, value: EnquiryForm[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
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
      setError(err instanceof ApiError ? err.message : "Could not save the enquiry.");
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

  const u = (key: keyof EnquiryForm) => ({
    value: form[key] as string,
    onChange: (value: string) => set(key, value as never),
  });

  return (
    <FormShell
      title={editing ? "Edit enquiry" : "New enquiry"}
      description="Capture where the crane is needed and the requirements for each line. Vendor terms are chosen when the RFQ is raised."
      meta={
        <>
          <FormMeta>{editing ? "Editing" : "New record"}</FormMeta>
          {editing && existing.data ? (
            <FormMeta mono>{existing.data.enquiry.enquiryNo}</FormMeta>
          ) : null}
          <FormMeta>
            {lines.length} {lines.length === 1 ? "line" : "lines"}
          </FormMeta>
        </>
      }
      error={error}
      onSubmit={onSubmit}
      submitLabel={editing ? "Save enquiry" : "Create enquiry"}
      saving={saving}
      secondary={
        <Link
          to={editing ? "/app/enquiries/$enquiryId" : "/app/enquiries"}
          params={editing ? { enquiryId: params.enquiryId as string } : {}}
          className="btn-secondary !py-2"
        >
          Cancel
        </Link>
      }
      note={editing ? "Existing RFQs are not changed." : undefined}
    >
      <FormSection title="Where the crane is needed" aside="Enquiry details">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Enquiry date" htmlFor="enquiryDate">
            <TextInput id="enquiryDate" type="date" {...u("enquiryDate")} />
          </Field>
          <Field label="State" htmlFor="siteStateCode" required>
            <Select
              id="siteStateCode"
              value={form.siteStateCode}
              onChange={(value) => set("siteStateCode", value)}
              options={(reference.data?.states ?? []).map((s: ReferenceOption) => ({
                value: s.code,
                label: s.name,
              }))}
            />
          </Field>
          <Field label="City" htmlFor="shipToCity" required>
            <TextInput id="shipToCity" {...u("shipToCity")} />
          </Field>
        </div>
      </FormSection>

      <FormSection title="Crane requirements" aside={`${lines.length} active`}>
        {lines.length === 0 ? (
          <p className="text-[14px] text-slate-500">
            No active lines. Add the first crane requirement below.
          </p>
        ) : (
          <div>
            {lines.map((line, index) => (
              <LineFields
                key={lineIds[index] ?? `new-${index}`}
                idPrefix={`line-${index}`}
                value={line}
                onChange={(next) =>
                  setLines((prev) => prev.map((l, i) => (i === index ? next : l)))
                }
                onRemove={
                  lines.length > 1 && !lineIds[index]
                    ? () => {
                        setLines((prev) => prev.filter((_, i) => i !== index));
                        setLineIds((prev) => prev.filter((_, i) => i !== index));
                        setOriginalLines((prev) => prev.filter((_, i) => i !== index));
                      }
                    : undefined
                }
                craneTypes={reference.data?.craneTypes ?? []}
                title={`Line ${index + 1}`}
              />
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn-secondary mt-5 !py-2"
          onClick={() => {
            setLines((prev) => [...prev, emptyLine()]);
            setLineIds((prev) => [...prev, null]);
            setOriginalLines((prev) => [...prev, emptyLine()]);
          }}
        >
          <Plus className="size-4" aria-hidden />
          Add another line
        </button>
      </FormSection>
    </FormShell>
  );
}

/** All line fields are strings after `lineToForm`, so a shallow compare is enough. */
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
    >
      <FormSection title="Line details" aside="Requirement">
        <LineFields
          idPrefix="line"
          value={line}
          onChange={setLine}
          craneTypes={reference.data?.craneTypes ?? []}
          title="Line 1"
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
}: {
  idPrefix: string;
  title: string;
  value: EnquiryLineForm;
  onChange: (next: EnquiryLineForm) => void;
  onRemove?: () => void;
  craneTypes: ReferenceOption[];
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

      <div className="min-w-0">
        <LineGroup title="Crane & lift">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Crane type" htmlFor={`${idPrefix}-type`} required>
              <Select
                id={`${idPrefix}-type`}
                value={value.craneTypeCode}
                onChange={(v) => set("craneTypeCode", v)}
                options={craneOptions}
              />
            </Field>
            <Field label="Crane model" htmlFor={`${idPrefix}-model`}>
              <TextInput id={`${idPrefix}-model`} {...t("craneModel")} />
            </Field>
            <Field label="YOM" htmlFor={`${idPrefix}-yom`}>
              <TextInput id={`${idPrefix}-yom`} inputMode="numeric" {...t("yom")} />
            </Field>
            <Field label="Capacity (t)" htmlFor={`${idPrefix}-capacity`} required>
              <TextInput id={`${idPrefix}-capacity`} inputMode="decimal" {...t("capacityT")} />
            </Field>
            <Field label="Weight to be lifted (t)" htmlFor={`${idPrefix}-lift`}>
              <TextInput id={`${idPrefix}-lift`} inputMode="decimal" {...t("liftLoadT")} />
            </Field>
            <Field label="Height to be lifted (m)" htmlFor={`${idPrefix}-lift-height`}>
              <TextInput id={`${idPrefix}-lift-height`} inputMode="decimal" {...t("liftHeightM")} />
            </Field>
          </div>
          <div className="mt-4">
            <Field label="Application description" htmlFor={`${idPrefix}-app`}>
              <TextArea id={`${idPrefix}-app`} rows={2} {...t("applicationDescription")} />
            </Field>
          </div>
          <div className="mt-4">
            <Field
              label="Crane configuration (e.g. MB 60 + FJ 12)"
              htmlFor={`${idPrefix}-config-name`}
            >
              <TextInput id={`${idPrefix}-config-name`} {...t("craneConfiguration")} />
            </Field>
          </div>
        </LineGroup>

        <LineGroup title="Schedule">
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Required start" htmlFor={`${idPrefix}-start`}>
              <TextInput id={`${idPrefix}-start`} type="date" {...t("requiredStartDate")} />
            </Field>
            <Field label="Duration" htmlFor={`${idPrefix}-dur`}>
              <TextInput id={`${idPrefix}-dur`} inputMode="decimal" {...t("durationValue")} />
            </Field>
            <Field label="Duration unit" htmlFor={`${idPrefix}-unit`}>
              <Select
                id={`${idPrefix}-unit`}
                value={value.durationUnit}
                onChange={(v) => set("durationUnit", v as EnquiryLineForm["durationUnit"])}
                options={[
                  { value: "DAYS", label: "Days" },
                  { value: "MONTHS", label: "Months" },
                ]}
                placeholder="Days"
              />
            </Field>
            <Field label="Working days / month" htmlFor={`${idPrefix}-wdm`}>
              <TextInput id={`${idPrefix}-wdm`} inputMode="numeric" {...t("workingDaysPerMonth")} />
            </Field>
          </div>
        </LineGroup>

        <LineGroup title="Scope & terms">
          <div className="grid gap-4 sm:grid-cols-2">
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
        </LineGroup>
      </div>
    </section>
  );
}

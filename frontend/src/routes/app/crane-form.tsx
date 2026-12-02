import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useRouterState, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import { ROLE_HOME, useAuth } from "@/lib/auth";
import { markBackTarget, previousHref } from "@/lib/navigationHistory";
import {
  createCrane,
  craneToForm,
  copyLoadChart,
  duplicateCrane,
  EMPTY_CRANE_FORM,
  fetchReferenceData,
  getCrane,
  previewLocationFromLink,
  updateCrane,
  type CraneForm,
  type LocationSuggestion,
} from "@/lib/fleet";
import {
  CRANE_STATUS_VALUES,
  DEFAULT_CRANE_STATUS,
  clearsAvailableFrom,
  craneStatusLabel,
  isBusyStatus,
  isMaintenanceStatus,
} from "@/lib/craneStatus";
import { Alert } from "@/components/ui/alert";
import {
  FormMeta,
  FormNotice,
  FormSection,
  FormShell,
  FormStatusShell,
} from "@/components/ui/form-sheet";
import { Spinner } from "@/components/ui/spinner";
import { Field, Select, TextArea, TextInput } from "@/components/ui/form";

/**
 * Add and edit a crane (brief 5.2, 6.1-6.3).
 *
 * One screen serves create, edit and "duplicate this crane", because the three
 * differ only in where the initial values come from. Duplicating in particular
 * must not be a separate form: the vendor still reviews every field, and the
 * serial is left blank so the copy cannot silently collide with the original.
 *
 * The status dropdown offers the five vendor-settable values. MOB and DEMOB are
 * informational; RESERVED is the only status that holds a crane for work.
 * Deployed is a flag on a reserved crane — turning it on moves the crane to the
 * booked enquiry's city and state.
 *
 * The page is one ruled worksheet, shared with the enquiry form: no nested
 * panels, no stacked cards — just sections on a single sheet.
 */

const LENGTH_HINT = "Metres. Leave blank or enter NA if this crane has none.";

/** Only RESERVED asserts a release date, which is what makes availableFrom required. */
function needsAvailableFrom(form: CraneForm): boolean {
  return isBusyStatus(form.currentStatus);
}

/** Brief D4: the expected-ready date only applies while under maintenance. */
function needsExpectedReadyDate(form: CraneForm): boolean {
  return isMaintenanceStatus(form.currentStatus);
}

function defaultAvailableFrom(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The save notice belongs to the fleet list. If the form was opened from
 * anywhere else (crane detail, vendor approval, booking calendar), going back
 * there must not acquire a fleet-only query parameter.
 */
function withFleetNotice(href: string, notice?: string): string {
  if (!notice) return href;
  const [rawPath, query = ""] = href.split("?");
  const path = rawPath ?? "";
  if (path.replace(/\/$/, "") !== "/app/fleet") return href;
  const params = new URLSearchParams(query);
  params.set("notice", notice);
  return `${path}?${params.toString()}`;
}

export function CraneFormPage() {
  const { craneId } = useParams({ strict: false }) as { craneId?: string };
  const search = useSearch({ strict: false }) as {
    duplicate?: string;
    /** Brief D1: an SML user adds a crane to a chosen vendor's fleet. */
    vendorId?: string;
  };
  const onBehalfVendorId = search.vendorId;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const currentHref = useRouterState({ select: (state) => state.location.href });

  const isEdit = Boolean(craneId);
  const duplicateOf = search.duplicate;

  /**
   * Save and Cancel both leave the way the person came in. The approval page is
   * only the destination if it was the previous page — it is no longer implied
   * by `?vendorId=` on the form.
   */
  const goBack = (notice?: string) => {
    const target = withFleetNotice(
      previousHref(currentHref) ?? (user ? ROLE_HOME[user.role] : "/app/fleet"),
      notice,
    );
    markBackTarget(target);
    void navigate({ to: target });
  };

  const [form, setForm] = useState<CraneForm>(EMPTY_CRANE_FORM);
  const [availableFrom, setAvailableFrom] = useState<string>(defaultAvailableFrom);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const reference = useQuery({
    queryKey: ["fleet", "reference-data"],
    queryFn: fetchReferenceData,
    staleTime: 5 * 60_000,
  });

  const existing = useQuery({
    queryKey: ["fleet", "crane", craneId],
    queryFn: () => getCrane(craneId as string),
    enabled: isEdit,
  });

  const duplicate = useQuery({
    queryKey: ["fleet", "duplicate", duplicateOf],
    queryFn: () => duplicateCrane(duplicateOf as string),
    enabled: Boolean(duplicateOf),
  });

  // Load the values into the form once, whichever screen produced them. Every
  // path resets first so switching between edit and duplicate never leaves a
  // stale field behind.
  useEffect(() => {
    if (isEdit && existing.data) {
      setForm(craneToForm(existing.data.crane));
    } else if (duplicateOf && duplicate.data) {
      const prefill = duplicate.data.prefill;
      setForm({
        ...EMPTY_CRANE_FORM,
        typeOfCraneCode: prefill.typeOfCraneCode ?? "",
        capacityT: prefill.capacityT === undefined ? "" : String(prefill.capacityT),
        currentStatus: DEFAULT_CRANE_STATUS,
        currentLocation: prefill.currentLocation ?? "",
        stateCode: prefill.stateCode ?? "",
        make: prefill.make ?? "",
        model: prefill.model ?? "",
        yom: prefill.yom === undefined ? "" : String(prefill.yom),
        mainBoomM:
          prefill.mainBoomM === null || prefill.mainBoomM === undefined
            ? ""
            : String(prefill.mainBoomM),
        fixedJibM:
          prefill.fixedJibM === null || prefill.fixedJibM === undefined
            ? ""
            : String(prefill.fixedJibM),
        luffingJibM:
          prefill.luffingJibM === null || prefill.luffingJibM === undefined
            ? ""
            : String(prefill.luffingJibM),
        windJibM:
          prefill.windJibM === null || prefill.windJibM === undefined
            ? ""
            : String(prefill.windJibM),
        // Never carried over: a copy needs its own registration number.
        serialRegistrationNo: "",
        pincode: prefill.pincode ?? "",
        remarks: prefill.remarks ?? "",
      });
    } else if (!isEdit && !duplicateOf) {
      setForm(EMPTY_CRANE_FORM);
    }
  }, [isEdit, existing.data, duplicateOf, duplicate.data]);

  const save = useMutation({
    mutationFn: () => {
      const payload = withAvailableFrom(form, availableFrom);
      // Only RESERVED asserts a date. Free-now states clear it; Under
      // Maintenance omits it so a date already on the crane stays.
      const editAvailableFrom = isBusyStatus(form.currentStatus)
        ? availableFrom
        : clearsAvailableFrom(form.currentStatus)
          ? null
          : undefined;
      if (isEdit) {
        return updateCrane(craneId as string, form, { availableFrom: editAvailableFrom }).then(
          (result) => ({ ...result, chartCopyFailed: false }),
        );
      }
      return createCrane(payload, {
        vendorId: onBehalfVendorId,
        availableFrom: payload.availableFrom,
      }).then(async (result) => {
        // A duplicate brings the original's load chart along. The crane is
        // already saved by now, so a failed copy must not undo it or report the
        // save as failed: it is flagged and the vendor can upload the chart.
        let chartCopyFailed = false;
        if (duplicateOf && duplicate.data?.prefill.loadChart) {
          try {
            await copyLoadChart(result.crane.id, duplicateOf);
          } catch {
            chartCopyFailed = true;
          }
        }
        return { ...result, chartCopyFailed };
      });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["fleet"] });
      void queryClient.invalidateQueries({ queryKey: ["vendors"] });
      goBack(
        result.chartCopyFailed
          ? `${result.crane.serialRegistrationNo} saved, but its load chart could not be copied. Upload it from the fleet list.`
          : `${result.crane.serialRegistrationNo} saved`,
      );
    },
    onError: (error: unknown) => {
      setFormError(error instanceof Error ? error.message : "The crane could not be saved.");
      if (error instanceof ApiError) {
        const next: Record<string, string> = {};
        for (const detail of error.details) next[detail.path] = detail.message;
        setFieldErrors(next);
      }
    },
  });

  const statusOptions = useMemo(
    () =>
      CRANE_STATUS_VALUES.map((status) => ({
        value: status,
        label: craneStatusLabel(status),
      })),
    [],
  );

  const craneTypeOptions = (reference.data?.craneTypes ?? []).map((c) => ({
    value: c.code,
    label: c.name,
  }));
  const stateOptions = (reference.data?.states ?? []).map((s) => ({ value: s.code, label: s.name }));

  const set = <K extends keyof CraneForm>(key: K, value: CraneForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key as string];
      return next;
    });
  };

  const loading = (isEdit && existing.isLoading) || (duplicateOf ? duplicate.isLoading : false);

  if (loading) {
    return (
      <FormStatusShell>
        <div className="enq-card mx-auto flex min-h-[240px] w-full items-center justify-center gap-2 text-[15px] text-slate-500">
          <Spinner /> Loading crane
        </div>
      </FormStatusShell>
    );
  }

  if (isEdit && existing.isError) {
    return (
      <FormStatusShell>
        <div className="enq-card p-5">
          <Alert tone="error">
            {existing.error instanceof Error ? existing.error.message : "Not found."}
          </Alert>
        </div>
      </FormStatusShell>
    );
  }

  return (
    <FormShell
      title={isEdit ? "Edit crane" : duplicateOf ? "Add a similar crane" : "Add a crane"}
      description={
        <>
          Fields marked <span className="text-red-600">*</span> are required. The serial or
          registration number must be the one on the crane&apos;s registration certificate.
        </>
      }
      meta={
        <>
          <FormMeta>{isEdit ? "Editing" : duplicateOf ? "Copy" : "New record"}</FormMeta>
          {isEdit && existing.data ? (
            <FormMeta mono>{existing.data.crane.serialRegistrationNo}</FormMeta>
          ) : null}
          <FormMeta>{craneStatusLabel(form.currentStatus)}</FormMeta>
        </>
      }
      error={formError}
      onSubmit={(event) => {
        event.preventDefault();
        setFormError(null);
        save.mutate();
      }}
      submitLabel={save.isPending ? "Saving…" : isEdit ? "Save changes" : "Add crane"}
      saving={save.isPending}
      secondary={
        <button
          type="button"
          className="btn-secondary !py-2"
          onClick={() => goBack()}
          disabled={save.isPending}
        >
          Cancel
        </button>
      }
      note={
        isEdit
          ? "Changes take effect as soon as this crane is saved."
          : undefined
      }
    >
      {duplicateOf ? (
        <FormNotice title="Copied from an existing crane">
          This is a new record. Check every field and give it its own serial or registration number.
          {duplicate.data?.prefill.loadChart
            ? ` The load chart (${duplicate.data.prefill.loadChart.fileName}) will be copied to the new crane when you save.`
            : ""}
        </FormNotice>
      ) : null}

      <FormSection title="Identification" aside="Type and registration">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Type of crane"
            htmlFor="typeOfCraneCode"
            required
            error={fieldErrors.typeOfCraneCode}
          >
            <Select
              id="typeOfCraneCode"
              value={form.typeOfCraneCode}
              onChange={(v) => set("typeOfCraneCode", v)}
              options={craneTypeOptions}
              placeholder="Select a type"
              invalid={Boolean(fieldErrors.typeOfCraneCode)}
            />
          </Field>

          <Field
            label="Serial / registration number"
            htmlFor="serialRegistrationNo"
            required
            error={fieldErrors.serialRegistrationNo}
            hint="Must be unique among your active cranes. “NA” is not accepted."
          >
            <TextInput
              id="serialRegistrationNo"
              value={form.serialRegistrationNo}
              onChange={(v) => set("serialRegistrationNo", v)}
              invalid={Boolean(fieldErrors.serialRegistrationNo)}
            />
          </Field>

          <Field label="Make" htmlFor="make" required error={fieldErrors.make}>
            <TextInput
              id="make"
              value={form.make}
              onChange={(v) => set("make", v)}
              invalid={Boolean(fieldErrors.make)}
            />
          </Field>

          <Field label="Model" htmlFor="model" required error={fieldErrors.model}>
            <TextInput
              id="model"
              value={form.model}
              onChange={(v) => set("model", v)}
              invalid={Boolean(fieldErrors.model)}
            />
          </Field>

          <Field
            label="Year of manufacture"
            htmlFor="yom"
            required
            error={fieldErrors.yom}
            hint="Four digits."
          >
            <TextInput
              id="yom"
              value={form.yom}
              onChange={(v) => set("yom", v)}
              inputMode="numeric"
              placeholder="2021"
              invalid={Boolean(fieldErrors.yom)}
            />
          </Field>

          <Field
            label="Capacity"
            htmlFor="capacityT"
            required
            error={fieldErrors.capacityT}
            hint="Tonnes."
          >
            <TextInput
              id="capacityT"
              value={form.capacityT}
              onChange={(v) => set("capacityT", v)}
              inputMode="numeric"
              placeholder="120"
              invalid={Boolean(fieldErrors.capacityT)}
            />
          </Field>
        </div>
      </FormSection>

      <FormSection title="Location" aside="Where this crane is based">
        <MapLink
          onSuggestion={(suggestion) => {
            // Only overwrite what the link actually resolved. A missing piece
            // is left as the vendor typed it, not blanked out.
            if (suggestion.currentLocation) set("currentLocation", suggestion.currentLocation);
            if (suggestion.stateCode) set("stateCode", suggestion.stateCode);
            if (suggestion.pincode) set("pincode", suggestion.pincode);
            if (suggestion.latitude !== null) set("latitude", String(suggestion.latitude));
            if (suggestion.longitude !== null) set("longitude", String(suggestion.longitude));
          }}
        />

        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <Field label="State" htmlFor="stateCode" required error={fieldErrors.stateCode}>
            <Select
              id="stateCode"
              value={form.stateCode}
              onChange={(v) => set("stateCode", v)}
              options={stateOptions}
              placeholder="Select a state"
              invalid={Boolean(fieldErrors.stateCode)}
            />
          </Field>

          <Field
            label="City"
            htmlFor="currentLocation"
            required
            error={fieldErrors.currentLocation}
            hint="City where this crane is based."
          >
            <TextInput
              id="currentLocation"
              value={form.currentLocation}
              onChange={(v) => set("currentLocation", v)}
              placeholder="e.g. Ahmedabad"
              invalid={Boolean(fieldErrors.currentLocation)}
            />
          </Field>

          <Field
            label="Pincode"
            htmlFor="pincode"
            error={fieldErrors.pincode}
            hint="Six digits. Optional, but improves the map pin."
          >
            <TextInput
              id="pincode"
              value={form.pincode}
              onChange={(v) => set("pincode", v)}
              inputMode="numeric"
              placeholder="380015"
              invalid={Boolean(fieldErrors.pincode)}
            />
          </Field>
        </div>

        <Coordinates
          latitude={form.latitude}
          longitude={form.longitude}
          error={fieldErrors.latitude ?? fieldErrors.longitude}
          onChange={(lat, lng) => {
            set("latitude", lat);
            set("longitude", lng);
          }}
        />
      </FormSection>

      <FormSection title="Configuration" aside="Boom and jib lengths">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Main boom (m)" htmlFor="mainBoomM" required error={fieldErrors.mainBoomM}>
            <TextInput
              id="mainBoomM"
              value={form.mainBoomM}
              onChange={(v) => set("mainBoomM", v)}
              inputMode="numeric"
              invalid={Boolean(fieldErrors.mainBoomM)}
            />
          </Field>
          <Field
            label="Fixed jib (m)"
            htmlFor="fixedJibM"
            error={fieldErrors.fixedJibM}
            hint={LENGTH_HINT}
          >
            <TextInput
              id="fixedJibM"
              value={form.fixedJibM}
              onChange={(v) => set("fixedJibM", v)}
              inputMode="numeric"
            />
          </Field>
          <Field
            label="Luffing jib (m)"
            htmlFor="luffingJibM"
            error={fieldErrors.luffingJibM}
            hint={LENGTH_HINT}
          >
            <TextInput
              id="luffingJibM"
              value={form.luffingJibM}
              onChange={(v) => set("luffingJibM", v)}
              inputMode="numeric"
            />
          </Field>
          <Field
            label="Wind jib (m)"
            htmlFor="windJibM"
            error={fieldErrors.windJibM}
            hint={LENGTH_HINT}
          >
            <TextInput
              id="windJibM"
              value={form.windJibM}
              onChange={(v) => set("windJibM", v)}
              inputMode="numeric"
            />
          </Field>
        </div>
      </FormSection>

      <FormSection title="Availability" aside="Deployment">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Status"
            htmlFor="currentStatus"
            required
            error={fieldErrors.currentStatus}
            hint={
              isBusyStatus(form.currentStatus)
                ? "Mark Deployed below to move this crane to the booked enquiry's site."
                : undefined
            }
          >
            <Select
              id="currentStatus"
              value={form.currentStatus}
              onChange={(v) => set("currentStatus", v)}
              options={statusOptions}
              invalid={Boolean(fieldErrors.currentStatus)}
            />
          </Field>

          {isBusyStatus(form.currentStatus) ? (
            <label className="flex items-start gap-2 self-end pb-2 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={form.isDeployed}
                onChange={(event) => set("isDeployed", event.target.checked)}
                className="mt-0.5 size-4 accent-accent-500"
              />
              <span>
                Deployed to the booked enquiry site
                <span className="mt-0.5 block text-[13px] text-slate-500">
                  On save, the city and state become the enquiry's site. Available only for a reserved crane.
                </span>
              </span>
            </label>
          ) : null}

          {needsAvailableFrom(form) ? (
            <Field
              label="Available from"
              htmlFor="availableFrom"
              required
              error={fieldErrors.availableFrom}
              hint="The date this crane becomes free. Today or later."
            >
              <TextInput
                id="availableFrom"
                type="date"
                value={availableFrom}
                onChange={setAvailableFrom}
                invalid={Boolean(fieldErrors.availableFrom)}
              />
            </Field>
          ) : null}

          {needsExpectedReadyDate(form) ? (
            <Field
              label="Expected ready date"
              htmlFor="expectedReadyDate"
              error={fieldErrors.expectedReadyDate}
              hint="When this crane is expected back from maintenance. Optional."
            >
              <TextInput
                id="expectedReadyDate"
                type="date"
                value={form.expectedReadyDate}
                onChange={(v) => set("expectedReadyDate", v)}
                invalid={Boolean(fieldErrors.expectedReadyDate)}
              />
            </Field>
          ) : null}

          <Field
            label="Remarks"
            htmlFor="remarks"
            error={fieldErrors.remarks}
            className="sm:col-span-2"
          >
            <TextArea
              id="remarks"
              value={form.remarks}
              onChange={(v) => set("remarks", v)}
            />
          </Field>
        </div>
      </FormSection>
    </FormShell>
  );
}

/** Builds the payload the backend expects, carrying availableFrom only when RESERVED. */
function withAvailableFrom(form: CraneForm, availableFrom: string) {
  return needsAvailableFrom(form)
    ? { ...form, availableFrom }
    : { ...form, availableFrom: null };
}

/**
 * "Fill from link" (brief 6.3).
 *
 * Brief open item 1 puts the map provider on hold, so this deliberately renders
 * no map, no tiles and no third-party script. The vendor pastes the Google Maps
 * share link and the backend fills what the link knows — location, state,
 * pincode and pin.
 */
function MapLink({
  onSuggestion,
}: {
  onSuggestion: (suggestion: LocationSuggestion) => void;
}) {
  const [link, setLink] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const fill = useMutation({
    mutationFn: () => previewLocationFromLink(link.trim()),
    onSuccess: ({ location }) => {
      onSuggestion(location);
      setFailed(false);
      setNote(location.note ?? "That link did not contain a location.");
    },
    onError: (err: unknown) => {
      setFailed(true);
      setNote(err instanceof Error ? err.message : "That link could not be read.");
    },
  });

  return (
    <div className="enq-form-group">
      <p className="enq-form-group-title">Map pin</p>
      <p className="mt-1 max-w-2xl text-[14px] leading-relaxed text-slate-500">
        Paste the Google Maps share link for this crane and we will fill the state, city, pincode
        and pin where the link knows them.
      </p>

      <div className="mt-4">
        <Field
          label="Google Maps link"
          htmlFor="googleMapsLink"
          hint="Open the crane's location in Google Maps, choose Share, and paste the link here."
        >
          <div className="flex items-stretch gap-3">
            <TextInput
              id="googleMapsLink"
              value={link}
              onChange={(value) => {
                setLink(value);
                // The previous result belongs to the previous link.
                setNote(null);
                setFailed(false);
              }}
              placeholder="https://maps.app.goo.gl/…"
              className="min-w-0 flex-1"
            />
            <button
              type="button"
              className="btn-secondary shrink-0 !py-2.5"
              onClick={() => fill.mutate()}
              disabled={fill.isPending || link.trim() === ""}
            >
              {fill.isPending ? "Reading…" : "Fill from link"}
            </button>
          </div>
        </Field>
      </div>

      {note ? (
        <div className="mt-3">
          <Alert tone={failed ? "error" : "info"}>{note}</Alert>
        </div>
      ) : null}
    </div>
  );
}

function Coordinates({
  latitude,
  longitude,
  error,
  onChange,
}: {
  latitude: string;
  longitude: string;
  error?: string;
  onChange: (latitude: string, longitude: string) => void;
}) {
  return (
    <div className="mt-5 border-t border-ink-800 pt-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Latitude" htmlFor="latitude" error={error} hint="Between 6 and 38.">
          <TextInput
            id="latitude"
            value={latitude}
            onChange={(v) => onChange(v, longitude)}
            inputMode="decimal"
            invalid={Boolean(error)}
          />
        </Field>
        <Field label="Longitude" htmlFor="longitude" error={error} hint="Between 68 and 98.">
          <TextInput
            id="longitude"
            value={longitude}
            onChange={(v) => onChange(latitude, v)}
            inputMode="decimal"
            invalid={Boolean(error)}
          />
        </Field>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useRouterState, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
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
  craneStatusLabel,
  isReservedStatus,
  isAvailableStatus,
  needsAvailableFrom as statusNeedsAvailableFrom,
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
import { DiscardDialog } from "@/components/ui/discard-dialog";
import { DateInput, Field, Select, TextInput } from "@/components/ui/form";
import { CitySelect } from "@/components/city-select";

/**
 * Add and edit a crane (brief 5.2, 6.1-6.3).
 *
 * One screen serves create, edit and "duplicate this crane", because the three
 * differ only in where the initial values come from. Duplicating in particular
 * must not be a separate form: the vendor still reviews every field, and the
 * serial is left blank so the copy cannot silently collide with the original.
 *
 * The status dropdown offers the seven statuses (decided 2026-12-14).
 * Booked, On hire and Under maintenance need "Available from"; Not
 * available may have one. Deployed is a flag on a
 * booked crane — turning it on moves the crane to the booked RFQ's site.
 *
 * The page is one ruled worksheet, shared with the enquiry form: no nested
 * panels, no stacked cards — just sections on a single sheet.
 */

const LENGTH_HINT = "Metres. Leave blank or enter NA if this crane has none.";

/**
 * All statuses except AVAILABLE must give "Available from".
 * AVAILABLE is auto-set to today by the server.
 */
function needsAvailableFrom(form: CraneForm): boolean {
  return !isAvailableStatus(form.currentStatus) && statusNeedsAvailableFrom(form.currentStatus);
}

/** All statuses show "Available from" (AVAILABLE is auto-set, readonly). */
function showsAvailableFrom(_form: CraneForm): boolean {
  return true;
}

function defaultAvailableFrom(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

function todayString(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Client-side field rules, mirroring the server's craneFields messages so an
 * error reads the same on blur as it does after a refused submit. Blank
 * numbers are "missing" here too — never let "" coerce to 0 and report a wrong
 * message.
 */
function craneFieldError(form: CraneForm, key: keyof CraneForm): string | undefined {
  const text = (k: keyof CraneForm) => String(form[k] ?? "").trim();
  switch (key) {
    case "typeOfCraneCode":
      return text(key) ? undefined : "Choose the crane type";
    case "serialRegistrationNo": {
      const v = text(key);
      if (v.length < 4) return "Enter the serial or registration number (at least 4 characters)";
      if (/^(n\/?a|none|not\s*available|tbd|-+|\?+)$/i.test(v))
        return "Enter the actual serial or registration number — “NA” is not accepted";
      return undefined;
    }
    case "make":
      return text(key).length >= 2 ? undefined : "Enter the make";
    case "model":
      return text(key).length >= 1 ? undefined : "Enter the model";
    case "yom": {
      const v = text(key);
      if (v === "") return "Enter the year of manufacture";
      const n = Number(v);
      if (!Number.isInteger(n)) return "Enter a four-digit year";
      if (n < 1950) return "That year is too early for a crane";
      if (n > new Date().getFullYear()) return "The year of manufacture cannot be in the future";
      return undefined;
    }
    case "capacityT": {
      const v = text(key);
      if (v === "") return "Enter the capacity in tonnes";
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return "Capacity must be greater than 0";
      return undefined;
    }
    case "currentLocation":
      return text(key).length >= 3 ? undefined : "Enter the current location";
    case "stateCode":
      return text(key) ? undefined : "Choose the state";
    case "mainBoomM": {
      const v = text(key);
      if (v === "") return "Enter the main boom length in metres";
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return "Main boom length must be greater than 0";
      return undefined;
    }
    case "fixedJibM":
    case "luffingJibM":
    case "windJibM": {
      const v = text(key);
      if (v === "" || /^n\/?a$/i.test(v)) return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? undefined : "Length must be greater than 0";
    }
    case "pincode": {
      const v = text(key);
      if (v === "") return undefined;
      return /^\d{6}$/.test(v) ? undefined : "Enter a six-digit pincode";
    }
    case "latitude":
    case "longitude": {
      const lat = text("latitude");
      const lng = text("longitude");
      if ((lat === "") !== (lng === "")) return "Give both latitude and longitude, or neither";
      const v = key === "latitude" ? lat : lng;
      if (v === "") return undefined;
      const n = Number(v);
      if (Number.isNaN(n)) return `Enter a valid ${key}`;
      if (key === "latitude" && (n < 6 || n > 38)) return "Latitude is outside India";
      if (key === "longitude" && (n < 68 || n > 98)) return "Longitude is outside India";
      return undefined;
    }
    default:
      return undefined;
  }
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
  const goBack = () => {
    const target = previousHref(currentHref) ?? (user ? ROLE_HOME[user.role] : "/app/fleet");
    markBackTarget(target);
    void navigate({ to: target });
  };

  const [form, setForm] = useState<CraneForm>(EMPTY_CRANE_FORM);
  const [availableFrom, setAvailableFrom] = useState<string>("");
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const dirtyRef = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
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
      // The stored date, so an edit keeps it rather than resetting it.
      // For AVAILABLE, auto-set to today (server will also auto-set).
      const status = existing.data.crane.currentStatus;
      if (isAvailableStatus(status)) {
        setAvailableFrom(todayString());
      } else {
        setAvailableFrom(existing.data.crane.availableFrom?.slice(0, 10) ?? "");
      }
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
      });
      // DEFAULT_CRANE_STATUS is AVAILABLE — auto-set to today.
      setAvailableFrom(todayString());
    } else if (!isEdit && !duplicateOf) {
      setForm(EMPTY_CRANE_FORM);
      // Default status is AVAILABLE — auto-set to today.
      setAvailableFrom(todayString());
    }
  }, [isEdit, existing.data, duplicateOf, duplicate.data]);

  const save = useMutation({
    mutationFn: () => {
      const payload = withAvailableFrom(form, availableFrom);
      // All statuses carry the date. AVAILABLE is auto-set to today by the server.
      const editAvailableFrom = availableFrom || null;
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
      if (result.chartCopyFailed) {
        toast.warning(
          `${result.crane.serialRegistrationNo} saved, but its load chart could not be copied. Upload it from the fleet list.`,
        );
      } else {
        toast.success(`${result.crane.serialRegistrationNo} saved`);
      }
      goBack();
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
    dirtyRef.current = true;
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key as string];
      return next;
    });
  };

  /** Validate one field when it loses focus, so errors surface while typing. */
  const blur = (key: keyof CraneForm) => {
    const message = craneFieldError(form, key);
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  };

  /** Selects validate on change: there is no text field to leave. */
  const setChecked = <K extends keyof CraneForm>(key: K, value: CraneForm[K]) => {
    set(key, value);
    const message = craneFieldError({ ...form, [key]: value }, key);
    if (message) setFieldErrors((prev) => ({ ...prev, [key]: message }));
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
    <>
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
            <>
              <FormMeta mono>{existing.data.crane.craneCode}</FormMeta>
              <FormMeta mono>{existing.data.crane.serialRegistrationNo}</FormMeta>
            </>
          ) : null}
          <FormMeta>{craneStatusLabel(form.currentStatus)}</FormMeta>
        </>
      }
      error={formError}
      onSubmit={(event) => {
        event.preventDefault();
        setFormError(null);
        // Same rules as the server, run before the call so a bad form never
        // leaves the browser at all.
        const next: Record<string, string> = {};
        for (const key of Object.keys(form) as Array<keyof CraneForm>) {
          const message = craneFieldError(form, key);
          if (message) next[key] = message;
        }
        if (Object.keys(next).length > 0) {
          setFieldErrors(next);
          return;
        }
        save.mutate();
      }}
      submitLabel={save.isPending ? "Saving…" : isEdit ? "Save changes" : "Add crane"}
      saving={save.isPending}
      secondary={
        <button
          type="button"
          className="btn-secondary !py-2"
          onClick={() => (dirtyRef.current ? setConfirmDiscard(true) : goBack())}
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
              onChange={(v) => setChecked("typeOfCraneCode", v)}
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
              onBlur={() => blur("serialRegistrationNo")}
              invalid={Boolean(fieldErrors.serialRegistrationNo)}
            />
          </Field>

          <Field label="Make" htmlFor="make" required error={fieldErrors.make}>
            <TextInput
              id="make"
              value={form.make}
              onChange={(v) => set("make", v)}
              onBlur={() => blur("make")}
              invalid={Boolean(fieldErrors.make)}
            />
          </Field>

          <Field label="Model" htmlFor="model" required error={fieldErrors.model}>
            <TextInput
              id="model"
              value={form.model}
              onChange={(v) => set("model", v)}
              onBlur={() => blur("model")}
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
              type="number"
              value={form.yom}
              onChange={(v) => set("yom", v)}
              onBlur={() => blur("yom")}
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
              type="number"
              value={form.capacityT}
              onChange={(v) => set("capacityT", v)}
              onBlur={() => blur("capacityT")}
              inputMode="decimal"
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
              onChange={(v) => {
                // The city list depends on the state, so a new state needs a new city.
                setChecked("stateCode", v);
                set("currentLocation", "");
              }}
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
            hint="Town where this crane is based. Not listed? Choose the nearest town."
          >
            <CitySelect
              id="currentLocation"
              stateCode={form.stateCode}
              value={form.currentLocation}
              onChange={(v) => setChecked("currentLocation", v)}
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
              onBlur={() => blur("pincode")}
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
          onBlur={blur}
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
              type="number"
              value={form.mainBoomM}
              onChange={(v) => set("mainBoomM", v)}
              onBlur={() => blur("mainBoomM")}
              inputMode="decimal"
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
              type="number"
              value={form.fixedJibM}
              onChange={(v) => set("fixedJibM", v)}
              onBlur={() => blur("fixedJibM")}
              inputMode="decimal"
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
              type="number"
              value={form.luffingJibM}
              onChange={(v) => set("luffingJibM", v)}
              onBlur={() => blur("luffingJibM")}
              inputMode="decimal"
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
              type="number"
              value={form.windJibM}
              onChange={(v) => set("windJibM", v)}
              onBlur={() => blur("windJibM")}
              inputMode="decimal"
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
              isReservedStatus(form.currentStatus)
                ? "Mark Deployed below to move this crane to the booked RFQ's site."
                : undefined
            }
          >
            <Select
              id="currentStatus"
              value={form.currentStatus}
              onChange={(v) => {
                set("currentStatus", v);
                // AVAILABLE is auto-set to today (readonly); other statuses start with tomorrow.
                if (isAvailableStatus(v)) {
                  setAvailableFrom(todayString());
                } else if (statusNeedsAvailableFrom(v) && !availableFrom) {
                  setAvailableFrom(defaultAvailableFrom());
                }
              }}
              options={statusOptions}
              invalid={Boolean(fieldErrors.currentStatus)}
            />
          </Field>

          {isReservedStatus(form.currentStatus) ? (
            <label className="flex items-start gap-2 self-end pb-2 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={form.isDeployed}
                onChange={(event) => set("isDeployed", event.target.checked)}
                className="mt-0.5 size-4 accent-accent-500"
              />
              <span>
                Deployed to the booked RFQ site
                <span className="mt-0.5 block text-[13px] text-slate-500">
                  On save, the city and state become the RFQ's site. Available only for a reserved crane.
                </span>
              </span>
            </label>
          ) : null}

          {showsAvailableFrom(form) ? (
            <Field
              label="Available from"
              htmlFor="availableFrom"
              required={needsAvailableFrom(form)}
              error={fieldErrors.availableFrom}
              hint={
                isAvailableStatus(form.currentStatus)
                  ? "Auto-set to today for an available crane."
                  : "The date this crane becomes free. Today or later."
              }
            >
              <DateInput
                id="availableFrom"
                value={availableFrom}
                onChange={setAvailableFrom}
                disabled={isAvailableStatus(form.currentStatus)}
                invalid={Boolean(fieldErrors.availableFrom)}
              />
            </Field>
          ) : null}

        </div>
      </FormSection>
    </FormShell>
    <DiscardDialog
      open={confirmDiscard}
      onKeepEditing={() => setConfirmDiscard(false)}
      onDiscard={goBack}
    />
    </>
  );
}

/** Builds the payload the backend expects, always carrying availableFrom. */
function withAvailableFrom(form: CraneForm, availableFrom: string) {
  return { ...form, availableFrom: availableFrom || null };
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
  onBlur,
}: {
  latitude: string;
  longitude: string;
  error?: string;
  onChange: (latitude: string, longitude: string) => void;
  onBlur: (key: "latitude" | "longitude") => void;
}) {
  return (
    <div className="mt-5 border-t border-ink-800 pt-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Latitude" htmlFor="latitude" error={error} hint="Between 6 and 38.">
          <TextInput
            id="latitude"
            type="number"
            value={latitude}
            onChange={(v) => onChange(v, longitude)}
            onBlur={() => onBlur("latitude")}
            inputMode="decimal"
            invalid={Boolean(error)}
          />
        </Field>
        <Field label="Longitude" htmlFor="longitude" error={error} hint="Between 68 and 98.">
          <TextInput
            id="longitude"
            type="number"
            value={longitude}
            onChange={(v) => onChange(latitude, v)}
            onBlur={() => onBlur("longitude")}
            inputMode="decimal"
            invalid={Boolean(error)}
          />
        </Field>
      </div>
    </div>
  );
}

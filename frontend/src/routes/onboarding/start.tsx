import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ArrowRight, Pencil, Upload, XCircle } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { liveFieldError, mobileDigits, telephoneDigits } from "@/lib/onboardingRules";
import {
  DOCUMENT_LABELS,
  initialForm,
  createOnboardingApi,
  type OnboardingApi,
  type CorrectionField,
  type OnboardingDocument,
  type DocType,
  type OnboardingForm,
} from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import {
  Checkbox,
  DateInput,
  CorrectionFieldsProvider,
  CorrectionTag,
  Field,
  Select,
  TextInput,
  useFieldCorrection,
} from "@/components/ui/form";
import { FormMeta, FormSection, FormTabs, type FormStep } from "@/components/ui/form-sheet";
import { CraneMascot } from "@/components/crane-mascot";
import { WaveGlow } from "@/components/wave-glow";
import { cn } from "@/lib/cn";
import { formatDate, formatIstDate } from "@/lib/format";
import { SuggestInput } from "@/components/ui/suggest-input";
import { SanghviMark } from "@/components/brand-logo";
import { INDIAN_BANKS } from "@/lib/indianBanks";
import { useTheme } from "@/lib/theme";

/**
 * The vendor registration form (brief 7.2), for the signed-in vendor. A vendor
 * activates the login from their invitation and lands here; until SML approves
 * them it is the only page open to them.
 *
 * Every section saves independently. A registration like this takes a while
 *    and people do not finish long forms in one sitting, so a draft that only
 *    persisted on submit would lose most of the work.
 */

const NATURE_OPTIONS = [
  { value: "COMPANY", label: "Company" },
  { value: "PRIVATE_LTD", label: "Private limited company" },
  { value: "PARTNERSHIP", label: "Partnership" },
  { value: "PROPRIETORSHIP", label: "Proprietorship" },
] as const;

const ACCOUNT_TYPE_OPTIONS = [
  { value: "SAVING", label: "Savings" },
  { value: "CURRENT", label: "Current" },
  { value: "OTHER", label: "Other" },
] as const;

const GSTR1_OPTIONS = [
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "COMPOSITE", label: "Composite" },
] as const;

const GST_REGISTRATION_OPTIONS = [
  { value: "REGULAR", label: "Regular" },
  { value: "COMPOSITE", label: "Composition scheme" },
  { value: "SEZ", label: "SEZ unit" },
  { value: "EOU", label: "EOU unit" },
] as const;

type FormErrors = Record<string, string>;

/** The sections, grouped into four steps, with the fields each one holds. */
const STEPS = [
  {
    id: "company",
    label: "Company Details",
    fields: ["name", "natureOfCompany", "street", "houseNumber", "city", "district", "stateCode", "pincode", "country", "telephone", "contacts"],
  },
  {
    id: "registration",
    label: "Business Registration",
    fields: ["pan", "tan", "gstRegistered", "gstn", "gstRegistrationType", "gstr1FilingFrequency", "cin", "msmeRegistered", "msmeRegNo", "msmeExemptionDate", "tdsLowerDeduction", "tdsCertificateNo", "tdsRatePercent", "tdsExemptionAmount", "tdsValidFrom", "tdsValidTo", "panCopy", "gstCertificate", "msmeCertificate"],
  },
  {
    id: "bank",
    label: "Bank Details",
    fields: ["bankAccountHolderName", "bankName", "bankBranch", "bankAccountType", "bankAccountNo", "bankIfsc", "bankMicr", "bankIban", "bankSwift", "cancelledCheque"],
  },
  {
    id: "declaration",
    label: "Review & Submit",
    fields: ["codeOfConductAccepted", "declarationName", "declarationDesignation", "declarationDate"],
  },
] as const;

/** How many fields on a step show a problem, for the count on its tab. */
function problemCount(errors: FormErrors, stepIndex: number): number {
  const fields = new Set<string>(STEPS[stepIndex]!.fields);
  return Object.keys(errors).filter((path) => fields.has(path.split(/[.[]/)[0] ?? path)).length;
}

/** Which steps hold a field the server refused. Paths like "contacts.0.email" count for their first part. */
function stepsWithErrors(errors: FormErrors): Set<number> {
  const found = new Set<number>();
  for (const path of Object.keys(errors)) {
    const root = path.split(/[.[]/)[0] ?? path;
    const index = STEPS.findIndex((s) => (s.fields as readonly string[]).includes(root));
    if (index >= 0) found.add(index);
  }
  return found;
}

/**
 * A step's required fields are filled, for the tick on its tab. A guide only:
 * the server still checks everything on submit.
 */
function stepDone(
  id: (typeof STEPS)[number]["id"],
  form: OnboardingForm,
  uploaded: ReadonlySet<string>,
  storedAccountNo: string | null,
  storedIfsc: boolean,
): boolean {
  const filled = (...values: string[]) => values.every((value) => value.trim() !== "");
  switch (id) {
    case "company":
      return (
        filled(form.name, form.natureOfCompany, form.city, form.district, form.stateCode, form.country, form.telephone) &&
        form.pincode.length === 6 &&
        form.contacts.some((c) => c.isPrimary && filled(c.name, c.mobile, c.email)) &&
        form.contacts.some((c) => !c.isPrimary && filled(c.name, c.mobile))
      );
    case "registration":
      return (
        filled(form.pan) &&
        uploaded.has("PAN_COPY") &&
        (!form.gstRegistered || (filled(form.gstn, form.gstRegistrationType) && uploaded.has("GST_CERTIFICATE"))) &&
        (!form.msmeRegistered || (filled(form.msmeRegNo) && uploaded.has("MSME_CERTIFICATE"))) &&
        (!form.tdsLowerDeduction ||
          filled(form.tdsCertificateNo, form.tdsRatePercent, form.tdsValidFrom, form.tdsValidTo))
      );
    case "bank":
      return (
        filled(form.bankAccountHolderName, form.bankName, form.bankBranch, form.bankAccountType) &&
        (Boolean(storedAccountNo) || filled(form.bankAccountNo)) &&
        (storedIfsc || filled(form.bankIfsc)) &&
        uploaded.has("CANCELLED_CHEQUE")
      );
    case "declaration":
      return (
        form.codeOfConductAccepted &&
        filled(form.declarationName, form.declarationDesignation, form.declarationDate)
      );
  }
}

/** Flattens the backend's field errors into something a form can render. */
function errorsFrom(error: unknown): FormErrors {
  if (!(error instanceof ApiError)) return {};
  const map: FormErrors = {};
  for (const detail of error.details) {
    if (detail.path) map[detail.path] = detail.message;
  }
  return map;
}

interface OnboardingRuntime {
  api: OnboardingApi;
  queryKey: readonly unknown[];
  assisted: boolean;
  onBack?: () => void;
}

const OnboardingRuntimeContext = createContext<OnboardingRuntime>({
  api: createOnboardingApi("/onboarding"),
  queryKey: ["onboarding", "/onboarding"],
  assisted: false,
});

export interface OnboardingPageProps {
  /** Staff-only assisted onboarding for a vendor this SPOC invited. */
  assistedVendorId?: string;
  onAssistedBack?: () => void;
}

export function OnboardingPage({ assistedVendorId, onAssistedBack }: OnboardingPageProps) {
  const { user } = useAuth();
  const assisted = Boolean(assistedVendorId);
  const apiBase = assistedVendorId
    ? `/vp/onboarding/${encodeURIComponent(assistedVendorId)}`
    : user && user.role === "vendor_user" && !user.crAccess && user.vpAccess
      ? "/vp/onboarding"
      : "/onboarding";
  const apiClient = useMemo(() => createOnboardingApi(apiBase), [apiBase]);
  const queryKey = useMemo(() => ["onboarding", apiBase] as const, [apiBase]);
  const runtime = useMemo<OnboardingRuntime>(
    () => ({ api: apiClient, queryKey, assisted, onBack: onAssistedBack }),
    [apiClient, queryKey, assisted, onAssistedBack],
  );

  return (
    <OnboardingRuntimeContext.Provider value={runtime}>
      <OnboardingFormScreen />
    </OnboardingRuntimeContext.Provider>
  );
}

function OnboardingFormScreen() {
  const runtime = useContext(OnboardingRuntimeContext);
  const apiClient = runtime.api;
  const queryKey = runtime.queryKey;
  const { user, logout } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<OnboardingForm | null>(null);
  const [touched, setTouched] = useState<Set<keyof OnboardingForm>>(new Set());
  const [fieldErrors, setFieldErrors] = useState<FormErrors>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [step, setStep] = useState(0);
  const [nameConfirmed, setNameConfirmed] = useState(false);
  // Fields the user has finished with; only these show a message while the rest of the step is unchecked.
  const [leftFields, setLeftFields] = useState<Set<string>>(new Set());
  // Bumped whenever a whole-step check or submit starts, so a slower field check cannot overwrite its result.
  const checkEpoch = useRef(0);
  const cardRef = useRef<HTMLDivElement>(null);
  // Bumped when Next or Submit finds problems: once the step with the first one
  // is on screen, the cursor goes to that field (see focusFirstError).
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest === 0) return;
    const frame = window.requestAnimationFrame(() => focusFirstError(cardRef.current));
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequest]);

  const invite = useQuery({
    queryKey,
    queryFn: apiClient.load,
    retry: false,
  });

  // Seed the form once the draft arrives, and after each successful save.
  useEffect(() => {
    const state = invite.data;
    if (!state) return;
    setForm((current) => current ?? initialForm(state.draft, state.prefill));
  }, [invite.data]);

  // Sent back for correction: open on the first step that holds a flagged field.
  const openedOnCorrection = useRef(false);
  useEffect(() => {
    const state = invite.data;
    if (!state || openedOnCorrection.current || state.status !== "CORRECTION_REQUESTED") return;
    openedOnCorrection.current = true;
    const keys = new Set((state.correctionFields ?? []).map((field) => field.key));
    const first = STEPS.findIndex((s) => (s.fields as readonly string[]).some((field) => keys.has(field)));
    if (first > 0) setStep(first);
  }, [invite.data]);

  // What the last save sent, so a field edited again while it was in flight
  // stays marked as changed and goes out with the next save.
  const sentRef = useRef<{ keys: Set<keyof OnboardingForm>; values: Partial<OnboardingForm> }>({ keys: new Set(), values: {} });
  const latestForm = useRef<OnboardingForm | null>(null);
  latestForm.current = form;

  const saveMutation = useMutation({
    // `auto` is the background save while typing: it holds back a field that
    // still has a format problem (the server would refuse the whole save for
    // it) and leaves the field messages alone.
    mutationFn: (vars?: { auto?: boolean }) => {
      if (!form) throw new Error("form not ready");
      const keys = new Set(
        [...touched].filter((key) => {
          if (!vars?.auto) return true;
          if (key !== "contacts") return !liveFieldError(form, key as string);
          // Contacts travel as one list: hold it back while any started box has a problem.
          return form.contacts.every((contact, index) => {
            const started = [contact.name, contact.mobile, contact.telephone, contact.email].some((v) => v.trim() !== "");
            return !started || ["name", "mobile", "telephone", "email"].every((f) => !liveFieldError(form, `contacts.${index}.${f}`));
          });
        }),
      );
      sentRef.current = { keys, values: Object.fromEntries([...keys].map((key) => [key, form[key]])) };
      return apiClient.save(form, keys);
    },
    onSuccess: (result, vars) => {
      setSavedAt(new Date());
      if (!vars?.auto) setFieldErrors({});
      setWarnings(result.warnings);
      // What was sent is saved; anything edited since stays marked for the next save.
      const { keys, values } = sentRef.current;
      setTouched((current) => {
        const now = latestForm.current;
        return new Set(
          [...current].filter((key) => !keys.has(key) || (now && JSON.stringify(now[key]) !== JSON.stringify(values[key]))),
        );
      });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error, vars) => {
      if (vars?.auto) setFieldErrors((current) => ({ ...current, ...errorsFrom(error) }));
      else setFieldErrors(errorsFrom(error));
    },
  });

  // Saves by itself a couple of seconds after typing stops, so closing the page
  // loses nothing. Not while the form is read-only, saving or being submitted.
  const editable = invite.data?.canEdit === true;
  useEffect(() => {
    if (!editable || !form || touched.size === 0) return;
    const timer = window.setTimeout(() => {
      if (!saveMutation.isPending && !submitMutation.isPending) saveMutation.mutate({ auto: true });
    }, 2500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, touched, editable]);

  const submitMutation = useMutation({
    mutationFn: () => {
      if (!form) throw new Error("form not ready");
      return apiClient.submit(form);
    },
    onSuccess: (result) => {
      setWarnings(result.warnings);
      setSubmitted(true);
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => {
      const errors = errorsFrom(error);
      setFieldErrors(errors);
      // Open the first step with something to fix, so the message is next to the field.
      const first = [...stepsWithErrors(errors)].sort((a, b) => a - b)[0];
      if (first !== undefined) setStep(first);
      setFocusRequest((n) => n + 1);
    },
  });

  // "Next" checks the step being left; moving on only happens when it is clean.
  const checkMutation = useMutation({
    mutationFn: (from: number) => {
      if (!form) throw new Error("form not ready");
      return apiClient.checkStep(form, STEPS[from]!.id);
    },
    onSuccess: () => setFieldErrors({}),
    onError: (error) => {
      setFieldErrors(errorsFrom(error));
      setFocusRequest((n) => n + 1);
    },
  });

  // Checks the current step when the user leaves a field, and shows the message
  // for the fields they have finished with. "Next" still shows every message.
  const fieldCheck = useMutation({
    mutationFn: (_vars: { epoch: number; stepIndex: number; left: ReadonlySet<string> }) => {
      if (!form) throw new Error("form not ready");
      return apiClient.checkStep(form, STEPS[_vars.stepIndex]!.id);
    },
    onSuccess: (_result, { epoch, stepIndex }) => {
      if (epoch !== checkEpoch.current) return;
      const inStep = new Set<string>(STEPS[stepIndex]!.fields);
      setFieldErrors((current) =>
        Object.fromEntries(Object.entries(current).filter(([path]) => !inStep.has(path.split(".")[0] ?? path))),
      );
    },
    onError: (error, { epoch, stepIndex, left }) => {
      if (epoch !== checkEpoch.current) return;
      const inStep = new Set<string>(STEPS[stepIndex]!.fields);
      const found = errorsFrom(error);
      setFieldErrors((current) => {
        const kept = Object.entries(current).filter(([path]) => !inStep.has(path.split(".")[0] ?? path));
        const shown = Object.entries(found).filter(
          ([path]) => left.has(path) || left.has(path.split(".")[0] ?? path) || path in current,
        );
        return Object.fromEntries([...kept, ...shown]);
      });
    },
  });

  const state = invite.data;

  // Fields typed in since the last live check, by error path. Half a second
  // after typing stops, each is checked in the browser (lib/onboardingRules):
  // its message appears, changes or clears without leaving the field. The
  // server still checks on leaving the field, on Next and on Submit.
  const liveDirty = useRef(new Set<string>());
  const [liveTick, setLiveTick] = useState(0);
  const markLive = (path: string) => {
    liveDirty.current.add(path);
    setLiveTick((n) => n + 1);
  };
  useEffect(() => {
    if (!form || liveDirty.current.size === 0) return;
    const timer = window.setTimeout(() => {
      const paths = [...liveDirty.current];
      liveDirty.current.clear();
      setFieldErrors((current) => {
        const next = { ...current };
        for (const path of paths) {
          const message = liveFieldError(form, path);
          if (message) next[path] = message;
          else delete next[path];
        }
        return next;
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [form, liveTick]);

  const set = <K extends keyof OnboardingForm>(key: K, value: OnboardingForm[K]) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setTouched((current) => new Set(current).add(key));
    markLive(key as string);
  };

  const setContacts: ContactsUpdater = (update) => {
    setForm((current) => (current ? { ...current, contacts: update(current.contacts) } : current));
    setTouched((current) => new Set(current).add("contacts"));
    // A list-level message ("add a secondary contact") is re-checked on leaving the field.
    setFieldErrors(({ contacts: _cleared, ...rest }) => rest);
  };

  // Towns and districts for the chosen state, to suggest in City and District.
  const stateCode = form?.stateCode ?? "";
  const cityQuery = useQuery({
    queryKey: ["onboarding", "city-suggestions", stateCode],
    queryFn: () =>
      api<{ cities: { name: string; district: string | null }[] }>(
        `/onboarding/city-suggestions?state=${encodeURIComponent(stateCode)}`,
        { anonymous: true },
      ),
    enabled: /^[A-Z]{2}$/.test(stateCode),
    staleTime: Infinity,
  });
  const citySuggestions = cityQuery.data?.cities ?? [];
  const districtSuggestions = useMemo(
    () => [...new Set(citySuggestions.map((c) => c.district).filter((d): d is string => Boolean(d)))].sort(),
    [citySuggestions],
  );
  // The district the form last filled in by itself, so picking another town
  // replaces it, but a district the vendor typed is never overwritten.
  const autoDistrict = useRef<string | null>(null);

  /** City typed or picked: when it is a listed town, fill in its district. */
  const chooseCity = (value: string) => {
    set("city", value);
    const listed = citySuggestions.find((c) => c.name.toLowerCase() === value.trim().toLowerCase());
    if (!listed?.district || !form) return;
    if (form.district.trim() === "" || form.district === autoDistrict.current) {
      autoDistrict.current = listed.district;
      set("district", listed.district);
    }
  };

  /** One contact box changed: save it and check that box live. */
  const editContact = (index: number, patch: Partial<OnboardingForm["contacts"][number]>) => {
    updateContact(setContacts, index, patch);
    for (const key of Object.keys(patch)) markLive(`contacts.${index}.${key}`);
  };

  const uploadMutation = useMutation({
    mutationFn: ({ docType, file }: { docType: DocType; file: File }) =>
      apiClient.uploadDocument(docType, file),
    onSuccess: (_result, { docType }) => {
      const path = DOCUMENT_FIELD[docType];
      if (path) setFieldErrors(({ [path]: _cleared, ...rest }) => rest);
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const uploadedByType = useMemo(() => {
    const map = new Map<string, OnboardingDocument>();
    for (const doc of state?.documents ?? []) {
      if (!map.has(doc.docType)) map.set(doc.docType, doc);
    }
    return map;
  }, [state?.documents]);

  /** One upload row, shown next to the field each upload proves (see DOCUMENT_FIELD). */
  const uploadRow = (docType: DocType, error?: string) => (
    <DocumentUploadRow
      key={docType}
      docType={docType}
      uploaded={uploadedByType.get(docType)}
      disabled={!state?.canEdit || uploadMutation.isPending}
      error={
        error ??
        (uploadMutation.isError && uploadMutation.variables?.docType === docType
          ? (uploadMutation.error as Error).message
          : undefined)
      }
      onFile={(file) => uploadMutation.mutate({ docType, file })}
    />
  );

  if (invite.isLoading) {
    return (
      <Shell>
        <div className="flex items-center gap-2 py-16 text-sm text-slate-500">
          <Spinner /> Opening your registration form
        </div>
      </Shell>
    );
  }

  if (invite.error) {
    const message = (invite.error as Error).message;
    return (
      <Shell>
        <Alert title={runtime.assisted ? "We could not open this vendor's form" : "We could not open your registration"}>
          {message}
        </Alert>
        {runtime.assisted ? (
          <button type="button" onClick={runtime.onBack} className="btn-secondary mt-4 !py-2">
            Back to my vendors
          </button>
        ) : (
          <p className="mt-4 text-sm text-slate-500">If you keep seeing this, contact your SML contact.</p>
        )}
      </Shell>
    );
  }

  if (!form || !state) {
    return (
      <Shell>
        <div className="flex items-center gap-2 py-16 text-sm text-slate-500">
          <Spinner /> Loading
        </div>
      </Shell>
    );
  }

  if (submitted && state.status === "SUBMITTED") {
    return (
      <SubmittedScreen
        warnings={warnings}
        onView={() => {
          setSubmitted(false);
          setStep(0);
        }}
        onWithdrawn={() => {
          setSubmitted(false);
          setStep(0);
        }}
      />
    );
  }

  // An approved or rejected registration is final, so there is nothing to show but the outcome.
  if (state.status === "APPROVED") {
    if (runtime.assisted) {
      return (
        <StatusScreen title="Registration approved" message="SML has approved this vendor's registration.">
          <button type="button" onClick={runtime.onBack} className="btn-primary mt-8 inline-flex !py-2">
            Back to my vendors
            <ArrowRight className="size-4" aria-hidden />
          </button>
        </StatusScreen>
      );
    }
    if (!user?.crAccess) {
      return (
        <StatusScreen title="Your registration is approved" message="SML has approved your Vendor Portal registration.">
          <button type="button" onClick={logout} className="btn-secondary mt-8 inline-flex !py-2">
            Sign out
          </button>
        </StatusScreen>
      );
    }
    return (
      <StatusScreen title="Your registration is approved" message="The full vendor portal is now open to you.">
        {/* A full page load, so the session is read again with the approved status. */}
        <a href="/sconnect/app" className="btn-primary mt-8 inline-flex !py-2">
          Go to the portal
          <ArrowRight className="size-4" aria-hidden />
        </a>
      </StatusScreen>
    );
  }

  if (state.status === "REJECTED") {
    return (
      <Shell>
        <div className="py-4 text-center">
          <XCircle className="mx-auto size-10 text-red-600" aria-hidden />
          <h1 className="enq-serif mt-3 text-[26px] font-semibold text-white">Your registration was not approved</h1>
          {state.rejectionRemarks ? (
            <p className="mx-auto mt-3 max-w-md text-left text-[15px] whitespace-pre-wrap text-slate-500">
              {state.rejectionRemarks}
            </p>
          ) : null}
          <p className="mx-auto mt-3 max-w-md text-[15px] text-slate-500">
            This registration is closed. Contact your SML contact if you would like to be considered again.
          </p>
        </div>
      </Shell>
    );
  }

  const readOnly = !state.canEdit;
  // The fields SML ticked on a correction request, by the form's own field id.
  const correctionFields = state.correctionFields ?? [];
  const flaggedFields = new Set(correctionFields.map((field) => field.key));
  const hasCorrection = state.status === "CORRECTION_REQUESTED" && (correctionFields.length > 0 || Boolean(state.rejectionRemarks));
  // The invitation supplied this name; it stays flagged until it is edited or confirmed.
  // "Confirm name" is remembered on this browser for this vendor and this exact name.
  const nameKey = `crossrental.onboarding.nameConfirmed.${state.vendorId ?? "self"}`;
  const nameStored = (() => {
    try {
      return window.localStorage.getItem(nameKey);
    } catch {
      return null;
    }
  })();
  const namePrefilled =
    !readOnly &&
    !nameConfirmed &&
    nameStored !== form.name &&
    Boolean(state.prefill.companyName) &&
    form.name === state.prefill.companyName;
  const renderContact = (index: number, removable = false) => {
    const contact = form.contacts[index];
    if (!contact) return null;
    return (
                  <div key={index} className="rounded-xl border border-ink-800 bg-ink-900 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Name" htmlFor={`contact-name-${index}`} required error={fieldErrors[`contacts.${index}.name`]}>
                        <TextInput
                          id={`contact-name-${index}`}
                          value={contact.name}
                          onChange={(v) => editContact(index, { name: lettersOnly(v) })}
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors[`contacts.${index}.name`])}
                        />
                      </Field>
                      <Field label="Mobile" htmlFor={`contact-mobile-${index}`} required hint="10 digits, without +91 or a leading 0." error={fieldErrors[`contacts.${index}.mobile`]}>
                        <TextInput
                          id={`contact-mobile-${index}`}
                          value={contact.mobile}
                          onChange={(v) => editContact(index, { mobile: mobileDigits(v) })}
                          inputMode="tel"
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors[`contacts.${index}.mobile`])}
                        />
                      </Field>
                      <Field label="Telephone" htmlFor={`contact-tel-${index}`} hint="Optional. STD code and number, up to 10 digits, without the leading 0." error={fieldErrors[`contacts.${index}.telephone`]}>
                        <TextInput
                          id={`contact-tel-${index}`}
                          value={contact.telephone}
                          onChange={(v) => editContact(index, { telephone: telephoneDigits(v) })}
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors[`contacts.${index}.telephone`])}
                        />
                      </Field>
                      <Field
                        label="Email"
                        htmlFor={`contact-email-${index}`}
                        required={contact.isPrimary}
                        hint={contact.isPrimary ? "Used to sign in to the portal." : "Optional, but not the same as the primary email."}
                        error={fieldErrors[`contacts.${index}.email`]}
                      >
                        <TextInput
                          id={`contact-email-${index}`}
                          type="email"
                          value={contact.email}
                          onChange={(v) => editContact(index, { email: v })}
                          inputMode="email"
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors[`contacts.${index}.email`])}
                        />
                      </Field>
                    </div>
                    {removable ? (
                      <div className="mt-3">
                        <button
                          type="button"
                          className="text-[13px] font-medium text-red-600 hover:underline"
                          disabled={readOnly}
                          onClick={() => removeContact(setContacts, index)}
                        >
                          Remove contact
                        </button>
                      </div>
                    ) : null}
                  </div>
    );
  };

  const last = STEPS.length - 1;
  // Only the mask comes back from the server; a number is on file when it is set.
  const stored = state.draft as { bankAccountNoMasked?: string | null; bankIfscMasked?: string | null } | null;
  const storedAccountNo = stored?.bankAccountNoMasked ?? null;
  const storedIfsc = Boolean(stored?.bankIfscMasked);
  const steps: FormStep[] = STEPS.map((s, index) => ({
    id: s.id,
    label: s.label,
    done: stepDone(s.id, form, new Set(uploadedByType.keys()), storedAccountNo, storedIfsc),
    hint: problemCount(fieldErrors, index) > 0 ? `${problemCount(fieldErrors, index)} to fix` : undefined,
  }));

  function moveTo(index: number) {
    checkMutation.reset();
    // Moving on keeps the work: save what changed since the last save.
    if (!readOnly && touched.size > 0 && !saveMutation.isPending) saveMutation.mutate();
    setStep(index);
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Going back is always free; going forward first checks the current step.
  const goTo = (index: number) => {
    checkEpoch.current += 1;
    if (index > step && !readOnly) checkMutation.mutate(step, { onSuccess: () => moveTo(index) });
    else moveTo(index);
  };

  /** Runs when focus leaves any input in the step: check it once the user is done with it. */
  function onFieldBlur(event: React.FocusEvent<HTMLElement>) {
    const target = event.target;
    if (readOnly || !(target instanceof HTMLElement) || !target.id) return;
    if (target instanceof HTMLInputElement && (target.type === "file" || target.type === "radio" || target.type === "checkbox")) return;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
    const contactInput = /^contact-(name|mobile|tel|email)-(\d+)$/.exec(target.id);
    // A contact's inputs are checked under their path, so only the box just left shows a message.
    const leftKey = contactInput
      ? `contacts.${contactInput[2]}.${contactInput[1] === "tel" ? "telephone" : contactInput[1]}`
      : target.id;
    if (!contactInput && !(STEPS[step]!.fields as readonly string[]).includes(target.id)) return;
    const left = new Set(leftFields).add(leftKey);
    setLeftFields(left);
    fieldCheck.mutate({ epoch: checkEpoch.current, stepIndex: step, left });
  }

  return (
    <Page>
      <div
        ref={cardRef}
        className={cn(
          "enq-form onboarding-form mx-auto w-full max-w-[1120px] scroll-mt-6",
          // The correction panel takes 336px beside the form. Widen the card by
          // that much on large screens so the form keeps its usual width instead
          // of the two columns squeezing it.
          hasCorrection && "lg:max-w-[1456px]",
        )}
      >
        <div className="enq-card">
          <header className="rounded-t-[15px] border-b border-ink-800 bg-ink-900 px-5 pt-5 pb-4 sm:px-6">
            <div className="flex items-center gap-2.5">
              <SanghviMark className="size-8" />
              <span className="text-[14px] font-medium text-slate-500">Sanghvi Movers Limited</span>
            </div>
            <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="enq-serif text-[28px] leading-tight font-semibold text-white 2xl:text-[30px]">
                  Vendor registration
                </h1>
                <p className="mt-1.5 max-w-2xl text-[15px] text-slate-500 2xl:text-[16px]">
                  There are {STEPS.length} sections. Your progress is saved automatically, so you can come back anytime
                </p>
                {runtime.assisted ? (
                  <p className="mt-2.5 inline-flex items-center gap-2 rounded-md bg-accent-500/10 px-2.5 py-1 text-[13px] font-medium text-accent-400">
                    Filling on behalf of {form.name || state.prefill.companyName || "vendor"}
                    {state.vendorCode ? ` · ${state.vendorCode}` : ""}
                  </p>
                ) : null}
              </div>
              <FormMeta>
                {readOnly
                  ? "Submitted"
                  : saveMutation.isPending
                    ? "Saving…"
                    : touched.size > 0
                      ? "Unsaved changes"
                      : savedAt
                        ? `Saved at ${savedAt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
                        : "All changes saved"}
              </FormMeta>
            </div>
          </header>

          <FormTabs steps={steps} active={step} onChange={goTo} />

          <CorrectionFieldsProvider fields={flaggedFields}>
            <div className={cn("flex flex-col lg:grid lg:items-start", hasCorrection && "lg:grid-cols-[minmax(0,1fr)_336px]")}>
              <div className="min-w-0">

                {readOnly ? (
                  <Notice>
                    <Alert tone="info" title="This registration is under review">
                      {state.status === "SUBMITTED"
                        ? "It cannot be changed while it is being reviewed. Need to change something? Use “Withdraw to make changes” at the bottom of the form, then submit again."
                        : "It cannot be changed while it is being reviewed. You will hear from us by email."}
                    </Alert>
                  </Notice>
                ) : null}

                {saveMutation.isError && !saveMutation.variables?.auto && saveMutation.error instanceof ApiError ? (
                  <Notice>
                    <Alert title="The draft could not be saved">{(saveMutation.error as Error).message}</Alert>
                  </Notice>
                ) : null}

                {/* Each field shows its own message, and Next/Submit put the cursor on
                    the first one. Only a problem with no field to show it lands here. */}
                {checkMutation.isError && unplacedErrors(fieldErrors, checkMutation.error).length > 0 ? (
                  <Notice>
                    <Alert title="Fix this before moving on">
                      {unplacedErrors(fieldErrors, checkMutation.error).map((message) => (
                        <p key={message}>{message}</p>
                      ))}
                    </Alert>
                  </Notice>
                ) : null}

                {submitMutation.isError ? (
                  <Notice>
                    <Alert title="The registration is not complete yet">
                      {unplacedErrors(fieldErrors, submitMutation.error).map((message) => (
                        <p key={message}>{message}</p>
                      ))}
                      {Object.keys(fieldErrors).length > 0 ? (
                        <p>Some details need fixing. We have taken you to the first one; each is marked in red.</p>
                      ) : null}
                    </Alert>
                  </Notice>
                ) : null}

                {warnings.length > 0 ? (
                  <Notice>
                    <Alert tone="info" title="Worth checking">
                      <ul className="list-disc space-y-1 pl-4">
                        {warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    </Alert>
                  </Notice>
                ) : null}

                <div onBlur={onFieldBlur}>
              {step === 0 ? (
                <>
              <Section
                title="Company details"
                description="Exactly as it appears on your registration documents."
              >
                <Field label="Company Name as per PAN / GST" htmlFor="name" required error={fieldErrors["name"]}>
                  <TextInput
                    id="name"
                    value={form.name}
                    onChange={(v) => set("name", lettersOnly(v))}
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors["name"])}
                    className={namePrefilled ? "!border-sky-500/60" : undefined}
                  />
                  {namePrefilled ? (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[13px] text-neutral-300">
                      <span className="inline-flex items-center gap-1.5 font-medium text-sky-500">
                        <span className="size-1.5 rounded-full bg-sky-500" aria-hidden />
                        Pre-filled from your invitation
                      </span>
                      <span className="min-w-0 flex-1">Check it matches your PAN / GST registration exactly, and correct it if not.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setNameConfirmed(true);
                          try {
                            window.localStorage.setItem(nameKey, form.name);
                          } catch {
                            // Without storage the banner simply returns next visit.
                          }
                        }}
                        className="btn-secondary !px-2.5 !py-1 !text-[13px]"
                      >
                        Confirm name
                      </button>
                    </div>
                  ) : null}
                </Field>
                <Field
                  label="Nature of company"
                  htmlFor="natureOfCompany"
                  required
                  error={fieldErrors["natureOfCompany"]}
                >
                  <Select
                    id="natureOfCompany"
                    value={form.natureOfCompany}
                    onChange={(v) => set("natureOfCompany", v)}
                    options={NATURE_OPTIONS}
                    placeholder="Select"
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors["natureOfCompany"])}
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Street" htmlFor="street" hint="Street, road or area name." error={fieldErrors["street"]}>
                    <TextInput
                      id="street"
                      value={form.street}
                      onChange={(v) => set("street", v.slice(0, 100))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["street"])}
                    />
                  </Field>
                  <Field label="House number" htmlFor="houseNumber" hint="For example 12/A, B-204 or Plot 5." error={fieldErrors["houseNumber"]}>
                    <TextInput
                      id="houseNumber"
                      value={form.houseNumber}
                      onChange={(v) => set("houseNumber", v.replace(/[^A-Za-z0-9 /\-.,#]/g, "").slice(0, 10))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["houseNumber"])}
                    />
                  </Field>
                  <StateSelect value={form.stateCode} onChange={(v) => set("stateCode", v)} disabled={readOnly} error={fieldErrors["stateCode"]} />
                  <Field
                    label="City"
                    htmlFor="city"
                    required
                    hint={form.stateCode ? "Pick a town in this state from the list, or type your own." : "Choose the state first for suggestions."}
                    error={fieldErrors["city"]}
                  >
                    <SuggestInput
                      id="city"
                      suggestions={citySuggestions.map((c) => ({ value: c.name, detail: c.district }))}
                      value={form.city}
                      onChange={(v) => chooseCity(placeText(v).slice(0, 35))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["city"])}
                    />
                  </Field>
                  <Field
                    label="District"
                    htmlFor="district"
                    required
                    hint="Filled from the city where we know it. Change it if it is wrong."
                    error={fieldErrors["district"]}
                  >
                    <SuggestInput
                      id="district"
                      suggestions={districtSuggestions.map((d) => ({ value: d }))}
                      value={form.district}
                      onChange={(v) => set("district", placeText(v).slice(0, 35))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["district"])}
                    />
                  </Field>
                  <Field label="Pincode" htmlFor="pincode" required error={fieldErrors["pincode"]}>
                    <TextInput
                      id="pincode"
                      value={form.pincode}
                      onChange={(v) => set("pincode", v.replace(/\D/g, "").slice(0, 6))}
                      inputMode="numeric"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["pincode"])}
                    />
                  </Field>
                  <Field label="Country" htmlFor="country" hint="Registration is open to Indian vendors only.">
                    <TextInput id="country" value="India" onChange={() => undefined} disabled />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Telephone" htmlFor="telephone" required hint="STD code and number, up to 10 digits, without the leading 0." error={fieldErrors["telephone"]}>
                    <TextInput
                      id="telephone"
                      value={form.telephone}
                      onChange={(v) => set("telephone", telephoneDigits(v))}
                      placeholder="2212345678"
                      inputMode="numeric"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["telephone"])}
                    />
                  </Field>
                </div>
              </Section>
              <Section
                title="Primary contact"
                description="The primary contact's email is used to sign in to the portal."
              >
                {renderContact(0)}
              </Section>
              <Section
                title="Secondary contact"
                description="A second person SML can reach. Required, and must have a different email from the primary contact."
              >
                {renderContact(1)}
                {fieldErrors["contacts"] ? (
                  <p data-field-error className="text-[13px] font-medium text-red-600">
                    {fieldErrors["contacts"]}
                  </p>
                ) : null}
              </Section>
              {form.contacts.length > 2 ? (
                <Section title="Other contacts" description="Saved earlier. Remove any that are no longer needed.">
                  {form.contacts.slice(2).map((_, offset) => renderContact(offset + 2, true))}
                </Section>
              ) : null}
                </>
              ) : null}
              {step === 1 ? (
                <>
              <Section
                title="GST registration"
                description="Tell us whether the company is registered for GST. Enter the details exactly as on your GST certificate."
              >
                <Field label="Is the company GST-registered?" htmlFor="gstRegistered" required error={fieldErrors["gstRegistered"]}>
                  <div className="flex gap-6 pt-1">
                    <label className="flex items-center gap-2 text-[15px] text-slate-700">
                      <input
                        type="radio"
                        className="size-4 accent-accent-500"
                        id="gstRegistered"
                        name="gstRegistered"
                        checked={form.gstRegistered === true}
                        disabled={readOnly}
                        onChange={() => set("gstRegistered", true)}
                      />
                      Yes
                    </label>
                    <label className="flex items-center gap-2 text-[15px] text-slate-700">
                      <input
                        type="radio"
                        className="size-4 accent-accent-500"
                        name="gstRegistered"
                        checked={form.gstRegistered === false}
                        disabled={readOnly}
                        onChange={() => set("gstRegistered", false)}
                      />
                      No
                    </label>
                  </div>
                </Field>
                {form.gstRegistered ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="GSTIN" htmlFor="gstn" required error={fieldErrors["gstn"]}>
                      <TextInput
                        id="gstn"
                        value={form.gstn}
                        onChange={(v) => set("gstn", v.toUpperCase())}
                        className="font-mono uppercase"
                        disabled={readOnly}
                        invalid={Boolean(fieldErrors["gstn"])}
                      />
                    </Field>
                    <Field
                      label="GST registration type"
                      htmlFor="gstRegistrationType"
                      required
                      error={fieldErrors["gstRegistrationType"]}
                    >
                      <Select
                        id="gstRegistrationType"
                        value={form.gstRegistrationType}
                        onChange={(v) => set("gstRegistrationType", v)}
                        options={GST_REGISTRATION_OPTIONS}
                        placeholder="Select"
                        disabled={readOnly}
                        invalid={Boolean(fieldErrors["gstRegistrationType"])}
                      />
                    </Field>
                    <Field label="GSTR-1 filing frequency" htmlFor="gstr1FilingFrequency">
                      <Select
                        id="gstr1FilingFrequency"
                        value={form.gstr1FilingFrequency}
                        onChange={(v) => set("gstr1FilingFrequency", v)}
                        options={GSTR1_OPTIONS}
                        placeholder="Not applicable"
                        disabled={readOnly}
                      />
                    </Field>
                    <div className="sm:col-span-2">
                      {uploadRow("GST_CERTIFICATE", fieldErrors["gstCertificate"])}
                    </div>
                  </div>
                ) : null}
              </Section>
              <Section
                title="PAN, TAN and CIN"
                description="Enter the identifiers exactly as they appear on your certificates."
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="PAN" htmlFor="pan" required error={fieldErrors["pan"]}>
                    <TextInput
                      id="pan"
                      value={form.pan}
                      onChange={(v) => set("pan", v.toUpperCase())}
                      className="font-mono uppercase"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["pan"])}
                    />
                  </Field>
                  <Field label="TAN" htmlFor="tan" hint="Optional. 4 letters, 5 digits, 1 letter, e.g. PNEA12345B." error={fieldErrors["tan"]}>
                    <TextInput
                      id="tan"
                      value={form.tan}
                      onChange={(v) => set("tan", v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))}
                      className="font-mono uppercase"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["tan"])}
                    />
                  </Field>
                </div>
                {uploadRow("PAN_COPY", fieldErrors["panCopy"])}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="CIN" htmlFor="cin" hint="Only for a company. 21 characters, e.g. U12345MH2020PTC123456." error={fieldErrors["cin"]}>
                    <TextInput
                      id="cin"
                      value={form.cin}
                      onChange={(v) => set("cin", v.toUpperCase())}
                      className="font-mono uppercase"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["cin"])}
                    />
                  </Field>
                </div>
              </Section>
              <Section
                title="MSME registration"
                description="Only if the company is registered as a micro, small or medium enterprise."
              >
                <div>
                  <Field label="Is the company registered as an MSME?" htmlFor="msmeRegistered" required error={fieldErrors["msmeRegistered"]}>
                    <div className="flex gap-6 pt-1">
                      <label className="flex items-center gap-2 text-[15px] text-slate-700">
                        <input
                          type="radio"
                        className="size-4 accent-accent-500"
                          id="msmeRegistered"
                          name="msmeRegistered"
                          checked={form.msmeRegistered === true}
                          disabled={readOnly}
                          onChange={() => set("msmeRegistered", true)}
                        />
                        Yes
                      </label>
                      <label className="flex items-center gap-2 text-[15px] text-slate-700">
                        <input
                          type="radio"
                        className="size-4 accent-accent-500"
                          name="msmeRegistered"
                          checked={form.msmeRegistered === false}
                          disabled={readOnly}
                          onChange={() => set("msmeRegistered", false)}
                        />
                        No
                      </label>
                    </div>
                  </Field>
                  {form.msmeRegistered ? (
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <Field
                        label="MSME registration number"
                        htmlFor="msmeRegNo"
                        required
                        error={fieldErrors["msmeRegNo"]}
                      >
                        <TextInput
                          id="msmeRegNo"
                          value={form.msmeRegNo}
                          onChange={(v) => set("msmeRegNo", v)}
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors["msmeRegNo"])}
                        />
                      </Field>
                      <Field
                        label="Exemption certificate date"
                        htmlFor="msmeExemptionDate"
                        hint="Only if you hold a certificate of exemption from MSME registration. Optional."
                      >
                        <DateInput
                          id="msmeExemptionDate"
                          value={form.msmeExemptionDate}
                          onChange={(v) => set("msmeExemptionDate", v)}
                          disabled={readOnly}
                        />
                      </Field>
                      <div className="sm:col-span-2">
                        {uploadRow("MSME_CERTIFICATE", fieldErrors["msmeCertificate"])}
                      </div>
                    </div>
                  ) : null}
                </div>
              </Section>
              <Section
                title="Lower TDS deduction"
                description="Only if you hold a certificate from the Income Tax department for a lower deduction."
              >
                <div>
                  <Checkbox
                    id="tdsLowerDeduction"
                    checked={form.tdsLowerDeduction}
                    onChange={(v) => set("tdsLowerDeduction", v)}
                    disabled={readOnly}
                    label="We hold a certificate for a lower TDS deduction"
                  />
                  {form.tdsLowerDeduction ? (
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <Field
                        label="Certificate number"
                        htmlFor="tdsCertificateNo"
                        required
                        error={fieldErrors["tdsCertificateNo"]}
                      >
                        <TextInput
                          id="tdsCertificateNo"
                          value={form.tdsCertificateNo}
                          onChange={(v) => set("tdsCertificateNo", v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))}
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors["tdsCertificateNo"])}
                        />
                      </Field>
                      <Field label="Rate (%)" htmlFor="tdsRatePercent" required error={fieldErrors["tdsRatePercent"]}>
                        <TextInput
                          id="tdsRatePercent"
                          value={form.tdsRatePercent}
                          onChange={(v) => set("tdsRatePercent", v.replace(/[^\d.]/g, "").slice(0, 6))}
                          inputMode="decimal"
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors["tdsRatePercent"])}
                        />
                      </Field>
                      <Field label="Exemption amount (₹)" htmlFor="tdsExemptionAmount" error={fieldErrors["tdsExemptionAmount"]}>
                        <TextInput
                          id="tdsExemptionAmount"
                          value={form.tdsExemptionAmount}
                          onChange={(v) => set("tdsExemptionAmount", v.replace(/[^\d.]/g, "").slice(0, 15))}
                          inputMode="decimal"
                          disabled={readOnly}
                          invalid={Boolean(fieldErrors["tdsExemptionAmount"])}
                        />
                      </Field>
                      <Field label="Valid from" htmlFor="tdsValidFrom" required error={fieldErrors["tdsValidFrom"]}>
                        <DateInput
                          id="tdsValidFrom"
                          value={form.tdsValidFrom}
                          onChange={(v) => set("tdsValidFrom", v)}
                          disabled={readOnly}
                        />
                      </Field>
                      <Field label="Valid to" htmlFor="tdsValidTo" required error={fieldErrors["tdsValidTo"]}>
                        <DateInput
                          id="tdsValidTo"
                          value={form.tdsValidTo}
                          onChange={(v) => set("tdsValidTo", v)}
                          disabled={readOnly}
                        />
                      </Field>
                    </div>
                  ) : null}
                </div>
              </Section>
                </>
              ) : null}
              {step === 2 ? (
                <>
              <Section title="Bank details" description="For payment. Stored encrypted at rest.">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Account holder name"
                    htmlFor="bankAccountHolderName"
                    required
                    error={fieldErrors["bankAccountHolderName"]}
                  >
                    <TextInput
                      id="bankAccountHolderName"
                      value={form.bankAccountHolderName}
                      onChange={(v) => set("bankAccountHolderName", lettersOnly(v).slice(0, 55))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankAccountHolderName"])}
                    />
                  </Field>
                  <Field label="Bank name" htmlFor="bankName" required error={fieldErrors["bankName"]}>
                    <Select
                      id="bankName"
                      value={form.bankName}
                      onChange={(v) => set("bankName", v)}
                      // A name saved earlier that is not in the list stays selectable.
                      options={(INDIAN_BANKS.includes(form.bankName) || !form.bankName ? INDIAN_BANKS : [form.bankName, ...INDIAN_BANKS]).map((bank) => ({
                        value: bank,
                        label: bank,
                      }))}
                      placeholder="Select a bank"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankName"])}
                    />
                  </Field>
                  <Field label="Branch" htmlFor="bankBranch" required error={fieldErrors["bankBranch"]}>
                    <TextInput
                      id="bankBranch"
                      value={form.bankBranch}
                      onChange={(v) => set("bankBranch", lettersOnly(v))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankBranch"])}
                    />
                  </Field>
                  <Field
                    label="Account type"
                    htmlFor="bankAccountType"
                    required
                    error={fieldErrors["bankAccountType"]}
                  >
                    <Select
                      id="bankAccountType"
                      value={form.bankAccountType}
                      onChange={(v) => set("bankAccountType", v)}
                      options={ACCOUNT_TYPE_OPTIONS}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankAccountType"])}
                    />
                  </Field>
                  <Field
                    label="Account number"
                    htmlFor="bankAccountNo"
                    required
                    error={fieldErrors["bankAccountNo"]}
                    hint={storedAccountNo ? `On file: ${storedAccountNo}. Leave blank to keep it.` : undefined}
                  >
                    <TextInput
                      id="bankAccountNo"
                      value={form.bankAccountNo}
                      onChange={(v) => set("bankAccountNo", v.replace(/\D/g, "").slice(0, 18))}
                      inputMode="numeric"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankAccountNo"])}
                    />
                  </Field>
                  <Field
                    label="IFSC"
                    htmlFor="bankIfsc"
                    required
                    error={fieldErrors["bankIfsc"]}
                    hint={storedIfsc ? "On file. Leave blank to keep it." : undefined}
                  >
                    <TextInput
                      id="bankIfsc"
                      value={form.bankIfsc}
                      onChange={(v) => set("bankIfsc", v.toUpperCase())}
                      className="font-mono uppercase"
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["bankIfsc"])}
                    />
                  </Field>
                  <Field label="MICR" htmlFor="bankMicr" hint="9 digits, printed on the cheque leaf.">
                    <TextInput
                      id="bankMicr"
                      value={form.bankMicr}
                      onChange={(v) => set("bankMicr", v.replace(/\D/g, "").slice(0, 9))}
                      inputMode="numeric"
                      disabled={readOnly}
                    />
                  </Field>
                  <Field
                    label="IBAN"
                    htmlFor="bankIban"
                    hint="For a bank account outside India only."
                  >
                    <TextInput
                      id="bankIban"
                      value={form.bankIban}
                      onChange={(v) => set("bankIban", v.toUpperCase())}
                      disabled={readOnly}
                    />
                  </Field>
                  <Field
                    label="SWIFT code"
                    htmlFor="bankSwift"
                    hint="For a bank account outside India only."
                  >
                    <TextInput
                      id="bankSwift"
                      value={form.bankSwift}
                      onChange={(v) => set("bankSwift", v.toUpperCase())}
                      className="font-mono uppercase"
                      disabled={readOnly}
                    />
                  </Field>
                </div>
                {uploadRow("CANCELLED_CHEQUE", fieldErrors["cancelledCheque"])}
              </Section>
                </>
              ) : null}
              {step === 3 ? (
                <>
              <ReviewSummary
                form={form}
                uploaded={uploadedByType}
                storedAccountNo={storedAccountNo}
                storedIfsc={storedIfsc}
                onEdit={goTo}
              />
              <Section
                title="Declaration"
                description="Accept the declaration, then add your name, designation and the date."
              >
                <Checkbox
                  id="codeOfConductAccepted"
                  checked={form.codeOfConductAccepted}
                  onChange={(v) => set("codeOfConductAccepted", v)}
                  disabled={readOnly}
                  label={
                    <>
                      I declare that the information furnished above is correct to the best of my knowledge.
I undertake to inform you at the earliest any change in the details mentioned above.
                    </>
                  }
                />
                {fieldErrors["codeOfConductAccepted"] ? (
                  <p data-field-error="codeOfConductAccepted" className="text-[13px] font-medium text-red-600">
                    {fieldErrors["codeOfConductAccepted"]}
                  </p>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Your name" htmlFor="declarationName" required error={fieldErrors["declarationName"]}>
                    <TextInput
                      id="declarationName"
                      value={form.declarationName}
                      onChange={(v) => set("declarationName", lettersOnly(v))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["declarationName"])}
                    />
                  </Field>
                  <Field
                    label="Designation"
                    htmlFor="declarationDesignation"
                    required
                    error={fieldErrors["declarationDesignation"]}
                  >
                    <TextInput
                      id="declarationDesignation"
                      value={form.declarationDesignation}
                      onChange={(v) => set("declarationDesignation", lettersOnly(v))}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["declarationDesignation"])}
                    />
                  </Field>
                  <Field
                    label="Date"
                    htmlFor="declarationDate"
                    required
                    error={fieldErrors["declarationDate"]}
                  >
                    <DateInput
                      id="declarationDate"
                      value={form.declarationDate}
                      onChange={(v) => set("declarationDate", v)}
                      disabled={readOnly}
                      invalid={Boolean(fieldErrors["declarationDate"])}
                    />
                  </Field>
                </div>
              </Section>
                </>
              ) : null}
                </div>

                <footer className="enq-form-footer rounded-b-[15px]">
                  {state.status === "SUBMITTED" ? (
                    // Under review there is nothing to save; the way back to editing sits here instead.
                    <WithdrawSubmission onWithdrawn={() => setStep(0)} />
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary !py-2"
                      disabled={readOnly || saveMutation.isPending}
                      onClick={() => saveMutation.mutate()}
                    >
                      {saveMutation.isPending ? <Spinner /> : null}
                      Save draft
                    </button>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    {step > 0 ? (
                      <button type="button" className="btn-secondary !py-2" onClick={() => goTo(step - 1)}>
                        <ArrowLeft className="size-4" aria-hidden />
                        Back
                      </button>
                    ) : null}
                    {step < last ? (
                      <button
                        type="button"
                        className="btn-primary btn-gradient !py-2"
                        disabled={checkMutation.isPending}
                        onClick={() => goTo(step + 1)}
                      >
                        {checkMutation.isPending ? <Spinner /> : null}
                        Next: {STEPS[step + 1]!.label}
                        <ArrowRight className="size-4" aria-hidden />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-primary btn-gradient !py-2"
                        disabled={readOnly || submitMutation.isPending}
                        onClick={() => {
                          checkEpoch.current += 1;
                          submitMutation.mutate();
                        }}
                      >
                        {submitMutation.isPending ? <Spinner /> : null}
                        Submit registration
                      </button>
                    )}
                  </div>
                </footer>
              </div>
              {hasCorrection ? (
                <CorrectionPanel
                  fields={correctionFields}
                  remarks={state.rejectionRemarks}
                  steps={STEPS}
                  onGoTo={moveTo}
                />
              ) : null}
            </div>
          </CorrectionFieldsProvider>
        </div>
      </div>
    </Page>
  );
}

/**
 * The state dropdown for the structured address (brief 5.1). Sits on the same
 * reference-data query as operating regions, so both stay consistent and the
 * fetch happens once.
 */
function StateSelect({
  value,
  onChange,
  disabled,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ["onboarding", "reference-data"],
    queryFn: () => api<{ states: { code: string; name: string }[] }>("/onboarding/reference-data", { anonymous: true }),
  });

  const states = data?.states ?? [];

  return (
    <Field
      label="State"
      htmlFor="stateCode"
      required
      error={error}
      hint={isLoading ? "Loading states" : undefined}
    >
      <Select
        id="stateCode"
        value={value}
        onChange={onChange}
        options={states.map((s) => ({ value: s.code, label: s.name }))}
        placeholder="Select"
        disabled={disabled || isLoading || states.length === 0}
        invalid={Boolean(error)}
      />
    </Field>
  );
}

/** The form field each upload is reported under, so its error sits on the row. */
const DOCUMENT_FIELD: Partial<Record<DocType, string>> = {
  PAN_COPY: "panCopy",
  GST_CERTIFICATE: "gstCertificate",
  MSME_CERTIFICATE: "msmeCertificate",
  CANCELLED_CHEQUE: "cancelledCheque",
};

/** Keep only letters, combining marks and spaces (for name/place fields). */
function lettersOnly(value: string): string {
  return value.replace(/[^\p{L}\p{M}\s]/gu, "");
}

/** A document's upload state and its Upload / Replace button. */
function DocumentUploadRow({
  docType,
  uploaded,
  disabled,
  error,
  onFile,
}: {
  docType: DocType;
  uploaded: OnboardingDocument | undefined;
  disabled: boolean;
  error?: string;
  onFile: (file: File) => void;
}) {
  const flagged = useFieldCorrection(DOCUMENT_FIELD[docType]);
  return (
    <div data-field-error={error ? "" : undefined}>
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-ink-900 px-4 py-3.5",
          error || flagged ? "border-red-300" : "border-ink-800",
        )}
      >
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-white">
            {DOCUMENT_LABELS[docType]}
            <span className="ml-0.5 text-red-600">*</span>
            {flagged ? <CorrectionTag /> : null}
          </p>
          {uploaded ? (
            <p className="truncate text-[13px] text-emerald-600" title={uploaded.fileName}>
              {uploaded.fileName} · uploaded {formatIstDate(uploaded.uploadedAt)}
            </p>
          ) : (
            <p className="text-[13px] text-slate-500">PDF, JPG or PNG. Not yet uploaded.</p>
          )}
        </div>
        <label className={cn("btn-secondary cursor-pointer !py-1.5 !text-[14px]", disabled && "pointer-events-none opacity-50")}>
          <Upload className="size-3.5" aria-hidden />
          {uploaded ? "Replace" : "Upload"}
          <span className="sr-only"> {DOCUMENT_LABELS[docType]}</span>
          <input
            type="file"
            className="sr-only"
            accept="application/pdf,image/jpeg,image/png"
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onFile(file);
            }}
          />
        </label>
      </div>
      {error ? <p className="mt-1 text-[13px] font-medium text-red-600">{error}</p> : null}
    </div>
  );
}

// --- contact helpers -------------------------------------------------------

/**
 * Replaces the contacts array as a whole.
 *
 * A single-key setter cannot express "change the second contact's mobile", so
 * the list is written back wholesale. Every helper below takes this updater and
 * returns a new array rather than mutating, which is what keeps React from
 * re-rendering on an unchanged list.
 */
export type ContactsUpdater = (
  update: (contacts: OnboardingForm["contacts"]) => OnboardingForm["contacts"],
) => void;

function updateContact(
  setContacts: ContactsUpdater,
  index: number,
  patch: Partial<OnboardingForm["contacts"][number]>,
) {
  setContacts((contacts) =>
    contacts.map((contact, i) => (i === index ? { ...contact, ...patch } : contact)),
  );
}

function removeContact(setContacts: ContactsUpdater, index: number) {
  setContacts((contacts) => contacts.filter((_, i) => i !== index));
}

// --- shell ----------------------------------------------------------------

/**
 * The page behind the form. It sits outside the app layout (a vendor who is not
 * approved yet has no portal navigation), so this sets the enquiry screens'
 * theme tokens itself rather than using their page wrapper.
 */
function Page({ children }: { children: React.ReactNode }) {
  const { theme } = useTheme();
  const { user, logout } = useAuth();
  const runtime = useContext(OnboardingRuntimeContext);
  const signedInAs = user?.vendor?.vendorCode ?? user?.email;
  return (
    <div
      className={cn(
        "enq enq-fiori min-h-dvh bg-ink-950 px-4 py-6 text-neutral-200 sm:px-8 sm:py-10",
        theme === "light" ? "theme-light" : "theme-dark",
      )}
    >
      {user && runtime.assisted ? (
        <div className="relative z-10 mx-auto mb-5 flex w-full max-w-[1120px] flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-800 bg-ink-900 px-4 py-3 text-[14px] text-neutral-300">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <button
              type="button"
              onClick={runtime.onBack}
              className="inline-flex items-center gap-1.5 font-medium text-accent-400 hover:underline"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Back to my vendors
            </button>
            <span className="text-neutral-400">
              Assisted onboarding — the form saves and submits exactly like the vendor&apos;s own application.
            </span>
          </div>
          <span className="text-neutral-500">
            Signed in as <span className="font-mono text-neutral-200">{user.email}</span>
          </span>
        </div>
      ) : null}
      {user && !runtime.assisted ? (
        <div className="relative z-10 mx-auto mb-4 flex w-full max-w-[720px] items-center justify-end gap-3 text-[14px] text-neutral-400">
          {signedInAs ? (
            <span>
              Signed in as <span className="font-mono text-neutral-200">{signedInAs}</span>
            </span>
          ) : null}
          <button type="button" onClick={logout} className="font-medium text-accent-400 hover:underline">
            Sign out
          </button>
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** What an old registration link (from before logins were made at invitation) now shows. */
export function RetiredRegistrationLinkPage() {
  return (
    <Shell>
      <Alert title="This registration link no longer works">
        Registration now starts from your account. Ask your SML contact to send you a new invitation: it has your
        vendor code, a temporary password and a link to activate your account.
      </Alert>
      <Link to="/auth/login" className="btn-secondary mt-4 inline-flex">
        Go to sign in
      </Link>
    </Shell>
  );
}

/**
 * A full-page outcome: the crane mascot, a heading and a short message, centred on a
 * page with a waving glow along the bottom. Used when a registration is submitted
 * and when it has been approved.
 */
function StatusScreen({
  title,
  message,
  children,
}: {
  title: string;
  message: string;
  children?: React.ReactNode;
}) {
  const { theme } = useTheme();
  return (
    <Page>
      <WaveGlow dim={theme !== "light"} />
      <div className="relative mx-auto flex min-h-[calc(100dvh-5rem)] max-w-[560px] items-center">
        <div className="w-full pb-48 text-center">
          <CraneMascot className="mx-auto w-[220px] sm:w-[260px]" />
          <h1 className="enq-serif mt-6 text-[28px] leading-tight font-semibold text-white sm:text-[32px]">{title}</h1>
          <p className="mx-auto mt-3 max-w-md text-pretty text-[16px] leading-7 text-neutral-300">{message}</p>
          {children}
        </div>
      </div>
    </Page>
  );
}

/** Shown right after a registration is submitted. */
/**
 * "Withdraw to make changes": the vendor takes back a submitted registration
 * before SML decides. It asks once, then reopens the form for editing.
 */
function WithdrawSubmission({ onWithdrawn }: { onWithdrawn?: () => void }) {
  const queryClient = useQueryClient();
  const runtime = useContext(OnboardingRuntimeContext);
  const [confirming, setConfirming] = useState(false);
  const withdraw = useMutation({
    mutationFn: () => runtime.api.withdraw(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: runtime.queryKey });
      setConfirming(false);
      onWithdrawn?.();
    },
  });

  return (
    <>
      <button
        type="button"
        className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-accent-500 bg-transparent px-4 py-2 text-sm font-medium text-accent-500 transition-[background-color,scale] duration-150 ease-out hover:bg-accent-500/10 active:scale-[0.97]"
        onClick={() => setConfirming(true)}
      >
        <Pencil className="size-4" aria-hidden />
        Withdraw to make changes
      </button>
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!withdraw.isPending) setConfirming(open);
        }}
        title="Withdraw your submission?"
        description="It leaves SML's review until you submit again. Everything you entered is kept, and the SML team is told you are making changes."
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" disabled={withdraw.isPending} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="btn-primary" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
              {withdraw.isPending ? <Spinner /> : null}
              Withdraw
            </button>
          </div>
        }
      >
        {withdraw.isError ? (
          <Alert>{withdraw.error instanceof Error ? withdraw.error.message : "Could not withdraw. Please try again."}</Alert>
        ) : (
          <p className="text-[14px] text-slate-500">You can edit any section, then submit again from Review &amp; Submit.</p>
        )}
      </Dialog>
    </>
  );
}

function SubmittedScreen({
  warnings,
  onView,
  onWithdrawn,
}: {
  warnings: string[];
  onView: () => void;
  onWithdrawn: () => void;
}) {
  const runtime = useContext(OnboardingRuntimeContext);
  return (
    <StatusScreen
      title="Registration submitted"
      message={
        runtime.assisted
          ? "Thank you. This vendor's registration is with the SML team for review. You can track its progress on Vendor invitations."
          : "Thank you. Your registration is with the SML team for review. You will receive an email once it is approved, and the full portal will open to you."
      }
    >
      {warnings.length > 0 ? (
        <div className="mt-6 text-left">
          <Alert tone="info" title="A note from your submission">
            <ul className="list-disc space-y-1 pl-4">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}
      <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
        <button type="button" className="btn-primary !py-2" onClick={onView}>
          View your registration
          <ArrowRight className="size-4" aria-hidden />
        </button>
        <WithdrawSubmission onWithdrawn={onWithdrawn} />
      </div>
      <p className="mt-4 text-[13px] text-slate-500">
        Spotted a mistake? Withdraw it to make changes, any time before SML reviews it. Otherwise, you can close this
        page.
      </p>
    </StatusScreen>
  );
}

/** Loading, error and done states: one plain card. */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <Page>
      <div className="enq-card mx-auto w-full max-w-[720px] p-6">{children}</div>
    </Page>
  );
}

/** One section of a step, in the enquiry form's ruled style. */
function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <FormSection title={title}>
      {description ? <p className="-mt-2 mb-4 text-[14px] text-slate-500">{description}</p> : null}
      <div className="space-y-4">{children}</div>
    </FormSection>
  );
}

/** An alert between the tabs and the fields, ruled like a section. */
function Notice({ children }: { children: React.ReactNode }) {
  return <div className="border-b border-ink-800 px-5 py-3 sm:px-6">{children}</div>;
}

/**
 * What SML asked to be corrected, beside the form on wide screens and above it
 * on narrow ones. Each field jumps to its section, where the same field is
 * marked "Needs correction" in red.
 */
function CorrectionPanel({
  fields,
  remarks,
  steps,
  onGoTo,
}: {
  fields: CorrectionField[];
  remarks: string | null;
  steps: ReadonlyArray<{ id: string; label: string }>;
  onGoTo: (index: number) => void;
}) {
  return (
    <aside className="order-first border-b border-ink-800 px-5 py-5 lg:sticky lg:top-6 lg:order-none lg:border-b-0 lg:border-l lg:px-5 lg:py-6">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-500" aria-hidden />
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-white">Corrections requested</h2>
          <p className="mt-1 text-[13px] leading-5 text-slate-500">
            SML reviewed your registration. Please fix the following and submit it again. Your previous
            entries have been kept.
          </p>
        </div>
      </div>

      {remarks ? (
        <p className="mt-4 rounded-lg border border-ink-800 bg-ink-850 px-3 py-2.5 text-[13px] leading-5 whitespace-pre-wrap text-neutral-300">
          {remarks}
        </p>
      ) : null}

      <div className="mt-4 space-y-4">
        {steps.map((step, index) => {
          const group = fields.filter((field) => field.step === step.id);
          if (group.length === 0) return null;
          return (
            <div key={step.id}>
              <p className="text-[11px] font-semibold tracking-[0.12em] text-slate-500 uppercase">
                {step.label}
              </p>
              <ul className="mt-1.5 space-y-0.5">
                {group.map((field) => (
                  <li key={field.key}>
                    <button
                      type="button"
                      onClick={() => onGoTo(index)}
                      className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-neutral-200 transition-colors hover:bg-ink-850 hover:text-white"
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-red-500" aria-hidden />
                      <span className="min-w-0 flex-1">{field.label}</span>
                      <ArrowRight
                        className="size-3.5 shrink-0 text-slate-600 transition-colors group-hover:text-red-500"
                        aria-hidden
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      {fields.length > 0 ? (
        <p className="mt-4 text-[12px] leading-5 text-slate-600">
          {fields.length} field{fields.length === 1 ? "" : "s"} marked for correction. Look for the red
          “Needs correction” tag in the form.
        </p>
      ) : null}
    </aside>
  );
}

/** A date typed as 2026-12-14, written 14-Dec-2026; anything else is shown as typed. */
function reviewDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(value) : value;
}

/**
 * Everything the vendor has entered, read-only, so they can check it before
 * signing the declaration below. Each group has an Edit link back to its step.
 * Bank numbers are shown only as the masked value we hold, never in full.
 */
function ReviewSummary({
  form,
  uploaded,
  storedAccountNo,
  storedIfsc,
  onEdit,
}: {
  form: OnboardingForm;
  uploaded: ReadonlyMap<string, OnboardingDocument>;
  storedAccountNo: string | null;
  storedIfsc: boolean;
  onEdit: (step: number) => void;
}) {
  const { data } = useQuery({
    queryKey: ["onboarding", "reference-data"],
    queryFn: () => api<{ states: { code: string; name: string }[] }>("/onboarding/reference-data", { anonymous: true }),
  });
  const label = (options: ReadonlyArray<{ value: string; label: string }>, value: string) =>
    options.find((o) => o.value === value)?.label ?? value;
  const stateName = data?.states.find((x) => x.code === form.stateCode)?.name ?? form.stateCode;
  const yesNo = (value: boolean | null) => (value === null ? "" : value ? "Yes" : "No");
  const accountNo = form.bankAccountNo ? `XXXXXXXX${form.bankAccountNo.slice(-4)}` : storedAccountNo;
  const docs = (types: string[]) =>
    types.filter((t) => uploaded.has(t)).map((t) => DOCUMENT_LABELS[t] ?? t).join(", ");

  // A third "optional" flag keeps a blank optional field out of the "not provided" count.
  type Row = [label: string, value: string | null | undefined, optional?: boolean];
  const groups: { title: string; step: number; rows: Row[] }[] = [
    {
      title: "Company details",
      step: 0,
      rows: [
        ["Name as per PAN / GST", form.name],
        ["Nature of company", label(NATURE_OPTIONS, form.natureOfCompany)],
        ["Street", form.street, true],
        ["House number", form.houseNumber, true],
        ["City", form.city],
        ["District", form.district],
        ["State", stateName],
        ["Pincode", form.pincode],
        ["Country", form.country],
        ["Telephone", form.telephone],
      ],
    },
    ...form.contacts.map((contact, index) => ({
      title: index === 0 ? "Primary contact" : index === 1 ? "Secondary contact" : "Other contact",
      step: 0,
      rows: [
        ["Name", contact.name],
        ["Mobile", contact.mobile],
        ["Telephone", contact.telephone, true],
        ["Email", contact.email, !contact.isPrimary],
      ] as Row[],
    })),
    {
      title: "Business registration",
      step: 1,
      rows: [
        ["GST registered", yesNo(form.gstRegistered)],
        ...(form.gstRegistered
          ? ([
              ["GSTIN", form.gstn],
              ["GST registration type", label(GST_REGISTRATION_OPTIONS, form.gstRegistrationType)],
              ["GSTR-1 filing", label(GSTR1_OPTIONS, form.gstr1FilingFrequency), true],
            ] as Row[])
          : []),
        ["PAN", form.pan],
        ["TAN", form.tan, true],
        ["CIN", form.cin, true],
        ["MSME registered", yesNo(form.msmeRegistered)],
        ...(form.msmeRegistered
          ? ([
              ["MSME number", form.msmeRegNo],
              ["MSME exemption date", reviewDate(form.msmeExemptionDate), true],
            ] as Row[])
          : []),
        ["Lower TDS deduction", yesNo(form.tdsLowerDeduction)],
        ...(form.tdsLowerDeduction
          ? ([
              ["TDS certificate number", form.tdsCertificateNo],
              ["TDS rate (%)", form.tdsRatePercent],
              ["TDS exemption amount", form.tdsExemptionAmount, true],
              ["TDS valid from", reviewDate(form.tdsValidFrom)],
              ["TDS valid to", reviewDate(form.tdsValidTo)],
            ] as Row[])
          : []),
        ["Documents uploaded", docs(["PAN_COPY", "GST_CERTIFICATE", "MSME_CERTIFICATE", "TDS_CERTIFICATE"])],
      ],
    },
    {
      title: "Bank details",
      step: 2,
      rows: [
        ["Account holder", form.bankAccountHolderName],
        ["Bank", form.bankName],
        ["Branch", form.bankBranch],
        ["Account type", label(ACCOUNT_TYPE_OPTIONS, form.bankAccountType)],
        ["Account number", accountNo],
        ["IFSC", form.bankIfsc ? form.bankIfsc.toUpperCase() : storedIfsc ? "On file" : ""],
        ["MICR", form.bankMicr, true],
        ["IBAN", form.bankIban, true],
        ["SWIFT", form.bankSwift, true],
        ["Cancelled cheque", uploaded.get("CANCELLED_CHEQUE")?.fileName],
      ],
    },
  ];

  return (
    <Section
      title="Review your details"
      description="Check everything below before you sign the declaration. Use Edit to change anything."
    >
      {groups.map((group) => {
        const missing = group.rows.filter(([, value, optional]) => !optional && !(value ?? "").toString().trim()).length;
        return (
          <section
            key={group.title}
            aria-labelledby={`review-${group.title}`}
            className="overflow-hidden rounded-xl border border-ink-800 bg-ink-900"
          >
            <header className="flex items-center justify-between gap-3 border-b border-ink-800 bg-ink-850 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span aria-hidden className="h-5 w-1 shrink-0 rounded-full bg-accent-500" />
                <h3 id={`review-${group.title}`} className="truncate text-[15px] font-semibold text-white">
                  {group.title}
                </h3>
                {missing > 0 ? (
                  <span className="shrink-0 rounded-full bg-ink-800 px-2 py-0.5 text-[12px] text-slate-500">
                    {missing} not provided
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="btn-secondary shrink-0 !px-3 !py-1.5 !text-[13px]"
                onClick={() => onEdit(group.step)}
              >
                <Pencil className="size-3.5" aria-hidden />
                Edit
              </button>
            </header>
            <dl className="grid px-4 sm:grid-cols-2 sm:gap-x-8">
              {group.rows.map(([name, value, optional]) => {
                const text = (value ?? "").toString().trim();
                return (
                  <div
                    key={name}
                    className="flex items-baseline justify-between gap-4 border-b border-ink-800 py-2.5 last:border-b-0 sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0"
                  >
                    <dt className="shrink-0 text-[13px] text-slate-500">{name}</dt>
                    <dd
                      className={cn(
                        "min-w-0 text-right text-[14px] break-words",
                        text ? "font-medium text-white" : "text-slate-500 italic",
                      )}
                    >
                      {text || (optional ? "None" : "Not provided")}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        );
      })}
    </Section>
  );
}

/** What a town or district name may hold: letters, digits, spaces and - . ' & ( ). */
function placeText(value: string): string {
  return value.replace(/[^\p{L}\p{M}\d\s.'&(),-]/gu, "");
}

/** Every field the form shows a message under, by its first path segment ("contacts.1.mobile" -> "contacts"). */
const PLACED_FIELDS = new Set<string>(STEPS.flatMap((step) => step.fields as readonly string[]));

/**
 * The messages with no field on the form to show them under (a duplicate found
 * elsewhere, a server problem). Field messages are left out: they sit under
 * their field, and the cursor is taken there.
 */
function unplacedErrors(errors: FormErrors, error: unknown): string[] {
  const unplaced = Object.entries(errors)
    .filter(([path]) => !PLACED_FIELDS.has(path.split(/[.[]/)[0] ?? path))
    .map(([, message]) => message);
  if (Object.keys(errors).length === 0 && error instanceof Error) unplaced.push(error.message);
  return [...new Set(unplaced)];
}

/**
 * Puts the cursor on the first field showing a problem, in page order, and
 * scrolls it to the middle of the screen. Inputs mark themselves with
 * aria-invalid, and every field message carries data-field-error (naming its
 * input when it has one), so a field whose input is not marked is still found.
 */
function focusFirstError(root: HTMLElement | null) {
  if (!root) return;
  const target = root.querySelector<HTMLElement>('[aria-invalid="true"], [data-field-error]');
  if (!target) {
    root.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  // A field's message names its input (data-field-error="pan"); go to the input itself.
  const named = target.getAttribute("data-field-error");
  const input = named ? document.getElementById(named) : null;
  const focusable =
    input ??
    (target.matches("input, select, textarea")
      ? target
      : target.querySelector<HTMLElement>("input, select, textarea, button") ?? target);
  (input ?? target).scrollIntoView({ behavior: "smooth", block: "center" });
  focusable.focus({ preventScroll: true });
}

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Upload, XCircle } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import {
  DOCUMENT_LABELS,
  initialForm,
  loadInvite,
  type OnboardingDocument,
  checkStep,
  saveForm,
  submitForm,
  uploadDocument,
  type DocType,
  type OnboardingForm,
  type OnboardingInviteState,
} from "@/lib/onboarding";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Checkbox, Field, Select, TextInput } from "@/components/ui/form";
import { FormMeta, FormSection, FormTabs, type FormStep } from "@/components/ui/form-sheet";
import { CraneMascot } from "@/components/crane-mascot";
import { WaveGlow } from "@/components/wave-glow";
import { cn } from "@/lib/cn";
import { INDIAN_BANKS } from "@/lib/indianBanks";
import { useTheme } from "@/lib/theme";

/**
 * The vendor registration form (brief 7.2), reached from the emailed link with
 * no account.
 *
 * Two decisions worth stating:
 *
 * 1. The token arrives in the URL fragment, not the query string. The backend
 *    generates it that way so it stays out of access logs and the Referer
 *    header; this component is the only thing that reads it.
 *
 * 2. Every section saves independently. A registration like this takes a while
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

/** The sections, grouped into five steps, with the fields each one holds. */
const STEPS = [
  {
    id: "company",
    label: "Company",
    fields: ["name", "natureOfCompany", "houseNumber", "city", "district", "stateCode", "pincode", "country", "telephone"],
  },
  { id: "contacts", label: "Sales person / contacts", fields: ["contacts"] },
  {
    id: "registration",
    label: "Registration",
    fields: ["pan", "tan", "gstRegistered", "gstn", "gstRegistrationType", "gstr1FilingFrequency", "cin", "msmeRegistered", "msmeRegNo", "msmeExemptionDate", "tdsLowerDeduction", "tdsCertificateNo", "tdsRatePercent", "tdsExemptionAmount", "tdsValidFrom", "tdsValidTo", "panCopy", "gstCertificate", "msmeCertificate"],
  },
  {
    id: "bank",
    label: "Bank",
    fields: ["bankAccountHolderName", "bankName", "bankBranch", "bankAccountType", "bankAccountNo", "bankIfsc", "bankMicr", "bankIban", "bankSwift", "cancelledCheque"],
  },
  {
    id: "declaration",
    label: "Declaration",
    fields: ["codeOfConductAccepted", "declarationName", "declarationDesignation", "declarationDate", "declarationScan"],
  },
] as const;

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
        form.pincode.length === 6
      );
    case "contacts":
      return form.contacts.some((c) => c.isPrimary && filled(c.name, c.mobile, c.email));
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
        filled(form.declarationName, form.declarationDesignation, form.declarationDate) &&
        uploaded.has("DECLARATION_SCAN")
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

export function OnboardingStartPage({ token: tokenProp }: { token?: string }) {
  // The token may arrive in the fragment (from the email link) or be passed in
  // by the router when the fragment has already been consumed.
  const [token] = useState(() => tokenProp ?? readTokenFromLocation());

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

  const invite = useQuery({
    queryKey: ["onboarding", "invite", token],
    queryFn: () => loadInvite(token ?? ""),
    enabled: Boolean(token),
    retry: false,
  });

  // Seed the form once the draft arrives, and after each successful save.
  useEffect(() => {
    const state = invite.data as OnboardingInviteState | undefined;
    if (!state) return;
    setForm((current) => current ?? initialForm(state.draft, state.prefill));
  }, [invite.data]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!form) throw new Error("form not ready");
      return saveForm(token ?? null, form, touched);
    },
    onSuccess: (result) => {
      setSavedAt(new Date());
      setFieldErrors({});
      setWarnings(result.warnings);
      // The saved draft is now the truth, so the next save starts from it.
      setTouched(new Set());
      void queryClient.invalidateQueries({ queryKey: ["onboarding", "invite", token] });
    },
    onError: (error) => setFieldErrors(errorsFrom(error)),
  });

  const submitMutation = useMutation({
    mutationFn: () => {
      if (!form) throw new Error("form not ready");
      return submitForm(token ?? null, form);
    },
    onSuccess: (result) => {
      setWarnings(result.warnings);
      setSubmitted(true);
      void queryClient.invalidateQueries({ queryKey: ["onboarding", "invite", token] });
    },
    onError: (error) => {
      const errors = errorsFrom(error);
      setFieldErrors(errors);
      // Open the first step with something to fix, so the message is next to the field.
      const first = [...stepsWithErrors(errors)].sort((a, b) => a - b)[0];
      if (first !== undefined) setStep(first);
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
  });

  // "Next" checks the step being left; moving on only happens when it is clean.
  const checkMutation = useMutation({
    mutationFn: (from: number) => {
      if (!form) throw new Error("form not ready");
      return checkStep(token ?? null, form, STEPS[from]!.id);
    },
    onSuccess: () => setFieldErrors({}),
    onError: (error) => {
      setFieldErrors(errorsFrom(error));
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
  });

  // Checks the current step when the user leaves a field, and shows the message
  // for the fields they have finished with. "Next" still shows every message.
  const fieldCheck = useMutation({
    mutationFn: (_vars: { epoch: number; stepIndex: number; left: ReadonlySet<string> }) => {
      if (!form) throw new Error("form not ready");
      return checkStep(token ?? null, form, STEPS[_vars.stepIndex]!.id);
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

  const set = <K extends keyof OnboardingForm>(key: K, value: OnboardingForm[K]) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setTouched((current) => new Set(current).add(key));
    // Retyping a field clears its message; it is checked again when they leave it.
    setFieldErrors(({ [key as string]: _cleared, ...rest }) => rest);
  };

  const setContacts: ContactsUpdater = (update) => {
    setForm((current) => (current ? { ...current, contacts: update(current.contacts) } : current));
    setTouched((current) => new Set(current).add("contacts"));
    // Retyping a contact box clears its message; it is checked again when they leave it.
    setFieldErrors((current) => Object.fromEntries(Object.entries(current).filter(([path]) => !path.startsWith("contacts."))));
  };

  const uploadMutation = useMutation({
    mutationFn: ({ docType, file }: { docType: DocType; file: File }) =>
      uploadDocument(token ?? null, docType, file),
    onSuccess: (_result, { docType }) => {
      const path = DOCUMENT_FIELD[docType];
      if (path) setFieldErrors(({ [path]: _cleared, ...rest }) => rest);
      void queryClient.invalidateQueries({ queryKey: ["onboarding", "invite", token] });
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

  if (!token) {
    return (
      <Shell>
        <Alert title="This registration link is incomplete">
          Open the link from your invitation email exactly as it was sent. The address bar should
          end with <span className="font-mono">…/onboarding/start?token=…</span>.
        </Alert>
      </Shell>
    );
  }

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
        <Alert title="We could not open this registration">{message}</Alert>
        <p className="mt-4 text-sm text-slate-500">
          If you keep seeing this, ask your SML contact to send a fresh link.
        </p>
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
    return <SubmittedScreen warnings={warnings} />;
  }

  // An approved or rejected registration is final, so there is nothing to show but the outcome.
  if (state.status === "APPROVED") {
    return (
      <StatusScreen
        title="Your registration is approved"
        message="Use the activation link in your approval email to set up your portal login, then sign in."
      >
        <a href="/auth/login" className="btn-primary mt-8 inline-flex !py-2">
          Sign in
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
  // The invitation supplied this name; it stays flagged until it is edited or confirmed.
  const namePrefilled =
    !readOnly && !nameConfirmed && Boolean(state.prefill.companyName) && form.name === state.prefill.companyName;
  const last = STEPS.length - 1;
  const errorSteps = stepsWithErrors(fieldErrors);
  // Only the mask comes back from the server; a number is on file when it is set.
  const stored = state.draft as { bankAccountNoMasked?: string | null; bankIfscMasked?: string | null } | null;
  const storedAccountNo = stored?.bankAccountNoMasked ?? null;
  const storedIfsc = Boolean(stored?.bankIfscMasked);
  const steps: FormStep[] = STEPS.map((s, index) => ({
    id: s.id,
    label: s.label,
    done: stepDone(s.id, form, new Set(uploadedByType.keys()), storedAccountNo, storedIfsc),
    hint: errorSteps.has(index) ? "Check" : undefined,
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
      <div ref={cardRef} className="enq-form mx-auto w-full max-w-[1120px] scroll-mt-6">
        <div className="enq-card">
          <header className="rounded-t-[15px] border-b border-ink-800 bg-ink-900 px-5 pt-5 pb-4 sm:px-6">
            <div className="flex items-center gap-2.5">
              <span
                className="grid size-8 place-items-center rounded-lg bg-gradient-to-b from-brand-300 via-brand-500 to-brand-600 text-[12px] font-bold text-white"
                aria-hidden
              >
                SML
              </span>
              <span className="text-[14px] font-medium text-slate-500">Sanghvi Movers Limited</span>
            </div>
            <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="enq-serif text-[28px] leading-tight font-semibold text-white 2xl:text-[30px]">
                  Vendor registration
                </h1>
                <p className="mt-1.5 max-w-2xl text-[15px] text-slate-500 2xl:text-[16px]">
                  {STEPS.length} sections. Progress is saved automatically; return to this link anytime to continue.
                </p>
              </div>
              <FormMeta>{savedAt ? `Draft saved at ${savedAt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : "Not saved yet"}</FormMeta>
            </div>
          </header>

          <FormTabs steps={steps} active={step} onChange={goTo} />

          {state.status === "CORRECTION_REQUESTED" && state.rejectionRemarks ? (
            <Notice>
              <Alert tone="error" title="Corrections requested">
                <p className="max-w-prose whitespace-pre-wrap">{state.rejectionRemarks}</p>
                <p className="mt-2">
                  Make these corrections and submit again. Your previous entries have been kept.
                </p>
              </Alert>
            </Notice>
          ) : null}

          {readOnly ? (
            <Notice>
              <Alert tone="info" title="This registration is under review">
                It cannot be changed while it is being reviewed. You will hear from us by email.
              </Alert>
            </Notice>
          ) : null}

          {saveMutation.isError && saveMutation.error instanceof ApiError ? (
            <Notice>
              <Alert title="The draft could not be saved">{(saveMutation.error as Error).message}</Alert>
            </Notice>
          ) : null}

          {checkMutation.isError ? (
            <Notice>
              <Alert title={`Fix these before moving on`}>
                {Object.values(fieldErrors).length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4">
                    {[...new Set(Object.values(fieldErrors))].map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                ) : (
                  <p>{(checkMutation.error as Error).message}</p>
                )}
              </Alert>
            </Notice>
          ) : null}

          {submitMutation.isError ? (
            <Notice>
              <Alert title="The registration is not complete yet">
                <p>{(submitMutation.error as Error).message}</p>
                {Object.values(fieldErrors).length > 0 ? (
                  <ul className="mt-2 list-disc space-y-0.5 pl-4">
                    {Object.values(fieldErrors).map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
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
          <Field label="Name as per PAN / GST" htmlFor="name" required error={fieldErrors["name"]}>
            <TextInput
              id="name"
              value={form.name}
              onChange={(v) => set("name", v)}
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
                  onClick={() => setNameConfirmed(true)}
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
            <Field label="House number" htmlFor="houseNumber" error={fieldErrors["houseNumber"]}>
              <TextInput
                id="houseNumber"
                value={form.houseNumber}
                onChange={(v) => set("houseNumber", v.slice(0, 10))}
                disabled={readOnly}
                invalid={Boolean(fieldErrors["houseNumber"])}
              />
            </Field>
            <StateSelect value={form.stateCode} onChange={(v) => set("stateCode", v)} disabled={readOnly} error={fieldErrors["stateCode"]} />
            <Field label="City" htmlFor="city" required error={fieldErrors["city"]}>
              <TextInput
                id="city"
                value={form.city}
                onChange={(v) => set("city", v.slice(0, 35))}
                disabled={readOnly}
                invalid={Boolean(fieldErrors["city"])}
              />
            </Field>
            <Field label="District" htmlFor="district" required error={fieldErrors["district"]}>
              <TextInput
                id="district"
                value={form.district}
                onChange={(v) => set("district", v.slice(0, 35))}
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
            <Field label="Country" htmlFor="country" required error={fieldErrors["country"]}>
              <TextInput
                id="country"
                value={form.country}
                onChange={(v) => set("country", v.slice(0, 35))}
                disabled={readOnly}
                invalid={Boolean(fieldErrors["country"])}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Telephone" htmlFor="telephone" required hint="Digits only, no leading 0." error={fieldErrors["telephone"]}>
              <TextInput
                id="telephone"
                value={form.telephone}
                onChange={(v) => set("telephone", v.replace(/\D/g, "").slice(0, 15))}
                placeholder="2212345678"
                inputMode="numeric"
                disabled={readOnly}
                invalid={Boolean(fieldErrors["telephone"])}
              />
            </Field>
          </div>
        </Section>
          </>
        ) : null}
        {step === 1 ? (
          <>
        <Section
          title="Sales person / contacts"
          description="Add at least one contact. The primary contact's email is used to sign in to the portal."
        >
          {form.contacts.map((contact, index) => (
            <div key={index} className="rounded-xl border border-ink-800 bg-ink-900 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name" htmlFor={`contact-name-${index}`} required error={fieldErrors[`contacts.${index}.name`]}>
                  <TextInput
                    id={`contact-name-${index}`}
                    value={contact.name}
                    onChange={(v) => updateContact(setContacts, index, { name: v })}
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors[`contacts.${index}.name`])}
                  />
                </Field>
                <Field label="Mobile" htmlFor={`contact-mobile-${index}`} required hint="10 digits. +91 or a leading 0 is removed." error={fieldErrors[`contacts.${index}.mobile`]}>
                  <TextInput
                    id={`contact-mobile-${index}`}
                    value={contact.mobile}
                    onChange={(v) => updateContact(setContacts, index, { mobile: v })}
                    inputMode="tel"
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors[`contacts.${index}.mobile`])}
                  />
                </Field>
                <Field label="Telephone" htmlFor={`contact-tel-${index}`} error={fieldErrors[`contacts.${index}.telephone`]}>
                  <TextInput
                    id={`contact-tel-${index}`}
                    value={contact.telephone}
                    onChange={(v) => updateContact(setContacts, index, { telephone: v })}
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors[`contacts.${index}.telephone`])}
                  />
                </Field>
                <Field
                  label="Email"
                  htmlFor={`contact-email-${index}`}
                  required={contact.isPrimary}
                  hint={contact.isPrimary ? "Used to sign in to the portal." : "Optional."}
                  error={fieldErrors[`contacts.${index}.email`]}
                >
                  <TextInput
                    id={`contact-email-${index}`}
                    type="email"
                    value={contact.email}
                    onChange={(v) => updateContact(setContacts, index, { email: v })}
                    inputMode="email"
                    disabled={readOnly}
                    invalid={Boolean(fieldErrors[`contacts.${index}.email`])}
                  />
                </Field>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
                <Checkbox
                  id={`contact-primary-${index}`}
                  checked={contact.isPrimary}
                  disabled={readOnly}
                  onChange={(checked) => makePrimary(setContacts, index, checked)}
                  label="Primary contact"
                />
                {form.contacts.length > 1 ? (
                  <button
                    type="button"
                    className="text-[13px] font-medium text-red-600 hover:underline"
                    disabled={readOnly}
                    onClick={() => removeContact(setContacts, index)}
                  >
                    Remove contact
                  </button>
                ) : null}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="btn-secondary !py-2 !text-[14px]"
            disabled={readOnly}
            onClick={() => addContact(setContacts)}
          >
            Add another contact
          </button>
          {fieldErrors["contacts"] ? (
            <p className="text-[13px] font-medium text-red-600">{fieldErrors["contacts"]}</p>
          ) : null}
        </Section>
          </>
        ) : null}
        {step === 2 ? (
          <>
        <Section
          title="Registration"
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
            <Field label="TAN" htmlFor="tan">
              <TextInput
                id="tan"
                value={form.tan}
                onChange={(v) => set("tan", v.toUpperCase())}
                className="font-mono uppercase"
                disabled={readOnly}
              />
            </Field>
          </div>
          {uploadRow("PAN_COPY", fieldErrors["panCopy"])}
          <Field label="Is the company GST-registered?" htmlFor="gstRegistered" required>
            <div className="flex gap-6 pt-1">
              <label className="flex items-center gap-2 text-[15px] text-slate-700">
                <input
                  type="radio"
                  className="size-4 accent-accent-500"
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
          <div>
            <Field label="Is the company registered as an MSME?" htmlFor="msmeRegistered" required>
              <div className="flex gap-6 pt-1">
                <label className="flex items-center gap-2 text-[15px] text-slate-700">
                  <input
                    type="radio"
                  className="size-4 accent-accent-500"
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
                  <TextInput
                    id="msmeExemptionDate"
                    type="date"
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
                  <TextInput
                    id="tdsValidFrom"
                    type="date"
                    value={form.tdsValidFrom}
                    onChange={(v) => set("tdsValidFrom", v)}
                    disabled={readOnly}
                  />
                </Field>
                <Field label="Valid to" htmlFor="tdsValidTo" required error={fieldErrors["tdsValidTo"]}>
                  <TextInput
                    id="tdsValidTo"
                    type="date"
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
        {step === 3 ? (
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
                onChange={(v) => set("bankAccountHolderName", v.slice(0, 55))}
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
                onChange={(v) => set("bankBranch", v)}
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
              hint={storedAccountNo ? `We hold ${storedAccountNo}. Leave blank to keep it.` : undefined}
              error={fieldErrors["bankAccountNo"]}
            >
              <TextInput
                id="bankAccountNo"
                value={form.bankAccountNo}
                onChange={(v) => set("bankAccountNo", v.replace(/\s+/g, ""))}
                inputMode="numeric"
                disabled={readOnly}
                invalid={Boolean(fieldErrors["bankAccountNo"])}
              />
            </Field>
            <Field
              label="IFSC"
              htmlFor="bankIfsc"
              required
              hint={storedIfsc ? "We already hold your IFSC. Leave blank to keep it." : undefined}
              error={fieldErrors["bankIfsc"]}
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
        {step === 4 ? (
          <>
        <Section
          title="Declaration"
          description="Accept the code of conduct, then upload the signed declaration page."
        >
          <Checkbox
            id="codeOfConductAccepted"
            checked={form.codeOfConductAccepted}
            onChange={(v) => set("codeOfConductAccepted", v)}
            disabled={readOnly}
            label={
              <>
                I have read and accept the SML vendor code of conduct, and the information given is
                true to the best of my knowledge.
              </>
            }
          />
          {fieldErrors["codeOfConductAccepted"] ? (
            <p className="text-[13px] font-medium text-red-600">
              {fieldErrors["codeOfConductAccepted"]}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Your name" htmlFor="declarationName" required error={fieldErrors["declarationName"]}>
              <TextInput
                id="declarationName"
                value={form.declarationName}
                onChange={(v) => set("declarationName", v)}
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
                onChange={(v) => set("declarationDesignation", v)}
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
              <TextInput
                id="declarationDate"
                type="date"
                value={form.declarationDate}
                onChange={(v) => set("declarationDate", v)}
                disabled={readOnly}
                invalid={Boolean(fieldErrors["declarationDate"])}
              />
            </Field>
          </div>
          {uploadRow("DECLARATION_SCAN", fieldErrors["declarationScan"])}
        </Section>
          </>
        ) : null}
          </div>

          <footer className="enq-form-footer rounded-b-[15px]">
            <button
              type="button"
              className="btn-secondary !py-2"
              disabled={readOnly || saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
            >
              {saveMutation.isPending ? <Spinner /> : null}
              Save draft
            </button>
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
  DECLARATION_SCAN: "declarationScan",
};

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
  return (
    <div>
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-ink-900 px-4 py-3.5",
          error ? "border-red-300" : "border-ink-800",
        )}
      >
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-white">
            {DOCUMENT_LABELS[docType]}
            <span className="ml-0.5 text-red-600">*</span>
          </p>
          {uploaded ? (
            <p className="truncate text-[13px] text-emerald-600" title={uploaded.fileName}>
              {uploaded.fileName} · uploaded {new Date(uploaded.uploadedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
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

function addContact(setContacts: ContactsUpdater) {
  setContacts((contacts) => [
    ...contacts,
    { name: "", mobile: "", telephone: "", email: "", isPrimary: false },
  ]);
}

/** Exactly one contact may be primary, so setting one clears the others. */
function makePrimary(setContacts: ContactsUpdater, index: number, checked: boolean) {
  setContacts((contacts) =>
    contacts.map((contact, i) => ({
      ...contact,
      isPrimary: checked ? i === index : contact.isPrimary,
    })),
  );
}

// --- shell ----------------------------------------------------------------

function readTokenFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  const fromHash = window.location.hash.startsWith("#")
    ? decodeURIComponent(window.location.hash.slice(1))
    : "";
  const fromSearch = new URLSearchParams(window.location.search).get("token");
  const token = fromHash || fromSearch || "";
  return token.length >= 20 ? token : null;
}

/**
 * The page behind the form. The registration link is opened signed out, outside
 * the app layout, so this sets the enquiry screens' theme tokens itself rather
 * than using their page wrapper (which offsets the app's own padding).
 */
function Page({ children }: { children: React.ReactNode }) {
  const { theme } = useTheme();
  return (
    <div
      className={cn(
        "enq enq-fiori min-h-dvh bg-ink-950 px-4 py-6 text-neutral-200 sm:px-8 sm:py-10",
        theme === "light" ? "theme-light" : "theme-dark",
      )}
    >
      {children}
    </div>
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
function SubmittedScreen({ warnings }: { warnings: string[] }) {
  return (
    <StatusScreen
      title="Registration submitted"
      message="Thank you. Your registration is with the SML team for review. You will receive an email once it is approved, with a link to set up your portal login."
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
      <p className="mt-8 text-[14px] font-medium text-neutral-300">You can close this page.</p>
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

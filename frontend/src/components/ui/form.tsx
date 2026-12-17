import { createContext, useContext, type ReactNode } from "react";
import { Panel } from "@/components/ui/page-header";
import { cn } from "@/lib/cn";

/**
 * Small form primitives shared by the onboarding form and the approval screens.
 *
 * These exist so the inputs behave consistently — a label wired to its input for
 * screen readers, errors announced rather than only coloured — instead of each
 * screen styling its own markup slightly differently.
 */

/**
 * The fields SML asked the vendor to correct, by the id of the input that edits
 * them. A page wraps its form in the provider; every field reads it from here
 * rather than passing a flag down through each section.
 */
const CorrectionFieldsContext = createContext<ReadonlySet<string>>(new Set());

export function CorrectionFieldsProvider({
  fields,
  children,
}: {
  fields: ReadonlySet<string>;
  children: ReactNode;
}) {
  return <CorrectionFieldsContext.Provider value={fields}>{children}</CorrectionFieldsContext.Provider>;
}

/** True when this input was ticked on the correction request. */
export function useFieldCorrection(id: string | undefined): boolean {
  const fields = useContext(CorrectionFieldsContext);
  if (!id) return false;
  // Contacts are stored as one correction key but rendered as per-row inputs.
  return fields.has(id) || (id.startsWith("contact-") && fields.has("contacts"));
}

/** The small red "Needs correction" tag shown beside a flagged field's label. */
export function CorrectionTag() {
  return (
    <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-red-600/10 px-2 py-0.5 align-middle text-[11px] font-semibold tracking-wide text-red-600 uppercase">
      Needs correction
    </span>
  );
}

export function Field({
  label,
  htmlFor,
  error,
  hint,
  required,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  error?: string | null;
  hint?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const flagged = useFieldCorrection(htmlFor);
  return (
    <div
      className={cn(
        "min-w-0",
        flagged && "[&_input]:border-red-400 [&_select]:border-red-400 [&_textarea]:border-red-400",
        className,
      )}
    >
      <label htmlFor={htmlFor} className="field-label">
        {label}
        {required ? <span className="ml-0.5 text-red-600">*</span> : null}
        {flagged ? <CorrectionTag /> : null}
      </label>
      {children}
      {hint && !error ? <p className="mt-1 text-[13px] text-slate-500">{hint}</p> : null}
      {error ? (
        <p id={`${htmlFor}-error`} data-field-error={htmlFor} className="mt-1 text-[13px] font-medium text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput({
  id,
  value,
  onChange,
  onFocus,
  onBlur,
  type = "text",
  placeholder,
  invalid,
  disabled,
  className,
  autoComplete,
  inputMode,
  min,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Optional so a money field can tidy its own format on entry/exit. */
  onFocus?: () => void;
  onBlur?: () => void;
  type?: string;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  autoComplete?: string;
  inputMode?: "text" | "numeric" | "decimal" | "tel" | "email";
  min?: string;
}) {
  return (
    <input
      id={id}
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
      placeholder={placeholder}
      disabled={disabled}
      autoComplete={autoComplete}
      inputMode={inputMode}
      min={min}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      className={cn("field-input", invalid && "border-red-300 focus:border-red-400", className)}
    />
  );
}

export function TextArea({
  id,
  value,
  onChange,
  rows = 3,
  placeholder,
  invalid,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  return (
    <textarea
      id={id}
      rows={rows}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      className={cn("field-input resize-y", invalid && "border-red-300 focus:border-red-400")}
    />
  );
}

export function Select({
  id,
  value,
  onChange,
  options,
  placeholder = "Select",
  invalid,
  disabled,
  ariaLabel,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Used when the select has no visible `<label>` of its own. */
  ariaLabel?: string;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      className={cn("field-input", invalid && "border-red-300 focus:border-red-400")}
    >
      <option value="">{placeholder}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function Checkbox({
  id,
  checked,
  onChange,
  label,
  disabled,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
}) {
  const flagged = useFieldCorrection(id);
  return (
    <div
      className={cn(
        "flex items-start gap-2.5",
        flagged && "rounded-lg border border-red-400/60 bg-red-500/5 px-2.5 py-2",
      )}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
      />
      <label htmlFor={id} className="text-sm text-slate-700">
        {label}
        {flagged ? <CorrectionTag /> : null}
      </label>
    </div>
  );
}

/** A titled block, used for each section of the onboarding form. */
export function Section({
  title,
  description,
  actions,
  children,
  id,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  /** Anchor target, so a long form can jump to one of its sections. */
  id?: string;
}) {
  return (
    <Panel id={id} title={title} description={description} actions={actions}>
      <div className="space-y-4">{children}</div>
    </Panel>
  );
}

export function ReadOnlyValue({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className={cn("mt-0.5 text-sm text-slate-900", mono && "font-mono")}>{value || "—"}</dd>
    </div>
  );
}
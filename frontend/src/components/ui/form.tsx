import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { DayPicker } from "react-day-picker";
import { Calendar } from "lucide-react";
import { Panel } from "@/components/ui/page-header";
import { cn } from "@/lib/cn";
import { formatDate, parseDateInput } from "@/lib/format";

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

/**
 * A date field that reads the same as every other date on screen.
 *
 * The native `type="date"` control prints the browser's own locale (a recent
 * screenshot showed `20/12/2026`), which sits badly beside `DD-MMM-YYYY`
 * everywhere else. This keeps `YYYY-MM-DD` in the form state — the API contract
 * does not change — but shows and accepts the shared display format. ISO and
 * numeric dates are accepted too, so a pasted value still works.
 */
/** "YYYY-MM-DD" -> a local-noon Date for the calendar, or undefined. Noon avoids timezone day shifts. */
function toCalendarDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** A calendar Date -> "YYYY-MM-DD" using its local calendar day. */
function fromCalendarDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function DateInput({
  id,
  value,
  onChange,
  onFocus,
  onBlur,
  placeholder = "DD-MMM-YYYY",
  invalid,
  disabled,
  className,
  ariaLabel,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const shown = draft ?? (value ? formatDate(value) : "");

  // The popup closes on an outside click or Escape.
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pickerOpen]);

  function commit() {
    if (draft === null) return;
    const next = parseDateInput(draft);
    setDraft(null);
    if (next === null) {
      // An emptied draft clears the field; text that does not parse keeps the
      // previous value instead of silently wiping what was there.
      if (draft.trim() === "" && value) onChange("");
      return;
    }
    if (next !== value) onChange(next);
  }

  const selectedDate = toCalendarDate(value);

  return (
    <div ref={wrapRef} className="relative">
      <input
        id={id}
        type="text"
        value={shown}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onFocus={() => {
          setDraft(shown);
          onFocus?.();
        }}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          // Keep the form model in step for Enter-to-submit, which does not blur.
          const parsed = parseDateInput(text);
          if (parsed !== null && parsed !== value) onChange(parsed);
          else if (!text && value) onChange("");
        }}
        onBlur={() => {
          commit();
          onBlur?.();
        }}
        className={cn("field-input pr-9", invalid && "border-red-300 focus:border-red-400", className)}
      />
      <button
        type="button"
        onClick={() => setPickerOpen((open) => !open)}
        disabled={disabled}
        aria-label="Open calendar"
        aria-expanded={pickerOpen}
        className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-500 transition-colors hover:text-white disabled:opacity-40"
      >
        <Calendar className="size-4" aria-hidden />
      </button>
      {pickerOpen ? (
        <div className="absolute z-50 mt-1.5 rounded-xl border border-ink-800 bg-ink-900 p-2 shadow-2xl">
          <DayPicker
            mode="single"
            selected={selectedDate}
            defaultMonth={selectedDate}
            weekStartsOn={1}
            onSelect={(date) => {
              if (!date) return;
              setDraft(null);
              onChange(fromCalendarDate(date));
              setPickerOpen(false);
            }}
            classNames={{
              root: "text-slate-300",
              months: "flex flex-col gap-2",
              month: "relative",
              month_caption: "relative flex items-center justify-center px-8 py-1",
              caption_label: "text-[14px] font-medium text-white",
              nav: "absolute inset-x-1 top-1 flex items-center justify-between",
              button_previous:
                "inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-ink-800 hover:text-white",
              button_next:
                "inline-flex size-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-ink-800 hover:text-white",
              chevron: "size-4 fill-current",
              month_grid: "border-collapse",
              weekdays: "text-[12px] text-slate-500",
              weekday: "w-8 py-1 text-center font-medium",
              day: "p-0 text-center",
              day_button:
                "inline-flex size-8 items-center justify-center rounded-md text-[13px] text-slate-300 transition-colors hover:bg-ink-800 hover:text-white",
              selected: "[&>button]:bg-accent-500 [&>button]:text-white [&>button]:hover:bg-accent-500",
              today: "[&>button]:font-semibold [&>button]:text-accent-400",
              outside: "opacity-40",
              disabled: "opacity-30",
              hidden: "invisible",
            }}
          />
        </div>
      ) : null}
    </div>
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
  options: readonly { value: string; label: string; disabled?: boolean }[];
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
        <option key={option.value} value={option.value} disabled={option.disabled}>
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
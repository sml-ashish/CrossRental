import type { FormEvent, ReactNode } from "react";
import { Check } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/**
 * The single ruled worksheet used by the enquiry and crane forms.
 *
 * Everything lives on one sheet: a slim header with the back control, hairline
 * separated sections, and a sticky save bar. Keeping it shared means the two
 * forms stay visually identical as they change.
 */
export function FormShell({
  title,
  description,
  meta,
  error,
  onSubmit,
  submitLabel,
  saving,
  secondary,
  note,
  tabs,
  actions,
  children,
}: {
  title: string;
  description: ReactNode;
  meta?: ReactNode;
  error: string | null;
  onSubmit: (event: FormEvent) => void;
  submitLabel: string;
  saving: boolean;
  secondary?: ReactNode;
  note?: ReactNode;
  /** Optional step tabs, shown under the header. */
  tabs?: ReactNode;
  /** Replaces the default submit and secondary buttons in the footer. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <form onSubmit={onSubmit} className="enq-form mx-auto mt-6 w-full max-w-[1120px] sm:mt-10">
        <div className="enq-card">
          <header className="rounded-t-[15px] border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-4 sm:px-6">
            <PageBackButton className="text-slate-400 hover:text-white" />
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="enq-serif text-[28px] leading-tight font-semibold text-white 2xl:text-[30px]">
                  {title}
                </h1>
                <p className="mt-1.5 max-w-2xl text-[15px] text-slate-500 2xl:text-[16px]">{description}</p>
              </div>
              {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
            </div>
          </header>

          {tabs}

          {error ? (
            <div className="border-b border-ink-800 px-5 py-3 sm:px-6">
              <Alert tone="error">{error}</Alert>
            </div>
          ) : null}

          {children}

          <footer className="enq-form-footer rounded-b-[15px]">
            <div className="flex flex-wrap items-center gap-3">
              {actions ?? (
                <>
                  <button type="submit" className="btn-primary btn-gradient !py-2" disabled={saving}>
                    {saving ? "Saving…" : submitLabel}
                  </button>
                  {secondary}
                </>
              )}
            </div>
            {note ? <p className="text-[14px] text-slate-500 2xl:text-[15px]">{note}</p> : null}
          </footer>
        </div>
      </form>
    </div>
  );
}

export function FormStatusShell({ children }: { children: ReactNode }) {
  const { theme } = useTheme();
  return (
    <div className={enquiryPageClass(theme)}>
      <div className="mx-auto w-full max-w-[1120px]">{children}</div>
    </div>
  );
}

export function FormMeta({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span
      className={cn(
        "rounded-full border border-ink-800 bg-ink-850 px-2.5 py-1 text-[13px] font-medium text-slate-500",
        mono && "font-mono tracking-tight text-slate-600",
      )}
    >
      {children}
    </span>
  );
}

export function FormSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="enq-form-section">
      <div className="enq-form-section-head">
        <h2 className="enq-form-section-title">{title}</h2>
        {aside ? <span className="font-mono text-[13px] text-slate-600">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** An inline alert between sections, so it reads as part of the same sheet. */
export function FormNotice({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="border-b border-ink-800 px-5 py-3 sm:px-6">
      <Alert tone="info" title={title}>
        {children}
      </Alert>
    </div>
  );
}

export interface FormStep {
  id: string;
  label: string;
  /** Required fields on this step are filled in. */
  done?: boolean;
  /** A short word under the label, such as "Optional". */
  hint?: string;
}

/**
 * Step tabs for a long form: one group of information at a time instead of
 * one long scroll. Every tab stays clickable, so nothing is locked behind
 * another step.
 */
export function FormTabs({
  steps,
  active,
  onChange,
}: {
  steps: FormStep[];
  active: number;
  onChange: (index: number) => void;
}) {
  return (
    <div className="border-b border-ink-800 bg-ink-900 px-3 sm:px-4">
      <div role="tablist" aria-label="Form steps" className="flex gap-1 overflow-x-auto">
        {steps.map((step, index) => {
          const current = index === active;
          return (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={current}
              onClick={() => onChange(index)}
              className={cn(
                "relative flex shrink-0 items-center gap-2.5 px-3 py-4 text-left transition-colors",
                current ? "text-white" : "text-slate-500 hover:text-white",
              )}
            >
              <span
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full border text-[12px] font-semibold tabular-nums transition-colors",
                  current
                    ? "border-accent-500 bg-accent-500"
                    : step.done
                      ? "border-emerald-600 bg-emerald-600"
                      : "border-ink-700 bg-ink-900",
                )}
                style={current || step.done ? { color: "#fff" } : undefined}
              >
                {step.done && !current ? <Check className="size-3.5" aria-hidden /> : index + 1}
              </span>
              <span className="text-[15px] leading-6 font-semibold whitespace-nowrap 2xl:text-[16px]">{step.label}</span>
              {step.hint ? (
                <span className="rounded-full bg-ink-850 px-2 py-0.5 text-[12px] leading-4 font-medium whitespace-nowrap text-slate-500 2xl:text-[13px]">
                  {step.hint}
                </span>
              ) : null}
              {current ? (
                <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent-500" aria-hidden />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

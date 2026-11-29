import type { FormEvent, ReactNode } from "react";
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
  children: ReactNode;
}) {
  const { theme } = useTheme();
  return (
    <div className={enquiryPageClass(theme)}>
      <form onSubmit={onSubmit} className="enq-form mx-auto w-full max-w-[1120px]">
        <div className="enq-card">
          <header className="rounded-t-[15px] border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-4 sm:px-6">
            <PageBackButton className="text-slate-400 hover:text-white" />
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                  {title}
                </h1>
                <p className="mt-1.5 max-w-2xl text-[14px] text-slate-500">{description}</p>
              </div>
              {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
            </div>
          </header>

          {error ? (
            <div className="border-b border-ink-800 px-5 py-3 sm:px-6">
              <Alert tone="error">{error}</Alert>
            </div>
          ) : null}

          {children}

          <footer className="enq-form-footer rounded-b-[15px]">
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="btn-primary !py-2" disabled={saving}>
                {saving ? "Saving…" : submitLabel}
              </button>
              {secondary}
            </div>
            {note ? <p className="text-[14px] text-slate-500">{note}</p> : null}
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

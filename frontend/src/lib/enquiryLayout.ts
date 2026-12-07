import { cn } from "@/lib/cn";
import type { Theme } from "@/lib/theme";

/**
 * One edge inset for every enquiry workspace screen.
 *
 * The app shell adds `px-4 py-6 sm:px-8 sm:py-8 lg:px-10`. These pages cancel
 * that padding and put the same side inset back (16 / 32 / 40px), so the list,
 * detail, history and form screens line up when a user moves between them.
 */
export function enquiryPageClass(theme: Theme, extra?: string): string {
  return cn(
    "enq enq-fiori -mx-4 -my-6 min-h-[calc(100dvh-var(--app-header-h))] bg-ink-950 px-4 py-5 text-neutral-200 sm:-mx-8 sm:-my-8 sm:px-8 sm:py-6 lg:-mx-10 lg:px-10",
    theme === "light" ? "theme-light" : "theme-dark",
    extra,
  );
}

/**
 * The content width for every screen that is not a full-width list (detail,
 * schedule, analytics, profile): centred at the same 1400px as enquiry detail,
 * so moving between screens never changes where the content starts.
 */
export const PAGE_CONTENT_CLASS = "mx-auto w-full max-w-[1400px]";

/** Same inset for the adjacent Find cranes / availability workspaces. */
export const workspacePageClass = enquiryPageClass;

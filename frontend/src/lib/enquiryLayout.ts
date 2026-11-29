import { cn } from "@/lib/cn";
import type { Theme } from "@/lib/theme";

/**
 * One edge inset for every enquiry workspace screen.
 *
 * The app shell adds `px-4 py-6 sm:px-6`. These pages cancel that padding and
 * put the same 16px (24px from `sm`) back on all four sides, so the list,
 * detail, history and form screens line up when a user moves between them.
 */
export function enquiryPageClass(theme: Theme, extra?: string): string {
  return cn(
    "enq enq-fiori -mx-4 -my-6 min-h-[calc(100dvh-49px)] bg-ink-950 p-4 text-neutral-200 sm:-mx-6 sm:p-6",
    theme === "light" ? "theme-light" : "theme-dark",
    extra,
  );
}

/** Same inset for the adjacent Find cranes / availability workspaces. */
export const workspacePageClass = enquiryPageClass;

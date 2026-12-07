import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { enquiryPageClass, PAGE_CONTENT_CLASS } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/** The page frame for a vendor screen that is not a full-width list: same inset, same width. */
export function VendorPage({ children, className }: { children: ReactNode; className?: string }) {
  const { theme } = useTheme();
  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className={cn(PAGE_CONTENT_CLASS, className)}>{children}</div>
    </div>
  );
}

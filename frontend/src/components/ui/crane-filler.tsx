import { cn } from "@/lib/cn";

// Tailwind needs whole class names, so the spans are spelled out per breakpoint.
const SPAN_BASE = ["hidden", "col-span-1"] as const;
const SPAN_SM = ["sm:hidden", "sm:col-span-1 sm:block", "sm:col-span-2 sm:block"] as const;
const SPAN_LG = ["lg:hidden", "lg:col-span-1 lg:block", "lg:col-span-2 lg:block", "lg:col-span-3 lg:block"] as const;

/**
 * Fills the empty end of a fact grid's last row (2 / 3 / 4 columns) with the
 * Sanghvi crane driving across it, end to end on a loop, instead of a bare grey gap.
 *
 * `cells` is how many columns the grid's items take from `sm` up (a wide fact
 * counts 2); `baseCells` is the same count on phones, where wide facts take 1.
 */
export function CraneFiller({ cells, baseCells = cells }: { cells: number; baseCells?: number }) {
  const left = (count: number, columns: number) => (columns - (count % columns)) % columns;
  return (
    <div
      aria-hidden
      className={cn(
        "relative min-h-[72px] overflow-hidden bg-ink-900",
        SPAN_BASE[left(baseCells, 2)],
        SPAN_SM[left(cells, 3)],
        SPAN_LG[left(cells, 4)],
      )}
    >
      <img
        src="/images/sanghvi-crane.png"
        alt=""
        className="crane-drive absolute bottom-0 h-[60px] w-auto max-w-none select-none 2xl:h-[68px]"
        draggable={false}
      />
    </div>
  );
}

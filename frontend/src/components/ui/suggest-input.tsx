import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/cn";

export interface Suggestion {
  value: string;
  /** Shown quietly beside the value, such as a town's district. */
  detail?: string | null;
}

/** Typed text narrows to this many; an empty box lists every suggestion. */
const MAX_MATCHES = 100;

/**
 * A text input that suggests values as you type, while still accepting any
 * text. Used for the onboarding City and District, where a vendor's town may
 * not be on the list.
 *
 * The list opens as soon as the field is clicked or focused. Empty, it shows
 * the whole list to scroll through; once something is typed, it narrows to
 * values that start with the text first, then values that contain it. Arrow
 * keys move through it, Enter picks, Escape closes. It opens without animation
 * because it is used constantly while typing.
 */
export function SuggestInput({
  id,
  value,
  onChange,
  suggestions,
  disabled,
  invalid,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly Suggestion[];
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    const query = value.trim().toLowerCase();
    // Empty: the whole list (a state's towns run to a few hundred), so it
    // scrolls through A to Z instead of stopping part-way.
    if (!query) return [...suggestions];
    const starts: Suggestion[] = [];
    const contains: Suggestion[] = [];
    for (const s of suggestions) {
      const name = s.value.toLowerCase();
      if (name === query) continue;
      if (name.startsWith(query)) starts.push(s);
      else if (name.includes(query)) contains.push(s);
    }
    return [...starts, ...contains].slice(0, MAX_MATCHES);
  }, [suggestions, value]);

  const shown = open && matches.length > 0;

  function pick(s: Suggestion) {
    onChange(s.value);
    setOpen(false);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!shown) {
      if (event.key === "ArrowDown" && matches.length > 0) {
        setOpen(true);
        setActive(0);
        event.preventDefault();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      setActive((i) => (i + 1) % matches.length);
      event.preventDefault();
    } else if (event.key === "ArrowUp") {
      setActive((i) => (i - 1 + matches.length) % matches.length);
      event.preventDefault();
    } else if (event.key === "Enter") {
      const s = matches[active];
      if (s) {
        pick(s);
        event.preventDefault();
      }
    } else if (event.key === "Escape") {
      setOpen(false);
      event.preventDefault();
    }
  }

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        // Chrome ignores "off" on fields it takes for an address ("City") and
        // lays its saved-address list over ours. An unrecognised token is not
        // address-filled, so only this suggestion list appears.
        autoComplete="crossrental-suggest"
        name={`${id}-suggest`}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className={cn("field-input", invalid && "border-red-300 focus:border-red-400")}
      />
      {shown ? (
        <ul
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-lg border border-ink-800 bg-ink-900 py-1 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.45)]"
        >
          {matches.map((s, index) => (
            <li
              key={`${s.value}-${s.detail ?? ""}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              // Keep focus in the input so its blur does not close the list first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-[14px]",
                index === active ? "bg-ink-850 text-white" : "text-neutral-200",
              )}
            >
              <span className="truncate">{s.value}</span>
              {s.detail ? <span className="shrink-0 text-[12px] text-slate-500">{s.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

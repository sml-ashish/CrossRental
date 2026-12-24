import { useEffect } from "react";

/**
 * Escape closes a hand-rolled modal. Dialogs built on the shared `Dialog`
 * get this from Base UI; overlays that render their own fixed-position
 * markup (the bulk-upload modals) call this hook so Escape behaves the
 * same everywhere.
 */
export function useEscapeKey(open: boolean, onEscape: () => void): void {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onEscape();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onEscape]);
}

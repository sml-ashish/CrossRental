import { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/**
 * A small, transient notification for actions that were refused.
 *
 * Rendered through a portal so it stays visible if the action lives inside a
 * hidden tab panel, and auto-dismissed so it never becomes another piece of
 * chrome the user has to clear before continuing.
 */
export function Toast({
  title,
  message,
  onClose,
  duration = 4000,
}: {
  title: string;
  message: string;
  onClose: () => void;
  duration?: number;
}) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, duration);
    return () => window.clearTimeout(timer);
  }, [onClose, duration, message]);

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="fixed right-5 bottom-5 z-50 w-[min(380px,calc(100vw-2rem))] border border-ink-700 border-l-2 border-l-red-500 bg-ink-900 p-4 shadow-2xl"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium tracking-[0.12em] text-red-400 uppercase">
            Blocked
          </p>
          <p className="enq-serif mt-1 text-[17px] leading-tight font-semibold text-white">
            {title}
          </p>
          <p className="mt-1 text-[13px] leading-5 text-slate-500">{message}</p>
        </div>
        <button
          type="button"
          aria-label="Dismiss notification"
          className="rounded p-1 text-slate-500 hover:bg-ink-800 hover:text-white"
          onClick={onClose}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>,
    document.body,
  );
}

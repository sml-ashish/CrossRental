import { useQuery } from "@tanstack/react-query";
import { getCrane } from "@/lib/fleet";
import type { ThreadSummary } from "@/lib/threads";
import { CraneLocationFix } from "./crane-location-fix";

/**
 * The location check belongs to the first quote only.
 *
 * A vendor confirms where the crane is when they send their first offer; SML's
 * counter answers that same crane. Asking them to confirm it again before every
 * counter is noise, so the strip is shown only while there is nothing on the
 * thread yet. Later corrections belong on the fleet screen, not on each reply.
 */
export function FirstQuoteLocationCheck({
  thread,
  onSaved,
}: {
  thread: ThreadSummary;
  onSaved: () => void;
}) {
  const isFirstQuote =
    thread.currentOffer === null && thread.allowedActions.includes("send_quote");
  const crane = useQuery({
    queryKey: ["crane", thread.craneId],
    queryFn: () => getCrane(thread.craneId),
    enabled: isFirstQuote,
  });

  if (!isFirstQuote) return null;
  if (crane.isError) {
    return (
      <p className="text-[14px] 2xl:text-[15px] text-red-600">
        Could not load this crane’s location. {(crane.error as Error).message}
      </p>
    );
  }
  if (!crane.data?.crane) return null;

  return (
    <CraneLocationFix
      key={crane.data.crane.id}
      crane={crane.data.crane}
      onSaved={onSaved}
    />
  );
}

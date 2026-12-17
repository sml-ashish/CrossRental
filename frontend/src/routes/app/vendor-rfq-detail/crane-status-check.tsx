import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { Field, Select, TextInput } from "@/components/ui/form";
import { Spinner } from "@/components/ui/spinner";
import {
  CRANE_STATUS_VALUES,
  craneStatusLabel,
  keepsAvailableFrom,
  needsAvailableFrom,
} from "@/lib/craneStatus";
import { getCrane, quickUpdateCrane } from "@/lib/fleet";
import { getCraneQuoteCheck, type ThreadSummary } from "@/lib/threads";

/**
 * Before a vendor quotes (first quote or a revision), checks the crane against
 * the quote rules decided on 2026-12-14: the requested type, and a status that
 * says it is free by the required start. When it fails, it says why; when the
 * problem is the crane's own status or date and the crane is the vendor's,
 * they update it right here, so SML sees the crane's real status.
 */
export function CraneStatusCheck({ thread, onSaved }: { thread: ThreadSummary; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const canOffer = thread.allowedActions.includes("send_quote") || thread.allowedActions.includes("update_offer");
  const check = useQuery({
    queryKey: ["crane-quote-check", thread.id],
    queryFn: () => getCraneQuoteCheck(thread.id),
    enabled: canOffer,
  });
  const fixable = Boolean(check.data?.canFixStatus);
  const crane = useQuery({
    queryKey: ["crane", thread.craneId],
    queryFn: () => getCrane(thread.craneId),
    enabled: canOffer && fixable,
  });

  const [status, setStatus] = useState("");
  const [availableFrom, setAvailableFrom] = useState("");
  useEffect(() => {
    if (!check.data) return;
    setStatus(check.data.currentStatus);
    setAvailableFrom(check.data.availableFrom?.slice(0, 10) ?? "");
  }, [check.data]);

  const save = useMutation({
    mutationFn: () => {
      const c = crane.data?.crane;
      if (!c) throw new Error("The crane is still loading.");
      return quickUpdateCrane(c.id, {
        currentStatus: status,
        currentLocation: c.currentLocation,
        stateCode: c.stateCode,
        pincode: c.pincode ?? null,
        availableFrom: keepsAvailableFrom(status) ? availableFrom || null : null,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["crane-quote-check", thread.id] });
      await queryClient.invalidateQueries({ queryKey: ["crane", thread.craneId] });
      onSaved();
    },
  });

  if (!canOffer || !check.data || check.data.blockers.length === 0) return null;

  return (
    <div className="space-y-3" role="region" aria-label="Crane status check">
      <Alert title="This crane can't be quoted yet">
        <ul className="list-disc space-y-1 pl-4">
          {check.data.blockers.map((b) => (
            <li key={b.code}>{b.message}</li>
          ))}
        </ul>
      </Alert>

      {fixable ? (
        <div className="rounded-xl border border-ink-800 bg-ink-900 p-4">
          <p className="text-[14px] font-medium text-white">Update this crane's status</p>
          <p className="mt-0.5 text-[13px] text-slate-500">
            Saved to your fleet straight away, so SML sees the crane's real status.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Status" htmlFor={`check-status-${thread.id}`} required>
              <Select
                id={`check-status-${thread.id}`}
                value={status}
                onChange={setStatus}
                options={CRANE_STATUS_VALUES.map((value) => ({ value, label: craneStatusLabel(value) }))}
              />
            </Field>
            {keepsAvailableFrom(status) ? (
              <Field
                label="Available from"
                htmlFor={`check-from-${thread.id}`}
                required={needsAvailableFrom(status)}
                hint={needsAvailableFrom(status) ? "The date it becomes free. Today or later." : "Optional. When it is back in service."}
              >
                <TextInput id={`check-from-${thread.id}`} type="date" value={availableFrom} onChange={setAvailableFrom} />
              </Field>
            ) : null}
          </div>
          {save.error ? (
            <div className="mt-3">
              <Alert title="Status not updated">{save.error instanceof Error ? save.error.message : "Please try again."}</Alert>
            </div>
          ) : null}
          <button
            type="button"
            className="btn-primary mt-3 !py-2"
            disabled={save.isPending || crane.isLoading}
            onClick={() => save.mutate()}
          >
            {save.isPending ? <Spinner /> : null}
            Save status
          </button>
        </div>
      ) : null}
    </div>
  );
}

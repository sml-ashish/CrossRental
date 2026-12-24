import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RfqFieldsScreen } from "@/components/rfq-fields-screen";
import { ApiError } from "@/lib/api";
import { rfqToForm, updateRfq, type RfqDetail } from "@/lib/rfqs";
import { formatItemReference } from "@/lib/format";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";

/**
 * The raise-RFQ field window, reused for a draft.
 *
 * It is deliberately the same screen a sales user sees while raising the RFQ:
 * the line's populated fields on the right, the always-sent facts on the left.
 * For a draft the note box is hidden and the checkboxes open with the selection
 * already stored on the RFQ. Saving re-applies only that selection; the rest of
 * the form is carried through unchanged from the stored draft.
 */
export interface EditRfqFieldsDialogProps {
  open: boolean;
  onClose: () => void;
  rfq: RfqDetail;
  onSaved?: () => void;
}

export function EditRfqFieldsDialog({
  open,
  onClose,
  rfq,
  onSaved,
}: EditRfqFieldsDialogProps) {
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: (keys: RfqLineFieldKey[]) =>
      updateRfq(rfq.id, { ...rfqToForm(rfq), includedLineFields: keys }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["rfq", result.rfq.id] });
      void queryClient.invalidateQueries({ queryKey: ["rfqs"] });
      onSaved?.();
      onClose();
    },
    onError: (error) => {
      toast.error("The fields were not saved", {
        description: error instanceof ApiError ? error.message : "The fields could not be saved.",
        duration: Infinity,
      });
    },
  });

  return (
    <RfqFieldsScreen
      open={open}
      onClose={onClose}
      lineId={rfq.enquiryLineId}
      initialKeys={rfq.includedLineFields}
      hideNote
      title={`Edit ${rfq.rfqNumber}`}
      lineLabel={formatItemReference(rfq.enquiryNo, rfq.lineNo)}
      confirmLabel="Save fields"
      pendingLabel="Saving…"
      pending={save.isPending}
      confirmDisabled={!rfq.enquiryLineId}
      onConfirm={(keys) => save.mutate(keys)}
    />
  );
}

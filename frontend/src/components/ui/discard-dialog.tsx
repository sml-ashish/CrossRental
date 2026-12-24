import { Dialog } from "@/components/ui/dialog";

/**
 * "Discard changes?" confirmation for a form cancelled with unsaved input.
 * Keep editing returns to the form; Discard runs the form's own cancel action.
 */
export function DiscardDialog({
  open,
  onKeepEditing,
  onDiscard,
}: {
  open: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onKeepEditing();
      }}
      title={<span className="text-white">Discard changes?</span>}
      description="This form has unsaved input. Leaving now loses it."
      className="sm:max-w-md"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="btn-secondary !py-2" onClick={onKeepEditing}>
            Keep editing
          </button>
          <button type="button" className="btn-primary !py-2" onClick={onDiscard}>
            Discard
          </button>
        </div>
      }
    >
      <p className="text-[14px] leading-6 text-slate-400">
        Your unsaved changes will be discarded.
      </p>
    </Dialog>
  );
}

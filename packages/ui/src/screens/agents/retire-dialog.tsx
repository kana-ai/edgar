import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

export type RetireDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  /** What stops now, and who takes over. */
  stops: string;
  /** What stays, and how long Undo lasts. */
  stays: string;
  onRetire: () => ConfirmationOutcome | Promise<ConfirmationOutcome>;
};

/** Says what stops, who takes over and what stays; Undo lasts a few seconds after. */
export const RetireDialog = ({
  open,
  onOpenChange,
  name,
  stops,
  stays,
  onRetire,
}: RetireDialogProps) => (
  <ConfirmationDialog
    open={open}
    onOpenChange={onOpenChange}
    title={`Retire ${name}?`}
    description={stops}
    confirmLabel="Retire agent"
    tone="danger"
    onConfirm={onRetire}
  >
    <p className="m-0 text-muted">{stays}</p>
  </ConfirmationDialog>
);

import { useState } from 'react';
import { Field, Input, TextArea } from '#ui/field/index';
import { ConfirmationDialog, type ConfirmationOutcome } from '#ui/surfaces/index';

type Outcome = ConfirmationOutcome | Promise<ConfirmationOutcome>;

export type StopDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What stops, what stays, and what the tracker gets. */
  note: string;
  onStop: (reason: string) => Outcome;
};

/** Says what stops and what stays; the reason is optional. */
export const StopDialog = ({ open, onOpenChange, note, onStop }: StopDialogProps) => {
  const [reason, setReason] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Stop this run?"
      description={note}
      confirmLabel="Stop run"
      tone="danger"
      onConfirm={() => onStop(reason)}
    >
      <Field.Root>
        <Field.Label>Why (optional)</Field.Label>
        <Input
          className="h-9"
          value={reason}
          onValueChange={(value: string) => {
            setReason(value);
          }}
        />
      </Field.Root>
    </ConfirmationDialog>
  );
};

export type RerunDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ticket: string;
  onRerun: (note: string) => Outcome;
};

/** A new run linked to this one; this one stays as it is. */
export const RerunDialog = ({ open, onOpenChange, ticket, onRerun }: RerunDialogProps) => {
  const [note, setNote] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Re-run ${ticket}`}
      description="Starts a new run from the ticket, linked to this one. This run stays as it is."
      confirmLabel="Re-run"
      onConfirm={() => onRerun(note)}
    >
      <Field.Root>
        <Field.Label>Note for the new run (optional)</Field.Label>
        <TextArea
          rows={2}
          className="min-h-16"
          value={note}
          onValueChange={(value: string) => {
            setNote(value);
          }}
        />
      </Field.Root>
    </ConfirmationDialog>
  );
};

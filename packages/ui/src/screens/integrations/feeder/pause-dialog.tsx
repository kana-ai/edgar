import { useState } from 'react';
import { Field, Input } from '#ui/field/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import { ConfirmationDialog } from '#ui/surfaces/index';

/** Confirms a pause, with an optional reason that is kept with it, and the same command for the CLI. */
export const PauseDialog = ({
  name,
  project,
  open,
  onOpenChange,
  onPause,
}: {
  name: string;
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPause: (reason: string) => void;
}) => {
  const [reason, setReason] = useState('');
  return (
    <ConfirmationDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Pause the ${name} feeder?`}
      description={`EDGAR stops reading ${name} for ${project}, so nothing new starts from it. It keeps its place: on Resume it reads what changed while it was off. Runs it already started carry on.`}
      confirmLabel="Pause feeder"
      onConfirm={() => {
        onPause(reason.trim());
        return { ok: true };
      }}
    >
      <Field.Root>
        <Field.Label>Why (optional)</Field.Label>
        <Input
          className="h-9"
          maxLength={500}
          value={reason}
          onValueChange={(value: string) => {
            setReason(value);
          }}
        />
      </Field.Root>
      <p className="m-0 text-muted">
        <CodeText
          text={`Same as \`edgar feeds pause ${project} ${name}\`. Who paused it, when and why go in the audit log.`}
        />
      </p>
    </ConfirmationDialog>
  );
};

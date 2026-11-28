import { useState } from 'react';
import { Field, Input } from '#ui/field/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import { ConfirmationDialog } from '#ui/surfaces/index';

/** Confirms a pause, with an optional reason and the same command for the CLI. */
export const PauseDialog = ({
  name,
  open,
  onOpenChange,
  onPause,
}: {
  name: string;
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
      description={`New ${name} errors are kept but not triaged until you resume, so nothing starts from ${name}. Runs it already started carry on. Other feeders keep going.`}
      confirmLabel="Pause feeder"
      onConfirm={() => {
        onPause(reason);
        return { ok: true };
      }}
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
      <p className="m-0 text-muted">
        <CodeText
          text={`Same as \`edgar feeder pause ${name.toLowerCase()}\`. It is kept in history, not in a file.`}
        />
      </p>
    </ConfirmationDialog>
  );
};

/** What a feeder brought in, what triage decided for each item and why; the pause switch on top. */

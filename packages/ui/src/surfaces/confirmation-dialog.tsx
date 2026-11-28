import { AlertDialog } from '@base-ui/react/alert-dialog';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { Notice } from '#ui/feedback/index';
import { Dialog } from './dialog';

export type ConfirmationTone = 'primary' | 'danger';

/** A refusal the person can act on keeps the dialog open and shows why. */
export type ConfirmationOutcome = { ok: true } | { ok: false; message: string };

export type ConfirmationDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string | undefined;
  /** Danger for actions that stop or remove something, like "Stop run". */
  tone?: ConfirmationTone | undefined;
  onConfirm: () => ConfirmationOutcome | Promise<ConfirmationOutcome>;
  /** An optional field, such as the reason for stopping. */
  children?: ReactNode | undefined;
  /** Classes for the card, e.g. a wider width for a form. */
  className?: string | undefined;
};

export const ConfirmationDialog = ({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  onConfirm,
  children,
  className,
}: ConfirmationDialogProps) => {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** Guards a second press that lands while an asynchronous confirm runs, before the busy state renders. */
  const running = useRef(false);

  const change = (next: boolean) => {
    if (running.current) return;
    if (!next) setFailure(null);
    onOpenChange(next);
  };

  const settle = (outcome: ConfirmationOutcome) => {
    running.current = false;
    setBusy(false);
    if (!outcome.ok) {
      setFailure(outcome.message);
      return;
    }
    setFailure(null);
    onOpenChange(false);
  };

  const confirm = () => {
    if (running.current) return;
    setFailure(null);
    const outcome = onConfirm();
    if (!(outcome instanceof Promise)) {
      settle(outcome);
      return;
    }
    running.current = true;
    setBusy(true);
    outcome.then(settle, (bug: unknown) => {
      running.current = false;
      setBusy(false);
      reportError(bug);
    });
  };

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        change(next);
      }}
    >
      <Dialog.Popup className={className}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Body>
          <Dialog.Description>{description}</Dialog.Description>
          {children}
          {failure === null ? null : <Notice tone="bad">{failure}</Notice>}
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Close disabled={busy} render={<Button variant="secondary" />}>
            {cancelLabel}
          </Dialog.Close>
          <Button variant={tone} busy={busy} onClick={confirm}>
            {confirmLabel}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </AlertDialog.Root>
  );
};

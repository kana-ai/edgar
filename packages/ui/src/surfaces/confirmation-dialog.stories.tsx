import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { Field, TextArea } from '#ui/field/index';
import {
  ConfirmationDialog,
  type ConfirmationDialogProps,
  type ConfirmationOutcome,
} from './confirmation-dialog';

/** Settles after a short delay so the busy state is visible. */
const after = (ms: number, outcome: ConfirmationOutcome) =>
  new Promise<ConfirmationOutcome>((resolve) => {
    setTimeout(() => {
      resolve(outcome);
    }, ms);
  });

/**
 * A confirm that stays busy until the play settles it, so no story races a timer that runs late under load.
 * @returns The confirm handler, and the way to settle its latest call.
 */
const held = () => {
  let release: (outcome: ConfirmationOutcome) => void = () => undefined;
  const onConfirm = fn(
    () =>
      new Promise<ConfirmationOutcome>((resolve) => {
        release = resolve;
      }),
  );
  return {
    onConfirm,
    settle: (outcome: ConfirmationOutcome) => {
      release(outcome);
    },
  };
};

type DemoProps = Omit<ConfirmationDialogProps, 'open'> & { trigger: string };

/** Owns `open` so confirming and cancelling really close it; calls still reach the Actions panel. */
const Demo = ({ trigger, onOpenChange, ...props }: DemoProps) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={props.tone === 'danger' ? 'danger' : 'primary'}
        onClick={() => {
          setOpen(true);
        }}
      >
        {trigger}
      </Button>
      <ConfirmationDialog
        {...props}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onOpenChange(next);
        }}
      />
    </>
  );
};

const meta = {
  title: 'Surfaces/Confirmation dialog',
  component: Demo,
  args: {
    trigger: 'Stop R-2492',
    title: 'Stop R-2492?',
    description:
      'The agent stops during Review round 2 on PLAT-409. Changes so far stay on the branch.',
    confirmLabel: 'Stop run',
    tone: 'danger',
    onOpenChange: fn<DemoProps['onOpenChange']>(),
    onConfirm: fn(() => after(600, { ok: true })),
  },
  argTypes: { tone: { control: 'inline-radio', options: ['primary', 'danger'] } },
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = () => within(document.body);

const resolves = held();
export const ConfirmResolvesAndCloses: Story = {
  args: { onConfirm: resolves.onConfirm },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Stop R-2492' }));
    const dialog = await page().findByRole('alertdialog', { name: 'Stop R-2492?' });
    const confirm = within(dialog).getByRole('button', { name: 'Stop run' });
    await userEvent.click(confirm);
    await expect(confirm).toHaveAttribute('aria-busy', 'true');
    await expect(args.onConfirm).toHaveBeenCalledOnce();
    resolves.settle({ ok: true });
    await waitFor(() => expect(page().queryByRole('alertdialog')).toBeNull());
    await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
  },
};

const refuses = held();
export const RefusalKeepsItOpen: Story = {
  args: { onConfirm: refuses.onConfirm },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Stop R-2492' }));
    const dialog = await page().findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    refuses.settle({ ok: false, message: 'R-2492 already finished, so there is nothing to stop.' });
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'R-2492 already finished',
    );
    await expect(dialog).toBeInTheDocument();
    await expect(args.onOpenChange).not.toHaveBeenCalled();
  },
};

const busy = held();
export const BusyBlocksCancel: Story = {
  args: { onConfirm: busy.onConfirm },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Stop R-2492' }));
    const dialog = await page().findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeDisabled();
    await userEvent.click(cancel, { pointerEventsCheck: 0 });
    await userEvent.keyboard('{Escape}');
    await expect(dialog).toBeInTheDocument();
    await expect(args.onOpenChange).not.toHaveBeenCalled();
    busy.settle({ ok: true });
    await waitFor(() => expect(page().queryByRole('alertdialog')).toBeNull());
  },
};

export const CancelCloses: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Stop R-2492' }));
    const dialog = await page().findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(page().queryByRole('alertdialog')).toBeNull());
    await expect(args.onConfirm).not.toHaveBeenCalled();
  },
};

export const PrimaryTone: Story = {
  args: {
    trigger: 'Approve plan',
    title: 'Approve the plan for PLAT-409?',
    description: 'The agent moves on to Build with this plan.',
    confirmLabel: 'Approve',
    cancelLabel: 'Not yet',
    tone: 'primary',
    onConfirm: fn((): ConfirmationOutcome => ({ ok: true })),
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Approve plan' }));
    const dialog = await page().findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(page().queryByRole('alertdialog')).toBeNull());
  },
};

export const WithReasonField: Story = {
  args: {
    children: (
      <Field.Root>
        <Field.Label>Reason</Field.Label>
        <TextArea placeholder="Tell the team why this run stops" />
      </Field.Root>
    ),
  },
};

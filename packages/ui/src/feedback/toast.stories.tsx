import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { Kbd } from '#ui/navigation/index';
import { createToastStore } from './toast-store';
import { Toaster } from './toaster';

const finishAfter = (ms: number, run: string) =>
  new Promise<string>((resolve) => {
    setTimeout(() => {
      resolve(run);
    }, ms);
  });

type LabProps = {
  /** Runs when "Try now" or "Undo" is pressed. */
  onAction: () => void;
};

/** Each mount owns its store, so toasts never leak between stories. */
const ToastLab = ({ onAction }: LabProps) => {
  const [store] = useState(createToastStore);
  return (
    <div className="flex flex-col gap-4 pt-20">
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            store.show({ title: 'Retrying API-29 from Checks' });
          }}
        >
          Plain
        </Button>
        <Button
          onClick={() => {
            store
              .promise(finishAfter(1800, 'R-2492'), {
                working: 'Re-running Checks on PLAT-409',
                done: (run) => `Re-run started · ${run}`,
                failed: 'Re-run didn’t start',
              })
              .catch(reportError);
          }}
        >
          Working, then done
        </Button>
        <Button
          onClick={() => {
            store.show({
              kind: 'failed',
              title: 'Linear didn’t answer',
              description: 'EDGAR keeps the update and sends it once Linear is back.',
              action: { label: 'Try now', onAction },
            });
          }}
        >
          Failed with action
        </Button>
        <Button
          onClick={() => {
            store.show({ title: 'Run stopped', action: { label: 'Undo', onAction } });
          }}
        >
          Stopped with Undo
        </Button>
        <Button
          onClick={() => {
            store.show({ id: 'linear-sync', kind: 'working', title: 'Sending PLAT-409 to Linear' });
            setTimeout(() => {
              store.show({ id: 'linear-sync', kind: 'done', title: 'PLAT-409 is up to date' });
            }, 1500);
          }}
        >
          Same id update
        </Button>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-meta text-muted">
        <li>
          Up to 3 pile behind the front toast. Point at the pile or press <Kbd>F8</Kbd> to fan it
          out.
        </li>
        <li>
          <Kbd>Esc</Kbd> dismisses the front toast while the pile has focus; a 44px swipe up or a
          flick dismisses one.
        </li>
        <li>
          Plain toasts stay 2.4 s, with a description 4 s, with an action 6 s, working ones until
          done. Timers pause while the pile is open or the tab is hidden.
        </li>
      </ul>
      <Toaster store={store} />
    </div>
  );
};

const meta = {
  title: 'Feedback/Toast',
  component: ToastLab,
  args: { onAction: fn<LabProps['onAction']>() },
} satisfies Meta<typeof ToastLab>;

export default meta;

type Story = StoryObj<typeof meta>;

const pileOf = (canvasElement: HTMLElement) =>
  within(canvasElement).getByRole('region', { name: 'Notifications (F8)' });

export const Playground: Story = {};

export const NewestInFront: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Plain' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Stopped with Undo' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Failed with action' }));
    const toasts = within(pileOf(canvasElement)).getAllByRole('listitem');
    await expect(toasts).toHaveLength(3);
    await expect(toasts[0]).toHaveTextContent('Linear didn’t answer');
    await expect(toasts[1]).toHaveTextContent('Run stopped');
    await expect(toasts[2]).toHaveTextContent('Retrying API-29 from Checks');
    await expect(toasts[1]?.style.opacity).toBe('0.85');
    await expect(toasts[1]?.style.scale).toBe('0.97');
    await expect(toasts[2]?.style.opacity).toBe('0.7');
    await expect(toasts[2]?.style.scale).toBe('0.94');
  },
};

export const ActionRunsAndDismisses: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Failed with action' }));
    const pile = within(pileOf(canvasElement));
    await expect(pile.getByRole('alert')).toHaveTextContent('EDGAR keeps the update');
    await userEvent.click(pile.getByRole('button', { name: 'Try now' }));
    await expect(args.onAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(pile.queryByText('Linear didn’t answer')).toBeNull(), {
      timeout: 3000,
    });
  },
};

export const F8FansThePileOut: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Plain' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Stopped with Undo' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Failed with action' }));
    const region = pileOf(canvasElement);
    await userEvent.keyboard('{F8}');
    await expect(region.firstElementChild).toHaveAttribute('data-open');
    await expect(region.firstElementChild).toHaveFocus();
    const toasts = within(region).getAllByRole('listitem');
    await expect(toasts[1]?.style.opacity).toBe('1');
    await expect(toasts[1]?.style.scale).toBe('1');
    await expect(toasts[2]?.style.opacity).toBe('1');
    await expect(toasts[2]?.style.scale).toBe('1');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(region).queryByText('Linear didn’t answer')).toBeNull(), {
      timeout: 3000,
    });
    await expect(within(region).getAllByRole('listitem')[0]).toHaveTextContent('Run stopped');
  },
};

export const WorkingThenDone: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Working, then done' }));
    const pile = within(pileOf(canvasElement));
    await expect(pile.getByText('Re-running Checks on PLAT-409')).toBeInTheDocument();
    await expect(
      await pile.findByText('Re-run started · R-2492', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    await expect(pile.getAllByRole('listitem')).toHaveLength(1);
  },
};

export const SameIdUpdatesInPlace: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Same id update' }));
    const pile = within(pileOf(canvasElement));
    await expect(pile.getByText('Sending PLAT-409 to Linear')).toBeInTheDocument();
    await expect(
      await pile.findByText('PLAT-409 is up to date', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    await expect(pile.getAllByRole('listitem')).toHaveLength(1);
  },
};

import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { createToastStore, type ToastInput, Toaster } from '#ui/feedback/index';
import {
  AUDIT_RUN,
  AUDIT_RUN_STOPPED,
  BILLING_HISTORY,
  BILLING_RUN,
  BILLING_RUN_HISTORY,
  DATEPICKER_WRITEBACK_RUN,
  FEEDER_HISTORY,
  REPORTS_RUN,
  storyNav,
} from '#ui/screens/fixtures/index';
import { type RunPage, RunScreen, type RunScreenProps } from '#ui/screens/run/index';
import { HistoryPanel, type HistoryPanelProps } from './history-panel';

const loaded = (value: RunPage): RunScreenProps['run'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** Fresh spies for each story; the play reads them from `props`. */
const runProps = (over: Partial<RunScreenProps> = {}): RunScreenProps => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  run: loaded(AUDIT_RUN),
  initialStep: 'review-1',
  onStop: fn(() => ({ ok: true }) as const),
  onRerun: fn(() => ({ ok: true }) as const),
  onRetry: fn<RunScreenProps['onRetry']>(),
  onResume: fn<RunScreenProps['onResume']>(),
  onShare: fn<RunScreenProps['onShare']>(),
  onCancel: fn<RunScreenProps['onCancel']>(),
  onHistory: fn<RunScreenProps['onHistory']>(),
  onStepAction: fn<RunScreenProps['onStepAction']>(),
  onCopy: fn<RunScreenProps['onCopy']>(),
  onDownloadTranscript: fn<RunScreenProps['onDownloadTranscript']>(),
  onReload: fn<RunScreenProps['onReload']>(),
  ...over,
});

const run = (over: Partial<RunScreenProps> = {}) => {
  const props = runProps(over);
  return { props, render: () => <RunScreen {...props} /> };
};

/** A clock that never moves keeps the toasts on screen for as long as the story is open. */
const stillStore = () => createToastStore(() => 0);

/** The run page with toasts over it, newest last in `toasts`. */
const WithToasts = ({
  props,
  toasts,
}: {
  props: RunScreenProps;
  toasts: readonly ToastInput[];
}) => {
  const [store] = useState(() => {
    const s = stillStore();
    for (const t of toasts) s.show(t);
    return s;
  });
  return (
    <>
      <RunScreen {...props} />
      <Toaster store={store} />
    </>
  );
};

/** Stop, then the stopped page with an Undo toast, as the app wires it. */
const StopFlow = ({ props, onUndo }: { props: RunScreenProps; onUndo: () => void }) => {
  const [store] = useState(stillStore);
  const [page, setPage] = useState<RunPage>(AUDIT_RUN);
  return (
    <>
      <RunScreen
        {...props}
        run={loaded(page)}
        onStop={(reason) => {
          const outcome = props.onStop(reason);
          setPage(AUDIT_RUN_STOPPED);
          store.show({
            id: 'stopped',
            title: 'Stopped PLAT-409',
            action: {
              label: 'Undo',
              onAction: () => {
                setPage(AUDIT_RUN);
                onUndo();
              },
            },
          });
          return outcome;
        }}
      />
      <Toaster store={store} />
    </>
  );
};

const meta = {
  title: 'Screens/Actions',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const pileOf = (canvasElement: HTMLElement) =>
  within(canvasElement.ownerDocument.body).getByRole('region', { name: 'Notifications (F8)' });

const stop = run();
export const StopConfirm: Story = {
  name: 'Stop, confirm',
  render: stop.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Stop' }));
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole('alertdialog', { name: 'Stop this run?' });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Why (optional)' }),
      'Waiting for the export format decision',
    );
    await expect(stop.props.onStop).not.toHaveBeenCalled();
  },
};

const stopped = { props: runProps(), onUndo: fn() };
export const StoppedWithUndo: Story = {
  name: 'Stopped, with Undo',
  globals: { colorScheme: 'dark' },
  render: () => <StopFlow {...stopped} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Stop' }));
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole('alertdialog', { name: 'Stop this run?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    await expect(stopped.props.onStop).toHaveBeenCalledWith('');
    await expect(await canvas.findByRole('button', { name: 'Resume' })).toBeVisible();
    /* The toast's text fades in. */
    await waitFor(() =>
      expect(within(pileOf(canvasElement)).getByText('Stopped PLAT-409')).toBeVisible(),
    );
  },
};

const piled = runProps();
export const ToastsPiled: Story = {
  name: 'Toasts, piled',
  render: () => (
    <WithToasts
      props={piled}
      toasts={[
        { kind: 'working', title: 'Retrying API-29 from Checks' },
        { kind: 'done', title: 'Re-run started · R-2492' },
        {
          kind: 'done',
          title: 'Approved PLAT-412',
          description: 'EDGAR merges it once the checks pass. Lena Roy gets a note in Linear.',
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const toasts = within(pileOf(canvasElement)).getAllByRole('listitem');
    await expect(toasts).toHaveLength(3);
    await expect(toasts[0]).toHaveTextContent('Approved PLAT-412');
  },
};

const fanned = { props: runProps(), onTryNow: fn<() => void>() };
export const ToastsFanned: Story = {
  name: 'Toasts, fanned',
  globals: { colorScheme: 'dark' },
  render: () => (
    <WithToasts
      props={fanned.props}
      toasts={[
        { kind: 'done', title: 'Re-run started · R-2492' },
        {
          kind: 'failed',
          title: 'Linear didn’t answer',
          description: 'EDGAR keeps the update and sends it once Linear is back.',
          action: { label: 'Try now', onAction: fanned.onTryNow },
        },
        { kind: 'working', title: 'Retrying API-29 from Checks' },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const region = pileOf(canvasElement);
    await userEvent.keyboard('{F8}');
    await waitFor(() => expect(region.firstElementChild).toHaveAttribute('data-open'));
    await userEvent.click(within(region).getByRole('button', { name: 'Try now' }));
    await expect(fanned.onTryNow).toHaveBeenCalledOnce();
  },
};

const retry = run({ run: loaded(BILLING_RUN), initialStep: 'attempt-2' });
export const RetryFromAStage: Story = {
  name: 'Retry from a stage',
  render: retry.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry from Checks' }));
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    await expect(items).toHaveLength(3);
    await expect(items[0]).toHaveTextContent('Recommended');
    await expect(retry.props.onRetry).not.toHaveBeenCalled();
  },
};

const rerun = run({ run: loaded(BILLING_RUN), initialStep: 'attempt-2' });
export const RerunWithANote: Story = {
  name: 'Re-run with a note',
  globals: { colorScheme: 'dark' },
  render: rerun.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Re-run' }));
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole('alertdialog', { name: 'Re-run API-29' });
    const note = 'The retry count setting is deployed now; read it from the environment.';
    await userEvent.type(within(dialog).getByRole('textbox'), note);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Re-run' }));
    await expect(rerun.props.onRerun).toHaveBeenCalledWith(note);
  },
};

const budget = run({ run: loaded(REPORTS_RUN), initialStep: 'rp-review-3' });
export const BudgetReached: Story = {
  name: 'Budget reached',
  render: budget.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Add $6, carry on' }));
    await expect(budget.props.onStepAction).toHaveBeenCalledWith('add-budget');
  },
};

const writeback = run({ run: loaded(DATEPICKER_WRITEBACK_RUN), initialStep: 'stage-6' });
export const LinearUpdateWaiting: Story = {
  name: 'Linear update waiting',
  globals: { colorScheme: 'dark' },
  render: writeback.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Try now' }));
    await expect(writeback.props.onStepAction).toHaveBeenCalledWith('writeback-now');
  },
};

const checks = run({ run: loaded(BILLING_RUN), initialTab: 'checks', initialStep: undefined });
export const ChecksTab: Story = {
  name: 'Checks tab',
  render: checks.render,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Expected 3 attempts, received 1/)).toBeVisible();
  },
};

const history = runProps({ run: loaded(BILLING_RUN_HISTORY), initialStep: undefined });
export const EveryRunOfATicket: Story = {
  name: 'Every run of a ticket',
  globals: { colorScheme: 'dark' },
  render: () => (
    <RunScreen
      {...history}
      side={
        <HistoryPanel
          ticket="API-29"
          title="3 runs · $10.37 in all"
          note="Each re-run is linked to the one before. The ticket was opened by Sam Ortiz in Linear on Mon."
          runs={BILLING_HISTORY}
          onClose={fn<HistoryPanelProps['onClose']>()}
        />
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Runs of API-29' });
    await expect(within(panel).getAllByRole('listitem')).toHaveLength(3);
    await expect(within(panel).getByRole('link', { name: 'revision 3' })).toHaveAttribute(
      'href',
      '/runs/R-2483',
    );
  },
};

const feeder = runProps({ run: loaded(BILLING_RUN_HISTORY), initialStep: undefined });
export const EveryRunOfAFeeder: Story = {
  name: 'Every run of a feeder',
  render: () => (
    <RunScreen
      {...feeder}
      side={
        <HistoryPanel
          ticket="Cloud Logging run"
          title="2 runs · $1.59 in all"
          note="Every run of this ticket, newest first."
          runs={FEEDER_HISTORY}
          onClose={fn<HistoryPanelProps['onClose']>()}
        />
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', {
      name: 'Runs of Cloud Logging run',
    });
    await expect(within(panel).getByRole('link', { name: '09:44' })).toHaveAttribute(
      'href',
      '/runs/R-2490',
    );
    await expect(within(panel).queryByText(/R-24/)).toBeNull();
  },
};

const unloadedHistory = runProps({ run: loaded(BILLING_RUN_HISTORY), initialStep: undefined });
export const HistoryDidNotLoad: Story = {
  name: 'History did not load',
  render: () => (
    <RunScreen
      {...unloadedHistory}
      side={
        <HistoryPanel
          ticket="API-29"
          title="History"
          note=""
          runs={[]}
          failed={{ onRetry: fn<() => void>() }}
          onClose={fn<HistoryPanelProps['onClose']>()}
        />
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Runs of API-29' });
    await expect(within(panel).getByRole('heading', { name: 'History didn’t load' })).toBeVisible();
    await expect(within(panel).getByRole('button', { name: 'Try again' })).toBeVisible();
  },
};

const longHistory = runProps({ run: loaded(BILLING_RUN_HISTORY), initialStep: undefined });
export const ManyRunsOfATicket: Story = {
  name: 'Many runs of a ticket',
  render: () => (
    <RunScreen
      {...longHistory}
      side={
        <HistoryPanel
          ticket="API-29"
          title="60 runs · $622.20 in all"
          note="Every run of this ticket, newest first."
          runs={Array.from({ length: 20 }, () => BILLING_HISTORY)
            .flat()
            .map((item, i) => ({ ...item, key: `R-${2483 - i}`, id: `revision ${60 - i}` }))}
          onClose={fn<HistoryPanelProps['onClose']>()}
        />
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Runs of API-29' });
    await expect(within(panel).getAllByRole('listitem')).toHaveLength(10);
    await expect(within(panel).getByText('1–10 of 60 runs')).toBeVisible();
    await userEvent.click(within(panel).getByRole('button', { name: 'Next page' }));
    await expect(within(panel).getAllByRole('listitem')).toHaveLength(10);
    await expect(within(panel).getByText('11–20 of 60 runs')).toBeVisible();
  },
};

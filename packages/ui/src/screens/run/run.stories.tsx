import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  AUDIT_RUN,
  AUDIT_RUN_CHANGES,
  BILLING_EXPORTS_QUEUED,
  BILLING_RUN,
  DATEPICKER_RUN,
  SCROLL_RUN,
  STEP_REQUESTS,
  storyNav,
  WEBHOOK_RUN,
} from '#ui/screens/fixtures/index';
import { RunScreen, type RunScreenProps } from './run-screen';
import type { RunPage } from './types';

const loaded = (value: RunPage): RunScreenProps['run'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

const meta = {
  title: 'Screens/Run',
  component: RunScreen,
  parameters: { layout: 'fullscreen' },
  args: {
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
    onMore: fn<RunScreenProps['onMore']>(),
    onStepAction: fn<RunScreenProps['onStepAction']>(),
    onCopy: fn<RunScreenProps['onCopy']>(),
    onReload: fn<RunScreenProps['onReload']>(),
    onDownloadTranscript: fn<RunScreenProps['onDownloadTranscript']>(),
  },
} satisfies Meta<typeof RunScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Running: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByRole('complementary', { name: 'Step details' });
    /* The panel fades in, so wait for it to arrive. */
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'Review, round 1' })).toBeVisible(),
    );
    await userEvent.click(canvas.getByRole('button', { name: /Run the unit tests/ }));
    await expect(within(panel).getByRole('heading', { name: 'Run the unit tests' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Round 1: 2 notes/ }));
    await expect(within(panel).getByRole('heading', { name: 'Review, round 1' })).toBeVisible();
  },
};

/** A tab whose data did not load says so and offers Try again, instead of reading as empty. */
export const ChecksDidNotLoad: Story = {
  args: {
    run: loaded({
      ...AUDIT_RUN,
      failed: [
        { tab: 'checks', cause: 'The server hit an error while reading this part of the run.' },
      ],
    }),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: /Checks/ }));
    await expect(canvas.getByRole('heading', { name: 'Checks didn’t load' })).toBeVisible();
    await expect(canvas.getByText(/The server hit an error while reading/)).toBeVisible();
    await expect(canvas.queryByText('No checks have run yet.')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await expect(args.onReload).toHaveBeenCalled();
  },
};

export const Requests: Story = {
  args: { run: loaded({ ...AUDIT_RUN, requests: { 'review-1': STEP_REQUESTS } }) },
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Step details' });
    await userEvent.click(await within(panel).findByRole('tab', { name: 'Requests 3' }));
    const table = await within(panel).findByRole('table', { name: 'Model requests' });
    await expect(within(table).getAllByRole('row')).toHaveLength(5);
    /* The panel fades in, so wait for it to arrive. */
    await waitFor(() => expect(within(table).getByText('incomplete')).toBeVisible());
  },
};

export const RunningDark: Story = {
  name: 'Running, dark',
  globals: { colorScheme: 'dark' },
};

export const Merged: Story = {
  args: { run: loaded(DATEPICKER_RUN), initialStep: 'stage-6' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Share' }));
    await expect(args.onShare).toHaveBeenCalledOnce();
  },
};

export const Failed: Story = {
  globals: { colorScheme: 'dark' },
  args: { run: loaded(BILLING_RUN), initialStep: 'attempt-2' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Retry from Checks' }));
    const page = within(canvasElement.ownerDocument.body);
    const menu = await page.findByRole('menu');
    await expect(within(menu).getAllByRole('menuitem')).toHaveLength(3);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Retry from Implement/ }));
    await expect(args.onRetry).toHaveBeenCalledWith(3);
    /* The a11y check runs after play; let the closing menu unmount first. */
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

export const Stopped: Story = {
  args: { run: loaded(SCROLL_RUN), initialStep: 'stage-4' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Resume' }));
    await expect(args.onResume).toHaveBeenCalledOnce();
  },
};

export const Loading: Story = {
  globals: { colorScheme: 'dark' },
  args: { run: { state: 'loading' } },
};

export const NotFound: Story = {
  name: 'Not found',
  args: {
    run: { state: 'loaded', result: { ok: false, error: { reason: 'not-found' } } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No such run' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Open Runs' })).toBeEnabled();
  },
};

export const PanelClosed: Story = {
  name: 'Panel closed',
  globals: { colorScheme: 'dark' },
  args: { initialStep: undefined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('complementary', { name: 'Step details' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Open details' }));
    await waitFor(() =>
      expect(canvas.getByRole('complementary', { name: 'Step details' })).toBeVisible(),
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Close details' }));
    await waitFor(() =>
      expect(canvas.queryByRole('complementary', { name: 'Step details' })).toBeNull(),
    );
  },
};

export const ParkedOutcomeUnknown: Story = {
  name: 'Parked, outcome unknown',
  args: { run: loaded(WEBHOOK_RUN), initialStep: 'push' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole('button', { name: 'It landed, carry on' }),
    );
    await expect(args.onStepAction).toHaveBeenCalledWith('carry-on');
  },
};

export const Queued: Story = {
  globals: { colorScheme: 'dark' },
  args: { run: loaded(BILLING_EXPORTS_QUEUED), initialStep: undefined },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Cancel' }));
    await expect(args.onCancel).toHaveBeenCalledOnce();
  },
};

export const ChangesTab: Story = {
  name: 'Changes tab',
  args: { run: loaded(AUDIT_RUN_CHANGES), initialTab: 'changes', initialStep: undefined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const file = canvas.getByRole('button', { name: /src\/audit\/stream\.ts/ });
    await userEvent.click(file);
    await expect(file).toHaveAttribute('aria-current', 'true');
    await userEvent.click(canvas.getByRole('button', { name: /src\/audit\/export\.ts/ }));
  },
};

export const TranscriptTab: Story = {
  name: 'Transcript tab',
  globals: { colorScheme: 'dark' },
  args: { initialTab: 'transcript', initialStep: undefined },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Download raw log' }));
    await expect(args.onDownloadTranscript).toHaveBeenCalledOnce();
  },
};

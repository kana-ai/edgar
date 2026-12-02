import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  AUDIT_RUN,
  AUDIT_RUN_CHANGES,
  BILLING_EXPORTS_QUEUED,
  BILLING_RUN,
  DATEPICKER_RUN,
  ROUND_1,
  SCROLL_RUN,
  STEP_REQUESTS,
  storyNav,
  WEBHOOK_RUN,
} from '#ui/screens/fixtures/index';
import { RunScreen, type RunScreenProps } from './run-screen';
import type { RunPage } from './types';

const FIRST_FILE = AUDIT_RUN_CHANGES.changes?.files[0]?.path ?? '';

/** A long diff: 200 lines, and line 120 runs to 300 characters. */
const LONG_DIFF: RunPage = {
  ...AUDIT_RUN_CHANGES,
  changes: {
    files: AUDIT_RUN_CHANGES.changes?.files ?? [],
    lines: {
      [FIRST_FILE]: Array.from({ length: 200 }, (_, index) => ({
        kind: index % 7 === 0 ? 'add' : 'context',
        number: index + 1,
        text:
          index === 119
            ? `const report = ${'"a long value", '.repeat(18)}"end";`.padEnd(300, ' ')
            : `  line ${index + 1} of the audit stream`,
      })),
    },
  },
};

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
    onHistory: fn<RunScreenProps['onHistory']>(),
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

/** A picture of a white page with one word. */
const WHITE_PAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#fff"/><text x="40" y="90" font-family="sans-serif" font-size="48" fill="#111">Exports</text></svg>',
)}`;

/** The pictures of the pages a change reached: a white page keeps an edge, and a long name stays under its picture. */
export const Screenshots: Story = {
  args: {
    run: loaded({
      ...AUDIT_RUN,
      screenshotNotes: ['1 page looks different, 1 is new, 4 look the same.'],
      screenshots: [
        { name: '/settings/exports, before', src: WHITE_PAGE },
        { name: '/settings/exports, after', src: `${WHITE_PAGE}#after` },
        {
          name: '/settings/organisation/audit-log/exports/scheduled/new, new page',
          src: `${WHITE_PAGE}#new`,
        },
      ],
    }),
    initialTab: 'screenshots',
    initialStep: undefined,
  },
  play: async ({ canvasElement }) => {
    const images = within(canvasElement).getByRole('list', { name: 'Images' });
    await expect(within(images).getAllByRole('listitem')).toHaveLength(3);
    for (const item of within(images).getAllByRole('listitem')) {
      const open = within(item).getByRole('button');
      await expect(item.offsetWidth).toBe(open.offsetWidth);
      await expect(getComputedStyle(open, '::after').boxShadow).not.toBe('none');
    }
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
    await expect(
      within(table).getByRole('columnheader', { name: 'Est. cost, paid by' }),
    ).toBeVisible();
    await expect(within(canvasElement).getByText('Est. cost')).toBeVisible();
  },
};

export const RequestsWithoutCosts: Story = {
  name: 'Requests without costs, as a person who is no Admin sees them',
  args: {
    run: loaded({
      ...AUDIT_RUN,
      metrics: AUDIT_RUN.metrics.filter((metric) => metric.label !== 'Est. cost'),
      steps: {
        'review-1': {
          ...ROUND_1,
          properties: ROUND_1.properties.filter((property) => property.label !== 'Est. cost'),
        },
      },
      requests: {
        'review-1': STEP_REQUESTS.map((request) => ({ ...request, costMicroUsd: undefined })),
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/cost/i)).toBeNull();
    const panel = canvas.getByRole('complementary', { name: 'Step details' });
    await userEvent.click(await within(panel).findByRole('tab', { name: 'Requests 3' }));
    const table = await within(panel).findByRole('table', { name: 'Model requests' });
    await waitFor(() => expect(within(table).getByText('incomplete')).toBeVisible());
    await expect(within(table).getByRole('columnheader', { name: 'Paid by' })).toBeVisible();
    await expect(table).not.toHaveTextContent('$');
    await expect(canvas.queryByText(/cost/i)).toBeNull();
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

/** Only the code scrolls: down through 200 lines and sideways for a long line, while the file list, the file's header and the pager stay where they are; it ends on the long line. */
export const ChangesLongDiff: Story = {
  name: 'Changes tab, long diff',
  args: { run: loaded(LONG_DIFF), initialTab: 'changes', initialStep: undefined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const code = canvas.getByLabelText('Code');
    const list = canvas.getByRole('list', { name: 'Changed files' });
    const caption = canvas.getAllByText(FIRST_FILE).find((node) => node.closest('figcaption'));
    const listTop = list.getBoundingClientRect().top;
    const captionTop = caption?.getBoundingClientRect().top;
    await expect(code.scrollHeight).toBeGreaterThan(code.clientHeight);
    await expect(code.scrollWidth).toBeGreaterThan(code.clientWidth);
    code.scrollTop = code.scrollHeight;
    code.scrollLeft = code.scrollWidth;
    await waitFor(() => expect(code.scrollTop).toBeGreaterThan(0));
    await expect(code.scrollLeft).toBeGreaterThan(0);
    await expect(list.getBoundingClientRect().top).toBe(listTop);
    await expect(caption?.getBoundingClientRect().top).toBe(captionTop);
    await expect(document.scrollingElement?.scrollTop ?? 0).toBe(0);
    code.scrollLeft = 0;
    code.scrollTop = code.scrollHeight * 0.5;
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

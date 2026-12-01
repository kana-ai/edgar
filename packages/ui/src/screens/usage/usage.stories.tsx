import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  storyNav,
  USAGE,
  USAGE_DAY_OPEN,
  USAGE_FIRST_RUN,
  USAGE_LIMIT_REACHED,
  USAGE_LIVE,
  USAGE_MONTH_START,
  USAGE_NEAR_LIMIT,
  USAGE_NOV_25,
} from '#ui/screens/fixtures/index';
import type { UsageData } from './types';
import { UsageScreen, type UsageScreenProps } from './usage-screen';

const loaded = (value: UsageData): UsageScreenProps['usage'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** Keeps the tab, the open panel and the export dialog in the story, as the app's router would. */
const Stateful = (args: UsageScreenProps) => {
  const [tab, setTab] = useState(args.tab);
  const [panel, setPanel] = useState(args.panel);
  const [exporting, setExporting] = useState(args.exporting);
  return (
    <UsageScreen
      {...args}
      tab={tab}
      panel={panel}
      exporting={exporting}
      onTabChange={(next) => {
        setTab(next);
        args.onTabChange(next);
      }}
      onPanel={(next) => {
        setPanel(next);
        args.onPanel(next);
      }}
      onExportingChange={(open) => {
        setExporting(open);
        args.onExportingChange(open);
      }}
    />
  );
};

const meta = {
  title: 'Screens/Usage',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    canChangeLimits: true,
    usage: loaded(USAGE),
    tab: 'run',
    exporting: false,
    onTabChange: fn<UsageScreenProps['onTabChange']>(),
    onPanel: fn<UsageScreenProps['onPanel']>(),
    onExportingChange: fn<UsageScreenProps['onExportingChange']>(),
    onExport: fn<UsageScreenProps['onExport']>(),
    onReconnect: fn<UsageScreenProps['onReconnect']>(),
    onRetry: fn<UsageScreenProps['onRetry']>(),
    onSetup: fn<UsageScreenProps['onSetup']>(),
    onOpenRun: fn<UsageScreenProps['onOpenRun']>(),
    onRunsPage: fn<UsageScreenProps['onRunsPage']>(),
    onStopRun: fn<(ticket: string) => void>(),
    onAddToRun: fn<(ticket: string) => void>(),
    onRaiseLimit: fn<UsageScreenProps['onRaiseLimit']>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

const panelOf = async (canvasElement: HTMLElement, name: string) => {
  const panel = await within(canvasElement).findByRole('complementary', { name });
  /* The panel slides in, so wait for it to arrive. */
  await waitFor(() => expect(panel).toBeVisible());
  return within(panel);
};

const dialogOf = async (canvasElement: HTMLElement) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
    name: 'Export usage as CSV',
  });
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
};

/** Counts the boxes that scroll up and down around an element. */
const scrollersAbove = (element: HTMLElement): number => {
  let count = 0;
  for (let box = element.parentElement; box !== null; box = box.parentElement) {
    if (['auto', 'scroll'].includes(getComputedStyle(box).overflowY)) count += 1;
  }
  return count;
};

export const Light: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(
        'Costs are estimates at API list prices. Runs on a Claude or ChatGPT subscription are not billed per token.',
      ),
    ).toBeVisible();
    await expect(canvas.getByRole('meter', { name: /Today/ })).toBeVisible();
    await expect(canvas.getByText('27% · $3.25 of it estimated')).toBeVisible();
    await expect(canvas.getByText('62% · on pace for $2,051 by Nov 30')).toBeVisible();
    await expect(
      canvas.getByRole('button', { name: /^Nov 19, \$151\.20, Limit reached/ }),
    ).toBeVisible();
    await expect(canvas.getByText('1–10 of 214 runs')).toBeVisible();
    await expect(scrollersAbove(canvas.getByText('1–10 of 214 runs'))).toBe(1);
    await expect(canvas.getByText('≈ still running, settles when the stage ends')).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'web#13' })).toHaveAttribute(
      'href',
      'https://github.com/acme/web/issues/13',
    );
  },
};

export const ThisMonthDark: Story = {
  name: 'This month, dark',
  globals: { colorScheme: 'dark' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: /^By stage/ }));
    await expect(args.onTabChange).toHaveBeenCalledWith('stage');
    await expect(canvas.getByText('1–7 of 7 stages')).toBeVisible();
    await expect(canvas.getByText('$1.8K in all, the same ledger as Runs')).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: /^Days\s*27$/ }));
    await expect(canvas.getByText('1–10 of 27 days')).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: /^Runs\s*214$/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Page 2' }));
    await expect(args.onRunsPage).toHaveBeenCalledWith(2, 10);
    await userEvent.click(canvas.getByRole('button', { name: 'Rebuild the search index job' }));
    await expect(args.onOpenRun).toHaveBeenCalledWith('API-21');
    await expect(canvas.queryByRole('complementary', { name: /at its limit/ })).toBeNull();
  },
};

export const NearLimit: Story = {
  name: 'Near the daily limit',
  args: { usage: loaded(USAGE_NEAR_LIMIT) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Today is close to its limit.')).toBeVisible();
    await expect(canvas.getByText('92% · $4.10 of it estimated')).toBeVisible();
    await expect(canvas.getByRole('tab', { name: /^Runs\s*221$/ })).toBeVisible();
  },
};

export const LimitReached: Story = {
  name: 'Daily limit reached',
  globals: { colorScheme: 'dark' },
  args: { usage: loaded(USAGE_LIMIT_REACHED), tab: 'stage' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('alert')).toHaveTextContent('Today’s limit is reached.');
    await expect(canvas.getByText('$1.84 over: working stages finished')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Raise the limit in Settings' }));
    await expect(args.onRaiseLimit).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: 'See the 5 runs' }));
    await expect(args.onPanel).toHaveBeenCalledWith({ kind: 'held' });
    const panel = await panelOf(canvasElement, 'Held by the daily limit');
    await expect(panel.getAllByRole('listitem')).toHaveLength(5);
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const OverRun: Story = {
  name: 'One run over its limit',
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Split the reports query' }));
    await expect(args.onPanel).toHaveBeenCalledWith({ kind: 'run', ticket: 'API-35' });
    const panel = await panelOf(canvasElement, 'API-35 at its limit');
    await userEvent.click(panel.getByRole('button', { name: 'Stop run' }));
    await expect(args.onStopRun).toHaveBeenCalledWith('API-35');
    await userEvent.click(panel.getByRole('button', { name: 'Add $6, carry on' }));
    await expect(args.onAddToRun).toHaveBeenCalledWith('API-35');
    await waitFor(() => expect(canvas.queryByRole('columnheader', { name: 'Project' })).toBeNull());
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const LiveRuns: Story = {
  name: 'Live runs still counting',
  globals: { colorScheme: 'dark' },
  args: { usage: loaded(USAGE_LIVE) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('4 stages are still working.')).toBeVisible();
    await expect(canvas.getByText('5 more runs, all settled')).toBeVisible();
    await expect(canvas.getByText(/the figure Home shows/)).toHaveTextContent(
      'Settled $37.95 + estimate ≈ $3.25 = $41.20, the figure Home shows',
    );
    await expect(canvas.queryByRole('button', { name: /^09:00/ })).toBeNull();
  },
};

/** A day whose runs did not load says so, and Retry opens the same day again. */
export const DayFailed: Story = {
  name: 'One day, runs did not load',
  args: {
    usage: loaded(USAGE_DAY_OPEN),
    tab: 'stage',
    panel: { kind: 'day', key: '2026-11-25' },
    dayRuns: { state: 'loaded', result: { ok: false, error: 'unavailable' } },
  },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Wednesday, Nov 25');
    await expect(panel.getByRole('heading', { name: 'Runs didn’t load' })).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await expect(args.onPanel).toHaveBeenCalledWith({ kind: 'day', key: '2026-11-25' });
  },
};

export const DayDrilled: Story = {
  name: 'One day drilled in',
  args: {
    usage: loaded(USAGE_DAY_OPEN),
    tab: 'stage',
    dayRuns: { state: 'loaded', result: { ok: true, value: USAGE_NOV_25 } },
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Nov 25, \$84\.10/ }));
    await expect(args.onPanel).toHaveBeenCalledWith({ kind: 'day', key: '2026-11-25' });
    const panel = await panelOf(canvasElement, 'Wednesday, Nov 25');
    await expect(panel.getAllByRole('listitem')).toHaveLength(10);
    await expect(panel.getByText('10 runs')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Next day' }));
    await panelOf(canvasElement, 'Thursday, Nov 26');
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Previous day' }));
    await panelOf(canvasElement, 'Wednesday, Nov 25');
    await expect(canvas.getByRole('button', { name: /^Nov 25/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const ByModel: Story = {
  name: 'By model',
  globals: { colorScheme: 'dark' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: /^Models\s*4$/ }));
    await expect(args.onTabChange).toHaveBeenCalledWith('model');
    await expect(canvas.getByRole('cell', { name: 'GPT-5 Codex' })).toBeVisible();
  },
};

export const ViewerByStage: Story = {
  name: 'Viewer, by stage',
  args: { accountName: 'Theo Grant', canChangeLimits: false, tab: 'stage' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Limits are set in edgar.toml')).toBeVisible();
    await expect(canvas.queryByRole('link', { name: 'Change in Settings' })).toBeNull();
    await expect(canvas.getByText('6 stages and Chat')).toBeVisible();
  },
};

export const ExportCsv: Story = {
  name: 'Export as CSV',
  globals: { colorScheme: 'dark' },
  play: async ({ args, canvasElement }) => {
    const exportButton = within(canvasElement).getByRole('button', { name: 'Export' });
    await userEvent.click(exportButton);
    await expect(args.onExportingChange).toHaveBeenCalledWith(true);
    const first = await dialogOf(canvasElement);
    await expect(first.getByText(/so the file totals \$1\.8K/)).toBeVisible();
    await userEvent.click(first.getByRole('radio', { name: /One row per day/ }));
    await userEvent.click(first.getByRole('button', { name: 'Download edgar-usage-2026-11.csv' }));
    await expect(args.onExport).toHaveBeenCalledWith('day');
    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).queryByRole('dialog')).toBeNull(),
    );
    await userEvent.click(exportButton);
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(dialog.getByRole('radio', { name: /One row per stage of a run/ }));
    await expect(dialog.getByRole('radio', { name: /One row per stage of a run/ })).toBeChecked();
    await expect(dialog.getByText(/date, project, ticket, run/)).toBeVisible();
  },
};

export const FirstRun: Story = {
  name: 'First run',
  globals: { colorScheme: 'dark' },
  args: { usage: loaded(USAGE_FIRST_RUN) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('No runs yet')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Open Integrations' }));
    await expect(args.onSetup).toHaveBeenCalledOnce();
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const MonthStart: Story = {
  name: 'First of the month',
  args: { usage: loaded(USAGE_MONTH_START) },
  play: async ({ canvasElement }) => {
    const day = within(canvasElement).getByRole('button', { name: /^Nov 1,/ });
    const plot = day.parentElement?.getBoundingClientRect().width ?? 0;
    await expect(day.getBoundingClientRect().width).toBeLessThan(plot / 20);
  },
};

export const Loading: Story = {
  args: { usage: { state: 'loading' } },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading usage' }),
    ).toBeVisible();
  },
};

export const LoadFailed: Story = {
  name: 'Load failed',
  globals: { colorScheme: 'dark' },
  args: { usage: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const NarrowWindow: Story = {
  name: 'Narrow window, 1180',
  decorators: [
    (Story) => (
      <div style={{ width: 1180 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole('columnheader', { name: 'Project' })).toBeNull());
    await expect(canvas.getByRole('columnheader', { name: 'Cost' })).toBeVisible();
  },
};

/** On a phone the runs keep their title, status and cost, the budget meters stack, and the tabs scroll sideways. */
export const Phone: Story = {
  name: 'Phone, 375',
  args: { nav: storyNav({ collapsed: true }) },
  decorators: [
    (Story) => (
      <div style={{ width: 375, height: 812 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.queryByRole('columnheader', { name: 'Card' })).toBeNull());
    await expect(canvas.getByRole('columnheader', { name: 'Title' })).toBeVisible();
    const table = canvas.getByRole('table', { name: 'Spend by run' });
    await expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(375);
  },
};

export const ConnectionLost: Story = {
  name: 'Connection lost',
  globals: { colorScheme: 'dark' },
  args: { lostAt: '09:46' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry now' }));
    await expect(args.onReconnect).toHaveBeenCalledOnce();
    await userEvent.click(canvasElement.ownerDocument.body);
  },
};

export const ManyHeld: Story = {
  name: 'Many runs held',
  args: {
    usage: loaded({
      ...USAGE_LIMIT_REACHED,
      held: Array.from({ length: 12 }, () => USAGE_LIMIT_REACHED.held ?? [])
        .flat()
        .map((line, i) => ({
          ...line,
          ticket: `${line.ticket.split('-')[0] ?? 'RUN'}-${100 + i}`,
        })),
    }),
    tab: 'stage',
    panel: { kind: 'held' },
  },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Held by the daily limit');
    await expect(panel.getAllByRole('listitem')).toHaveLength(10);
    await expect(panel.getByText('1–10 of 60 runs')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Next page' }));
    await expect(panel.getAllByRole('listitem')).toHaveLength(10);
    await expect(panel.getByText('11–20 of 60 runs')).toBeVisible();
  },
};

import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  go,
  RUNS,
  RUNS_CHOICES,
  RUNS_FAILED_TAB,
  RUNS_MIDDLE_PAGE,
  RUNS_NO_MATCH,
  RUNS_NONE,
  RUNS_PAST_END,
  storyNav,
} from '#ui/screens/fixtures/index';
import type { ActiveFilters } from './filter-bar';
import { type RunsData, RunsScreen, type RunsScreenProps } from './runs-screen';

const loaded = (value: RunsData): RunsScreenProps['runs'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** Keeps the tab, search and filters in the story, as the app's router would. */
const Stateful = (args: RunsScreenProps) => {
  const [tab, setTab] = useState(args.tab);
  const [query, setQuery] = useState(args.query);
  const [filters, setFilters] = useState<ActiveFilters>(args.filters);
  return (
    <RunsScreen
      {...args}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        args.onTabChange(next);
      }}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        args.onQueryChange(next);
      }}
      filters={filters}
      onFilter={(key, value) => {
        const label = args.choices[key].find((choice) => choice.value === value)?.label ?? value;
        setFilters({ ...filters, [key]: label });
        args.onFilter(key, value);
      }}
      onClearFilter={(key) => {
        setFilters(Object.fromEntries(Object.entries(filters).filter(([k]) => k !== key)));
        args.onClearFilter(key);
      }}
      onClearAll={() => {
        setQuery('');
        setFilters({});
        args.onClearAll();
      }}
    />
  );
};

const meta = {
  title: 'Screens/Runs',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    runs: loaded(RUNS),
    costs: true,
    tab: 'all',
    onTabChange: fn<RunsScreenProps['onTabChange']>(),
    query: '',
    onQueryChange: fn<RunsScreenProps['onQueryChange']>(),
    filters: {},
    choices: RUNS_CHOICES,
    onFilter: fn<RunsScreenProps['onFilter']>(),
    onClearFilter: fn<RunsScreenProps['onClearFilter']>(),
    onClearAll: fn<RunsScreenProps['onClearAll']>(),
    onOpenRun: fn<RunsScreenProps['onOpenRun']>(),
    onPageChange: fn<RunsScreenProps['onPageChange']>(),
    onPageSizeChange: fn<RunsScreenProps['onPageSizeChange']>(),
    onSetup: fn<RunsScreenProps['onSetup']>(),
    onRetry: fn<RunsScreenProps['onRetry']>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Light: Story = {
  args: {
    onOpenRun: fn((id: string) => {
      go(`/runs/${id}`);
    }),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('row')).toHaveLength(11);
    await expect(canvas.getByRole('tab', { name: /All.*128/ })).toBeVisible();
    await expect(canvas.getByText('1–10 of 128 runs')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Page 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(canvas.queryByRole('columnheader', { name: 'Run' })).toBeNull();
    await expect(canvas.getByRole('columnheader', { name: 'Est. cost' })).toBeVisible();
    const ticket = canvas.getByRole('link', { name: 'web#212' });
    await expect(ticket).toHaveAttribute('href', 'https://github.com/acme/web/issues/212');
    await expect(ticket).toHaveAttribute('target', '_blank');
    await expect(canvas.getByText('revision 2')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Page 2' }));
    await expect(args.onPageChange).toHaveBeenCalledWith(2);
    await userEvent.click(canvas.getByRole('button', { name: 'Next page' }));
    await expect(args.onPageChange).toHaveBeenLastCalledWith(2);
  },
};

export const Dark: Story = {
  globals: { colorScheme: 'dark' },
};

export const WithoutCosts: Story = {
  name: 'Without costs, as a person who is no Admin sees it',
  args: { costs: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('row')).toHaveLength(11);
    await expect(canvas.queryByRole('columnheader', { name: /cost/i })).toBeNull();
    await expect(canvas.getByRole('table', { name: 'Runs' })).not.toHaveTextContent('$');
  },
};

export const TicketOwner: Story = {
  name: 'A run opened to show its ticket owner and pull request',
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('row')).toHaveLength(11);
    for (const toggle of canvas.getAllByRole('button', {
      name: /^Show the ticket and links of /,
    })) {
      const cell = toggle.closest('td');
      await expect(cell === null ? -1 : cell.scrollWidth - cell.clientWidth).toBe(0);
    }
    await userEvent.click(
      canvas.getByRole('button', { name: 'Show the ticket and links of Upgrade the payments SDK' }),
    );
    await expect(canvas.getAllByRole('row')).toHaveLength(12);
    await expect(canvas.getByText('Created by Hana Sato')).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Pull request' })).toHaveAttribute(
      'href',
      'https://github.com/acme/platform/pull/409',
    );
    await expect(args.onOpenRun).not.toHaveBeenCalled();
    await userEvent.click(
      canvas.getByRole('button', {
        name: 'Show the ticket and links of Retry webhooks with backoff',
      }),
    );
    await expect(canvas.getByText('Assigned to Mei Chen')).toBeVisible();
    await userEvent.click(
      canvas.getByRole('button', { name: 'Hide the ticket and links of Upgrade the payments SDK' }),
    );
    await expect(canvas.queryByText('Created by Hana Sato')).toBeNull();
    await expect(canvas.getAllByRole('row')).toHaveLength(12);
  },
};

export const MiddlePage: Story = {
  name: 'Page 6 of 32',
  args: { runs: loaded(RUNS_MIDDLE_PAGE) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('51–60 of 312 runs')).toBeVisible();
    const pages = within(canvas.getByRole('navigation', { name: 'Pages' }));
    await expect(
      pages.getAllByRole('button', { name: /^Page / }).map((page) => page.textContent),
    ).toEqual(['1', '5', '6', '7', '32']);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Rows per page' }));
    await userEvent.click(await within(document.body).findByRole('option', { name: '50' }));
    await expect(args.onPageSizeChange).toHaveBeenCalledWith(50);
    await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeNull());
  },
};

export const MiddlePageDark: Story = {
  name: 'Page 6 of 32, dark',
  globals: { colorScheme: 'dark' },
  args: { runs: loaded(RUNS_MIDDLE_PAGE), filters: { project: 'payments', when: 'Last 7 days' } },
};

export const FailedKeyboard: Story = {
  name: 'Failed, keyboard',
  args: { tab: 'failed', runs: loaded(RUNS_FAILED_TAB) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.keyboard('j');
    const title = canvas.getByRole('button', { name: 'Move the billing job to the new queue' });
    await waitFor(() => expect(title).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await expect(args.onOpenRun).toHaveBeenCalledWith('R-2483');
  },
};

export const FilteredNoMatch: Story = {
  name: 'Filtered, no match',
  globals: { colorScheme: 'dark' },
  args: { runs: loaded(RUNS_NO_MATCH), query: 'cache warm', filters: { startedBy: 'Lena Roy' } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No runs match “cache warm”' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search and filters' }));
    await expect(args.onClearAll).toHaveBeenCalledOnce();
    await expect(canvas.getByRole('textbox', { name: 'Search runs' })).toHaveValue('');
  },
};

export const PickAFilter: Story = {
  name: 'Pick a filter, searchable',
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Project' }));
    const dialog = await page.findByRole('dialog', { name: 'Filter by project' });
    await waitFor(() => expect(dialog).toBeVisible());
    await expect(page.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await userEvent.type(page.getByRole('combobox', { name: 'Project' }), 'pay');
    await userEvent.click(await page.findByRole('option', { name: 'payments' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await expect(args.onFilter).toHaveBeenCalledWith('project', 'payments');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(canvas.getByRole('button', { name: /Project.*payments/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear the project filter' }));
    await expect(args.onClearFilter).toHaveBeenCalledWith('project');
  },
};

/** When the people did not load, Started by says so under its picker instead of offering only Me in silence. The panel fades in from opacity 0, so the note is awaited. */
export const PeopleDidNotLoad: Story = {
  args: { notes: { startedBy: 'Other people didn’t load. Reload the page to try again.' } },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Started by' }));
    const dialog = await within(document.body).findByRole('dialog', {
      name: 'Filter by started by',
    });
    await waitFor(() =>
      expect(
        within(dialog).getByText('Other people didn’t load. Reload the page to try again.'),
      ).toBeVisible(),
    );
  },
};

export const PickShortFilter: Story = {
  name: 'Pick a filter, short list',
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Stage' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Stage' }));
    await userEvent.click(await page.findByRole('option', { name: 'Running' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await expect(args.onFilter).toHaveBeenCalledWith('stage', 'running');
  },
};

export const PickTicketOwner: Story = {
  name: 'Pick a ticket owner',
  play: async ({ args, canvasElement }) => {
    const page = within(document.body);
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Ticket owner' }));
    await userEvent.click(await page.findByRole('combobox', { name: 'Ticket owner' }));
    await userEvent.click(await page.findByRole('option', { name: 'Mei Chen' }));
    await userEvent.click(page.getByRole('button', { name: 'Apply' }));
    await expect(args.onFilter).toHaveBeenCalledWith('ticketOwner', 'Mei Chen');
  },
};

export const FiltersSet: Story = {
  name: 'Filters set, clear all',
  args: { filters: { project: 'payments', startedBy: 'Me', when: 'Last 7 days' } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: /Started by.*Me/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(args.onClearAll).toHaveBeenCalledOnce();
    await expect(canvas.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  },
};

export const PastTheEnd: Story = {
  name: 'Page past the end',
  args: { runs: loaded(RUNS_PAST_END) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('heading', { name: 'This page is past the last run' }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Go to the first page' }));
    await expect(args.onPageChange).toHaveBeenCalledWith(1);
  },
};

export const NoRunsYet: Story = {
  name: 'No runs yet',
  args: { runs: loaded(RUNS_NONE) },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Open Integrations' }));
    await expect(args.onSetup).toHaveBeenCalledOnce();
  },
};

export const Loading: Story = {
  globals: { colorScheme: 'dark' },
  args: { runs: { state: 'loading' } },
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
    await waitFor(() =>
      expect(canvas.queryByRole('columnheader', { name: 'Started by' })).toBeNull(),
    );
    await expect(canvas.getByRole('columnheader', { name: 'Title' })).toBeVisible();
  },
};

export const LoadFailed: Story = {
  name: 'Load failed',
  globals: { colorScheme: 'dark' },
  args: { runs: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

export const Phone: Story = {
  name: 'Phone, 375',
  args: { nav: storyNav({ collapsed: true }), filters: { project: 'payments' } },
  decorators: [
    (Story) => (
      <div style={{ width: 375, height: 812 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByText('1 of 13')).toBeVisible());
    await expect(canvas.getByRole('button', { name: 'Clear filters' })).toBeVisible();
    await waitFor(() => expect(canvas.queryByRole('columnheader', { name: 'Ticket' })).toBeNull());
    const title = canvas.getByRole('columnheader', { name: 'Title' });
    await expect(title.getBoundingClientRect().width).toBeGreaterThan(120);
    const search = canvas.getByRole('textbox', { name: 'Search runs' });
    const tabs = canvas.getByRole('tablist', { name: 'Run status' });
    await expect(tabs.parentElement?.getBoundingClientRect().right ?? 0).toBeLessThanOrEqual(
      search.getBoundingClientRect().left,
    );
  },
};

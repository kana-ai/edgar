import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  go,
  HOME,
  HOME_ANSWERED,
  HOME_EMPTY,
  HOME_NOTHING_WAITING,
  PAYMENTS,
  PAYMENTS_APPROVAL,
  PAYMENTS_VIEWER,
  SESSIONS,
  SESSIONS_ANSWER,
  SESSIONS_ANSWERED,
  SESSIONS_QUESTION,
  storyNav,
} from '#ui/screens/fixtures/index';
import type { HomeData } from './home-screen';
import { HomeScreen, type HomeScreenProps } from './home-screen';

type Panel = NonNullable<HomeScreenProps['panel']>;

const PANELS: Readonly<Record<string, Panel>> = {
  [SESSIONS.key]: { summary: SESSIONS, need: SESSIONS_QUESTION },
  [PAYMENTS.key]: { summary: PAYMENTS, need: PAYMENTS_APPROVAL },
};

const loaded = (value: HomeData): HomeScreenProps['home'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

type StoryProps = HomeScreenProps & { panels?: Readonly<Record<string, Panel>> | undefined };

/** Keeps the selection and filter in the story, as the app's router would. */
const Stateful = ({ panels = PANELS, ...args }: StoryProps) => {
  const [selectedKey, setSelectedKey] = useState(args.selectedKey);
  const [filter, setFilter] = useState(args.filter);
  const [closed, setClosed] = useState(false);
  const panel =
    selectedKey === args.selectedKey
      ? args.panel
      : selectedKey === undefined
        ? undefined
        : panels[selectedKey];
  return (
    <HomeScreen
      {...args}
      filter={filter}
      onFilterChange={(next) => {
        setFilter(next);
        args.onFilterChange(next);
      }}
      selectedKey={selectedKey}
      onSelect={(key) => {
        setSelectedKey(key);
        setClosed(false);
        args.onSelect(key);
      }}
      panel={closed ? undefined : panel}
      onClosePanel={() => {
        setClosed(true);
        args.onClosePanel();
      }}
    />
  );
};

const meta = {
  title: 'Screens/Home',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 2,
    accountName: 'Ada Park',
    home: loaded(HOME),
    filter: 'everyone',
    mineCount: 2,
    spend: { today: '$41.20', limit: '$150' },
    projects: ['payments', 'platform'],
    onProjectChange: fn<HomeScreenProps['onProjectChange']>(),
    selectedKey: SESSIONS.key,
    panel: { summary: SESSIONS, need: SESSIONS_QUESTION },
    onFilterChange: fn<HomeScreenProps['onFilterChange']>(),
    onSelect: fn<HomeScreenProps['onSelect']>(),
    onClosePanel: fn<HomeScreenProps['onClosePanel']>(),
    onOpenRun: fn((key: string) => {
      go(`/runs/${key}`);
    }),
    onAnswer: fn((key: string) => {
      go(`/runs/${key}`);
    }),
    onApprove: fn<HomeScreenProps['onApprove']>(),
    onDeny: fn<HomeScreenProps['onDeny']>(),
    onRetry: fn<HomeScreenProps['onRetry']>(),
    onOpenRuns: fn<HomeScreenProps['onOpenRuns']>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Today, est\./)).toBeVisible();
    const panel = canvas.getByRole('complementary', { name: 'Run details' });
    await expect(
      within(panel).getByText('Which staging database should the migration use?'),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /^Upgrade the payments SDK$/ }));
    await expect(args.onSelect).toHaveBeenCalledWith(PAYMENTS.key);
    await expect(
      await within(panel).findByText('Merge pull request #1182 into main?'),
    ).toBeVisible();
    await userEvent.click(within(panel).getByRole('button', { name: /Approve/ }));
    await expect(args.onApprove).toHaveBeenCalledWith(PAYMENTS.key);
    await userEvent.click(canvas.getByRole('button', { name: /^Move sessions to the new store$/ }));
  },
};

/** The panel opens on what the run needs from you; its details and history wait in their own tabs. */
export const PanelTabs: Story = {
  name: 'Panel tabs',
  play: async ({ canvasElement }) => {
    const panel = within(within(canvasElement).getByRole('complementary', { name: 'Run details' }));
    const shown = () => within(panel.getByRole('tabpanel'));
    await expect(panel.getByRole('tab', { name: 'Needs you' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(shown().queryByText('What happened so far')).toBeNull();
    await userEvent.click(panel.getByRole('tab', { name: 'Details' }));
    await waitFor(() => expect(shown().getByText('$3.12 so far')).toBeVisible());
    await expect(shown().getByText('Est. cost')).toBeVisible();
    await userEvent.click(panel.getByRole('tab', { name: /History/ }));
    await waitFor(() =>
      expect(shown().getByText('Asked which staging database to use')).toBeVisible(),
    );
    await expect(shown().getByText('Keep sessions for 30 days?')).toBeVisible();
    await expect(shown().queryByText('$3.12 so far')).toBeNull();
  },
};

export const Dark: Story = {
  globals: { colorScheme: 'dark' },
};

const costless: HomeData = {
  ...HOME,
  running: HOME.running.map((item) => ({ ...item, end: item.end.split(' · ')[0] ?? '' })),
  finished: { ...HOME.finished, cost: '' },
};
const sessionsWithoutCost = { summary: { ...SESSIONS, cost: undefined }, need: SESSIONS_QUESTION };

export const WithoutCosts: Story = {
  name: 'Without costs, as a person who is no Admin sees them',
  args: {
    home: loaded(costless),
    spend: undefined,
    panel: sessionsWithoutCost,
    panels: { [SESSIONS.key]: sessionsWithoutCost },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText(/Today/)).toBeNull();
    const panel = within(canvas.getByRole('complementary', { name: 'Run details' }));
    await userEvent.click(panel.getByRole('tab', { name: 'Details' }));
    await waitFor(() => expect(panel.getByText('Started by')).toBeVisible());
    await expect(panel.queryByText(/cost/i)).toBeNull();
    await expect(canvasElement).not.toHaveTextContent('$');
  },
};

export const ApprovalKeyboard: Story = {
  name: 'Approval, keyboard',
  args: { selectedKey: undefined, panel: undefined },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.keyboard('j');
    await userEvent.keyboard('j');
    await expect(args.onSelect).toHaveBeenLastCalledWith(PAYMENTS.key);
    const panel = await canvas.findByRole('complementary', { name: 'Run details' });
    await expect(within(panel).getByText('Merge pull request #1182 into main?')).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: /^Upgrade the payments SDK$/ })).toHaveFocus(),
    );
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(args.onApprove).toHaveBeenCalledWith(PAYMENTS.key);
    await userEvent.click(within(panel).getByRole('button', { name: /Deny/ }));
    await expect(args.onDeny).toHaveBeenCalledWith(PAYMENTS.key);
  },
};

export const JustAnswered: Story = {
  name: 'Just answered',
  globals: { colorScheme: 'dark' },
  args: {
    home: loaded(HOME_ANSWERED),
    panel: { summary: SESSIONS_ANSWERED, need: SESSIONS_ANSWER },
  },
};

export const NothingWaiting: Story = {
  name: 'Nothing waiting',
  args: { home: loaded(HOME_NOTHING_WAITING), selectedKey: undefined, panel: undefined },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Nothing needs you' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Open Runs' }));
    await expect(args.onOpenRuns).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: /^Fix the flaky checkout test$/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('R-2490');
  },
};

export const NothingWaitingDark: Story = {
  name: 'Nothing waiting, dark',
  globals: { colorScheme: 'dark' },
  args: { home: loaded(HOME_NOTHING_WAITING), selectedKey: undefined, panel: undefined },
};

export const Loading: Story = {
  globals: { colorScheme: 'dark' },
  args: { home: { state: 'loading' }, selectedKey: undefined, panel: undefined },
};

export const StartedByMeEmpty: Story = {
  name: 'Started by me, empty',
  args: {
    home: loaded(HOME_EMPTY),
    filter: 'mine',
    mineCount: undefined,
    selectedKey: undefined,
    panel: undefined,
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Show everyone' }));
    await expect(args.onFilterChange).toHaveBeenCalledWith('everyone');
  },
};

export const LoadFailed: Story = {
  name: 'Load failed',
  globals: { colorScheme: 'dark' },
  args: {
    home: { state: 'loaded', result: { ok: false, error: 'unavailable' } },
    selectedKey: undefined,
    panel: undefined,
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

export const OneProject: Story = {
  name: 'One project',
  args: { project: 'payments', spend: { today: '$41.20' } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'payments' }));
    await userEvent.click(
      await within(document.body).findByRole('menuitemradio', { name: 'All projects' }),
    );
    await expect(args.onProjectChange).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull());
  },
};

export const ViewerReadOnly: Story = {
  name: 'Viewer, read only',
  globals: { colorScheme: 'dark' },
  args: {
    viewer: true,
    mineCount: undefined,
    selectedKey: PAYMENTS.key,
    panel: { summary: PAYMENTS_VIEWER, need: PAYMENTS_APPROVAL },
    panels: { [PAYMENTS.key]: { summary: PAYMENTS_VIEWER, need: PAYMENTS_APPROVAL } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { name: /Home\s*2 wait on you/ })).toBeVisible();
    const panel = canvas.getByRole('complementary', { name: 'Run details' });
    await expect(within(panel).queryByRole('button', { name: /Approve/ })).toBeNull();
    await expect(within(panel).getByText(/Only operators can approve/)).toBeVisible();
  },
};

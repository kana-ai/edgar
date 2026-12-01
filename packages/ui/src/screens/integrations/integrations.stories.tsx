import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  ADD_GITHUB,
  ADD_GITHUB_MISSING,
  ADD_GITHUB_MOUNTED,
  ADD_GITHUB_NO_FILE,
  ADD_NOTHING_LEFT,
  ADD_PICK,
  INTEGRATIONS,
  INTEGRATIONS_CHECKING,
  INTEGRATIONS_MISSING_PERMISSION,
  INTEGRATIONS_NO_WEBHOOK,
  INTEGRATIONS_NONE,
  INTEGRATIONS_RATE_LIMITED,
  INTEGRATIONS_TOKEN_EXPIRED,
  INTEGRATIONS_WITHOUT_SENTRY,
  SETUP_STEPS,
  storyNav,
  UPTIME_FEEDER,
  UPTIME_FEEDER_PAUSED,
  LONG_LOG,
  logScrollsAlone,
} from '#ui/screens/fixtures/index';
import { FeederScreen, type FeederScreenProps } from './feeder/feeder-screen';
import { IntegrationsScreen, type IntegrationsScreenProps } from './integrations-screen';
import { RESTART } from './panels/add-steps';
import type { FeederData, IntegrationsData } from './types';

const loaded = (value: IntegrationsData): IntegrationsScreenProps['integrations'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

/** Keeps the open panel in the story, as the app's router would. */
const Stateful = (args: IntegrationsScreenProps) => {
  const [selectedId, setSelectedId] = useState(args.selectedId);
  const [addition, setAddition] = useState(args.addition);
  return (
    <IntegrationsScreen
      {...args}
      selectedId={selectedId}
      addition={addition}
      onSelect={(id) => {
        setSelectedId(id);
        args.onSelect(id);
      }}
      onAdd={() => {
        setAddition(ADD_PICK);
        args.onAdd();
      }}
      onCancelAdd={() => {
        setAddition(undefined);
        args.onCancelAdd();
      }}
      onPickExtension={(id) => {
        setAddition((shown) =>
          shown === undefined
            ? shown
            : { choices: shown.choices, picked: shown.choices.find((choice) => choice.id === id) },
        );
        args.onPickExtension(id);
      }}
    />
  );
};

const meta = {
  title: 'Screens/Integrations',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    integrations: loaded(INTEGRATIONS),
    setup: SETUP_STEPS,
    onSelect: fn<IntegrationsScreenProps['onSelect']>(),
    onAction: fn<IntegrationsScreenProps['onAction']>(),
    onCheckAll: fn<IntegrationsScreenProps['onCheckAll']>(),
    onAdd: fn<IntegrationsScreenProps['onAdd']>(),
    onCancelAdd: fn<IntegrationsScreenProps['onCancelAdd']>(),
    onPickExtension: fn<IntegrationsScreenProps['onPickExtension']>(),
    onCopy: fn<IntegrationsScreenProps['onCopy']>(),
    onSetupStep: fn<IntegrationsScreenProps['onSetupStep']>(),
    onRetry: fn<IntegrationsScreenProps['onRetry']>(),
    onReconnect: fn<IntegrationsScreenProps['onReconnect']>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

const panelOf = async (canvasElement: HTMLElement, name: string) => {
  const panel = await within(canvasElement).findByRole('complementary', { name });
  /* The panel fades in, so wait for it to arrive. */
  await waitFor(() => expect(panel).toBeVisible());
  return within(panel);
};

const integrationsLink = (canvasElement: HTMLElement) =>
  within(canvasElement).getByRole('link', { name: /^Integrations/ });

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(integrationsLink(canvasElement)).toHaveTextContent(/^Integrations$/);
    await userEvent.click(canvas.getByRole('button', { name: 'Linear' }));
    await expect(args.onSelect).toHaveBeenCalledWith('linear');
    const panel = await panelOf(canvasElement, 'Linear details');
    await expect(panel.getAllByRole('listitem')).toHaveLength(8);
    await expect(panel.getByText('edgar doctor linear')).toBeVisible();
  },
};

/** A phone's window, as Settings draws it. */
const PHONE = {
  layout: 'fullscreen',
  viewport: {
    options: {
      phone: { name: 'Phone, 390', styles: { width: '390px', height: '844px' }, type: 'mobile' },
    },
  },
};

/** Nothing reaches past the window's right edge: the search, the buttons, the filters and every row fit. */
const fitsPhone = async (canvasElement: HTMLElement) => {
  await expect(window.innerWidth).toBe(390);
  const title = within(canvasElement).getByRole('heading', { name: /^Integrations/ });
  const search = within(canvasElement).getByRole('textbox', { name: 'Search integrations' });
  await expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
    search.getBoundingClientRect().left,
  );
  for (const element of canvasElement.querySelectorAll('header *, main button, main input')) {
    const box = element.getBoundingClientRect();
    if (box.width > 0) await expect(Math.round(box.right)).toBeLessThanOrEqual(390);
  }
};

/** On a phone each row keeps its name, status and fix, the time of the last signal gives way, and the header's buttons keep only their icons. */
export const Phone: Story = {
  name: 'Phone, 390',
  args: { nav: storyNav({ collapsed: true }) },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const name = canvas.getByRole('button', { name: 'Linear' });
    await waitFor(() => expect(name.getBoundingClientRect().width).toBeGreaterThan(80));
    await expect(canvas.getByText('Webhook 3m ago')).not.toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Check all' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Add extension' })).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Search integrations' })).toBeVisible();
    await fitsPhone(canvasElement);
  },
};

export const PhoneDark: Story = {
  name: 'Phone, 390, dark, filtered',
  args: { nav: storyNav({ collapsed: true }) },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' }, colorScheme: 'dark' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search integrations' }), 'git');
    await expect(canvas.getByRole('button', { name: 'GitHub · acme/api' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Linear' })).toBeNull();
    await fitsPhone(canvasElement);
  },
};

/** Typing narrows the rows to names and lines that hold the words; the cross clears it. */
export const Search: Story = {
  name: 'Search',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const search = canvas.getByRole('textbox', { name: 'Search integrations' });
    await userEvent.type(search, 'slack');
    await expect(canvas.getByRole('button', { name: 'Slack' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Linear' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^Model keys/ })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }));
    await expect(search).toHaveValue('');
    await expect(canvas.getByRole('button', { name: 'Linear' })).toBeVisible();
  },
};

/** The Kind and Status pills narrow the list, Clear filters brings every row back, and the tally counts every extension. */
export const Filters: Story = {
  name: 'Filters: kind and status',
  args: { integrations: loaded(INTEGRATIONS_TOKEN_EXPIRED) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await expect(canvas.getByText(/extensions · 1 needs a look$/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /^Status/ }));
    await userEvent.click(await body.findByRole('combobox', { name: 'Status' }));
    await userEvent.click(await body.findByRole('option', { name: 'Check failed · 1' }));
    await userEvent.click(body.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body.queryByRole('button', { name: 'Apply' })).toBeNull());
    await expect(canvas.getByRole('button', { name: 'Linear' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Slack' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await userEvent.click(canvas.getByRole('button', { name: /^Kind/ }));
    await userEvent.click(await body.findByRole('combobox', { name: 'Kind' }));
    await userEvent.click(await body.findByRole('option', { name: /^Channels · / }));
    await userEvent.click(body.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(body.queryByRole('button', { name: 'Apply' })).toBeNull());
    await expect(canvas.getByRole('button', { name: 'Slack' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Linear' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(canvas.getByRole('button', { name: 'Linear' })).toBeVisible();
  },
};

/** Nothing matches: the sieve, what narrowed it, and one way back to every extension. */
export const NoMatch: Story = {
  name: 'No match, dark',
  globals: { colorScheme: 'dark' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search integrations' }), 'zzz');
    await expect(canvas.getByRole('heading', { name: 'No extension matches “zzz”' })).toBeVisible();
    await expect(
      canvas.getByRole('img', { name: 'A sieve with nothing caught in it' }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Show every extension' }));
    await expect(canvas.getByRole('button', { name: 'Linear' })).toBeVisible();
  },
};

/** An extension's details on a phone cover the page instead of running past the screen's edge. */
export const PhoneDetails: Story = {
  name: 'Phone, details open, 375',
  args: { nav: storyNav({ collapsed: true }), selectedId: 'linear' },
  decorators: [
    (Story) => (
      <div data-frame="" style={{ width: 375, height: 812 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const frame = canvasElement.querySelector('[data-frame]')?.getBoundingClientRect();
    const panel = within(canvasElement).getByRole('complementary', { name: 'Linear details' });
    await expect(frame).toBeDefined();
    /* Waits out the panel's slide in, which starts it a few pixels to the right. */
    await waitFor(async () => {
      const box = panel.getBoundingClientRect();
      await expect(box.left).toBeGreaterThanOrEqual(frame?.left ?? Number.NaN);
      await expect(box.right).toBeLessThanOrEqual(frame?.right ?? Number.NaN);
      await expect(box.width).toBeGreaterThan(280);
    });
  },
};

export const AllHealthyDark: Story = {
  name: 'All healthy, dark',
  globals: { colorScheme: 'dark' },
  args: { selectedId: 'linear' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: /^More for/ })).toBeNull();
    await expect(canvas.queryByRole('switch')).toBeNull();
    await panelOf(canvasElement, 'Linear details');
    await userEvent.keyboard('{Escape}');
    await expect(args.onSelect).toHaveBeenLastCalledWith(undefined);
    await waitFor(() =>
      expect(canvas.queryByRole('complementary', { name: 'Linear details' })).toBeNull(),
    );
    const keys = canvas.getByRole('button', { name: /Model keys/ });
    await userEvent.click(keys);
    await expect(canvas.queryByRole('button', { name: 'Anthropic' })).toBeNull();
    await userEvent.click(keys);
    await expect(canvas.getByRole('button', { name: 'Anthropic' })).toBeVisible();
  },
};

export const TokenExpired: Story = {
  name: 'Needs attention: token expired',
  args: { integrations: loaded(INTEGRATIONS_TOKEN_EXPIRED), selectedId: 'linear' },
  play: async ({ args, canvasElement }) => {
    await expect(integrationsLink(canvasElement)).toHaveTextContent('1');
    const panel = await panelOf(canvasElement, 'Linear details');
    await expect(panel.getByText('401 Unauthorized from api.linear.app')).toBeVisible();
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Copy the fix' }));
    await userEvent.click(panel.getByRole('button', { name: 'Copy edgar doctor linear' }));
    await expect(args.onAction).toHaveBeenCalledTimes(2);
    await expect(args.onAction).toHaveBeenLastCalledWith('linear', 'copy edgar doctor linear');
  },
};

export const Checking: Story = {
  globals: { colorScheme: 'dark' },
  args: { integrations: loaded(INTEGRATIONS_CHECKING), selectedId: 'linear' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Check all' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  },
};

export const NoWebhook: Story = {
  name: 'No webhook for 2 hours',
  args: { integrations: loaded(INTEGRATIONS_NO_WEBHOOK), selectedId: 'api' },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'GitHub · acme/api details');
    await userEvent.click(panel.getByRole('button', { name: 'Copy edgar doctor api' }));
    await expect(args.onAction).toHaveBeenCalledWith('api', 'copy edgar doctor api');
  },
};

export const MissingPermission: Story = {
  name: 'Missing permission',
  globals: { colorScheme: 'dark' },
  args: { integrations: loaded(INTEGRATIONS_MISSING_PERMISSION), selectedId: 'web' },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'GitHub · acme/web details');
    await userEvent.click(panel.getByRole('button', { name: 'Copy edgar doctor web' }));
    await expect(args.onAction).toHaveBeenCalledWith('web', 'copy edgar doctor web');
  },
};

export const RateLimited: Story = {
  name: 'Rate limited',
  args: { integrations: loaded(INTEGRATIONS_RATE_LIMITED), selectedId: 'api' },
  play: async ({ canvasElement }) => {
    await expect(integrationsLink(canvasElement)).toHaveTextContent(/^Integrations$/);
    const panel = await panelOf(canvasElement, 'GitHub · acme/api details');
    await expect(panel.getByText('Rate limited')).toBeVisible();
    await expect(panel.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Close details',
    ]);
  },
};

const shownFeeder = (value: FeederData): FeederScreenProps['feeder'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

const feederProps = (): Omit<FeederScreenProps, 'feeder'> => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  confirmingPause: false,
  onConfirmingPauseChange: fn<FeederScreenProps['onConfirmingPauseChange']>(),
  onSelectItem: fn<FeederScreenProps['onSelectItem']>(),
  onPause: fn<FeederScreenProps['onPause']>(),
  onResume: fn<FeederScreenProps['onResume']>(),
  onOpenRun: fn<FeederScreenProps['onOpenRun']>(),
  onPageChange: fn<FeederScreenProps['onPageChange']>(),
  onPageSizeChange: fn<FeederScreenProps['onPageSizeChange']>(),
  onProjectChange: fn<FeederScreenProps['onProjectChange']>(),
  onRetry: fn<FeederScreenProps['onRetry']>(),
});

/** Keeps the open item and the pause dialog in the story. */
const FeederStateful = (props: FeederScreenProps) => {
  const [selectedItemId, setSelectedItemId] = useState(props.selectedItemId);
  const [confirming, setConfirming] = useState(props.confirmingPause);
  return (
    <FeederScreen
      {...props}
      selectedItemId={selectedItemId}
      onSelectItem={(id) => {
        setSelectedItemId(id);
        props.onSelectItem(id);
      }}
      confirmingPause={confirming}
      onConfirmingPauseChange={(open) => {
        setConfirming(open);
        props.onConfirmingPauseChange(open);
      }}
    />
  );
};

const feeder = { ...feederProps(), feeder: shownFeeder(UPTIME_FEEDER) };
/** A feeder's items and what came of each; an item opens with its text and its run, the switch pauses it with a reason, and the pager asks for another page or size. */
export const Feeder: Story = {
  name: 'A feeder and what came of its items',
  render: () => <FeederStateful {...feeder} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('11–15 of 15 items')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Previous page' }));
    await expect(feeder.onPageChange).toHaveBeenCalledWith(1);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Rows per page' }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('option', { name: '50' }),
    );
    await expect(feeder.onPageSizeChange).toHaveBeenCalledWith(50);
    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).queryByRole('listbox')).toBeNull(),
    );
    await userEvent.click(canvas.getByRole('button', { name: /^api\.acme\.dev is down/ }));
    await expect(feeder.onSelectItem).toHaveBeenCalledWith('item-api');
    const panel = await panelOf(canvasElement, 'Item details');
    await expect(panel.getByText(/stopped answering at 10:19/)).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Open run' }));
    await expect(feeder.onOpenRun).toHaveBeenCalledWith('0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50');
    const body = within(canvasElement.ownerDocument.body);
    const toggle = canvas.getByRole('switch', { name: 'Take new items from uptimerobot' });
    await userEvent.click(toggle);
    await body.findByRole('alertdialog', { name: 'Pause the uptimerobot feeder?' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('alertdialog')).toBeNull());
    await expect(canvas.getByRole('complementary', { name: 'Item details' })).toBeVisible();
    await userEvent.click(toggle);
    const dialog = await body.findByRole('alertdialog', { name: 'Pause the uptimerobot feeder?' });
    await waitFor(() =>
      expect(within(dialog).getByText('edgar feeds pause acme uptimerobot')).toBeVisible(),
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Why (optional)' }),
      '  Load test  ',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause feeder' }));
    await expect(feeder.onPause).toHaveBeenCalledWith('Load test');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

const closedItem = {
  ...feederProps(),
  feeder: shownFeeder(UPTIME_FEEDER),
  selectedItemId: 'item-cdn',
};
/** An item that started no run has no Open run button; Escape first leaves its log's full screen, then closes its panel. */
export const FeederItemWithoutRun: Story = {
  name: 'An item with no run',
  globals: { colorScheme: 'dark' },
  render: () => <FeederStateful {...closedItem} />,
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Item details');
    await expect(panel.getByText(/back at 08:14/)).toBeVisible();
    await expect(panel.queryByRole('button', { name: 'Open run' })).toBeNull();
    await userEvent.click(panel.getByRole('button', { name: 'Full screen' }));
    await expect(panel.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(panel.getByRole('button', { name: 'Full screen' })).toBeVisible();
    await expect(
      within(canvasElement).getByRole('complementary', { name: 'Item details' }),
    ).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(
        within(canvasElement).queryByRole('complementary', { name: 'Item details' }),
      ).toBeNull(),
    );
  },
};

const empty = {
  ...feederProps(),
  feeder: shownFeeder({
    ...UPTIME_FEEDER,
    tiles: UPTIME_FEEDER.tiles.map((tile) => ({ ...tile, value: '0' })),
    items: [],
    details: {},
    page: { index: 1, size: 10, total: 0 },
  }),
};
/** A feeder that has read nothing yet draws its empty figure in place of the table, with no pager. */
export const FeederEmpty: Story = {
  name: 'Feeder with nothing yet',
  render: () => <FeederStateful {...empty} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Nothing came in yet')).toBeVisible();
    await expect(canvas.getByRole('img', { name: 'An empty basket' })).toBeVisible();
    await expect(canvas.queryByRole('table')).toBeNull();
    await expect(canvas.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  },
};

const loadingFeeder = { ...feederProps(), feeder: { state: 'loading' } as const };
/** A feeder while it loads draws its own skeleton under the Integrations crumb. */
export const FeederLoading: Story = {
  name: 'Feeder loading',
  render: () => <FeederStateful {...loadingFeeder} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status', { name: 'Loading the feeder' })).toBeVisible();
    await expect(canvas.queryByRole('switch')).toBeNull();
  },
};

const failedFeeder = {
  ...feederProps(),
  feeder: { state: 'loaded', result: { ok: false, error: 'unavailable' } } as const,
};
/** A feeder the server did not answer for offers Retry. */
export const FeederFailed: Story = {
  name: 'Feeder did not load',
  globals: { colorScheme: 'dark' },
  render: () => <FeederStateful {...failedFeeder} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('The feeder didn’t load')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(failedFeeder.onRetry).toHaveBeenCalledOnce();
  },
};

const paused = { ...feederProps(), feeder: shownFeeder(UPTIME_FEEDER_PAUSED) };
/** A paused feeder says who paused it, when and why; Resume and the switch turn it on, and a mount that feeds two projects offers the other. */
export const FeederPaused: Story = {
  name: 'Feeder paused',
  globals: { colorScheme: 'dark' },
  render: () => <FeederStateful {...paused} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Paused by Ada Park at 10:22/)).toBeVisible();
    const toggle = canvas.getByRole('switch', { name: 'Take new items from uptimerobot' });
    await expect(toggle).not.toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Resume' }));
    await userEvent.click(toggle);
    await expect(paused.onResume).toHaveBeenCalledTimes(2);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Project' }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'billing' }),
    );
    await expect(paused.onProjectChange).toHaveBeenCalledWith('billing');
    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).queryByRole('listbox')).toBeNull(),
    );
  },
};

const phoneFeeder = {
  ...feederProps(),
  nav: storyNav({ collapsed: true }),
  feeder: shownFeeder(UPTIME_FEEDER),
};
const longItem = {
  ...phoneFeeder,
  selectedItemId: 'item-api',
  feeder: shownFeeder({
    ...UPTIME_FEEDER,
    details: {
      'item-api': {
        sub: 'acme · incidents · came in 10:21',
        properties: [{ label: 'Came in', value: '10:21' }],
        text: LONG_LOG,
        time: '10:21',
        runId: '0193a4f2-5b7e-7c41-9a6d-2f8e1c3b4a50',
      },
    },
  }),
};
/** On a phone an open item's long log scrolls on its own: the panel stays put and nothing scrolls sideways. */
export const FeederPhoneLog: Story = {
  name: 'Feeder, phone, 390, a long log open',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  render: () => <FeederStateful {...longItem} />,
  play: async ({ canvasElement }) => {
    await logScrollsAlone(canvasElement, 'Item details');
  },
};

const failingSilent = {
  ...feederProps(),
  selectedItemId: 'item-cdn',
  feeder: shownFeeder({
    ...UPTIME_FEEDER,
    meta: 'project `acme` · read 2 hours ago · last 3 reads failed (`timeout`)',
    details: {
      'item-cdn': {
        sub: 'acme · incidents · came in Nov 28',
        properties: [{ label: 'Came in', value: 'Nov 28, 08:12' }],
        text: '',
        time: '08:12',
      },
    },
  }),
};
/** A feeder whose reads fail says so, and an item that said nothing opens with no log. */
export const FeederFailingSilent: Story = {
  name: 'Feeder failing to read, an item that said nothing',
  render: () => <FeederStateful {...failingSilent} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/last 3 reads failed/)).toBeVisible();
    const panel = await panelOf(canvasElement, 'Item details');
    await expect(panel.getByText('Nov 28, 08:12')).toBeVisible();
    await expect(panel.queryByRole('log')).toBeNull();
  },
};

/** On a phone the header keeps the switch without its words, the table keeps each item and what came of it, and nothing runs past the screen. */
export const FeederPhone: Story = {
  name: 'Feeder, phone, 390',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  render: () => <FeederStateful {...phoneFeeder} />,
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(390);
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('switch', { name: 'Take new items from uptimerobot' }),
    ).toBeVisible();
    await expect(canvas.getByRole('button', { name: /^api\.acme\.dev is down/ })).toBeVisible();
    await expect(canvas.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Item',
      'What came of it',
    ]);
    for (const element of canvasElement.querySelectorAll('header *, main button, main input')) {
      const box = element.getBoundingClientRect();
      if (box.width > 0) await expect(Math.round(box.right)).toBeLessThanOrEqual(390);
    }
  },
};

export const FirstRun: Story = {
  name: 'First-run setup',
  args: { integrations: loaded(INTEGRATIONS_NONE), waitingCount: 0 },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Add extension' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Connect Linear' }));
    await expect(args.onSetupStep).toHaveBeenCalledWith('linear');
  },
};

export const AddExtension: Story = {
  name: 'Add an extension, pick one',
  globals: { colorScheme: 'dark' },
  args: { integrations: loaded(INTEGRATIONS_WITHOUT_SENTRY) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Add extension' }));
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.queryByRole('region', { name: '1. Add it to edgar.config.ts' })).toBeNull();
    await expect(panel.queryByRole('textbox')).toBeNull();
    await userEvent.click(panel.getByRole('combobox', { name: 'Extension' }));
    await userEvent.click(await within(document.body).findByRole('option', { name: /github/ }));
    await expect(args.onPickExtension).toHaveBeenCalledWith('github');
    await expect(await panel.findByText('github(),')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(args.onCancelAdd).toHaveBeenCalledOnce();
  },
};

export const AddPicked: Story = {
  name: 'Add an extension, the change to edgar.config.ts',
  args: { integrations: loaded(INTEGRATIONS_WITHOUT_SENTRY), addition: ADD_GITHUB },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.getByText('+2')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Copy import' }));
    await expect(args.onCopy).toHaveBeenCalledWith(
      "import { github } from '@edgar/extension-github';",
    );
    await userEvent.click(panel.getByRole('button', { name: 'Copy call' }));
    await expect(args.onCopy).toHaveBeenCalledWith('github(),');
    await expect(panel.getByText('GITHUB_TOKEN')).toBeVisible();
    await expect(panel.getByText('Not checked yet')).toBeVisible();
    await expect(panel.getByText(/github\(\) needs options/)).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Copy' }));
    await expect(args.onCopy).toHaveBeenCalledWith(RESTART);
    await userEvent.click(panel.getByRole('button', { name: 'Check' }));
    await expect(args.onCheckAll).toHaveBeenCalledOnce();
  },
};

export const AddWithoutFile: Story = {
  name: 'Add an extension, edgar.config.ts unreadable',
  args: { integrations: loaded(INTEGRATIONS_WITHOUT_SENTRY), addition: ADD_GITHUB_NO_FILE },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.getByText(/cannot read edgar\.config\.ts/)).toBeVisible();
    await expect(panel.queryByText('+2')).toBeNull();
    await expect(panel.getByText(/github\(\),/)).toBeVisible();
  },
};

export const AddNothingLeft: Story = {
  name: 'Add an extension, nothing left to add',
  args: { integrations: loaded(INTEGRATIONS), addition: ADD_NOTHING_LEFT },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.getByText(/Every extension this EDGAR ships is mounted/)).toBeVisible();
    await expect(panel.queryByRole('combobox')).toBeNull();
  },
};

export const AddMounted: Story = {
  name: 'Add an extension, mounted after Check',
  args: { integrations: loaded(INTEGRATIONS), addition: ADD_GITHUB_MOUNTED },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.getByRole('combobox', { name: 'Extension' })).toHaveTextContent('github');
    await expect(panel.getByText('github is mounted')).toBeVisible();
    await expect(panel.getByText('GITHUB_TOKEN is not set')).toBeVisible();
  },
};

export const AddStillMissing: Story = {
  name: 'Add an extension, still missing after Check',
  args: { integrations: loaded(INTEGRATIONS_WITHOUT_SENTRY), addition: ADD_GITHUB_MISSING },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement, 'Add an extension');
    await expect(panel.getByText(/github is not mounted yet/)).toBeVisible();
  },
};

export const ConnectionLost: Story = {
  name: 'Connection lost',
  globals: { colorScheme: 'dark' },
  args: { lostAt: '10:20' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Check all' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry now' }));
    await expect(args.onReconnect).toHaveBeenCalledOnce();
  },
};

export const Loading: Story = {
  args: { integrations: { state: 'loading' } },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading integrations' }),
    ).toBeVisible();
  },
};

export const LoadFailed: Story = {
  name: 'Load failed',
  globals: { colorScheme: 'dark' },
  args: { integrations: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

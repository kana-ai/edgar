import { linkTo } from '@storybook/addon-links';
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
  INTEGRATIONS_VIEWER,
  INTEGRATIONS_WITHOUT_SENTRY,
  SENTRY_ERRORS,
  SENTRY_FEEDER,
  SENTRY_FEEDER_PAUSED,
  SETUP_STEPS,
  storyNav,
} from '#ui/screens/fixtures/index';
import { ErrorsScreen, type ErrorsScreenProps } from './errors-screen';
import { FeederScreen, type FeederScreenProps } from './feeder/feeder-screen';
import { IntegrationsScreen, type IntegrationsScreenProps } from './integrations-screen';
import { RESTART } from './panels/add-steps';
import type { IntegrationsData } from './types';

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
    canManage: true,
    integrations: loaded(INTEGRATIONS),
    setup: SETUP_STEPS,
    onSelect: fn<IntegrationsScreenProps['onSelect']>(),
    onOpenFeeder: fn<IntegrationsScreenProps['onOpenFeeder']>(() => {
      linkTo('Screens/Integrations', 'A feeder and its triage')();
    }),
    onAction: fn<IntegrationsScreenProps['onAction']>(),
    onFeeder: fn<(id: string, on: boolean) => void>(),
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

/** On a phone each row keeps its name, status and fix, and the time of the last signal gives way. */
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
    const name = canvas.getByRole('button', { name: 'Linear' });
    await waitFor(() => expect(name.getBoundingClientRect().width).toBeGreaterThan(80));
    await expect(canvas.getByText('Webhook 3m ago')).not.toBeVisible();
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
    await userEvent.click(canvas.getByRole('button', { name: 'More for GitHub · acme/api' }));
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Check again/ }));
    await expect(args.onAction).toHaveBeenCalledWith('api', 'check');
    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).queryByRole('menu')).toBeNull(),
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
    for (const button of within(canvasElement).getAllByRole('button', { name: 'Reconnect' })) {
      await userEvent.click(button);
    }
    await expect(args.onAction).toHaveBeenCalledTimes(2);
    await expect(args.onAction).toHaveBeenLastCalledWith('linear', 'reconnect');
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
    await expect(canvas.getByText('Checking · 2 of 9 done')).toBeVisible();
  },
};

export const NoWebhook: Story = {
  name: 'No webhook for 2 hours',
  args: { integrations: loaded(INTEGRATIONS_NO_WEBHOOK), selectedId: 'api' },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'GitHub · acme/api details');
    await userEvent.click(panel.getByRole('button', { name: 'Send a test ping' }));
    await expect(args.onAction).toHaveBeenCalledWith('api', 'ping');
  },
};

export const MissingPermission: Story = {
  name: 'Missing permission',
  globals: { colorScheme: 'dark' },
  args: { integrations: loaded(INTEGRATIONS_MISSING_PERMISSION), selectedId: 'web' },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement, 'GitHub · acme/web details');
    await userEvent.click(panel.getByRole('button', { name: 'Open the request in GitHub' }));
    await expect(args.onAction).toHaveBeenCalledWith('web', 'open-request');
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

const feederProps = (): Omit<FeederScreenProps, 'feeder'> => ({
  nav: storyNav(),
  waitingCount: 4,
  accountName: 'Ada Park',
  canManage: true,
  confirmingPause: false,
  onConfirmingPauseChange: fn<FeederScreenProps['onConfirmingPauseChange']>(),
  onSelectItem: fn<FeederScreenProps['onSelectItem']>(),
  onPause: fn<FeederScreenProps['onPause']>(),
  onResume: fn<FeederScreenProps['onResume']>(),
  onChangeDecision: fn<FeederScreenProps['onChangeDecision']>(),
  onOpenRun: fn<FeederScreenProps['onOpenRun']>(),
  onMore: fn<FeederScreenProps['onMore']>(),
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

const feeder = { ...feederProps(), feeder: SENTRY_FEEDER, selectedItemId: 'ACME-API-3F1' };
export const Feeder: Story = {
  name: 'A feeder and its triage',
  globals: { colorScheme: 'dark' },
  render: () => <FeederStateful {...feeder} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('button', { name: /^Timeout calling the billing queue/ }),
    );
    await expect(feeder.onSelectItem).toHaveBeenCalledWith('ACME-API-3E7');
    await userEvent.click(
      canvas.getByRole('button', { name: /TypeError: cannot read “id” of undefined ACME-API-3F1/ }),
    );
    const panel = await panelOf(canvasElement, 'Item details');
    await expect(panel.getByText('PLAT-421, opened by triage')).toBeVisible();
    await userEvent.click(canvas.getByRole('switch', { name: 'Take new items from Sentry' }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog', {
      name: 'Pause the Sentry feeder?',
    });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Why (optional)' }),
      'Load test',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause feeder' }));
    await expect(feeder.onPause).toHaveBeenCalledWith('Load test');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

const confirm = { ...feederProps(), feeder: SENTRY_FEEDER, confirmingPause: true };
export const PauseFeeder: Story = {
  name: 'Pause a feeder, confirm',
  render: () => <FeederStateful {...confirm} />,
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog', {
      name: 'Pause the Sentry feeder?',
    });
    await expect(within(dialog).getByText('edgar feeder pause sentry')).toBeVisible();
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Why (optional)' }),
      'Load test on staging until 11:00',
    );
    await expect(confirm.onPause).not.toHaveBeenCalled();
  },
};

const paused = { ...feederProps(), feeder: SENTRY_FEEDER_PAUSED };
export const FeederPaused: Story = {
  name: 'Feeder paused',
  globals: { colorScheme: 'dark' },
  render: () => <FeederStateful {...paused} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('switch', { name: 'Take new items from Sentry' }),
    ).not.toBeChecked();
    await expect(canvas.getAllByText('Held, paused')).toHaveLength(4);
    await userEvent.click(canvas.getByRole('button', { name: 'Resume' }));
    await expect(paused.onResume).toHaveBeenCalledOnce();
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

const errors = {
  nav: storyNav(),
  onOpenError: fn<ErrorsScreenProps['onOpenError']>(),
  onOpenInSentry: fn<ErrorsScreenProps['onOpenInSentry']>(),
};
export const ExtensionScreen: Story = {
  name: 'A screen an extension adds',
  globals: { colorScheme: 'dark' },
  render: () => (
    <ErrorsScreen {...errors} waitingCount={4} accountName="Ada Park" errors={SENTRY_ERRORS} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { name: /^Errors/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await userEvent.click(canvas.getByRole('button', { name: /Redis connection reset/ }));
    await expect(errors.onOpenError).toHaveBeenCalledWith('ACME-API-3F6');
    await userEvent.click(canvas.getByRole('button', { name: 'Open in Sentry' }));
    await expect(errors.onOpenInSentry).toHaveBeenCalledOnce();
  },
};

export const Viewer: Story = {
  name: 'Viewer, read only',
  args: {
    accountName: 'Theo Grant',
    canManage: false,
    integrations: loaded(INTEGRATIONS_VIEWER),
    selectedId: 'linear',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Add extension' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    for (const toggle of canvas.getAllByRole('switch'))
      await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    const panel = await panelOf(canvasElement, 'Linear details');
    await expect(panel.getByText(/Only an Admin can reconnect/)).toBeVisible();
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

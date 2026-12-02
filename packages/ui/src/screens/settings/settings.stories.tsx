import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { createToastStore, type ToastInput, Toaster } from '#ui/feedback/index';
import type { ConfigChange } from '#ui/screens/config-edit/index';
import {
  AUDIT,
  HOURS_CHANGE,
  HOURS_EFFECT,
  HOURS_SAVED,
  HOURS_SAVING,
  NOTIFICATIONS,
  PER_RUN_REFUSED,
  PREFERENCES,
  SETTINGS,
  SETTINGS_CHECKS,
  SETTINGS_CONFLICT,
  SETTINGS_FILES_ABSENT,
  SETTINGS_KEY_BROKEN,
  SETTINGS_KEY_LIMITED,
  SETTINGS_KEYS_MIXED,
  SETTINGS_KEYS_EMPTY,
  SETTINGS_KEYS_FAILED,
  SETTINGS_OPERATOR,
  SETTINGS_PAUSED,
  SETTINGS_SAVED,
  SETTINGS_TOKENS_EMPTY,
  SETTINGS_VIEWER,
  SETTINGS_WORKSPACE_KEYS_FAILED,
  SETTINGS_WORKSPACE_KEYS_UNSET,
  settingsChange,
  EVERY_MINE,
  QUIET_ROLLED_BACK,
  storyNav,
} from '#ui/screens/fixtures/index';
import type { ConfirmationOutcome } from '#ui/surfaces/index';
import { budgetProblemOf } from './settings-logic';
import type { SettingsScreenProps } from './settings-props';
import { SettingsScreen } from './settings-screen';
import type { MadeToken, SettingsData, SettingsPage, WorkspaceKey } from './types';

const loaded = (value: SettingsData): SettingsScreenProps['settings'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

const WHERE = {
  profile: 'Profile',
  preferences: 'Preferences',
  notifications: 'Notifications',
  general: 'General',
  members: 'Members',
  signin: 'Sign-in',
  models: 'Model access',
  budgets: 'Budgets',
  keys: 'Model keys',
  connections: 'Connections',
  reminders: 'Reminders',
  pause: 'Pause new work',
  files: 'Files',
  audit: 'Audit log',
} as const satisfies Record<SettingsPage, string>;

const saving = (change: ConfigChange): ConfigChange => ({
  ...change,
  state: {
    kind: 'saving',
    steps: [
      { label: '1. Check the new value', mark: 'done', note: 'passed' },
      { label: `2. Write ${change.file}`, mark: 'go' },
      { label: '3. Run edgar doctor', mark: 'todo' },
      { label: '4. Reload settings', mark: 'todo' },
    ],
  },
});

type StoryProps = SettingsScreenProps & {
  toast?: ToastInput | undefined;
  /** What a test of a workspace key finds, as the reloaded page then shows it. */
  tested?: WorkspaceKey['state'] | undefined;
};

/** Keeps the page, the open change and file drafts in the story, as the app would. */
const Stateful = ({ toast, tested = 'active', ...args }: StoryProps) => {
  const [page, setPage] = useState(args.page);
  const [change, setChange] = useState(args.change);
  const [conflict, setConflict] = useState(args.conflict);
  const [settings, setSettings] = useState(args.settings);
  const [preferences, setPreferences] = useState(args.preferences);
  const [store] = useState(() => {
    /* A clock that never moves keeps the toast on screen for as long as the story is open. */
    const s = createToastStore(() => 0);
    if (toast !== undefined) s.show(toast);
    return s;
  });
  return (
    <>
      <SettingsScreen
        {...args}
        page={page}
        change={change}
        conflict={conflict}
        settings={settings}
        preferences={preferences}
        onTheme={(theme) => {
          setPreferences({ ...preferences, theme });
          args.onTheme(theme);
        }}
        onTimeZone={(timeZone) => {
          setPreferences({ ...preferences, timeZone });
          args.onTimeZone(timeZone);
        }}
        onStartPage={(startPage) => {
          setPreferences({ ...preferences, startPage });
          args.onStartPage(startPage);
        }}
        onNotify={(event, channel, on) => {
          if (settings.state === 'loaded' && settings.result.ok) {
            const data = settings.result.value;
            const choices = data.notifications;
            if (choices !== undefined) {
              setSettings(
                loaded({
                  ...data,
                  notifications: {
                    ...choices,
                    when: { ...choices.when, [event]: { ...choices.when[event], [channel]: on } },
                  },
                }),
              );
            }
          }
          args.onNotify?.(event, channel, on);
        }}
        onReviewLevel={(reviewLevel) => {
          if (settings.state === 'loaded' && settings.result.ok) {
            const data = settings.result.value;
            const choices = data.notifications;
            if (choices !== undefined)
              setSettings(loaded({ ...data, notifications: { ...choices, reviewLevel } }));
          }
          args.onReviewLevel?.(reviewLevel);
        }}
        onTestWorkspaceKey={async (variable) => {
          await args.onTestWorkspaceKey(variable);
          if (settings.state !== 'loaded' || !settings.result.ok) return;
          const data = settings.result.value;
          setSettings(
            loaded({
              ...data,
              workspaceKeys: data.workspaceKeys?.map((key) =>
                key.variable === variable ? { ...key, state: tested, checked: '10:15' } : key,
              ),
            }),
          );
        }}
        onPage={(next) => {
          setPage(next);
          args.onPage(next);
        }}
        onEdit={(key, value) => {
          const daily =
            settings.state === 'loaded' && settings.result.ok
              ? settings.result.value.budgets.daily
              : '';
          setChange(
            settingsChange(
              key,
              value,
              WHERE[page],
              { kind: 'editing' },
              key === 'workspace.working_hours' ? HOURS_EFFECT : undefined,
              budgetProblemOf(key, value, daily),
            ),
          );
          args.onEdit(key, value);
        }}
        onSave={() => {
          if (change !== undefined) setChange(saving(change));
          args.onSave();
        }}
        onDiscard={() => {
          setChange(undefined);
          args.onDiscard();
        }}
        onFix={() => {
          setChange(undefined);
          args.onFix();
        }}
        onCloseChange={() => {
          setChange(undefined);
          args.onCloseChange();
        }}
        onKeepEditing={() => {
          setConflict(undefined);
          args.onKeepEditing();
        }}
        onOverwrite={() => {
          setConflict(undefined);
          if (change !== undefined) setChange(saving(change));
          args.onOverwrite();
        }}
        onReloadTheirs={() => {
          setConflict(undefined);
          setChange(undefined);
          args.onReloadTheirs();
        }}
      />
      <Toaster store={store} />
    </>
  );
};

const done = (): ConfirmationOutcome => ({ ok: true });

const MADE_TOKEN = `edgar_pat_${'Q'.repeat(43)}`;

const meta = {
  title: 'Screens/Settings',
  component: Stateful,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    settings: loaded(SETTINGS),
    page: 'general',
    onPage: fn<SettingsScreenProps['onPage']>(),
    onEdit: fn<SettingsScreenProps['onEdit']>(),
    onSave: fn<SettingsScreenProps['onSave']>(),
    onDiscard: fn<SettingsScreenProps['onDiscard']>(),
    onFix: fn<SettingsScreenProps['onFix']>(),
    onCloseChange: fn<SettingsScreenProps['onCloseChange']>(),
    onCopy: fn<SettingsScreenProps['onCopy']>(),
    onKeepEditing: fn<SettingsScreenProps['onKeepEditing']>(),
    onOverwrite: fn<SettingsScreenProps['onOverwrite']>(),
    onReloadTheirs: fn<SettingsScreenProps['onReloadTheirs']>(),
    onRoleChange: fn<SettingsScreenProps['onRoleChange']>(),
    onInvite: fn(done),
    onRemove: fn(done),
    onCancelInvite: fn<SettingsScreenProps['onCancelInvite']>(),
    onTestKey: fn(async (): Promise<void> => undefined),
    onAddKey: fn(done),
    onRemoveKey: fn(done),
    onTestWorkspaceKey: fn(async (): Promise<void> => undefined),
    onPause: fn(async (): Promise<void> => undefined),
    onResume: fn(async (): Promise<void> => undefined),
    onRetry: fn<SettingsScreenProps['onRetry']>(),
    onName: fn(done),
    onLeave: fn(done),
    preferences: PREFERENCES,
    onTheme: fn<SettingsScreenProps['onTheme']>(),
    onTimeZone: fn<SettingsScreenProps['onTimeZone']>(),
    onStartPage: fn<SettingsScreenProps['onStartPage']>(),
    onNotify: fn<NonNullable<SettingsScreenProps['onNotify']>>(),
    onReviewLevel: fn<NonNullable<SettingsScreenProps['onReviewLevel']>>(),
    onChatLink: fn<NonNullable<SettingsScreenProps['onChatLink']>>(),
    onChatUnlink: fn<NonNullable<SettingsScreenProps['onChatUnlink']>>(),
    onEmailTest: fn(async (): Promise<void> => undefined),
    onAudit: fn<NonNullable<SettingsScreenProps['onAudit']>>(),
    onMakeToken: fn(async (): Promise<MadeToken> => ({ ok: true, token: MADE_TOKEN })),
    onRevokeToken: fn(done),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

const panelOf = async (canvasElement: HTMLElement) => {
  const panel = await within(canvasElement).findByRole('complementary', { name: 'Unsaved change' });
  /* The panel fades in, so wait for it to arrive. */
  await waitFor(() => expect(panel).toBeVisible());
  return within(panel);
};

const dialogOf = async (canvasElement: HTMLElement) => {
  const dialog = await body(canvasElement).findByRole('alertdialog');
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
};

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await userEvent.click(canvas.getByRole('combobox', { name: 'Working hours' }));
    await userEvent.click(
      await body(canvasElement).findByRole('option', { name: 'Mon–Fri, 08:30–17:30' }),
    );
    await expect(args.onEdit).toHaveBeenCalledWith(
      'workspace.working_hours',
      'Mon-Fri 08:30-17:30',
    );
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    await expect((await panelOf(canvasElement)).getByText('1 change, not saved')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(args.onDiscard).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        within(canvasElement).queryByRole('complementary', { name: 'Unsaved change' }),
      ).toBeNull(),
    );
    await userEvent.click(canvas.getByRole('button', { name: /^Members/ }));
    await expect(args.onPage).toHaveBeenCalledWith('members');
    await expect(canvas.getByText('4 members · 1 invite')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'General' }));
    await expect(canvas.getByRole('button', { name: 'General' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  },
};

export const GeneralDark: Story = {
  name: 'General, dark',
  globals: { colorScheme: 'dark' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'edgar.toml · edgar.config.ts' }));
    await expect(args.onPage).toHaveBeenCalledWith('files');
    await expect(canvas.getByRole('button', { name: 'View, edgar.toml' })).toBeVisible();
  },
};

/** General as the design board has it: the name people read, the slug, the address and zone, and this deployment. */
export const GeneralBoard: Story = {
  name: 'General, as the board',
  args: { page: 'general' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('Settings for everyone in Acme Robotics.', { exact: false }),
    ).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: 'Name' })).toHaveValue('Acme Robotics');
    await expect(canvas.queryByRole('textbox', { name: 'Slug' })).toBeNull();
    await expect(canvas.getByText('acme', { selector: 'code' })).toBeVisible();
    await expect(canvas.getByText('https://edgar.acme.dev')).toBeVisible();
    await expect(canvas.getByText('Default time zone')).toBeVisible();
    await expect(canvas.getByText('2.14.0')).toBeVisible();
    await expect(canvas.getByText('Google IAP, local CLI')).toBeVisible();
  },
};

/** A phone's window, as the Phone board draws it. */
const PHONE = {
  layout: 'fullscreen',
  viewport: {
    options: {
      phone: { name: 'Phone, 390', styles: { width: '390px', height: '844px' }, type: 'mobile' },
    },
  },
};

export const GeneralPhone: Story = {
  name: 'General, on a phone',
  args: { page: 'general' },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    const picker = canvas.getByRole('combobox', { name: 'Settings section' });
    await expect(picker).toHaveTextContent('Workspace · General');
    const name = canvas.getByRole('textbox', { name: 'Name' });
    await expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await userEvent.click(picker);
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('option', {
        name: 'Workspace · Members',
      }),
    );
    await expect(args.onPage).toHaveBeenCalledWith('members');
    // The accessibility check runs after play; let the picker finish closing first.
    await waitFor(() =>
      expect(within(canvasElement.ownerDocument.body).queryByRole('listbox')).toBeNull(),
    );
  },
};

export const FilesPhone: Story = {
  name: 'Files, on a phone',
  args: { page: 'files' },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'View, edgar.config.ts' }));
    const button = canvas.getByRole('button', { name: 'View names, .env' });
    await expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(
      window.innerWidth,
    );
  },
};

export const Editing: Story = {
  name: 'Editing, change shown first',
  args: { change: HOURS_CHANGE },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('1 change, not saved')).toBeVisible();
    await expect(panel.getByText(HOURS_EFFECT)).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Copy: Same as' }));
    await expect(args.onCopy).toHaveBeenCalledWith(HOURS_CHANGE.command);
    await userEvent.keyboard('{Meta>}s{/Meta}');
    await expect(args.onSave).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(panel.getByRole('button', { name: /Save/ })).toHaveAttribute('aria-busy', 'true'),
    );
  },
};

export const Saving: Story = {
  globals: { colorScheme: 'dark' },
  args: { change: HOURS_SAVING },
  play: async ({ canvasElement }) => {
    const panel = await panelOf(canvasElement);
    await expect(panel.getByRole('button', { name: /Save/ })).toHaveAttribute('aria-busy', 'true');
    await expect(panel.getByRole('button', { name: /Discard/ })).toBeDisabled();
    await expect(panel.getByText('7 of 11')).toBeVisible();
  },
};

export const Saved: Story = {
  args: {
    settings: loaded(SETTINGS_SAVED),
    change: HOURS_SAVED,
    toast: { id: 'saved', kind: 'done', title: 'Saved edgar.toml · 11 of 11 checks passed' },
  },
  play: async ({ args, canvasElement }) => {
    const toast = await body(canvasElement).findByText('Saved edgar.toml · 11 of 11 checks passed');
    await waitFor(() => expect(toast).toBeVisible());
    const panel = await panelOf(canvasElement);
    await userEvent.click(panel.getByRole('button', { name: 'Close' }));
    await expect(args.onCloseChange).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        within(canvasElement).queryByRole('complementary', { name: 'Unsaved change' }),
      ).toBeNull(),
    );
  },
};

export const Refused: Story = {
  globals: { colorScheme: 'dark' },
  args: { page: 'budgets', change: PER_RUN_REFUSED },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('Nothing was written.')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Use $12' }));
    await expect(args.onFix).toHaveBeenCalledTimes(1);
  },
};

export const DoctorFailed: Story = {
  name: 'Doctor failed after writing',
  args: { page: 'reminders', change: QUIET_ROLLED_BACK },
  play: async ({ args, canvasElement }) => {
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('The old file is back.')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: 'Save again' }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

export const ChangedOnDisk: Story = {
  name: 'Changed on disk meanwhile',
  globals: { colorScheme: 'dark' },
  args: { page: 'reminders', change: EVERY_MINE, conflict: SETTINGS_CONFLICT },
  play: async ({ args, canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.getByText('On disk now')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Reload theirs' }));
    await expect(args.onReloadTheirs).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

export const Files: Story = {
  name: 'Files, read only',
  args: { page: 'files' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(
        'The files this deployment reads at start. Shown read-only; change them where EDGAR is deployed.',
      ),
    ).toBeVisible();
    await expect(canvas.queryByRole('textbox')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'View, edgar.toml' }));
    const toml = canvas.getByRole('textbox', { name: 'edgar.toml' });
    await expect(toml).toHaveAttribute('readonly');
    await expect(canvas.getByRole('button', { name: 'Hide, edgar.toml' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await userEvent.click(canvas.getByRole('button', { name: 'View names, .env' }));
    const names = within(canvas.getByRole('list', { name: '.env names' }));
    await expect(names.getByText('EDGAR_DATABASE_URL')).toBeVisible();
    await expect(names.getAllByText('Not set')).toHaveLength(2);
    await expect(canvas.queryByRole('button', { name: /Save|Discard/ })).toBeNull();
  },
};

export const FilesDark: Story = {
  ...Files,
  name: 'Files, read only, dark',
  globals: { colorScheme: 'dark' },
};

export const FilesAbsent: Story = {
  name: 'Files, no edgar.config.ts',
  args: { page: 'files', settings: loaded(SETTINGS_FILES_ABSENT) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Not in this deployment')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'View, edgar.config.ts' })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'View, edgar.toml' })).toBeVisible();
  },
};

export const Reminders: Story = {
  name: 'Reminders, as the workspace has them',
  args: { page: 'reminders' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('switch', { name: 'Remind people' })).toBeChecked();
    await expect(canvas.getByRole('combobox', { name: 'First reminder after' })).toHaveTextContent(
      '1 hour',
    );
    await expect(canvas.getByRole('combobox', { name: 'Then every' })).toHaveTextContent('4 hours');
    await expect(canvas.getByRole('combobox', { name: 'Quiet hours' })).toHaveTextContent(
      '20:00 to 08:00',
    );
    await expect(canvas.getByText('reminders.first_after')).toBeVisible();
    await expect(
      canvas.getByText(/No reminders between these times, in Europe\/Berlin · UTC\+1\./),
    ).toBeVisible();
  },
};

export const SignIn: Story = {
  name: 'Sign-in, methods and who can join',
  args: { page: 'signin' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Sign-in' })).toBeVisible();
    await expect(canvas.getByText('Google IAP')).toBeVisible();
    await expect(canvas.getByText('Local CLI')).toBeVisible();
    await expect(canvas.getAllByText('Working')).toHaveLength(2);
    await expect(
      canvas.getByRole('switch', { name: 'Join without an invitation' }),
    ).not.toBeChecked();
    await expect(canvas.queryByRole('combobox', { name: 'Role for people who join' })).toBeNull();
    await expect(
      canvas.getByRole('combobox', { name: 'Invitations expire after' }),
    ).toHaveTextContent('7 days');
  },
};

export const SignInOpenJoin: Story = {
  name: 'Sign-in, let people join without an invitation',
  globals: { colorScheme: 'dark' },
  args: { page: 'signin' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole('switch', { name: 'Join without an invitation' }),
    );
    await expect(args.onEdit).toHaveBeenLastCalledWith('access.default_role', 'viewer');
  },
};

export const SignInPhone: Story = {
  name: 'Sign-in, on a phone',
  args: { page: 'signin' },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ canvasElement }) => {
    const days = within(canvasElement).getByRole('combobox', { name: 'Invitations expire after' });
    await expect(days.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const RemindersSave: Story = {
  name: 'Reminders, save a new interval',
  globals: { colorScheme: 'dark' },
  args: { page: 'reminders' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('combobox', { name: 'Then every' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: '2 hours' }));
    await expect(args.onEdit).toHaveBeenLastCalledWith('reminders.every', '2h');
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('edgar config set reminders.every "2h"')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: /Save/ }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

export const Members: Story = {
  name: 'Members and roles',
  args: { page: 'members' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Role for Theo Grant' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: /^Operator/ }));
    await expect(args.onRoleChange).toHaveBeenCalledWith('theo', 'operator');
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search members' }), 'lena');
    await expect(canvas.queryByText('Sam Ortiz')).toBeNull();
    await expect(canvas.getByText('Lena Roy')).toBeVisible();
    await userEvent.clear(canvas.getByRole('textbox', { name: 'Search members' }));
    await expect(canvas.queryByRole('heading', { name: 'Roles' })).toBeNull();
  },
};

export const MembersPhone: Story = {
  name: 'Members, on a phone',
  args: { page: 'members' },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The width is measured after the first frame.
    await waitFor(() =>
      expect(canvas.queryByRole('columnheader', { name: 'Last active' })).toBeNull(),
    );
    await expect(canvas.getByText('ada@acme.dev')).toBeVisible();
    const invite = canvas.getByRole('button', { name: 'Invite' });
    await expect(invite.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    const name = canvas.getByText('ada@acme.dev').getBoundingClientRect();
    await expect(name.width).toBeGreaterThan(80);
  },
};

export const MembersByRole: Story = {
  name: 'Members filtered by role, and the invitations',
  args: { page: 'members' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(within(canvas.getByRole('table')).queryByText('noor@acme.dev')).toBeNull();
    await userEvent.click(canvas.getByRole('tab', { name: /^Invitations/ }));
    await expect(canvas.getByRole('textbox', { name: 'Search invitations' })).toBeVisible();
    await expect(within(canvas.getByRole('table')).getByText('noor@acme.dev')).toBeVisible();
    await expect(within(canvas.getByRole('table')).queryByText('Ada Park')).toBeNull();
    await userEvent.click(canvas.getByRole('tab', { name: /^Members/ }));
    await userEvent.click(canvas.getByRole('button', { name: /^Role/ }));
    const panel = body(canvasElement);
    await userEvent.click(await panel.findByRole('combobox', { name: 'Role' }));
    await userEvent.click(await panel.findByRole('option', { name: 'Admin' }));
    await userEvent.click(panel.getByRole('button', { name: 'Apply' }));
    const table = within(canvas.getByRole('table'));
    await waitFor(() => expect(table.queryByText('Sam Ortiz')).toBeNull());
    await expect(table.getByText('Ada Park')).toBeVisible();
    await expect(table.queryByText('Theo Grant')).toBeNull();
  },
};

export const Invite: Story = {
  name: 'Invite people',
  globals: { colorScheme: 'dark' },
  args: { page: 'members', initialDialog: { kind: 'invite' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Email addresses' }),
      'priya@acme.dev, omar@acme.dev',
    );
    await userEvent.click(dialog.getByRole('radio', { name: /^Viewer/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Send 2 invites' }));
    await expect(args.onInvite).toHaveBeenCalledWith(['priya@acme.dev', 'omar@acme.dev'], 'viewer');
  },
};

export const Remove: Story = {
  name: 'Remove a member, confirm',
  args: { page: 'members', initialDialog: { kind: 'remove', memberId: 'lena' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.getByRole('heading', { name: 'Remove Lena Roy?' })).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Remove Lena' }));
    await expect(args.onRemove).toHaveBeenCalledWith('lena');
  },
};

export const OwnRole: Story = {
  name: 'Your own role is not yours to change',
  globals: { colorScheme: 'dark' },
  args: { page: 'members' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('combobox', { name: 'Role for Theo Grant' })).toBeVisible();
    await expect(canvas.queryByRole('combobox', { name: /^Role for Ada Park/ })).toBeNull();
    const own = canvas.getByText('(you)').closest('tr');
    await expect(own === null ? '' : within(own).getByText('Admin').textContent).toBe('Admin');
  },
};

export const Budgets: Story = {
  name: 'Budgets, a run above the daily budget',
  args: { page: 'budgets' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Times use UTC\./)).toBeVisible();
    await expect(canvas.getByText('$84.20')).toBeVisible();
    await expect(canvas.getByText('56% of $150')).toBeVisible();
    const runsOut = canvas
      .getByText('When the daily budget runs out')
      .closest<HTMLElement>('div.relative');
    await expect(runsOut).toHaveTextContent('Pause new work');
    await expect(runsOut === null ? [] : within(runsOut).queryAllByRole('combobox')).toEqual([]);
    const perRun = canvas.getByRole('textbox', { name: 'Per-run budget, US dollars' });
    await userEvent.clear(perRun);
    await userEvent.type(perRun, '400');
    await expect(args.onEdit).toHaveBeenLastCalledWith('limits.run_usd', '400');
    await expect(
      await canvas.findByText(
        "A run's budget can't be more than the daily budget ($150). Lower it, or raise the daily budget first.",
      ),
    ).toBeVisible();
    await expect(perRun).toHaveAttribute('aria-invalid', 'true');
    await expect(
      (await panelOf(canvasElement)).getByRole('button', { name: /Save/ }),
    ).toBeDisabled();
  },
};

export const BudgetsSave: Story = {
  name: 'Budgets, save a new daily budget',
  globals: { colorScheme: 'dark' },
  args: { page: 'budgets' },
  play: async ({ args, canvasElement }) => {
    const daily = within(canvasElement).getByRole('textbox', { name: 'Daily budget, US dollars' });
    await userEvent.clear(daily);
    await userEvent.type(daily, '250');
    await expect(args.onEdit).toHaveBeenLastCalledWith('limits.daily_usd', '250');
    const panel = await panelOf(canvasElement);
    await expect(panel.getByText('edgar config set limits.daily_usd 250')).toBeVisible();
    await userEvent.click(panel.getByRole('button', { name: /Save/ }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

export const Keys: Story = {
  name: 'Model keys, test and remove',
  args: { page: 'keys' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Your keys' })).toBeVisible();
    await expect(
      canvas.getByText(
        'Your subscriptions serve every run of the workspace, yours first. Your API keys pay only for your runs. Only you see them here, Admins included.',
      ),
    ).toBeVisible();
    await expect(canvas.getByText('Subscription · serves every run, yours first')).toBeVisible();
    await expect(canvas.getByText('Works · checked 10:02')).toBeVisible();
    await expect(canvas.getByText('1–2 of 2 keys')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Test: OpenAI API key' }));
    await expect(args.onTestKey).toHaveBeenCalledWith('cred_openai');
    await userEvent.click(canvas.getByRole('button', { name: 'Remove: Claude subscription' }));
    const dialog = await dialogOf(canvasElement);
    await expect(
      dialog.getByRole('heading', { name: 'Remove the Claude subscription?' }),
    ).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Remove key' }));
    await expect(args.onRemoveKey).toHaveBeenCalledWith('cred_anthropic');
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

export const Connections: Story = {
  name: 'Connections, revoke a token',
  args: { page: 'connections' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Your tokens' })).toBeVisible();
    await expect(
      canvas.getByText('Acts with your roles · made Mon · last used 10:02'),
    ).toBeVisible();
    await expect(canvas.getByText('Read only · made Yesterday · never used')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Revoke: review bot' }));
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.getByRole('heading', { name: 'Revoke review bot?' })).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Revoke token' }));
    await expect(args.onRevokeToken).toHaveBeenCalledWith('tok_ci');
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

export const MakeToken: Story = {
  name: 'Connections, make a token and copy it once',
  args: { page: 'connections', initialDialog: { kind: 'makeToken' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(dialog.getByRole('button', { name: 'Make token' }));
    await expect(await dialog.findByText('Give the token a name, like laptop.')).toBeVisible();
    await userEvent.type(dialog.getByLabelText('Name'), 'laptop');
    await userEvent.click(dialog.getByRole('radio', { name: /^Write/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Make token' }));
    await expect(args.onMakeToken).toHaveBeenCalledWith({ name: 'laptop', access: 'write' });
    const shown = await dialogOf(canvasElement);
    await expect(await shown.findByRole('heading', { name: 'Copy your token now' })).toBeVisible();
    const command = `claude mcp add --transport http edgar https://edgar.acme.dev/mcp --header "Authorization: Bearer ${MADE_TOKEN}"`;
    await expect(shown.getByText(command)).toBeVisible();
    await userEvent.click(shown.getByRole('button', { name: 'Copy: Connect Claude Code' }));
    await expect(args.onCopy).toHaveBeenCalledWith(command);
    await userEvent.click(shown.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

export const ConnectionsEmpty: Story = {
  name: 'Connections, none yet and no public address',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'connections',
    settings: loaded(SETTINGS_TOKENS_EMPTY),
    onMakeToken: fn(async (): Promise<MadeToken> => ({ ok: true, token: MADE_TOKEN })),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No tokens yet' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Make a token' }));
    const dialog = await dialogOf(canvasElement);
    await userEvent.type(dialog.getByLabelText('Name'), 'desk');
    await userEvent.click(dialog.getByRole('button', { name: 'Make token' }));
    await expect(
      await dialog.findByText(
        `claude mcp add --transport http edgar <EDGAR address>/mcp --header "Authorization: Bearer ${MADE_TOKEN}"`,
      ),
    ).toBeVisible();
  },
};

export const MakeTokenRefused: Story = {
  name: 'Connections, a Viewer asks for a token that acts',
  args: {
    page: 'connections',
    initialDialog: { kind: 'makeToken' },
    onMakeToken: fn(async (): Promise<MadeToken> => ({
      ok: false,
      message: 'A token that acts needs the Operator or Admin role somewhere.',
    })),
  },
  play: async ({ canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.type(dialog.getByLabelText('Name'), 'laptop');
    await userEvent.click(dialog.getByRole('radio', { name: /^Write/ }));
    await userEvent.click(dialog.getByRole('button', { name: 'Make token' }));
    await expect(await dialog.findByText(/needs the Operator or Admin role/)).toBeVisible();
  },
};

export const KeysEmpty: Story = {
  name: 'Model keys, none yet',
  globals: { colorScheme: 'dark' },
  args: { page: 'keys', settings: loaded(SETTINGS_KEYS_EMPTY) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No model keys yet' })).toBeVisible();
    await expect(canvas.getByRole('img', { name: 'A padlock with no key in it' })).toBeVisible();
    await expect(canvas.getByText(/Your runs use the members’ subscriptions/)).toBeVisible();
    await expect(canvas.getAllByRole('button', { name: 'Add a model key' })).toHaveLength(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Add a model key' }));
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.getByRole('heading', { name: 'Add a model key' })).toBeVisible();
  },
};

export const KeyLimited: Story = {
  name: 'Model keys, limited',
  args: { page: 'keys', settings: loaded(SETTINGS_KEY_LIMITED) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Limited until 16:00')).toBeVisible();
  },
};

export const KeyBroken: Story = {
  name: 'Model keys, refused by the provider',
  globals: { colorScheme: 'dark' },
  args: { page: 'keys', settings: loaded(SETTINGS_KEY_BROKEN) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Refused')).toBeVisible();
    await expect(
      canvas.getByText(
        'OpenAI refused this key. Runs skip it. Add a new key, then remove this one.',
      ),
    ).toBeVisible();
    const again = canvas.getByRole('button', { name: 'Test: OpenAI API key' });
    await userEvent.click(again);
    await expect(args.onTestKey).toHaveBeenCalledWith('cred_openai');
  },
};

export const AddKey: Story = {
  name: 'Model keys, adding',
  args: { page: 'keys', initialDialog: { kind: 'addKey' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(dialog.getByRole('button', { name: 'Check and add' }));
    await expect(await dialog.findByText('Paste the key first.')).toBeVisible();
    await userEvent.click(dialog.getByRole('combobox', { name: 'Provider' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: 'OpenAI' }));
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    await userEvent.click(dialog.getByRole('combobox', { name: 'Kind' }));
    await expect(
      await body(canvasElement).findByRole('option', { name: /^Subscription/ }),
    ).toHaveAttribute('aria-disabled', 'true');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    const field = dialog.getByLabelText('Key');
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toHaveAttribute('autocomplete', 'off');
    await userEvent.type(field, 'sk-test-12345678');
    await expect(dialog.queryByRole('switch', { name: 'Lend to teammates' })).toBeNull();
    await userEvent.click(dialog.getByRole('button', { name: 'Check and add' }));
    await expect(args.onAddKey).toHaveBeenCalledWith({
      provider: 'openai',
      kind: 'api_key',
      value: 'sk-test-12345678',
    });
    await waitFor(() => expect(body(canvasElement).queryByRole('alertdialog')).toBeNull());
  },
};

export const AddKeyRefused: Story = {
  name: 'Model keys, add refused',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'keys',
    initialDialog: { kind: 'addKey' },
    onAddKey: fn((): ConfirmationOutcome => ({
      ok: false,
      message: 'The provider anthropic refused the credential with HTTP 401.',
    })),
  },
  play: async ({ canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    const field = dialog.getByLabelText('Key');
    await userEvent.type(field, 'sk-ant-wrong-key');
    await userEvent.click(dialog.getByRole('button', { name: 'Check and add' }));
    await expect(await dialog.findByText(/refused the credential with HTTP 401/)).toBeVisible();
    await expect(field).toHaveValue('');
  },
};

export const KeysAdmin: Story = {
  name: 'Model keys, an Admin sees only their own, in every state',
  args: { page: 'keys', settings: loaded(SETTINGS_KEYS_MIXED) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getByText('Your account')).toBeVisible();
    await expect(nav.getByText(/^Workspace/)).toBeVisible();
    await expect(nav.getByText('Admin', { exact: true })).toBeVisible();
    for (const [name, state] of [
      ['Claude subscription', 'Works · checked 10:02'],
      ['OpenAI API key', 'Limited until 15:00'],
      ['Anthropic API key', 'Refused'],
      ['OpenAI API key', 'Works · checked Nov 28'],
    ] as const) {
      await expect(canvas.getAllByText(name).length).toBeGreaterThan(0);
      await expect(canvas.getByText(state)).toBeVisible();
    }
    await expect(canvas.getAllByRole('button', { name: /^Test: / })).toHaveLength(4);
    await expect(canvas.getAllByRole('button', { name: /^Remove: / })).toHaveLength(4);
    await expect(canvas.getByText('1–4 of 4 keys')).toBeVisible();
    await expect(canvas.getByText('API key · ends in 4F2a')).toBeVisible();
    await expect(canvas.getByText('Subscription · serves every run, yours first')).toBeVisible();
  },
};

export const KeysViewer: Story = {
  name: 'Model keys, a Viewer adds their own',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'keys',
    pages: ['keys'],
    accountName: 'Theo Grant',
    readOnly: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Model keys',
    ]);
    await expect(nav.getByText('Your account')).toBeVisible();
    await expect(nav.queryByText(/^Workspace/)).toBeNull();
    await expect(canvas.queryByText(/Only Admins can change settings/)).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Add a model key' })).toBeVisible();
  },
};

export const KeysFailed: Story = {
  name: 'Model keys, load failed',
  args: { page: 'keys', settings: loaded(SETTINGS_KEYS_FAILED) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Keys didn’t load' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

/** The Settings nav's pages as it lists them, in order. */
const navPages = (canvasElement: HTMLElement) =>
  within(within(canvasElement).getByRole('navigation', { name: 'Settings' }))
    .getAllByRole('button')
    .map((button) => button.textContent);

export const ModelAccess: Story = {
  name: 'Model access, test a workspace key',
  args: { page: 'models' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Model access' })).toBeVisible();
    await expect(
      canvas.getByText(
        'The keys every run can fall back on. Members’ own keys stay private to them.',
      ),
    ).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Workspace keys' })).toBeVisible();
    await expect(
      canvas.getByText('Read from .env when EDGAR starts. Change them there.'),
    ).toBeVisible();
    await expect(canvas.getByText('CLAUDE_CODE_OAUTH_TOKEN')).toBeVisible();
    await expect(canvas.getByText('OPENAI_API_KEY')).toBeVisible();
    await expect(canvas.getByText('Works · checked 10:02')).toBeVisible();
    await expect(canvas.getAllByText('Not set')).toHaveLength(3);
    await userEvent.click(canvas.getByRole('button', { name: 'Test: Claude subscription' }));
    await expect(args.onTestWorkspaceKey).toHaveBeenCalledWith('CLAUDE_CODE_OAUTH_TOKEN');
    await expect(await canvas.findByText('Works · checked 10:15')).toBeVisible();
  },
};

export const ModelAccessDark: Story = {
  name: 'Model access, dark',
  globals: { colorScheme: 'dark' },
  args: { page: 'models' },
  play: async ({ canvasElement }) => {
    const pages = navPages(canvasElement);
    const members = pages.findIndex((page) => page?.startsWith('Members') === true);
    await expect(pages.slice(members + 1, members + 4)).toEqual([
      'Sign-in',
      'Model access',
      'Budgets',
    ]);
    const nav = within(within(canvasElement).getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getByRole('button', { name: 'Model access' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const help = (variable: string) =>
      within(canvasElement).getByText(variable).parentElement?.textContent;
    await expect(help('CLAUDE_CODE_OAUTH_TOKEN')).toBe('Subscription · CLAUDE_CODE_OAUTH_TOKEN');
    await expect(help('OPENAI_API_KEY')).toBe('API key · OPENAI_API_KEY');
  },
};

export const ModelAccessNotSet: Story = {
  name: 'Model access, no key set',
  args: { page: 'models', settings: loaded(SETTINGS_WORKSPACE_KEYS_UNSET) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByText('Not set')).toHaveLength(4);
    await expect(canvas.queryAllByRole('button', { name: /^Test: / })).toHaveLength(0);
  },
};

export const ModelAccessTestFailed: Story = {
  name: 'Model access, test refused',
  globals: { colorScheme: 'dark' },
  args: { page: 'models', tested: 'broken' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Test: Claude subscription' }));
    await expect(args.onTestWorkspaceKey).toHaveBeenCalledWith('CLAUDE_CODE_OAUTH_TOKEN');
    await expect(await canvas.findByText('Refused')).toBeVisible();
    await expect(
      canvas.getByText('Anthropic refused this key. Change it in .env, then restart EDGAR.'),
    ).toBeVisible();
  },
};

export const ModelAccessFailed: Story = {
  name: 'Model access, load failed',
  args: { page: 'models', settings: loaded(SETTINGS_WORKSPACE_KEYS_FAILED) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Workspace keys didn’t load' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

/** The key caption's line: the row's help, then its key. */
const pauseHelp = (canvasElement: HTMLElement) =>
  within(canvasElement).getByText('pause.enabled').parentElement?.textContent;

const notOnBoard = (canvasElement: HTMLElement) =>
  ['Intake', 'Also from', 'Lately'].map((text) => within(canvasElement).queryByText(text));

export const Pause: Story = {
  name: 'Pause new work',
  args: { page: 'pause', onPause: fn(() => new Promise<void>(() => undefined)) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('Runs already going keep going. New runs wait until you resume.'),
    ).toBeVisible();
    await expect(pauseHelp(canvasElement)).toBe(
      'Switch it on to hold new runs until you switch it off. · pause.enabled',
    );
    await expect(canvas.getByText('Shown to members on Home and Runs.')).toBeVisible();
    await expect(canvas.getByText('(optional)')).toBeVisible();
    await expect(notOnBoard(canvasElement)).toEqual([null, null, null]);
    await userEvent.type(canvas.getByRole('textbox', { name: 'Reason' }), ' Moving the database ');
    const toggle = canvas.getByRole('switch', { name: 'Pause new work' });
    await expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await expect(args.onPause).toHaveBeenCalledWith('Moving the database');
    await expect(toggle).toHaveAttribute('aria-busy', 'true');
    await expect(args.onResume).not.toHaveBeenCalled();
  },
};

export const Paused: Story = {
  name: 'New work paused',
  globals: { colorScheme: 'dark' },
  args: { page: 'pause', settings: loaded(SETTINGS_PAUSED) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: /Pause new work.*paused/ })).toBeVisible();
    await expect(pauseHelp(canvasElement)).toBe(
      'Paused by Ada Park at 14:20. 3 runs are waiting to start. · pause.enabled',
    );
    const reason = canvas.getByRole('textbox', { name: 'Reason' });
    await expect(reason).toHaveValue('Moving the database tonight');
    await expect(reason).toHaveAttribute('readonly');
    await expect(reason).toBeEnabled();
    await expect(canvas.queryByRole('heading', { level: 3 })).toBeNull();
    await expect(notOnBoard(canvasElement)).toEqual([null, null, null]);
    const toggle = canvas.getByRole('switch', { name: 'Pause new work' });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(args.onResume).toHaveBeenCalledTimes(1);
    await expect(args.onPause).not.toHaveBeenCalled();
  },
};

export const Checks: Story = {
  name: 'General, checks to look at',
  args: { page: 'general', settings: loaded(SETTINGS_CHECKS) },
  play: async ({ canvasElement }) => {
    const checks = within(within(canvasElement).getByRole('region', { name: 'Checks' }));
    await expect(checks.getByText('12 to look at')).toBeVisible();
    await userEvent.click(checks.getByRole('button', { name: 'Show 12, Projects' }));
    await expect(checks.getByText('1–10 of 12 lines')).toBeVisible();
    await expect(checks.getByText(/projects\/billing/)).toBeVisible();
    await expect(checks.queryByText(/projects\/admin/)).toBeNull();
    await userEvent.click(checks.getByRole('button', { name: 'Next page' }));
    await expect(checks.getByText('11–12 of 12 lines')).toBeVisible();
    await expect(checks.getByText(/projects\/admin/)).toBeVisible();
    await expect(checks.getByText('6 passed · 2 skipped')).toBeVisible();
    await expect(checks.queryByText(/EDGAR_URL not set/)).toBeNull();
    await userEvent.click(checks.getByRole('button', { name: 'Show 8, Environment' }));
    await expect(checks.getByText('EDGAR_URL not set')).toBeVisible();
    await expect(checks.getByRole('button', { name: 'Hide, Environment' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  },
};

export const Viewer: Story = {
  name: 'Viewer, read only',
  args: {
    page: 'budgets',
    accountName: 'Theo Grant',
    readOnly: true,
    settings: loaded(SETTINGS_VIEWER),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Only Admins can change settings/)).toBeVisible();
    await expect(canvas.queryByRole('textbox')).toBeNull();
    await expect(canvas.getByText('$150')).toBeVisible();
  },
};

export const Loading: Story = {
  globals: { colorScheme: 'dark' },
  args: { settings: { state: 'loading' } },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('status', { name: 'Loading settings' }),
    ).toBeVisible();
  },
};

export const LoadFailed: Story = {
  name: 'Load failed',
  args: { settings: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Settings didn’t load' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const Narrow: Story = {
  name: 'Narrow window, 1180',
  globals: { colorScheme: 'dark' },
  args: { page: 'members' },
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
      expect(canvas.queryByRole('columnheader', { name: 'Added by' })).toBeNull(),
    );
    await expect(canvas.getByRole('columnheader', { name: 'Role' })).toBeVisible();
  },
};

/** The pages an Operator or Viewer has: only their own. */
const OWN_PAGES = ['profile', 'preferences', 'keys'] as const satisfies readonly SettingsPage[];

/** A box's height in pixels, as the board measures it. */
const heightOf = (element: Element): number => Math.round(element.getBoundingClientRect().height);

export const Profile: Story = {
  name: 'Profile, an Operator sees only their own pages',
  args: {
    page: 'profile',
    pages: OWN_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded(SETTINGS_OPERATOR),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Profile',
      'Preferences',
      'Model keys',
    ]);
    await expect(nav.queryByText(/^Workspace/)).toBeNull();
    await expect(nav.getByRole('button', { name: 'Profile' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const title = canvas.getByRole('heading', { level: 2, name: 'Profile' });
    await expect(getComputedStyle(title).fontSize).toBe('22px');
    await expect(getComputedStyle(title).lineHeight).toBe('30px');
    await expect(canvas.getByText('sam.ortiz@acme.dev')).toBeVisible();
    await expect(canvas.getByText('Google')).toBeVisible();
    await expect(canvas.getByText('acme.dev')).toBeVisible();
    const role = canvas.getByText('Operator');
    await expect(heightOf(role)).toBe(20);
    await expect(canvas.getByText(/Operators also answer, approve, stop and retry/)).toBeVisible();
    const row = role.closest('.min-h-15');
    await expect(row === null ? 0 : heightOf(row)).toBe(60);
    await expect(canvas.getByRole('textbox', { name: 'Name' })).toHaveValue('Sam Ortiz');
    await expect(canvas.getByRole('button', { name: 'Leave' })).toBeVisible();
    await userEvent.click(nav.getByRole('button', { name: 'Preferences' }));
    await expect(args.onPage).toHaveBeenCalledWith('preferences');
    await expect(canvas.getByRole('heading', { level: 2, name: 'Preferences' })).toBeVisible();
  },
};

export const Denied: Story = {
  name: 'Denied, an Operator opens Members',
  args: {
    page: 'members',
    pages: OWN_PAGES,
    denied: { page: 'members', admin: 'Ada Park' },
    accountName: 'Sam Ortiz',
    nav: storyNav({ accountDetail: 'Operator' }),
    settings: loaded(SETTINGS_OPERATOR),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.queryByText(/^Workspace/)).toBeNull();
    await expect(nav.queryByRole('button', { current: 'page' })).toBeNull();
    await expect(canvas.getByRole('img', { name: 'A closed padlock' })).toBeVisible();
    await expect(canvas.getByText('Only Admins see Members')).toBeVisible();
    await expect(
      canvas.getByText(
        'Ask Ada Park to change a member’s role or to invite someone. Your own settings are on the left.',
      ),
    ).toBeVisible();
    await expect(canvas.queryByText(/members?$/)).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Go to your profile' }));
    await expect(args.onPage).toHaveBeenCalledWith('profile');
    await expect(canvas.getByRole('heading', { level: 2, name: 'Profile' })).toBeVisible();
    await expect(canvas.queryByText('Only Admins see Members')).toBeNull();
  },
};

export const DeniedGeneral: Story = {
  name: 'Denied, a Viewer opens General, with no Admin to name',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'general',
    pages: OWN_PAGES,
    denied: { page: 'general', admin: 'an Admin' },
    accountName: 'Theo Grant',
    nav: storyNav({ accountDetail: 'Viewer' }),
    settings: loaded(SETTINGS_OPERATOR),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Only Admins see General')).toBeVisible();
    await expect(
      canvas.getByText(
        'Ask an Admin to change a workspace setting. Your own settings are on the left.',
      ),
    ).toBeVisible();
  },
};

export const ProfileName: Story = {
  name: 'Profile, rename yourself and leave',
  args: {
    page: 'profile',
    pages: OWN_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded(SETTINGS_OPERATOR),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const name = canvas.getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('Sam Ortiz');
    await expect(canvas.getByText('Shown on runs you start and answers you give.')).toBeVisible();
    await userEvent.clear(name);
    await userEvent.type(name, '  Sam O.  {Enter}');
    await expect(args.onName).toHaveBeenCalledWith('Sam O.');
    await expect(canvas.getByText('Leave the workspace')).toBeVisible();
    await expect(canvas.getByText('Leave Acme Robotics')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Leave' }));
    const dialog = within(await body(canvasElement).findByRole('alertdialog'));
    await expect(dialog.getByText('Leave Acme Robotics?')).toBeVisible();
    await expect(dialog.getByText(/You lose access when EDGAR next restarts/)).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Leave' }));
    await expect(args.onLeave).toHaveBeenCalledOnce();
  },
};

export const ProfileNameRefused: Story = {
  name: 'Profile, a name the server refuses',
  args: {
    page: 'profile',
    pages: OWN_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded(SETTINGS_OPERATOR),
    onName: fn(() => ({ ok: false, message: 'Use at most 120 characters.' }) as const),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const name = canvas.getByRole('textbox', { name: 'Name' });
    await userEvent.type(name, ' Jr{Enter}');
    await expect(args.onName).toHaveBeenCalledWith('Sam Ortiz Jr');
    await expect(await canvas.findByText('Use at most 120 characters.')).toBeVisible();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await userEvent.clear(name);
    await userEvent.tab();
    await expect(name).toHaveValue('Sam Ortiz');
    await expect(args.onName).toHaveBeenCalledOnce();
  },
};

export const ProfileAdmin: Story = {
  name: 'Profile, an Admin sees the Workspace pages too',
  args: { page: 'profile' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(
      nav
        .getAllByRole('button')
        .slice(0, 5)
        .map((button) => button.textContent),
    ).toEqual(['Profile', 'Preferences', 'Notifications', 'Model keys', 'General']);
    await expect(nav.getByText('Admin', { exact: true })).toBeVisible();
    await expect(canvas.getByText('ada@acme.dev')).toBeVisible();
    await expect(canvas.getByText(/Admins also change settings/)).toBeVisible();
    await expect(canvas.queryByText(/Only Admins can change settings/)).toBeNull();
  },
};

export const ProfileWithoutSignIn: Story = {
  name: 'Profile, nothing signs people in',
  args: {
    page: 'profile',
    pages: OWN_PAGES,
    settings: loaded({ ...SETTINGS, profile: { email: 'theo@acme.dev', role: 'viewer' } }),
    readOnly: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText('Signed in with')).toBeNull();
    await expect(canvas.getByText('The address EDGAR knows you by.')).toBeVisible();
    await expect(canvas.getByText('Viewer')).toBeVisible();
    await expect(canvas.queryByText(/Only Admins can change settings/)).toBeNull();
  },
};

export const Preferences: Story = {
  args: { page: 'preferences', pages: OWN_PAGES, settings: loaded(SETTINGS_OPERATOR) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const theme = within(canvas.getByRole('radiogroup', { name: 'Theme' }));
    await expect(theme.getByRole('radio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(heightOf(theme.getByRole('radio', { name: 'Dark' }))).toBe(26);
    await userEvent.click(theme.getByRole('radio', { name: 'Dark' }));
    await expect(args.onTheme).toHaveBeenCalledWith('dark');
    await expect(theme.getByRole('radio', { name: 'Dark' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const zone = canvas.getByRole('combobox', { name: 'Time zone' });
    await expect(zone).toHaveTextContent('Workspace default · Europe/Berlin');
    await expect(Math.round(zone.getBoundingClientRect().width)).toBe(240);
    await expect(heightOf(zone)).toBe(32);
    await userEvent.click(zone);
    await userEvent.click(await body(canvasElement).findByRole('option', { name: 'Asia/Tokyo' }));
    await expect(args.onTimeZone).toHaveBeenCalledWith('Asia/Tokyo');
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
    await userEvent.click(canvas.getByRole('combobox', { name: 'Start page' }));
    await userEvent.click(await body(canvasElement).findByRole('option', { name: 'Runs' }));
    await expect(args.onStartPage).toHaveBeenCalledWith('runs');
    await waitFor(() => expect(body(canvasElement).queryByRole('listbox')).toBeNull());
  },
};

export const PreferencesDark: Story = {
  name: 'Preferences, dark',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'preferences',
    pages: OWN_PAGES,
    settings: loaded(SETTINGS_OPERATOR),
    preferences: { ...PREFERENCES, theme: 'dark', timeZone: 'Europe/London', startPage: 'chat' },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('radio', { name: 'Dark' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(canvas.getByRole('combobox', { name: 'Time zone' })).toHaveTextContent(
      'Europe/London',
    );
    await expect(canvas.getByRole('combobox', { name: 'Start page' })).toHaveTextContent('Chat');
  },
};

/** Sam's own pages with Notifications listed. */
const NOTIFY_PAGES = [
  'profile',
  'preferences',
  'notifications',
  'keys',
] as const satisfies readonly SettingsPage[];

const SAM_NOTIFYING: SettingsData = { ...SETTINGS_OPERATOR, notifications: NOTIFICATIONS };

export const Notifications: Story = {
  name: 'Notifications, Slack linked',
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    nav: storyNav({ accountDetail: 'Operator' }),
    settings: loaded(SAM_NOTIFYING),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Profile',
      'Preferences',
      'Notifications',
      'Model keys',
    ]);
    await expect(nav.getByRole('button', { name: 'Notifications' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(canvas.getByRole('heading', { level: 2, name: 'Notifications' })).toBeVisible();
    await expect(
      canvas.getByText(
        'What EDGAR tells you, and where. Workspace reminders for waiting runs follow the same choices.',
      ),
    ).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Where' })).toBeVisible();
    await expect(
      canvas.getByText('Direct messages from the EDGAR app, as Sam Ortiz'),
    ).toBeVisible();
    await expect(heightOf(canvas.getByText('Linked'))).toBe(20);
    await expect(canvas.getByText('sam.ortiz@acme.dev, from your sign-in')).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Pull request reviews' })).toBeVisible();
    await expect(
      canvas.getByText(
        'How much EDGAR may do on pull requests you write. You haven’t picked one, so the default applies.',
      ),
    ).toBeVisible();
    const levels = within(canvas.getByRole('radiogroup', { name: 'Pull request reviews' }));
    await expect(
      levels.getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked')),
    ).toEqual(['true', 'false', 'false', 'false']);
    await expect(levels.getByText('Default')).toBeVisible();
    await expect(
      levels.getByText('EDGAR fixes what it finds and pushes, then tells you what it did.'),
    ).toBeVisible();
    await expect(levels.getByText('EDGAR reviews and pushes nothing.')).toBeVisible();
    await userEvent.click(levels.getByText('Review only'));
    await expect(args.onReviewLevel).toHaveBeenCalledWith('review_only');
    await expect(
      canvas.getByText('How much EDGAR may do on pull requests you write.'),
    ).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'When' })).toBeVisible();
    await expect(
      canvas.getByText('Only runs you started or were asked about. Teammates’ runs stay quiet.'),
    ).toBeVisible();
    const table = within(canvas.getByRole('table', { name: 'When EDGAR tells you' }));
    await expect(table.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Event',
      'Slack',
      'Email',
    ]);
    await expect(
      table
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.firstChild?.textContent),
    ).toEqual([
      'A run waits for your answer',
      'A run you started finishes',
      'A run you started fails or stops',
      'A model key of yours is refused or limited',
      'Daily summary at 09:00',
    ]);
    await expect(
      table.getAllByRole('switch').map((toggle) => toggle.getAttribute('aria-checked')),
    ).toEqual(['true', 'false', 'true', 'false', 'true', 'true', 'false', 'true', 'false', 'true']);
    const waitingByEmail = table.getByRole('switch', {
      name: 'Email: A run waits for your answer',
    });
    await userEvent.click(waitingByEmail);
    await expect(args.onNotify).toHaveBeenCalledWith('waiting', 'email', true);
    await expect(waitingByEmail).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(table.getByRole('switch', { name: 'Slack: Daily summary at 09:00' }));
    await expect(args.onNotify).toHaveBeenLastCalledWith('dailySummary', 'chat', true);
    await userEvent.click(canvas.getByRole('button', { name: 'Unlink' }));
    await expect(args.onChatUnlink).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Send a test' }));
    await expect(args.onEmailTest).toHaveBeenCalledTimes(1);
    await expect(canvas.queryByRole('button', { name: 'Link' })).toBeNull();
  },
};

/** A person who picked Ask me about blockers: that level is chosen, and the line about the default is gone. */
export const NotificationsReviewLevelChosen: Story = {
  name: 'Notifications, review level chosen',
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded({
      ...SAM_NOTIFYING,
      notifications: { ...NOTIFICATIONS, reviewLevel: 'ask_blockers' },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const levels = within(canvas.getByRole('radiogroup', { name: 'Pull request reviews' }));
    await expect(levels.getByRole('radio', { checked: true })).toBe(
      levels.getAllByRole('radio')[1],
    );
    await expect(
      levels.getByText('EDGAR fixes the rest and asks you before it touches a blocker.'),
    ).toBeVisible();
    await expect(canvas.queryByText(/You haven’t picked one/)).toBeNull();
  },
};

export const NotificationsUnlinked: Story = {
  name: 'Notifications, Slack not linked',
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded({
      ...SAM_NOTIFYING,
      notifications: { ...NOTIFICATIONS, chat: { linked: false } },
    }),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText('Linked')).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Unlink' })).toBeNull();
    await expect(
      canvas.getByText('Direct messages from the EDGAR app, once you link your Slack account'),
    ).toBeVisible();
    await expect(
      canvas.getAllByRole('switch').map((toggle) => toggle.getAttribute('aria-disabled')),
    ).toEqual(['true', null, 'true', null, 'true', null, 'true', null, 'true', null]);
    await userEvent.click(canvas.getByRole('button', { name: 'Link' }));
    await expect(args.onChatLink).toHaveBeenCalledTimes(1);
  },
};

/** The chat row takes its name from the mounted chat extension: another service shows its own name and a chat bubble. */
export const NotificationsOtherChat: Story = {
  name: 'Notifications, another chat service',
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded({
      ...SAM_NOTIFYING,
      notifications: { ...NOTIFICATIONS, chat: { linked: false }, chatService: 'Teamchat' },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText('Direct messages from the EDGAR app, once you link your Teamchat account'),
    ).toBeVisible();
    const table = within(canvas.getByRole('table', { name: 'When EDGAR tells you' }));
    await expect(table.getByRole('columnheader', { name: 'Teamchat' })).toBeVisible();
    await expect(canvas.queryByText('Slack')).toBeNull();
  },
};

export const NotificationsDark: Story = {
  name: 'Notifications, dark',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded(SAM_NOTIFYING),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { level: 2, name: 'Notifications' })).toBeVisible();
    await expect(canvas.getByText('Linked')).toBeVisible();
  },
};

export const NotificationsFailed: Story = {
  name: 'Notifications, load failed',
  args: {
    page: 'notifications',
    pages: NOTIFY_PAGES,
    accountName: 'Sam Ortiz',
    settings: loaded(SETTINGS_OPERATOR),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Notifications didn’t load' })).toBeVisible();
    await expect(canvas.queryByRole('switch')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

/** Audit log as the board has it: the last 30 days, ten changes a page, one opened to show before, after and from. */
export const AuditBoard: Story = {
  name: 'Audit log, as the board',
  args: { page: 'audit' },
  decorators: [
    (Story) => (
      <div style={{ width: 1280 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = within(canvas.getByRole('navigation', { name: 'Settings' }));
    await expect(nav.getAllByRole('button').at(-1)).toHaveTextContent('Audit log');
    await expect(canvas.getByRole('heading', { level: 2, name: 'Audit log' })).toBeVisible();
    await expect(
      canvas.getByText(
        'Every change to settings, members and invitations, by whom, from the web or the CLI. Members’ own keys and preferences are not logged here.',
      ),
    ).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Person' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Kind' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: /^Date/ })).toHaveTextContent(
      'DateLast 30 days',
    );
    await expect(canvas.getByRole('button', { name: 'Clear filters' })).toBeVisible();
    await expect(canvas.getAllByText('184 changes')).toHaveLength(2);
    const table = within(canvas.getByRole('table', { name: 'Changes' }));
    await expect(
      table
        .getAllByRole('columnheader')
        .map((th) => th.textContent)
        .slice(0, 4),
    ).toEqual(['When', 'Who', 'Change', 'Kind']);
    await expect(table.getByText('Changed the per-run budget')).toBeVisible();
    await expect(table.getByText('limits.run_usd · 25 → 40')).toBeVisible();
    await expect(table.getByText('Workspace key')).toBeVisible();
    await expect(table.getAllByText('edgar CLI')).toHaveLength(2);
    const opener = table.getAllByRole('button', { name: 'Show details' })[2];
    if (opener === undefined) throw new Error('the third change has no Show details');
    await userEvent.click(opener);
    await expect(table.getByRole('button', { name: 'Hide details' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(table.getByText('the web, Ada Park')).toBeVisible();
    await expect(canvas.getByText('1–10 of 184 changes')).toBeVisible();
    await expect(canvas.getByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('10');
    await userEvent.click(canvas.getByRole('button', { name: 'Page 2' }));
    await expect(args.onAudit).toHaveBeenLastCalledWith({ since: 'month', page: 2, size: 10 });
    await userEvent.click(canvas.getByRole('button', { name: 'Kind' }));
    const panel = body(canvasElement);
    await userEvent.click(await panel.findByRole('combobox', { name: 'Kind' }));
    await userEvent.click(await panel.findByRole('option', { name: 'Setting' }));
    await userEvent.click(panel.getByRole('button', { name: 'Apply' }));
    await expect(args.onAudit).toHaveBeenLastCalledWith({
      since: 'month',
      kind: 'setting',
      page: 1,
      size: 10,
    });
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }));
    await expect(args.onAudit).toHaveBeenLastCalledWith({
      since: undefined,
      kind: undefined,
      person: undefined,
      page: 1,
      size: 10,
    });
  },
};

export const AuditEmpty: Story = {
  name: 'Audit log, nothing yet',
  globals: { colorScheme: 'dark' },
  args: {
    page: 'audit',
    settings: loaded({
      ...SETTINGS,
      audit: { ...AUDIT, rows: [], count: 0, query: { page: 1, size: 10 } },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No changes yet' })).toBeVisible();
    await expect(canvas.queryByRole('table')).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    await expect(canvas.getAllByText('0 changes')).toHaveLength(2);
  },
};

export const AuditPhone: Story = {
  name: 'Audit log, on a phone',
  args: { page: 'audit' },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('combobox', { name: 'Settings section' })).toHaveTextContent(
      'Workspace · Audit log',
    );
    const table = canvas.getByRole('table', { name: 'Changes' });
    /* The phone's window applies after the first paint, so wait for the table to narrow. */
    await waitFor(() =>
      expect(within(table).queryByRole('columnheader', { name: 'Who' })).toBeNull(),
    );
    await expect(within(table).queryByRole('columnheader', { name: 'Kind' })).toBeNull();
    await expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    await expect(canvasElement.ownerDocument.documentElement.scrollWidth).toBeLessThanOrEqual(
      window.innerWidth,
    );
    const [opener] = within(table).getAllByRole('button', { name: 'Show details' });
    if (opener === undefined) throw new Error('the first change has no Show details');
    await userEvent.click(opener);
    await expect(within(table).getByText('the web, Ada Park')).toBeVisible();
  },
};

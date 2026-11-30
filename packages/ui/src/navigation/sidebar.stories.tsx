import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  Rocket01Icon,
  Settings01Icon,
} from '#ui/icon/index';
import type { NavGroup } from './nav-group';
import { Sidebar, type SidebarProps } from './sidebar';

const GROUPS: readonly NavGroup[] = [
  {
    label: 'Main',
    hideLabel: true,
    items: [
      {
        id: 'home',
        label: 'Home',
        href: '#home',
        icon: Home01Icon,
        count: { value: 4, meaning: 'waiting on you' },
      },
      { id: 'runs', label: 'Runs', href: '#runs', icon: PlayListIcon },
      { id: 'chat', label: 'Chat', href: '#chat', icon: BubbleChatIcon },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { id: 'usage', label: 'Usage', href: '#usage', icon: Analytics01Icon },
      { id: 'settings', label: 'Settings', href: '#settings', icon: Settings01Icon },
    ],
  },
  {
    label: 'Vercel',
    items: [
      {
        id: 'deploys',
        label: 'Deploys',
        href: '#deploys',
        icon: Rocket01Icon,
        count: { value: 2, meaning: 'previews building' },
      },
    ],
  },
];

const meta = {
  title: 'Navigation/Sidebar',
  component: Sidebar,
  args: {
    groups: GROUPS,
    current: 'home',
    homeHref: '#home',
    accountName: 'Maya Chen',
    accountDetail: 'Admin',
    theme: 'system',
    onSearch: fn<SidebarProps['onSearch']>(),
    onTheme: fn<SidebarProps['onTheme']>(),
    onSettings: fn<SidebarProps['onSettings']>(),
    onCollapse: fn<NonNullable<SidebarProps['onCollapse']>>(),
  },
  argTypes: {
    current: {
      control: 'select',
      options: ['home', 'runs', 'chat', 'usage', 'settings', 'deploys'],
    },
  },
  decorators: [
    (Story) => (
      <div className="flex h-[560px] w-68 flex-col bg-canvas">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Sidebar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  args: { className: 'flex-1' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('link', { current: 'page' })).toHaveAccessibleName(
      /Home\s*4 waiting on you/,
    );
    await expect(canvas.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(canvas.getByRole('navigation', { name: 'Vercel' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Search/ }));
    await expect(args.onSearch).toHaveBeenCalledOnce();
    await userEvent.click(canvas.getByRole('button', { name: /^Account menu: Maya Chen/ }));
    await userEvent.click(await within(document.body).findByRole('menuitem', { name: 'Settings' }));
    await expect(args.onSettings).toHaveBeenCalledOnce();
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse sidebar' }));
    await expect(args.onCollapse).toHaveBeenCalledOnce();
  },
};

export const AccountMenu: Story = {
  args: { className: 'flex-1', theme: 'light' },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole('button', { name: /^Account menu: Maya Chen/ }),
    );
    const page = within(document.body);
    const appearance = within(await page.findByRole('group', { name: 'Appearance' }));
    await expect(page.queryByRole('menuitem', { name: 'Sign out' })).toBeNull();
    await expect(appearance.getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await userEvent.click(appearance.getByRole('menuitemradio', { name: 'Dark' }));
    await expect(args.onTheme).toHaveBeenCalledWith('dark');
    await userEvent.keyboard('{Escape}');
    /* The a11y check runs after play; let the closing popup unmount first. */
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

/** With a way to sign out, Sign out sits beside the name; on the rail it ends the account menu instead. */
/** Sign out is the account menu's last item, and the foot shows no button of its own for it. */
export const SignOut: Story = {
  args: { className: 'flex-1', onSignOut: fn<NonNullable<SidebarProps['onSignOut']>>() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Sign out' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: /^Account menu: Maya Chen/ }));
    const page = within(document.body);
    await userEvent.click(await page.findByRole('menuitem', { name: 'Sign out' }));
    await expect(args.onSignOut).toHaveBeenCalledOnce();
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

/** On the rail, Sign out is the account menu's last item. */
export const SignOutOnTheRail: Story = {
  args: {
    className: 'flex-1',
    collapsed: true,
    onSignOut: fn<NonNullable<SidebarProps['onSignOut']>>(),
  },
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole('button', { name: /^Account menu: Maya Chen/ }),
    );
    const page = within(document.body);
    await userEvent.click(await page.findByRole('menuitem', { name: 'Sign out' }));
    await expect(args.onSignOut).toHaveBeenCalledOnce();
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

export const OnAnExtensionPage: Story = {
  args: { className: 'flex-1', current: 'deploys' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('link', { current: 'page' })).toHaveAccessibleName(
      /Deploys/,
    );
  },
};

export const WithoutCollapse: Story = {
  args: { className: 'flex-1', current: 'runs', onCollapse: undefined },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).queryByRole('button', { name: 'Collapse sidebar' }),
    ).toBeNull();
  },
};

export const LongAccountName: Story = {
  args: { className: 'flex-1', accountName: 'Maximilian Alexander Rodriguez-Hoffmann' },
};

/**
 * Reads where an element's middle sits across its box.
 * @param element The element.
 * @returns The horizontal middle in pixels.
 */
const middleOf = (element: Element) => {
  const box = element.getBoundingClientRect();
  return box.left + box.width / 2;
};

export const AccountMenuWidth: Story = {
  name: 'Account menu, as wide as its button',
  args: { className: 'flex-1' },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: /^Account menu: Maya Chen/ });
    await userEvent.click(trigger);
    const page = within(document.body);
    const menu = await page.findByRole('menu');
    await waitFor(() => expect(within(menu).getByText('Maya Chen')).toBeVisible());
    await expect(within(menu).getByText('Admin')).toBeVisible();
    await waitFor(() =>
      expect(
        Math.abs(menu.getBoundingClientRect().width - trigger.getBoundingClientRect().width),
      ).toBeLessThan(1),
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

const railChecks = async (canvasElement: HTMLElement) => {
  const canvas = within(canvasElement);
  const rail = canvas.getByRole('complementary', { name: 'Sidebar' });
  const centre = middleOf(rail);
  const controls = [
    canvas.getByRole('button', { name: 'Expand sidebar' }),
    canvas.getByRole('button', { name: /Search/ }),
    canvas.getByRole('link', { current: 'page' }),
    canvas.getByRole('link', { name: /^Usage/ }),
    canvas.getByRole('button', { name: /^Account menu: Maya Chen/ }),
  ];
  for (const control of controls) {
    await expect(Math.abs(middleOf(control) - centre)).toBeLessThan(0.75);
  }
};

export const CollapsedRail: Story = {
  name: 'Collapsed rail, centred',
  args: { className: 'flex-1', collapsed: true },
  decorators: [
    (Story) => (
      <div className="flex h-[560px] w-13 flex-col bg-canvas">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    await railChecks(canvasElement);
  },
};

export const CollapsedRailDark: Story = {
  name: 'Collapsed rail, dark',
  globals: { colorScheme: 'dark' },
  args: { className: 'flex-1', collapsed: true, current: 'usage' },
  decorators: [
    (Story) => (
      <div className="flex h-[560px] w-13 flex-col bg-canvas">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    await railChecks(canvasElement);
    await userEvent.click(
      within(canvasElement).getByRole('button', { name: /^Account menu: Maya Chen/ }),
    );
    const page = within(document.body);
    const settings = await page.findByRole('menuitem', { name: 'Settings' });
    await waitFor(() => expect(settings).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
  },
};

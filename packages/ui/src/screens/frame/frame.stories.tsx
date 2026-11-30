import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { storyNav } from '#ui/screens/fixtures/index';
import { PageHeader } from './page-header';
import { ScreenFrame, type ScreenFrameProps } from './screen-frame';

/** A plain page in the frame: a header and a few lines, enough to see the shell around it. */
const Page = (props: Omit<ScreenFrameProps, 'children'>) => (
  <ScreenFrame {...props}>
    <PageHeader>
      <h1 className="m-0 truncate text-body font-medium text-ink">Runs</h1>
    </PageHeader>
    <p className="m-0 px-5 text-body text-text">
      Runs from every project show here, newest first, with what each one waits on.
    </p>
  </ScreenFrame>
);

const PHONE = {
  layout: 'fullscreen',
  viewport: {
    options: {
      phone: { name: 'Phone, 375', styles: { width: '375px', height: '812px' }, type: 'mobile' },
    },
  },
};

const meta = {
  title: 'Screens/Frame',
  component: Page,
  parameters: { layout: 'fullscreen' },
  args: {
    current: 'runs',
    waitingCount: 4,
    accountName: 'Ada Park',
    nav: storyNav({ onNavigate: fn<(href: string) => void>().mockName('onNavigate') }),
  },
} satisfies Meta<typeof Page>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * Checks that nothing on the page is wider than the window.
 * @param page The story's document.
 */
const fitsTheWindow = async (page: Document) => {
  await expect(page.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
};

/**
 * Opens the drawer from the menu button and checks it holds the sidebar inside the window.
 * @param canvasElement The story's root.
 * @returns The menu button and the open drawer.
 */
const openDrawer = async (canvasElement: HTMLElement) => {
  const button = within(canvasElement).getByRole('button', { name: 'Open menu' });
  await userEvent.click(button);
  const drawer = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
    name: 'Menu',
  });
  await expect(within(drawer).getByRole('complementary', { name: 'Sidebar' })).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  await fitsTheWindow(canvasElement.ownerDocument);
  return { button, drawer };
};

/**
 * Waits for the drawer to close and focus to come back to the menu button.
 * @param canvasElement The story's root.
 * @param button The menu button.
 */
const closed = async (canvasElement: HTMLElement, button: HTMLElement) => {
  const body = within(canvasElement.ownerDocument.body);
  await waitFor(() => expect(body.queryByRole('dialog', { name: 'Menu' })).toBeNull());
  await waitFor(() => expect(button).toHaveFocus());
};

/**
 * The phone play: the sidebar hides behind the menu button, and the drawer closes on Escape, an outside click and a link, each time giving focus back.
 * @param context The story's root and args.
 */
const playPhone = async ({
  canvasElement,
  args,
}: {
  canvasElement: HTMLElement;
  args: Omit<ScreenFrameProps, 'children'>;
}) => {
  const canvas = within(canvasElement);
  await expect(canvas.queryByRole('complementary', { name: 'Sidebar' })).toBeNull();
  await fitsTheWindow(canvasElement.ownerDocument);
  const first = await openDrawer(canvasElement);
  await userEvent.keyboard('{Escape}');
  await closed(canvasElement, first.button);
  await openDrawer(canvasElement);
  await userEvent.click(canvasElement.ownerDocument.body);
  await closed(canvasElement, first.button);
  const third = await openDrawer(canvasElement);
  await userEvent.click(within(third.drawer).getByRole('link', { name: /Usage/ }));
  await expect(args.nav.onNavigate).toHaveBeenCalledWith('/usage');
  await closed(canvasElement, first.button);
  await fitsTheWindow(canvasElement.ownerDocument);
};

export const Phone: Story = {
  name: 'Phone, 375',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
  play: playPhone,
};

export const PhoneDark: Story = {
  name: 'Phone, 375, dark',
  parameters: PHONE,
  globals: { viewport: { value: 'phone' }, colorScheme: 'dark' },
  play: playPhone,
};

export const Desktop: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('complementary', { name: 'Sidebar' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Open menu' })).toBeNull();
  },
};

const MANY = storyNav({
  onNavigate: fn<(href: string) => void>().mockName('onNavigate'),
  projects: Array.from({ length: 30 }, (_, i) => ({
    name: `project-${String(i + 1).padStart(2, '0')}`,
    running: i % 4 === 0 ? 1 : 0,
  })),
  projectsOpen: true,
  onProjects: fn<() => void>().mockName('onProjects'),
});

/**
 * Checks that the account row sits inside the window, the page itself does not scroll, and the project list scrolls when it is open.
 * @param canvasElement The story's root.
 * @param open Whether the project list is open.
 */
const footInView = async (canvasElement: HTMLElement, open: boolean) => {
  const canvas = within(canvasElement);
  const account = canvas.getByRole('button', { name: /^Account menu/ });
  await expect(account.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
  await expect(canvasElement.ownerDocument.documentElement.scrollHeight).toBeLessThanOrEqual(
    window.innerHeight,
  );
  const list = canvas.queryByLabelText('Projects list');
  if (!open) {
    await expect(list).toBeNull();
    return;
  }
  await expect(list).not.toBeNull();
  if (list === null) return;
  await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  const top = account.getBoundingClientRect().top;
  const start = list.scrollTop;
  list.scrollTop = list.scrollHeight;
  await waitFor(() => expect(list.scrollTop).toBeGreaterThan(start));
  await expect(account.getBoundingClientRect().top).toBe(top);
  list.scrollTop = start;
};

/** Thirty projects, open: only the project list scrolls, and the account row stays at the foot; the project on screen is scrolled into view. */
export const ManyProjects: Story = {
  name: 'Thirty projects, open',
  args: { nav: MANY, current: 'project:project-24' },
  play: async ({ canvasElement }) => {
    await footInView(canvasElement, true);
  },
};

/** Thirty projects, folded: the heading alone, the account row at the foot. */
export const ManyProjectsFolded: Story = {
  name: 'Thirty projects, folded',
  args: { nav: { ...MANY, projectsOpen: false } },
  play: async ({ canvasElement }) => {
    await footInView(canvasElement, false);
  },
};

/** Thirty projects on the rail: the dots scroll and the account icon stays at the foot. */
export const ManyProjectsRail: Story = {
  name: 'Thirty projects, rail',
  args: { nav: { ...MANY, collapsed: true } },
  play: async ({ canvasElement }) => {
    await footInView(canvasElement, true);
  },
};

/** The account menu open from the foot, in the dark: Settings with its key, the appearance as three icons, then Sign out. */
export const AccountMenuOpen: Story = {
  name: 'Account menu, dark',
  globals: { colorScheme: 'dark' },
  args: { nav: MANY },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /^Account menu/ }));
    const page = within(canvasElement.ownerDocument.body);
    const signOut = await page.findByRole('menuitem', { name: 'Sign out' });
    await waitFor(() => expect(signOut).toBeVisible());
  },
};

import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  Rocket01Icon,
  Settings01Icon,
} from '#ui/icon/index';
import { type NavGroup, NavGroupList, type NavItem } from './nav-group';

const MAIN: NavGroup = {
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
};

const WORKSPACE: NavGroup = {
  label: 'Workspace',
  items: [
    { id: 'usage', label: 'Usage', href: '#usage', icon: Analytics01Icon },
    { id: 'settings', label: 'Settings', href: '#settings', icon: Settings01Icon },
  ],
};

const EXTENSION: NavGroup = {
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
};

const PROJECTS: readonly NavItem[] = [
  {
    id: 'web-app',
    label: 'web-app',
    href: '#web-app',
    dot: 'run',
    count: { value: 2, meaning: 'running' },
  },
  { id: 'api', label: 'api', href: '#api', dot: 'ok' },
  { id: 'docs', label: 'docs', href: '#docs', dot: 'wait' },
];

/**
 * The Projects group with its heading folding the projects, starting open or shut.
 * @param props Whether it starts open.
 * @param props.open Whether the projects show at first.
 * @returns The group.
 */
const FoldingProjects = ({ open }: { open: boolean }) => {
  const [shown, setShown] = useState(open);
  return (
    <NavGroupList
      group={{
        label: 'Projects',
        items: PROJECTS,
        fold: {
          open: shown,
          onToggle: () => {
            setShown(!shown);
          },
        },
      }}
    />
  );
};

const meta = {
  title: 'Navigation/Nav group',
  component: NavGroupList,
  args: { group: MAIN, current: 'home' },
  decorators: [
    (Story) => (
      <div className="w-64 bg-canvas p-2">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NavGroupList>;

export default meta;

type Story = StoryObj<typeof meta>;

export const MainWithHiddenLabel: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(canvas.queryByText('Main')).toBeNull();
    await expect(canvas.getByRole('link', { current: 'page' })).toHaveAccessibleName(
      /Home\s*4 waiting on you/,
    );
  },
};

export const WorkspaceWithHeading: Story = {
  args: { group: WORKSPACE, current: 'settings' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    const heading = canvas.getByText('Workspace');
    await expect(heading).toBeVisible();
    await expect(getComputedStyle(heading).textTransform).toBe('uppercase');
    await expect(getComputedStyle(heading).fontSize).toBe('10px');
  },
};

export const ExtensionGroup: Story = {
  args: { group: EXTENSION, current: undefined },
};

/** The Projects group open, as it starts for everyone. */
export const ProjectsOpen: Story = {
  render: () => <FoldingProjects open />,
};

/** The Projects heading shows or hides the projects, by click or by Enter; the chevron turns with it. */
export const ProjectsToggle: Story = {
  render: () => <FoldingProjects open />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('button', { name: 'Projects' });
    await expect(heading).toHaveAttribute('aria-expanded', 'true');
    await expect(canvas.getByRole('link', { name: /^web-app/ })).toBeVisible();
    await userEvent.click(heading);
    await expect(heading).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.queryByRole('link', { name: /^web-app/ })).toBeNull();
    await userEvent.keyboard('{Enter}');
    await expect(canvas.getByRole('link', { name: 'api' })).toBeVisible();
  },
};

/** The Projects group as a person left it shut. */
export const ProjectsShut: Story = {
  render: () => <FoldingProjects open={false} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Projects' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(canvas.queryByRole('link', { name: 'api' })).toBeNull();
  },
};

/** The Projects group open, in dark. */
export const ProjectsOpenDark: Story = {
  render: () => <FoldingProjects open />,
  globals: { colorScheme: 'dark' },
};

/** The Projects group shut, in dark. */
export const ProjectsShutDark: Story = {
  render: () => <FoldingProjects open={false} />,
  globals: { colorScheme: 'dark' },
};

export const AllGroups: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Main, Workspace and an extension',
          description:
            'The main group has no visible heading; counts read as words to screen readers.',
          content: (
            <div className="w-60">
              <NavGroupList group={MAIN} current="runs" />
              <NavGroupList group={WORKSPACE} current="runs" />
              <NavGroupList group={EXTENSION} current="runs" />
            </div>
          ),
        },
      ]}
    />
  ),
};

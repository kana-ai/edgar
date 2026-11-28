import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  Rocket01Icon,
  Settings01Icon,
} from '#ui/icon/index';
import { type NavGroup, NavGroupList } from './nav-group';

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
    await expect(canvas.getByText('Workspace')).toBeVisible();
  },
};

export const ExtensionGroup: Story = {
  args: { group: EXTENSION, current: undefined },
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

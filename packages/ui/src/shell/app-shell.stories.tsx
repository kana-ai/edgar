import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { KindTile, PropertyList, StatusChip, StatusIcon } from '#ui/data-display/index';
import {
  AiBrain01Icon,
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  Icon,
  PlayListIcon,
  Rocket01Icon,
  Settings01Icon,
} from '#ui/icon/index';
import { type NavGroup, Sidebar, type SidebarProps } from '#ui/navigation/index';
import { DetailPanel } from '#ui/surfaces/index';
import { AppShell } from './app-shell';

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
    items: [{ id: 'deploys', label: 'Deploys', href: '#deploys', icon: Rocket01Icon }],
  },
];

const STAGES = [
  { name: 'Plan', state: 'succeeded', took: '1 min 04 s' },
  { name: 'Build', state: 'succeeded', took: '6 min 31 s' },
  { name: 'Review round 2', state: 'running', took: '3 min 12 s' },
  { name: 'Checks', state: 'pending', took: '' },
] as const;

const RunPage = () => (
  <div className="flex flex-col gap-4 p-6">
    <div className="flex flex-col gap-0.5">
      <h1 className="m-0 text-title font-semibold text-ink">Retry failed webhooks</h1>
      <p className="m-0 text-meta text-muted">R-2492 · PLAT-409 · started by Maya Chen</p>
    </div>
    <ol className="m-0 flex list-none flex-col p-0">
      {STAGES.map((stage) => (
        <li
          key={stage.name}
          className="flex h-10 items-center gap-2.5 border-b border-dashed border-line text-body text-ink"
        >
          <StatusIcon state={stage.state} />
          <span className="flex-1">{stage.name}</span>
          <span className="text-meta text-muted">{stage.took}</span>
        </li>
      ))}
    </ol>
  </div>
);

type DemoProps = {
  detailOpen: boolean;
  withSidebar: boolean;
  withNotice: boolean;
  startCollapsed: boolean;
  onCloseDetail: () => void;
  onRetry: () => void;
  onCollapse: () => void;
};

const Demo = ({
  detailOpen,
  withSidebar,
  withNotice,
  startCollapsed,
  onCloseDetail,
  onRetry,
  onCollapse,
}: DemoProps) => {
  const [open, setOpen] = useState(detailOpen);
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const sidebar = (
    <Sidebar
      groups={GROUPS}
      current="runs"
      homeHref="#home"
      accountName="Maya Chen"
      theme="system"
      onSearch={fn<SidebarProps['onSearch']>()}
      onTheme={fn<SidebarProps['onTheme']>()}
      onSettings={fn<SidebarProps['onSettings']>()}
      onCollapse={() => {
        setCollapsed(!collapsed);
        onCollapse();
      }}
      collapsed={collapsed}
      className="flex-1"
    />
  );
  return (
    <AppShell
      collapsed={collapsed}
      sidebar={withSidebar ? sidebar : undefined}
      notice={
        withNotice
          ? {
              status: 'warning',
              message: (
                <>
                  <b>Connection lost.</b> Retrying in 4 s.
                </>
              ),
              action: { label: 'Retry now', onClick: onRetry },
            }
          : undefined
      }
      detail={
        <DetailPanel
          open={open}
          onClose={() => {
            setOpen(false);
            onCloseDetail();
          }}
          label="Step details"
          tile={
            <KindTile tone="model">
              <Icon icon={AiBrain01Icon} />
            </KindTile>
          }
          title="Review round 2"
          sub="R-2492 · PLAT-409"
          status={<StatusChip state="running" />}
        >
          <PropertyList
            items={[
              { label: 'Ran on', value: 'Claude Code' },
              { label: 'Started', value: '10:42' },
              { label: 'Took', value: '3 min 12 s' },
              { label: 'Cost', value: '$0.42' },
            ]}
          />
        </DetailPanel>
      }
    >
      <RunPage />
    </AppShell>
  );
};

const meta = {
  title: 'Shell/App shell',
  component: Demo,
  parameters: { layout: 'fullscreen' },
  args: {
    detailOpen: true,
    withSidebar: true,
    withNotice: false,
    startCollapsed: false,
    onCloseDetail: fn<DemoProps['onCloseDetail']>(),
    onRetry: fn<DemoProps['onRetry']>(),
    onCollapse: fn<DemoProps['onCollapse']>(),
  },
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

export const SidebarPageAndDetail: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('complementary', { name: 'Sidebar' })).toBeVisible();
    await expect(canvas.getByRole('main')).toHaveTextContent('Retry failed webhooks');
    await userEvent.click(canvas.getByRole('button', { name: 'Close details' }));
    await expect(args.onCloseDetail).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(canvas.queryByRole('complementary', { name: 'Step details' })).toBeNull(),
    );
  },
};

export const WithoutDetail: Story = { args: { detailOpen: false } };

export const WithoutSidebar: Story = { args: { withSidebar: false } };

export const WithNotice: Story = {
  args: { withNotice: true, detailOpen: false },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Connection lost.');
    await userEvent.click(canvas.getByRole('button', { name: 'Retry now' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

export const Collapsed: Story = {
  args: { startCollapsed: true, detailOpen: false },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('link', { name: 'EDGAR, go to Home' })).toBeNull();
    await expect(canvas.getByRole('link', { current: 'page' })).toHaveAccessibleName('Runs');
    await expect(
      canvas.getByRole('button', { name: /^Account menu: Maya Chen/ }),
    ).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Expand sidebar' }));
    await expect(args.onCollapse).toHaveBeenCalledOnce();
    await expect(canvas.getByRole('link', { name: 'EDGAR, go to Home' })).toBeVisible();
  },
};

export const CollapseWithShortcut: Story = {
  args: { detailOpen: false },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.keyboard('{Meta>}\\{/Meta}');
    await expect(args.onCollapse).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument(),
    );
  },
};

export const CollapsedWithNotice: Story = {
  args: { startCollapsed: true, withNotice: true, detailOpen: false },
};

export const CollapsedDark: Story = {
  args: { startCollapsed: true },
  globals: { colorScheme: 'dark' },
};

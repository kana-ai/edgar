import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import {
  ArrowDown01Icon,
  Copy01Icon,
  GitPullRequestIcon,
  Icon,
  MoreHorizontalIcon,
  StopCircleIcon,
} from '#ui/icon/index';
import { Menu } from './menu';

type DemoProps = {
  align: 'start' | 'center' | 'end';
  side: 'top' | 'bottom' | 'left' | 'right';
  onSelect: (title: string) => void;
};

const RerunMenu = ({ align, side, onSelect }: DemoProps) => (
  <Menu.Root>
    <Menu.Trigger render={<Button startIcon={<Icon icon={ArrowDown01Icon} />} />}>
      Re-run from
    </Menu.Trigger>
    <Menu.Popup align={align} side={side}>
      <Menu.Item
        lead={1}
        title="Plan"
        description="Start over with a fresh plan."
        onClick={() => onSelect('Plan')}
      />
      <Menu.Item
        lead={2}
        title="Build"
        description="Keep the plan, rebuild the changes."
        onClick={() => onSelect('Build')}
      />
      <Menu.Item
        lead={3}
        title="Review round 2"
        description="Review the branch as it stands."
        recommended
        onClick={() => onSelect('Review round 2')}
      />
      <Menu.Item
        lead={4}
        title="Checks"
        description="Checks are still running."
        disabled
        onClick={() => onSelect('Checks')}
      />
    </Menu.Popup>
  </Menu.Root>
);

const meta = {
  title: 'Surfaces/Menu',
  component: RerunMenu,
  args: { align: 'start', side: 'bottom', onSelect: fn<DemoProps['onSelect']>() },
  argTypes: {
    align: { control: 'inline-radio', options: ['start', 'center', 'end'] },
    side: { control: 'inline-radio', options: ['top', 'bottom', 'left', 'right'] },
  },
} satisfies Meta<typeof RerunMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

const page = () => within(document.body);

export const StageLeads: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Re-run from' }));
    const menu = await page().findByRole('menu');
    await expect(within(menu).getByRole('menuitem', { name: /Checks/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(within(menu).getByRole('menuitem', { name: /Plan/ })).toHaveAttribute(
        'data-highlighted',
      ),
    );
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    await expect(args.onSelect).toHaveBeenCalledWith('Build');
    await waitFor(() => expect(page().queryByRole('menu')).toBeNull());
  },
};

export const ClickSelects: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Re-run from' }));
    const menu = await page().findByRole('menu');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Review round 2/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('Review round 2');
    /* The a11y check runs after play; let the closing popup unmount first. */
    await waitFor(() => expect(page().queryByRole('menu')).toBeNull());
  },
};

const RunActions = ({ onSelect }: { onSelect: (title: string) => void }) => (
  <Menu.Root>
    <Menu.Trigger
      render={
        <Button
          variant="quiet"
          iconOnly={{ label: 'Run actions' }}
          startIcon={<Icon icon={MoreHorizontalIcon} />}
        />
      }
    />
    <Menu.Popup align="end" className="w-56">
      <Menu.Item lead={Copy01Icon} title="Copy run link" onClick={() => onSelect('Copy')} />
      <Menu.Item
        lead={GitPullRequestIcon}
        title="Open pull request"
        onClick={() => onSelect('Open pull request')}
      />
      <Menu.Item lead={StopCircleIcon} title="Stop run" onClick={() => onSelect('Stop run')} />
    </Menu.Popup>
  </Menu.Root>
);

export const IconLeadsAlignedEnd: Story = {
  render: (args) => (
    <div className="flex justify-end">
      <RunActions onSelect={args.onSelect} />
    </div>
  ),
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Run actions' }));
    await page().findByRole('menu');
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    await expect(args.onSelect).toHaveBeenCalledWith('Copy');
    /* The a11y check runs after play; let the closing popup unmount first. */
    await waitFor(() => expect(page().queryByRole('menu')).toBeNull());
  },
};

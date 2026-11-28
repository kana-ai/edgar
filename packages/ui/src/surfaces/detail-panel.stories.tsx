import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { KindTile, PropertyList, StatusChip } from '#ui/data-display/index';
import { AiBrain01Icon, Icon, TestTube01Icon } from '#ui/icon/index';
import { DetailPanel, type DetailPanelProps } from './detail-panel';

const REVIEW_PROPERTIES = [
  { label: 'Ran on', value: 'Claude Code' },
  { label: 'Started', value: '10:42' },
  { label: 'Took', value: '3 min 12 s' },
  { label: 'Tokens', value: '48,210' },
  { label: 'Cost', value: '$0.42' },
];

/** Owns `open` so the close button really closes; the toggle brings it back. */
const Demo = ({ open: initial, onClose, ...props }: DetailPanelProps) => {
  const [open, setOpen] = useState(initial);
  return (
    <div className="flex h-[480px] items-stretch gap-3">
      <div className="flex flex-1 items-start">
        <Button
          onClick={() => {
            setOpen((now) => !now);
          }}
        >
          {open ? 'Hide step details' : 'Show step details'}
        </Button>
      </div>
      <DetailPanel
        {...props}
        open={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
      />
    </div>
  );
};

const meta = {
  title: 'Surfaces/Detail panel',
  component: Demo,
  args: {
    open: true,
    onClose: fn<DetailPanelProps['onClose']>(),
    label: 'Step details',
    tile: (
      <KindTile tone="model">
        <Icon icon={AiBrain01Icon} />
      </KindTile>
    ),
    title: 'Review round 2',
    sub: 'R-2492 · PLAT-409',
    status: <StatusChip state="running" />,
    children: <PropertyList items={REVIEW_PROPERTIES} />,
  },
  argTypes: {
    tile: { control: false },
    status: { control: false },
    children: { control: false },
  },
} satisfies Meta<typeof Demo>;

export default meta;

type Story = StoryObj<typeof meta>;

export const OpenAndClosing: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('complementary', { name: 'Step details' })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Close details' }));
    await expect(args.onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(canvas.queryByRole('complementary')).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Show step details' }));
    await expect(canvas.getByRole('complementary', { name: 'Step details' })).toBeInTheDocument();
  },
};

export const Closed: Story = {
  args: { open: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('complementary')).toBeNull();
  },
};

export const FailedStep: Story = {
  args: {
    tile: (
      <KindTile tone="bad">
        <Icon icon={TestTube01Icon} />
      </KindTile>
    ),
    title: 'Checks',
    sub: 'R-2488 · API-29',
    status: <StatusChip state="failed" />,
    children: (
      <PropertyList
        items={[
          { label: 'Ran on', value: 'CI · unit tests' },
          { label: 'Started', value: '09:15' },
          { label: 'Took', value: '1 min 48 s' },
        ]}
      />
    ),
  },
};

export const WaitingOnYou: Story = {
  args: {
    tile: <KindTile tone="wait">2</KindTile>,
    title: 'Plan',
    sub: 'R-2495 · PLAT-412',
    status: <StatusChip state="waiting" />,
    closeLabel: 'Close plan details',
    children: (
      <p className="m-0 text-body text-text">
        Maya asked for a smaller first step. The plan waits for your approval.
      </p>
    ),
  },
};

export const LongTitle: Story = {
  args: {
    title: 'Review round 2: retry failed webhooks with exponential backoff and jitter',
    sub: 'R-2492 · PLAT-409 · plat-409-retry-failed-webhooks-with-backoff',
    status: undefined,
  },
};

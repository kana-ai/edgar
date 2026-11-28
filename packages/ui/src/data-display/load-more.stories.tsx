import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { LoadMore, type LoadMoreProps } from './load-more';

const meta = {
  title: 'Data display/Load more',
  component: LoadMore,
  args: { note: '50 of 120 files', onLoad: fn<LoadMoreProps['onLoad']>() },
} satisfies Meta<typeof LoadMore>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Load more' }));
    await expect(args.onLoad).toHaveBeenCalledTimes(1);
  },
};

export const Busy: Story = {
  args: { busy: true },
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: 'Load more' });
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};

export const SeeAll: Story = {
  args: { label: 'See all in Runs', note: undefined },
};

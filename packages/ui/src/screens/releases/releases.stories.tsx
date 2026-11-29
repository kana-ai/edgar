import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RELEASES, storyNav } from '#ui/screens/fixtures/index';
import { ReleasesScreen, type ReleasesScreenProps } from './releases-screen';
import type { ReleasesData } from './types';

const loaded = (value: ReleasesData): ReleasesScreenProps['releases'] => ({
  state: 'loaded',
  result: { ok: true, value },
});

const meta = {
  title: 'Screens/Releases',
  component: ReleasesScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    nav: storyNav(),
    waitingCount: 4,
    accountName: 'Ada Park',
    releases: loaded(RELEASES),
    project: 'web',
    projects: ['web', 'payments'],
    onProjectChange: fn<ReleasesScreenProps['onProjectChange']>(),
    more: { onLoad: fn<() => void>(), note: '3 releases' },
    onRetry: fn<ReleasesScreenProps['onRetry']>(),
  },
} satisfies Meta<typeof ReleasesScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Light: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('region')).toHaveLength(3);
    await expect(canvas.getByText('Breaking')).toBeVisible();
    await expect(canvas.getByRole('link', { name: '#411' })).toHaveAttribute('target', '_blank');
    await userEvent.click(canvas.getByRole('button', { name: 'Show more' }));
    await expect(canvas.getByRole('button', { name: 'Show less' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Load more' }));
    await expect(args.more?.onLoad).toHaveBeenCalled();
  },
};

export const Dark: Story = {
  globals: { colorScheme: 'dark' },
};

export const Loading: Story = {
  args: { releases: { state: 'loading' } },
};

export const NoReleases: Story = {
  name: 'No releases yet',
  args: { releases: loaded({ releases: [] }), more: undefined },
};

export const NoProjects: Story = {
  name: 'No projects',
  args: { releases: loaded({ releases: [] }), project: undefined, projects: [], more: undefined },
};

export const Failed: Story = {
  name: 'Did not load',
  args: { releases: { state: 'loaded', result: { ok: false, error: 'unavailable' } } },
};

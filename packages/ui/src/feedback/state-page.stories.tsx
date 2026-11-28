import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Button } from '#ui/button/index';
import { StatePage } from './state-page';

/** A stand-in Hairline figure: thin strokes in the faint ink, labelled by the caller. */
const EmptyQueue = ({ label }: { label: string }) => (
  <svg viewBox="0 0 240 120" role="img" aria-label={label} className="text-faint">
    <g fill="none" stroke="currentColor" strokeWidth={1}>
      <rect x="40.5" y="20.5" width="160" height="22" rx="6" />
      <rect x="40.5" y="50.5" width="160" height="22" rx="6" strokeDasharray="4 4" />
      <rect x="40.5" y="80.5" width="160" height="22" rx="6" strokeDasharray="4 4" />
      <path d="M52.5 31.5h40M52.5 61.5h28M52.5 91.5h34" />
    </g>
  </svg>
);

const meta = {
  title: 'Feedback/State page',
  component: StatePage,
  args: {
    figure: <EmptyQueue label="An empty run queue" />,
    title: 'No runs yet',
    children: 'Start a run from a ticket and it shows up here.',
    size: 'page',
  },
  argTypes: {
    size: { control: 'inline-radio', options: ['page', 'section'] },
    figure: { control: false },
    action: { control: false },
  },
} satisfies Meta<typeof StatePage>;

export default meta;

type Story = StoryObj<typeof meta>;

export const PageWithAction: Story = {
  args: { action: <Button variant="primary">Start a run</Button> },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { level: 2, name: 'No runs yet' })).toBeVisible();
    await expect(canvas.getByRole('img', { name: 'An empty run queue' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Start a run' })).toBeEnabled();
  },
};

export const Page: Story = {};

export const Section: Story = {
  args: {
    size: 'section',
    title: 'No runs match these filters',
    children: 'Clear a filter to see more runs for PLAT-409.',
    action: <Button>Clear filters</Button>,
  },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('heading', { level: 3, name: 'No runs match these filters' }),
    ).toBeVisible();
  },
};

export const Failed: Story = {
  args: {
    figure: <EmptyQueue label="A run queue that did not load" />,
    title: 'Runs didn’t load',
    children: 'EDGAR couldn’t reach the server. It tries again in a few seconds.',
    action: <Button>Try now</Button>,
  },
};

export const WithoutFigure: Story = {
  args: {
    figure: null,
    title: 'Nothing waiting on you',
    children: 'When a run needs a decision, it shows up here.',
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('img')).toBeNull();
  },
};

export const Sizes: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Page',
          description: 'Fills the page and centres; 240px figure, section-size title.',
          content: (
            <StatePage figure={<EmptyQueue label="An empty run queue" />} title="No runs yet">
              Start a run from a ticket and it shows up here.
            </StatePage>
          ),
        },
        {
          title: 'Section',
          description: 'Sits inside a card or list; 160px figure, body-size title.',
          content: (
            <StatePage
              size="section"
              figure={<EmptyQueue label="An empty check list" />}
              title="No checks on this run"
            >
              Checks run after Review round 2.
            </StatePage>
          ),
        },
      ]}
    />
  ),
};

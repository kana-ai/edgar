import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { Notice } from './notice';

const meta = {
  title: 'Feedback/Notice',
  component: Notice,
  args: { tone: 'neutral', children: 'EDGAR picks up PLAT-409 when the current run ends.' },
  argTypes: { tone: { control: 'inline-radio', options: ['neutral', 'ok', 'wait', 'bad'] } },
} satisfies Meta<typeof Notice>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('status')).toHaveTextContent('PLAT-409');
  },
};

export const Ok: Story = { args: { tone: 'ok', children: 'Checks passed on R-2492.' } };

export const Wait: Story = {
  args: { tone: 'wait', children: 'Waiting on you to approve the plan for API-29.' },
};

export const Bad: Story = {
  args: {
    tone: 'bad',
    children: 'Linear didn’t answer. EDGAR keeps the update and sends it once Linear is back.',
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('alert')).toHaveTextContent(
      'Linear didn’t answer',
    );
  },
};

export const LongText: Story = {
  args: {
    tone: 'wait',
    children:
      'R-2492 is waiting on you: the agent finished Review round 2 on plat-409-retry-failed-webhooks-with-exponential-backoff and needs a decision before Checks.',
  },
  decorators: [
    (Story) => (
      <div className="w-80">
        <Story />
      </div>
    ),
  ],
};

export const Tones: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Tones',
          description:
            'An icon and a line in the status colour, never a box. Bad is announced at once.',
          content: (
            <div className="flex flex-col gap-3">
              <Notice tone="neutral">EDGAR picks up PLAT-409 when the current run ends.</Notice>
              <Notice tone="ok">Checks passed on R-2492.</Notice>
              <Notice tone="wait">Waiting on you to approve the plan for API-29.</Notice>
              <Notice tone="bad">Linear didn’t answer.</Notice>
            </div>
          ),
        },
      ]}
    />
  ),
};

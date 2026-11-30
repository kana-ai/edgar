import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { type ShownState, StatusChip, StatusIcon } from './status';

const STATES = [
  'pending',
  'claimed',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
  'parked',
  'declined',
] as const satisfies readonly ShownState[];

const meta = {
  title: 'Primitives/Status',
  component: StatusChip,
  args: { state: 'waiting' },
  argTypes: {
    state: { control: 'select', options: STATES },
    label: { control: 'text' },
  },
} satisfies Meta<typeof StatusChip>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  render: (args) => (
    <div className="flex items-center gap-3">
      <StatusIcon state={args.state} />
      <StatusChip {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Waiting on you', { selector: '.sr-only' })).toBeInTheDocument();
    await expect(canvas.getByText('Waiting on you', { selector: ':not(.sr-only)' })).toBeVisible();
  },
};

export const Merged: Story = {
  args: { state: 'succeeded', label: 'Merged' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Merged')).toBeVisible();
    await expect(within(canvasElement).queryByText('Done')).toBeNull();
  },
};

/** A run that ended because Edgar declined its card reads amber, not as a stop. */
export const Declined: Story = {
  args: { state: 'declined' },
  render: (args) => (
    <div className="flex items-center gap-3">
      <StatusIcon state={args.state} />
      <StatusChip {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Declined', { selector: '.sr-only' })).toBeInTheDocument();
    await expect(canvas.getByText('Declined', { selector: ':not(.sr-only)' })).toHaveClass(
      'text-wait',
    );
  },
};

export const AllStates: Story = {
  render: () => (
    <Catalog
      sections={[
        {
          title: 'Icon',
          description: 'The 16px mark in lists and timelines; its label is read, not shown.',
          content: (
            <dl className="m-0 grid grid-cols-[repeat(4,minmax(140px,1fr))] gap-3">
              {STATES.map((state) => (
                <div key={state} className="flex items-center gap-2">
                  <dt>
                    <StatusIcon state={state} />
                  </dt>
                  <dd className="m-0 font-mono text-meta text-muted">{state}</dd>
                </div>
              ))}
            </dl>
          ),
        },
        {
          title: 'Chip',
          description: 'Shown only on rows that need a person, or in a run header.',
          content: (
            <>
              {STATES.map((state) => (
                <StatusChip key={state} state={state} />
              ))}
            </>
          ),
        },
        {
          title: 'Chip with a label',
          content: (
            <>
              <StatusChip state="waiting" label="Question" />
              <StatusChip state="waiting" label="Budget reached" />
              <StatusChip state="succeeded" label="Merged" />
              <StatusChip state="failed" label="Checks failed" />
            </>
          ),
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const label of ['Queued', 'Starting', 'Running', 'Done', 'Failed', 'Stopped', 'Parked']) {
      await expect(canvas.getAllByText(label).length).toBeGreaterThanOrEqual(2);
    }
  },
};

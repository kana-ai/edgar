import { expect, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { GitBranchIcon, Icon } from '#ui/icon/index';
import { PropertyList } from './property-list';
import { StatusChip } from './status';

const meta = {
  title: 'Data display/Property list',
  component: PropertyList,
  args: {
    items: [
      { label: 'Ran on', value: 'Claude Code' },
      { label: 'Started', value: '09:21' },
      { label: 'Took', value: '3m 30s' },
      { label: 'Tokens', value: '48,210' },
      { label: 'Cost', value: '$0.42' },
    ],
  },
  decorators: [
    (Story) => (
      <div className="max-w-80">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PropertyList>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The step details panel of a finished model turn. */
export const StepDetails: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Took').tagName).toBe('DT');
    await expect(canvas.getByText('3m 30s').tagName).toBe('DD');
    await expect(canvas.getAllByRole('term')).toHaveLength(5);
  },
};

/** Values can be any node: a state chip, a branch, a long value that truncates. */
export const RichValues: Story = {
  args: {
    items: [
      { label: 'State', value: <StatusChip state="waiting" label="Question" /> },
      { label: 'Ticket', value: <span className="font-mono text-meta">PLAT-418</span> },
      {
        label: 'Branch',
        value: (
          <>
            <Icon icon={GitBranchIcon} size={14} className="text-muted" />
            <span className="truncate font-mono text-meta">
              edgar/plat-418-move-sessions-to-new-store
            </span>
          </>
        ),
      },
      { label: 'Stage', value: 'Build, 3 of 6' },
      { label: 'Asked by', value: 'Ada Park' },
    ],
  },
};

import type { ComponentProps, ReactNode } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { TimelineRow } from './timeline-row';
import type { TimelineStage, TimelineStep } from './types';

/** A 30 minute axis, as the run page draws for a run about 21 minutes in. */
const END = 1800;

const step = (over: Partial<TimelineStep> & Pick<TimelineStep, 'id' | 'label'>): TimelineStep => ({
  kind: 'model',
  state: 'done',
  span: { start: 204, end: 516 },
  ...over,
});

const ROWS = {
  model: step({ id: 'model', label: 'Stream the export in pages' }),
  tool: step({
    id: 'tool',
    kind: 'tool',
    label: 'bun test tests/audit',
    span: { start: 516, end: 654 },
  }),
  commit: step({
    id: 'commit',
    kind: 'commit',
    label: 'Commit 3f2a91c',
    span: { start: 654, end: 690 },
  }),
  live: step({
    id: 'live',
    label: 'Round 2',
    state: 'live',
    span: { start: 1104, end: 1260 },
    tag: { text: 'reviewing', tone: 'run' },
  }),
  failed: step({
    id: 'failed',
    label: 'Round 1: 2 notes',
    state: 'failed',
    span: { start: 690, end: 900 },
    tag: { text: 'changes asked', tone: 'bad' },
  }),
  waiting: step({
    id: 'waiting',
    kind: 'tool',
    label: 'Budget reached',
    state: 'waiting',
    span: { start: 900, end: 1080 },
    tag: { text: '$12 of $12', tone: 'wait' },
  }),
  stopped: step({ id: 'stopped', label: 'Round 3', state: 'stopped', tag: { text: 'stopped' } }),
  todo: step({
    id: 'todo',
    kind: 'tool',
    label: 'Open the pull request',
    state: 'todo',
    span: undefined,
  }),
} satisfies Record<string, TimelineStep>;

const STAGE: TimelineStage = {
  id: 'stage',
  number: 3,
  label: 'Build',
  state: 'done',
  span: { start: 192, end: 690 },
  steps: [],
};

const TODO_STAGE: TimelineStage = {
  id: 'todo-stage',
  number: 5,
  label: 'Checks',
  state: 'todo',
  tag: { text: 'not started' },
  steps: [],
};

/** A row is a list item, so every story draws it inside the timeline's list. */
const Steps = ({ label = 'Steps', children }: { label?: string; children: ReactNode }) => (
  <ol aria-label={label} className="m-0 w-full max-w-200 list-none p-0">
    {children}
  </ol>
);

const meta = {
  title: 'Timeline/Timeline row',
  component: TimelineRow,
  args: {
    row: ROWS.model,
    scaleEnd: END,
    selected: false,
    onSelect: fn<ComponentProps<typeof TimelineRow>['onSelect']>(),
  },
  argTypes: {
    row: { control: false },
    scaleEnd: { control: { type: 'range', min: 600, max: 3600, step: 60 } },
  },
  render: (args) => (
    <Steps>
      <TimelineRow {...args} />
    </Steps>
  ),
} satisfies Meta<typeof TimelineRow>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Model: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /Stream the export/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('model');
    await expect(canvasElement.querySelector('[data-bar="model"]')).not.toBeNull();
    await expect(within(canvasElement).getByText('5m 12s')).toBeVisible();
  },
};

export const Tool: Story = { args: { row: ROWS.tool } };

export const Commit: Story = { args: { row: ROWS.commit } };

export const Stage: Story = {
  args: { row: STAGE },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-bar="stage"]')).not.toBeNull();
    await expect(within(canvasElement).getByText('3')).toBeInTheDocument();
  },
};

export const Live: Story = { args: { row: ROWS.live } };

export const Failed: Story = {
  args: { row: ROWS.failed },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-bar="bad"]')).not.toBeNull();
    await expect(within(canvasElement).getByText('changes asked')).toHaveClass('text-bad');
  },
};

export const Waiting: Story = {
  args: { row: ROWS.waiting },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-bar="wait"]')).not.toBeNull();
  },
};

export const NotStarted: Story = {
  args: { row: TODO_STAGE },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-bar]')).toBeNull();
    await expect(within(canvasElement).getByText('not started')).toHaveAttribute(
      'data-side',
      'start',
    );
  },
};

export const Selected: Story = {
  args: { row: ROWS.failed, selected: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button')).toHaveAttribute('aria-current', 'true');
  },
};

/** The tag always sits after the bar; the run timeline sizes its axis so the tag fits. */
export const TagPlacement: Story = {
  render: (args) => (
    <Steps>
      <TimelineRow
        {...args}
        row={step({
          id: 'after',
          label: 'Fits after',
          span: { start: 120, end: 600 },
          tag: { text: 'after the bar' },
        })}
      />
    </Steps>
  ),
  play: async ({ canvasElement }) => {
    const tag = within(canvasElement).getByText('after the bar');
    await expect(tag).toHaveAttribute('data-side', 'after');
    const bar = canvasElement.querySelector('[data-bar]');
    if (bar === null) throw new Error('no bar');
    await expect(tag.getBoundingClientRect().left).toBeCloseTo(
      bar.getBoundingClientRect().right,
      0,
    );
  },
};

const GROUPS = [
  ['Kinds', [STAGE, ROWS.model, ROWS.tool, ROWS.commit]],
  ['States', [ROWS.live, ROWS.failed, ROWS.waiting, ROWS.stopped, ROWS.todo, TODO_STAGE]],
] as const;

/** Every kind and state on one 30 minute axis; a finished row keeps the colour of what it is. */
export const AllStates: Story = {
  render: () => (
    <Catalog
      sections={GROUPS.map(([title, rows]) => ({
        title,
        content: (
          <Steps label={title}>
            {rows.map((row) => (
              <TimelineRow
                key={row.id}
                row={row}
                scaleEnd={END}
                selected={row.id === 'model'}
                onSelect={() => undefined}
              />
            ))}
          </Steps>
        ),
      }))}
    />
  ),
};

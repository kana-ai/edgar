import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RunTimeline, type RunTimelineProps } from './run-timeline';
import type { TimelineStage } from './types';

const m = (minutes: number): number => Math.round(minutes * 60);

/** R-2492 on PLAT-409, 21 minutes in: Review round 1 sent it back, round 2 is running. */
const LIVE_RUN: readonly TimelineStage[] = [
  {
    id: 'triage',
    number: 1,
    label: 'Triage',
    state: 'done',
    span: { start: 0, end: m(0.6) },
    steps: [],
  },
  {
    id: 'plan',
    number: 2,
    label: 'Plan',
    state: 'done',
    span: { start: m(0.6), end: m(3.2) },
    steps: [
      {
        id: 'plan-write',
        kind: 'model',
        label: 'Write the plan',
        state: 'done',
        span: { start: m(0.9), end: m(3.2) },
      },
    ],
  },
  {
    id: 'build',
    number: 3,
    label: 'Build',
    state: 'done',
    span: { start: m(3.2), end: m(11.5) },
    steps: [
      {
        id: 'build-code',
        kind: 'model',
        label: 'Stream the export in pages',
        state: 'done',
        span: { start: m(3.4), end: m(8.6) },
      },
      {
        id: 'build-test',
        kind: 'tool',
        label: 'bun test tests/audit',
        state: 'done',
        span: { start: m(8.6), end: m(10.9) },
      },
      {
        id: 'build-commit',
        kind: 'commit',
        label: 'Commit 3f2a91c',
        state: 'done',
        span: { start: m(10.9), end: m(11.5) },
      },
    ],
  },
  {
    id: 'review',
    number: 4,
    label: 'Review',
    state: 'live',
    span: { start: m(11.5), end: m(21) },
    tag: { text: 'round 2', tone: 'run' },
    steps: [
      {
        id: 'review-1',
        kind: 'model',
        label: 'Round 1: 2 notes',
        state: 'failed',
        span: { start: m(11.5), end: m(15) },
        tag: { text: 'changes asked', tone: 'bad' },
      },
      {
        id: 'review-fix',
        kind: 'model',
        label: 'Address the notes',
        state: 'done',
        span: { start: m(15), end: m(18.4) },
      },
      {
        id: 'review-2',
        kind: 'model',
        label: 'Round 2',
        state: 'live',
        span: { start: m(18.4), end: m(21) },
        tag: { text: 'reviewing', tone: 'run' },
      },
    ],
  },
  {
    id: 'checks',
    number: 5,
    label: 'Checks',
    state: 'todo',
    tag: { text: 'not started' },
    steps: [],
  },
  {
    id: 'pr',
    number: 6,
    label: 'Pull request',
    state: 'todo',
    tag: { text: 'not started' },
    steps: [],
  },
];

/** API-31 stopped in Review: the run spent its $12 budget and waits for a person. */
const WAITING_RUN: readonly TimelineStage[] = [
  {
    id: 'plan',
    number: 1,
    label: 'Plan',
    state: 'done',
    span: { start: 0, end: m(4) },
    steps: [],
  },
  {
    id: 'build',
    number: 2,
    label: 'Build',
    state: 'done',
    span: { start: m(4), end: m(22) },
    steps: [],
  },
  {
    id: 'review',
    number: 3,
    label: 'Review',
    state: 'waiting',
    span: { start: m(22), end: m(38) },
    tag: { text: 'waiting on you', tone: 'wait' },
    steps: [
      {
        id: 'review-3',
        kind: 'model',
        label: 'Round 3',
        state: 'stopped',
        span: { start: m(22), end: m(31) },
        tag: { text: 'stopped' },
      },
      {
        id: 'budget',
        kind: 'tool',
        label: 'Budget reached',
        state: 'waiting',
        span: { start: m(31), end: m(38) },
        tag: { text: '$12 of $12', tone: 'wait' },
      },
    ],
  },
  { id: 'checks', number: 4, label: 'Checks', state: 'todo', steps: [] },
];

/** WEB-112 failed its unit tests in Checks. */
const FAILED_RUN: readonly TimelineStage[] = [
  {
    id: 'plan',
    number: 1,
    label: 'Plan',
    state: 'done',
    span: { start: 0, end: m(2.5) },
    steps: [],
  },
  {
    id: 'build',
    number: 2,
    label: 'Build',
    state: 'done',
    span: { start: m(2.5), end: m(14) },
    steps: [],
  },
  {
    id: 'review',
    number: 3,
    label: 'Review',
    state: 'done',
    span: { start: m(14), end: m(19) },
    tag: { text: 'approved' },
    steps: [],
  },
  {
    id: 'checks',
    number: 4,
    label: 'Checks',
    state: 'failed',
    span: { start: m(19), end: m(25.5) },
    tag: { text: '1 of 15 failed', tone: 'bad' },
    steps: [
      {
        id: 'lint',
        kind: 'tool',
        label: 'Lint',
        state: 'done',
        span: { start: m(19), end: m(19.3) },
      },
      {
        id: 'unit',
        kind: 'tool',
        label: 'Unit tests · web',
        state: 'failed',
        span: { start: m(19.3), end: m(25.5) },
        tag: { text: 'failed', tone: 'bad' },
      },
    ],
  },
  { id: 'pr', number: 5, label: 'Pull request', state: 'stopped', steps: [] },
];

const meta = {
  title: 'Timeline/Run timeline',
  component: RunTimeline,
  args: { stages: LIVE_RUN, now: m(21), onSelect: fn<RunTimelineProps['onSelect']>() },
  argTypes: {
    stages: { control: false },
    now: { control: { type: 'range', min: 0, max: m(30), step: 15 } },
    selectedKey: { control: 'text' },
  },
  render: function Render(args) {
    /* Local state, not useArgs: an args update re-renders the story and clears the fn() spy. */
    const [picked, setPicked] = useState<string>();
    return (
      <RunTimeline
        {...args}
        selectedKey={picked ?? args.selectedKey}
        onSelect={(id) => {
          args.onSelect(id);
          setPicked(id);
        }}
      />
    );
  },
} satisfies Meta<typeof RunTimeline>;

export default meta;

type Story = StoryObj<typeof meta>;

const rowButton = (canvasElement: HTMLElement, label: string): HTMLElement =>
  within(canvasElement).getByRole('button', { name: new RegExp(label) });

/** A live run: the now line, a live stage, a failed review round and the steps still to come. */
export const Live: Story = {
  play: async ({ args, canvasElement }) => {
    await expect(canvasElement.querySelector('[data-now]')).not.toBeNull();
    await expect(canvasElement.querySelector('[data-bar="live"]')).not.toBeNull();
    await expect(canvasElement.querySelector('[data-bar="bad"]')).not.toBeNull();
    const step = rowButton(canvasElement, 'Stream the export in pages');
    await userEvent.click(step);
    await expect(args.onSelect).toHaveBeenCalledWith('build-code');
    await expect(step).toHaveAttribute('aria-current', 'true');
  },
};

/** The selected step fills; selecting another moves the fill. */
export const Selected: Story = {
  args: { selectedKey: 'review-1' },
  play: async ({ args, canvasElement }) => {
    await expect(rowButton(canvasElement, 'Round 1: 2 notes')).toHaveAttribute(
      'aria-current',
      'true',
    );
    await userEvent.click(rowButton(canvasElement, 'Checks'));
    await expect(args.onSelect).toHaveBeenCalledWith('checks');
    await expect(rowButton(canvasElement, 'Round 1: 2 notes')).not.toHaveAttribute('aria-current');
  },
};

/** Stopped on the budget: the striped waiting bar, and no now line once the run is not moving. */
export const WaitingOnYou: Story = {
  args: { stages: WAITING_RUN, now: undefined },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-now]')).toBeNull();
    await expect(canvasElement.querySelectorAll('[data-bar="wait"]')).toHaveLength(2);
    await expect(within(canvasElement).getByText('$12 of $12')).toBeVisible();
  },
};

export const Failed: Story = {
  args: { stages: FAILED_RUN, now: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('1 of 15 failed')).toHaveClass('text-bad');
    await expect(canvasElement.querySelectorAll('[data-bar="bad"]')).toHaveLength(2);
  },
};

/** Just claimed: the axis keeps a one-minute floor so a few seconds still read. */
export const JustStarted: Story = {
  args: {
    now: 12,
    stages: [
      {
        id: 'triage',
        number: 1,
        label: 'Triage',
        state: 'live',
        span: { start: 0, end: 12 },
        steps: [
          {
            id: 'read',
            kind: 'model',
            label: 'Read API-29',
            state: 'live',
            span: { start: 2, end: 12 },
          },
        ],
      },
      { id: 'plan', number: 2, label: 'Plan', state: 'todo', steps: [] },
      { id: 'build', number: 3, label: 'Build', state: 'todo', steps: [] },
    ],
  },
};

/**
 * Measures each step's tree line against the tiles it joins: the rail on the stage number's centre, starting at the tile above, and the arm or corner on the step icon's middle, ending at its edge.
 * @param canvasElement The story's root.
 * @returns The largest error in pixels.
 */
const treeError = (canvasElement: HTMLElement): number => {
  const centre = (box: DOMRect) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
  let stage = { x: 0, bottom: 0 };
  let worst = 0;
  for (const li of canvasElement.querySelectorAll('ol[aria-label="Stages and steps"] > li')) {
    const tile = li.querySelector('button span[aria-hidden="true"]:not([data-tree])');
    const rail = li.querySelector('[data-tree="rail"], [data-tree="elbow"]');
    if (tile === null) continue;
    const box = tile.getBoundingClientRect();
    if (rail === null) {
      stage = { x: centre(box).x, bottom: box.bottom };
      continue;
    }
    const line = rail.getBoundingClientRect();
    const arm = li.querySelector('[data-tree="arm"]')?.getBoundingClientRect();
    const armY = arm === undefined ? line.bottom - 0.5 : arm.top + 0.5;
    const armEnd = arm === undefined ? line.right : arm.right;
    worst = Math.max(
      worst,
      Math.abs(line.left + 0.5 - stage.x),
      Math.abs(line.top - stage.bottom),
      Math.abs(armY - centre(box).y),
      Math.abs(box.left - armEnd),
    );
    stage = { x: stage.x, bottom: box.bottom };
  }
  return worst;
};

/** The tree line meets each step icon's middle and the stage number's centre to within a pixel. */
export const TreeLines: Story = {
  name: 'Tree lines',
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelectorAll('[data-tree]').length).toBeGreaterThan(0);
    await expect(treeError(canvasElement)).toBeLessThan(1);
  },
};

/** A stage's chevron folds its steps and their bars; with one folded the button offers Expand all, with all open Collapse all. */
export const StagesFold: Story = {
  name: 'Stages fold',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const chevron = canvas.getByRole('button', { name: 'Steps of Build' });
    await expect(chevron).toHaveAttribute('aria-expanded', 'true');
    chevron.focus();
    await userEvent.keyboard('{Enter}');
    await expect(chevron).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.queryByText('Stream the export in pages')).toBeNull();
    await expect(treeError(canvasElement)).toBeLessThan(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Expand all' }));
    await expect(chevron).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse all' }));
    await expect(canvasElement.querySelectorAll('[data-tree]')).toHaveLength(0);
    await expect(canvas.getByRole('button', { name: 'Steps of Review' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Expand all' }));
    await expect(canvas.getByText('Stream the export in pages')).toBeVisible();
    await expect(chevron).toHaveAttribute('aria-expanded', 'true');
  },
};

/** The now line and the running bars move every frame, not once a second. */
export const MovingNow: Story = {
  name: 'Moving now line',
  play: async ({ canvasElement }) => {
    const line = canvasElement.querySelector('[data-now]');
    const bar = canvasElement.querySelector('[data-bar="live"]');
    if (line === null || bar === null) throw new Error('no now line or live bar');
    const read = () => ({
      x: line.getBoundingClientRect().left,
      width: bar.getBoundingClientRect().width,
    });
    const frame = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    await frame();
    const start = read();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 400);
    });
    await frame();
    const later = read();
    await expect(later.x).toBeGreaterThan(start.x);
    await expect(later.width).toBeGreaterThan(start.width);
  },
};

export const LiveDark: Story = {
  name: 'Live, dark',
  globals: { colorScheme: 'dark' },
};

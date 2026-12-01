import { useEffect, useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import type { Turn } from './log-lines';
import { Transcript } from './transcript';

const TURNS: readonly Turn[] = [
  {
    id: 't1',
    kind: 'model',
    who: 'Claude Code',
    stage: 'plan',
    text: '## Plan\nThe export loads every row at once. I will:\n- stream it in pages of 500\n- put it behind an **admin-only** route in \x60src/audit/routes.ts\x60',
    time: '09:12:04',
  },
  {
    id: 't2',
    kind: 'tool',
    who: 'read_file',
    stage: 'implement',
    text: '{"path":"src/audit/export.ts","lines":120,"exports":["exportAudit","pageSize"]}',
    summary: 'src/audit/export.ts',
    time: '09:14:31',
    outcome: 'ok',
    took: '320ms',
  },
  {
    id: 't3',
    kind: 'tool',
    who: 'bash',
    stage: 'implement',
    summary: 'bun test tests/audit',
    text: Array.from(
      { length: 24 },
      (_, i) =>
        '\x1b[32m✓\x1b[0m tests/audit/export.test.ts > page ' +
        String(i + 1) +
        ' \x1b[2m(3ms)\x1b[0m',
    ).join('\n'),
    time: '09:19:02',
    outcome: 'ok',
    took: '4.2s',
  },
  {
    id: 't4',
    kind: 'tool',
    who: 'bash',
    stage: 'review',
    summary: 'bun test tests/audit',
    text: '\x1b[1;31mFAIL\x1b[0m tests/audit/export.test.ts\n  export without a role returns 200, \x1b[33mexpected 403\x1b[0m\n\x1b[31m1 failed\x1b[0m, 24 passed',
    time: '09:24:47',
    outcome: 'failed',
    took: '3.8s',
  },
  {
    id: 't5',
    kind: 'model',
    who: 'Claude Code',
    stage: 'review',
    text: 'Added \x60requireRole("admin")\x60 to the route. Running the tests again.',
    time: '09:31:15',
  },
];

const meta = {
  title: 'Data display/Transcript',
  component: Transcript,
  args: {
    note: 'Secrets are hidden before anything is saved',
    turns: TURNS,
    onDownload: () => undefined,
  },
  decorators: [
    (Story) => (
      <div className="flex h-[560px] max-w-200 flex-col">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Transcript>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Running: Story = {
  args: {
    live: true,
    loading: true,
    stages: {
      plan: { label: 'Plan', state: 'succeeded', took: '1m 02s' },
      implement: { label: 'Implement', state: 'succeeded', took: '6m 40s' },
      review: { label: 'Review', state: 'running' },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('log', { name: 'Run log' })).toHaveAttribute(
      'aria-live',
      'polite',
    );
    await expect(canvas.getByRole('button', { name: /Review/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await userEvent.click(canvas.getByRole('button', { name: /Implement/ }));
    await expect(canvas.getByRole('button', { name: /read_file/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  },
};

export const Failed: Story = {
  args: {
    stages: {
      plan: { label: 'Plan', state: 'succeeded', took: '1m 02s' },
      implement: { label: 'Implement', state: 'succeeded', took: '6m 40s' },
      review: { label: 'Review', state: 'failed', took: '2m 11s' },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: /Review/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Search' }));
    await userEvent.keyboard('expected');
    await expect(canvas.getByText('1 of 1')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('searchbox')).toBeNull();
  },
};

export const Finished: Story = {
  globals: { colorScheme: 'light' },
  args: {
    stages: {
      plan: { label: 'Plan', state: 'succeeded', took: '1m 02s' },
      implement: { label: 'Implement', state: 'succeeded', took: '6m 40s' },
      review: { label: 'Review', state: 'succeeded', took: '3m 05s' },
    },
  },
};

export const HugeLog: Story = {
  name: 'Huge log (20,000 lines)',
  args: {
    live: false,
    turns: [
      {
        id: 'huge',
        kind: 'tool',
        who: 'bash',
        stage: 'implement',
        summary: 'bun run build',
        text: Array.from(
          { length: 20_000 },
          (_, i) =>
            `\x1b[2m[${String(i + 1).padStart(5, '0')}]\x1b[0m compiled src/module-${i % 400}.ts \x1b[32mok\x1b[0m`,
        ).join('\n'),
        time: '10:02:09',
        outcome: 'ok',
        took: '2m 14s',
      },
    ],
    stages: { implement: { label: 'Implement', state: 'running' } },
  },
};

const STAGES = {
  plan: { label: 'Plan', state: 'succeeded', took: '1m 02s' },
  implement: { label: 'Implement', state: 'succeeded', took: '6m 40s' },
  review: { label: 'Review', state: 'running' },
} as const;

const LONG = [
  "error: src/audit/export.ts:48:17 - Type 'AuditRow | undefined' is not assignable to type 'AuditRow'. The value read from rows.at(page * size) can be undefined when the page runs past the last row; check it before handing it to toCsv, or read the page with slice so every row it holds is defined.",
  `stack: ${Array.from({ length: 12 }, (_, i) => `at frame${i} (src/audit/stream.ts:${40 + i}:9)`).join(' ')}`,
].join('\n');

/** A failed type check whose lines are far wider than the pane. */
export const LongLines: Story = {
  name: 'Long lines, wrapped and not',
  args: {
    turns: [
      ...TURNS,
      {
        id: 'long',
        kind: 'tool',
        who: 'bash',
        stage: 'review',
        summary: 'bunx tsrs --noEmit -p tsconfig.json',
        text: LONG,
        time: '09:33:40',
        outcome: 'failed',
        took: '6.1s',
      },
    ],
    stages: { ...STAGES, review: { label: 'Review', state: 'failed', took: '2m 40s' } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pane = canvas.getByRole('log', { name: 'Run log' });
    const wrap = canvas.getByRole('button', { name: 'Wrap lines' });
    const row = () => {
      const el = canvasElement.querySelector<HTMLElement>('[data-line="review-7"]');
      if (el === null) throw new Error('the long line is not drawn');
      return el;
    };
    await expect(wrap).toHaveAttribute('aria-pressed', 'true');
    await expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
    await expect(row().getBoundingClientRect().height).toBeGreaterThan(20);
    await expect(row().scrollHeight).toBeLessThanOrEqual(row().offsetHeight);
    await userEvent.click(wrap);
    await expect(wrap).toHaveAttribute('aria-pressed', 'false');
    await expect(row().getBoundingClientRect().height).toBe(20);
    await expect(pane.scrollWidth).toBeGreaterThan(pane.clientWidth);
    const panel = pane.parentElement?.parentElement;
    await expect(panel?.scrollWidth).toBe(panel?.clientWidth);
  },
};

/** With wrap off, a log of short lines in a narrow pane scrolls sideways no further than its longest line. */
export const ShortLinesUnwrapped: Story = {
  name: 'Short lines, not wrapped',
  decorators: [
    (Story) => (
      <div className="flex h-80 w-90 flex-col">
        <Story />
      </div>
    ),
  ],
  args: {
    turns: [
      {
        id: 'short',
        kind: 'model',
        who: 'Claude Code',
        stage: 'test',
        text: 'All 3 tests pass.',
        time: '09:30:00',
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pane = canvas.getByRole('log', { name: 'Run log' });
    const wrap = canvas.getByRole('button', { name: 'Wrap lines' });
    await userEvent.click(wrap);
    await expect(wrap).toHaveAttribute('aria-pressed', 'false');
    await expect(pane.scrollWidth).toBe(pane.clientWidth);
  },
};

/** Timestamps show by default and turn off from the header; the button shows it is pressed. */
export const Timestamps: Story = {
  args: { stages: STAGES },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole('button', { name: 'Timestamps' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getAllByText('09:31:15')[0]?.tagName).toBe('TIME');
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(canvas.queryByText('09:31:15')).toBeNull();
  },
};

/** The log fills the window over the page, its header kept; Escape leaves it. */
export const FullScreen: Story = {
  name: 'Full screen',
  args: { stages: STAGES },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Full screen' }));
    const panel = canvasElement.querySelector<HTMLElement>('[data-full]');
    if (panel === null) throw new Error('the log did not go full screen');
    const box = panel.getBoundingClientRect();
    await expect([box.left, box.top, box.width, box.height]).toEqual([
      0,
      0,
      window.innerWidth,
      window.innerHeight,
    ]);
    await expect(canvas.getByRole('button', { name: 'Exit full screen' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvasElement.querySelector('[data-full]')).toBeNull());
    await expect(canvas.getByRole('button', { name: 'Full screen' })).toBeVisible();
  },
};

const copied = fn<(text: string) => void>();

/** A line number copies the line and puts its anchor in the address, like a job log. */
export const CopyALine: Story = {
  name: 'Copy a line',
  args: { stages: STAGES, onCopy: copied },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy line 2' }));
    await expect(copied).toHaveBeenLastCalledWith('FAIL tests/audit/export.test.ts');
    await expect(window.location.hash).toBe('#review-2');
    await expect(canvasElement.querySelector('#review-2')).toHaveClass('bg-wait-soft');
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
  },
};

/** Starts with 30 lines of test output and adds one every 100ms, as a live run streams them. */
const Streaming = (props: Parameters<typeof Transcript>[0]) => {
  const [count, setCount] = useState(30);
  useEffect(() => {
    const timer = setInterval(() => {
      setCount((n) => Math.min(n + 1, 80));
    }, 100);
    return () => {
      clearInterval(timer);
    };
  }, []);
  const output = Array.from({ length: count }, (_, i) => `\x1b[32m✓\x1b[0m page ${i + 1} streamed`);
  return (
    <Transcript
      {...props}
      turns={[
        ...TURNS.slice(0, 3),
        {
          id: 'stream',
          kind: 'tool',
          who: 'bash',
          stage: 'review',
          summary: 'bun test --watch',
          text: output.join('\n'),
          time: '09:40:00',
        },
      ]}
    />
  );
};

/** New lines arrive while the run works: the log keeps the newest in view until the reader scrolls up. */
export const FollowNewLines: Story = {
  name: 'Follow new lines',
  args: { live: true, stages: STAGES },
  render: (args) => <Streaming {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pane = canvas.getByRole('log', { name: 'Run log' });
    await userEvent.click(canvas.getByRole('button', { name: /bun test --watch/ }));
    const gap = () => pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    await waitFor(() => expect(canvas.getByText(/page 45 streamed/)).toBeVisible(), {
      timeout: 8_000,
    });
    await expect(gap()).toBeLessThanOrEqual(40);
    pane.scrollTop = 0;
    pane.dispatchEvent(new Event('scroll'));
    const jump = await canvas.findByRole('button', { name: 'Jump to newest' });
    await expect(canvas.getByRole('button', { name: 'Follow newest lines' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await userEvent.click(jump);
    await waitFor(() => expect(gap()).toBeLessThanOrEqual(40));
    await expect(canvas.getByRole('button', { name: 'Follow newest lines' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  },
};

export const Dark: Story = {
  globals: { colorScheme: 'dark' },
  args: { live: true, stages: STAGES },
};

import { expect, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { type Check, ChecksList } from './checks-list';

const PASSED: readonly Check[] = [
  { id: 'lint', name: 'Lint · oxlint --type-aware', durationSeconds: 14 },
  { id: 'types', name: 'Type check · tsc --noEmit', durationSeconds: 41 },
  { id: 'format', name: 'Format · oxfmt --check', durationSeconds: 6 },
  { id: 'build', name: 'Build · web', durationSeconds: 96 },
  { id: 'e2e', name: 'End-to-end · audit log export', durationSeconds: 252 },
];

const FAILED: readonly Check[] = [
  {
    id: 'unit',
    name: 'Unit tests · api',
    durationSeconds: 78,
    error: `FAIL  tests/audit/export.test.ts > export > streams rows in pages of 500
  Expected: 500
  Received: 1000

  at tests/audit/export.test.ts:42:31`,
  },
];

const meta = {
  title: 'Data display/Checks list',
  component: ChecksList,
  args: { failed: FAILED, passed: PASSED },
  decorators: [
    (Story) => (
      <div className="max-w-160">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChecksList>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Failures come first with their output; passes stay single lines. */
export const FailedAndPassed: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const failed = canvas.getByRole('region', { name: 'Failed' });
    const passed = canvas.getByRole('region', { name: 'Passed' });
    await expect(within(failed).getByText(/Expected: 500/)).toBeVisible();
    await expect(within(passed).getAllByRole('listitem')).toHaveLength(5);
    await expect(passed.compareDocumentPosition(failed)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  },
};

export const AllPassed: Story = {
  args: { failed: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('region', { name: 'Failed' })).toBeNull();
    await expect(canvas.getByRole('region', { name: 'Passed' })).toBeVisible();
  },
};

export const SeveralFailed: Story = {
  args: {
    failed: [
      ...FAILED,
      {
        id: 'types',
        name: 'Type check · tsc --noEmit',
        durationSeconds: 39,
        error: `src/audit/export.ts:18:7 - error TS2322: Type 'string | undefined' is not assignable to type 'string'.`,
      },
    ],
    passed: PASSED.filter((check) => check.id !== 'types'),
  },
};

/** A passed check never shows output, even when the runner sent some. */
export const PassedHidesOutput: Story = {
  args: {
    failed: [],
    passed: [
      {
        id: 'lint',
        name: 'Lint · oxlint --type-aware',
        durationSeconds: 14,
        error: 'Found 0 warnings',
      },
    ],
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText('Found 0 warnings')).toBeNull();
  },
};

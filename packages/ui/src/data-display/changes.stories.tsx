import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { type ChangedFile, Changes, type ChangesProps } from './changes';
import type { DiffLine } from './diff';

const FILES: readonly ChangedFile[] = [
  { path: 'src/audit/export.ts', added: 118, removed: 12 },
  { path: 'src/audit/routes.ts', added: 24, removed: 3 },
  { path: 'tests/audit/export.test.ts', added: 86, removed: 0 },
  { path: 'docs/audit-log.md', added: 31, removed: 0 },
];

const DIFFS: Readonly<Record<string, readonly DiffLine[]>> = {
  'src/audit/export.ts': [
    { kind: 'context', number: 14, text: "import { db } from '../db';" },
    { kind: 'context', number: 15, text: '' },
    {
      kind: 'remove',
      number: 16,
      text: 'export const exportAll = async () => db.audit.findMany();',
    },
    { kind: 'add', number: 16, text: 'const PAGE = 500;' },
    { kind: 'add', number: 17, text: '' },
    { kind: 'add', number: 18, text: 'export async function* exportPages(from: Date, to: Date) {' },
    { kind: 'add', number: 19, text: '  let cursor: string | undefined;' },
    { kind: 'add', number: 20, text: '  do {' },
    {
      kind: 'add',
      number: 21,
      text: '    const rows = await db.audit.page({ from, to, cursor, take: PAGE });',
    },
    { kind: 'add', number: 22, text: '    yield rows;' },
    { kind: 'add', number: 23, text: '    cursor = rows.at(-1)?.id;' },
    { kind: 'add', number: 24, text: '  } while (cursor !== undefined);' },
    { kind: 'add', number: 25, text: '}' },
  ],
  'src/audit/routes.ts': [
    { kind: 'context', number: 8, text: "router.get('/audit', listAudit);" },
    {
      kind: 'add',
      number: 9,
      text: "router.get('/audit/export', requireRole('admin'), streamExport);",
    },
    { kind: 'context', number: 10, text: '' },
    { kind: 'remove', number: 11, text: "router.get('/audit/all', exportAll);" },
  ],
  'tests/audit/export.test.ts': [
    { kind: 'add', number: 1, text: "import { describe, expect, test } from 'bun:test';" },
    { kind: 'add', number: 2, text: '' },
    { kind: 'add', number: 3, text: "describe('export', () => {" },
    { kind: 'add', number: 4, text: "  test('streams rows in pages of 500', async () => {" },
  ],
  'docs/audit-log.md': [
    { kind: 'add', number: 1, text: '# Audit log export' },
    { kind: 'add', number: 2, text: '' },
    { kind: 'add', number: 3, text: 'Admins can download the audit log as CSV, a page at a time.' },
  ],
};

const linesOf = (path: string): readonly DiffLine[] => DIFFS[path] ?? [];

const meta = {
  title: 'Data display/Changes',
  component: Changes,
  args: {
    files: FILES,
    selectedKey: 'src/audit/export.ts',
    lines: linesOf('src/audit/export.ts'),
    onSelect: fn<ChangesProps['onSelect']>(),
  },
  argTypes: {
    files: { control: false },
    lines: { control: false },
    selectedKey: { control: 'select', options: FILES.map((file) => file.path) },
  },
  render: function Render(args) {
    /* Local state, not useArgs: an args update re-renders the story and clears the fn() spy. */
    const [picked, setPicked] = useState<string>();
    const selectedKey = picked ?? args.selectedKey;
    return (
      <Changes
        {...args}
        selectedKey={selectedKey}
        lines={linesOf(selectedKey)}
        onSelect={(key) => {
          args.onSelect(key);
          setPicked(key);
        }}
      />
    );
  },
} satisfies Meta<typeof Changes>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Choosing a file on the left shows its diff on the right. */
export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const diff = (): HTMLElement => canvas.getByRole('figure');
    await expect(within(diff()).getByText('src/audit/export.ts')).toBeVisible();
    /* Ligatures off, so `!==` keeps its three characters. */
    await expect(getComputedStyle(diff()).fontVariantLigatures).toBe('none');
    await userEvent.click(canvas.getByRole('button', { name: /src\/audit\/routes\.ts/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('src/audit/routes.ts');
    await expect(within(diff()).getByText('src/audit/routes.ts')).toBeVisible();
    await expect(within(diff()).getByText(/requireRole\('admin'\)/)).toBeVisible();
    const code = within(diff()).getByLabelText('Code');
    const row = within(diff()).getByText(/requireRole\('admin'\)/).parentElement;
    await expect(row?.getBoundingClientRect().right).toBe(code.getBoundingClientRect().right);
    await expect(canvas.getByRole('button', { name: /src\/audit\/routes\.ts/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  },
};

/** While review is still running, the diff closes with a note. */
export const WithNote: Story = {
  args: { note: 'Round 2 is still reviewing these changes' },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByText('Round 2 is still reviewing these changes'),
    ).toBeVisible();
  },
};

/** A new file shows only its added count. */
export const NewFile: Story = {
  args: { selectedKey: 'tests/audit/export.test.ts' },
  play: async ({ canvasElement }) => {
    const diff = within(within(canvasElement).getByRole('figure'));
    await expect(diff.getByText('+86')).toBeVisible();
    await expect(diff.queryByText(/^−/)).toBeNull();
  },
};

/** When the selected path is not among the files, no diff is drawn. */
export const NothingSelected: Story = {
  args: { selectedKey: '' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('figure')).toBeNull();
  },
};

const LONG =
  "    throw new AuditExportError('An export may cover ninety days at most, so split the window from the first of January to the thirtieth of June into two exports');";

/** A line wider than the diff scrolls inside the code; the file name and the line numbers hold still. */
export const LongLine: Story = {
  args: {
    lines: [
      { kind: 'context', number: 30, text: '  if (to.getTime() - from.getTime() > NINETY_DAYS) {' },
      { kind: 'add', number: 31, text: LONG },
      { kind: 'context', number: 32, text: '  }' },
    ],
  },
  render: (args) => <Changes {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const figure = canvas.getByRole('figure');
    const code = within(figure).getByLabelText('Code');
    await expect(code.scrollWidth).toBeGreaterThan(code.clientWidth);
    await expect(figure.scrollWidth).toBe(figure.clientWidth);
    await expect(within(code).getByText(LONG.trim())).toBeInTheDocument();
    const caption = within(figure).getByText('src/audit/export.ts');
    const before = caption.getBoundingClientRect().left;
    code.scrollLeft = 200;
    await expect(code.scrollLeft).toBeGreaterThan(0);
    await expect(caption.getBoundingClientRect().left).toBe(before);
  },
};

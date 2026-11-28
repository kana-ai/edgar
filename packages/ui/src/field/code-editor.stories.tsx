import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { CodeEditor, type CodeEditorProps } from './code-editor';

const TOML = [
  '# EDGAR settings',
  '[budgets]',
  'daily = 150',
  'monthly = "3k"',
  'per_run = 12',
].join('\n');

/** Holds the text, as a form would. */
const Stateful = (args: CodeEditorProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <CodeEditor
      {...args}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        args.onValueChange?.(next);
      }}
    />
  );
};

const meta = {
  title: 'Primitives/CodeEditor',
  component: Stateful,
  args: {
    label: 'edgar.toml',
    language: 'toml',
    value: TOML,
    className: 'w-140',
    changedLines: [3],
    onValueChange: fn<(value: string) => void>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const field = within(canvasElement).getByRole('textbox', { name: 'edgar.toml' });
    await userEvent.type(field, '0');
    await expect(args.onValueChange).toHaveBeenCalledTimes(1);
  },
};

export const WithProblem: Story = {
  name: 'With a problem',
  globals: { colorScheme: 'dark' },
  args: {
    problem: { line: 4, from: 10, to: 14, message: 'budgets.monthly must be a number, like 3000.' },
  },
  play: async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole('textbox', { name: 'edgar.toml' });
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(
      'Line 4: budgets.monthly must be a number, like 3000.',
    );
  },
};

export const ReadOnly: Story = { name: 'Read only', args: { readOnly: true, changedLines: [] } };

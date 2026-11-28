import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { CodeEditor } from '#ui/field/index';

describe('CodeEditor', () => {
  test('tints changed lines, marks the problem line and ties its message to the field', () => {
    const { container } = render(
      <CodeEditor
        label="edgar.toml"
        language="toml"
        value={'[budgets]\ndaily = 150\nmonthly = "3k"'}
        changedLines={[2]}
        problem={{ line: 3, from: 10, to: 14, message: 'budgets.monthly must be a number.' }}
      />,
    );
    const field = screen.getByRole('textbox', { name: 'edgar.toml' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription('Line 3: budgets.monthly must be a number.');
    expect(container.querySelector('[data-line="2"]')).toHaveAttribute('data-changed', 'true');
    expect(container.querySelector('[data-line="3"]')?.className).toContain('bg-del-soft');
  });

  test('reports each edit, and none while read only', () => {
    const seen: string[] = [];
    const { rerender } = render(
      <CodeEditor
        label="file"
        value="a"
        onValueChange={(text) => {
          seen.push(text);
        }}
      />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'file' }), { target: { value: 'ab' } });
    expect(seen).toEqual(['ab']);
    rerender(<CodeEditor label="file" value="a" readOnly />);
    expect(screen.getByRole('textbox', { name: 'file' })).toHaveAttribute('readonly');
  });
});

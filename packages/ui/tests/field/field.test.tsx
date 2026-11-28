import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { Field, Input, TextArea } from '#ui/field/index';

describe('Field', () => {
  test('the label names the input and the error is shown', () => {
    render(
      <Field.Root invalid>
        <Field.Label>Why (optional)</Field.Label>
        <Input placeholder="Waiting for a decision" />
        <Field.Error>Keep it under 200 characters.</Field.Error>
      </Field.Root>,
    );
    const input = screen.getByRole('textbox', { name: 'Why (optional)' });
    expect(input).toHaveClass('h-10');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Keep it under 200 characters.')).toBeInTheDocument();
  });

  test('the textarea is labelled and reports its text', () => {
    const typed: string[] = [];
    render(
      <Field.Root>
        <Field.Label>Note for the re-run</Field.Label>
        <TextArea
          onValueChange={(value) => {
            typed.push(value);
          }}
        />
      </Field.Root>,
    );
    const area = screen.getByRole('textbox', { name: 'Note for the re-run' });
    expect(area.tagName).toBe('TEXTAREA');
    fireEvent.change(area, { target: { value: 'Use the new queue client' } });
    expect(typed).toEqual(['Use the new queue client']);
  });
});

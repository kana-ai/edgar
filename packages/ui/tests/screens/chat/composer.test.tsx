import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { Composer } from '#ui/screens/chat/composer';
import type { Mention } from '#ui/screens/chat/types';

const runs: readonly Mention[] = [
  {
    group: 'Runs',
    id: 'widget-service#8',
    state: 'running',
    title: 'Fix the server limits',
    meta: 'widget-service',
  },
  {
    group: 'Runs',
    id: 'widget-service#7',
    state: 'failed',
    title: 'Fix the server limits',
    meta: 'widget-service',
  },
];

/**
 * Draws a composer, types a draft and sends it the way the test names.
 * @param draft What is typed.
 * @param how Which control sends.
 * @returns What the composer sent.
 */
function sent(draft: string, how: 'keys' | 'button'): readonly unknown[] {
  const onSend = mock((_text: string) => undefined);
  render(<Composer placeholder="Ask" mentions={runs} onSend={onSend} onAttach={() => undefined} />);
  const field = screen.getByLabelText('Message');
  fireEvent.change(field, { target: { value: draft } });
  if (how === 'keys') fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
  else fireEvent.click(screen.getByLabelText('Send'));
  return onSend.mock.calls.map(([text]) => text);
}

describe('Composer', () => {
  test('sending while the # menu is open tags the highlighted run, not the half-typed name', () => {
    expect(sent('why did #widget-service', 'keys')).toEqual(['why did #widget-service#8']);
  });

  test('the send button tags the highlighted run as well', () => {
    expect(sent('#widget', 'button')).toEqual(['#widget-service#8']);
  });

  test('a draft with no open menu is sent as typed', () => {
    expect(sent('what is running?', 'keys')).toEqual(['what is running?']);
  });

  test('Backspace right after a #mention selects all of it, so the browser deletes it whole', () => {
    render(
      <Composer
        placeholder="Ask"
        mentions={runs}
        onSend={() => undefined}
        onAttach={() => undefined}
      />,
    );
    const field = screen.getByLabelText('Message');
    if (!(field instanceof HTMLTextAreaElement))
      throw new Error('the message field is not a textarea');
    fireEvent.change(field, { target: { value: 'why #widget-service#8' } });
    field.setSelectionRange(21, 21);
    fireEvent.keyDown(field, { key: 'Backspace' });
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 21]);
  });

  test('Backspace inside plain text leaves the caret alone', () => {
    render(
      <Composer
        placeholder="Ask"
        mentions={runs}
        onSend={() => undefined}
        onAttach={() => undefined}
      />,
    );
    const field = screen.getByLabelText('Message');
    if (!(field instanceof HTMLTextAreaElement))
      throw new Error('the message field is not a textarea');
    fireEvent.change(field, { target: { value: 'why did it fail' } });
    field.setSelectionRange(7, 7);
    fireEvent.keyDown(field, { key: 'Backspace' });
    expect([field.selectionStart, field.selectionEnd]).toEqual([7, 7]);
  });
});

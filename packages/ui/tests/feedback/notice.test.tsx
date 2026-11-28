import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { Notice } from '#ui/feedback/index';

describe('Notice', () => {
  test('an error is an alert in the bad colour; other tones are status lines', () => {
    render(
      <>
        <Notice tone="bad">The tracker did not answer.</Notice>
        <Notice tone="ok">Sent once.</Notice>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The tracker did not answer.');
    expect(screen.getByRole('alert')).toHaveClass('text-bad');
    expect(screen.getByRole('status')).toHaveTextContent('Sent once.');
  });
});

import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { RowEnd } from '#ui/screens/integrations/list/row-end';
import type { Extension } from '#ui/screens/integrations/types';

const failing: Extension = {
  id: 'linear',
  name: 'Linear',
  sub: 'tracker',
  logo: 'linear',
  kind: 'tracker',
  health: { kind: 'healthy' },
  lastSignal: 'Version 1.0.0',
  end: { kind: 'fix', id: 'copy edgar doctor', label: 'Copy the fix', primary: false },
};

describe('RowEnd', () => {
  test('a fix sends its action, stays off while the statuses are stale, and no fix shows nothing', () => {
    const sent: string[] = [];
    const { rerender } = render(
      <RowEnd
        extension={failing}
        stale={false}
        onAction={(id, action) => {
          sent.push(`${id}:${action}`);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy the fix' }));
    expect(sent).toEqual(['linear:copy edgar doctor']);
    rerender(<RowEnd extension={failing} stale onAction={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Copy the fix' })).toHaveProperty('disabled', true);
    rerender(
      <RowEnd
        extension={{ ...failing, end: { kind: 'none' } }}
        stale={false}
        onAction={() => undefined}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});

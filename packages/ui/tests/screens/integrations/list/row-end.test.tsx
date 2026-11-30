import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { RowEnd } from '#ui/screens/integrations/list/row-end';
import type { Extension } from '#ui/screens/integrations/types';

const feeder: Extension = {
  id: 'linear',
  name: 'Linear',
  sub: 'feeder',
  logo: 'inbox',
  kind: 'feeder',
  health: { kind: 'healthy' },
  lastSignal: 'Version 1.0.0',
  end: { kind: 'switch', on: true },
};

describe('RowEnd', () => {
  test('a feeder shows its switch only with a handler, and the switch sends the new state', () => {
    const turned: boolean[] = [];
    const { unmount } = render(
      <RowEnd
        extension={feeder}
        canManage
        stale={false}
        onAction={() => undefined}
        onFeeder={(_id, on) => {
          turned.push(on);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Take new items from Linear' }));
    expect(turned).toEqual([false]);
    unmount();
    render(<RowEnd extension={feeder} canManage stale={false} onAction={() => undefined} />);
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

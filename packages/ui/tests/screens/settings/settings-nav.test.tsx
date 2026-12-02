import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { SettingsNav } from '#ui/screens/settings/settings-nav';

describe('SettingsNav', () => {
  test('shows only the pages it is given, in its own order', () => {
    render(
      <SettingsNav
        page="general"
        pages={['files', 'general', 'members']}
        onPage={() => undefined}
        members={2}
        paused={false}
      />,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'General',
      'Members2',
      'Files',
    ]);
  });

  test('shows every page when it is given none', () => {
    render(
      <SettingsNav page="general" onPage={() => undefined} members={undefined} paused={false} />,
    );
    expect(screen.getAllByRole('button').at(-1)?.textContent).toBe('Audit log');
    expect(screen.getAllByRole('button')).toHaveLength(14);
  });
});

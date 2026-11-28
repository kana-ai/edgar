import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { MembersSection } from '#ui/screens/settings/sections/members/members-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';

const editing: Editing = {
  readOnly: true,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};

const props = {
  members: [
    {
      id: 'ada@example.com',
      name: 'ada',
      email: 'ada@example.com',
      role: 'admin',
      lastActive: 'Not recorded',
      addedBy: 'edgar.toml',
    },
  ],
  invites: [],
  editing,
  narrow: true,
  onRoleChange: () => undefined,
  onInvite: () => undefined,
  onRemove: () => undefined,
  onCancelInvite: () => undefined,
} as const;

describe('MembersSection', () => {
  test('offers Load more with its note when there is a next page, and loads on a click', () => {
    const onLoad = mock(() => undefined);
    render(<MembersSection {...props} more={{ note: '1 of 3 members', onLoad }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect([screen.getByText('1 of 3 members').textContent, onLoad.mock.calls.length]).toEqual([
      '1 of 3 members',
      1,
    ]);
  });

  test('shows no Load more on the last page', () => {
    render(<MembersSection {...props} />);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

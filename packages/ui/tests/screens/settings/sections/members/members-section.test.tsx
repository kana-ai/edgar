import { describe, expect, test } from 'bun:test';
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
  test('pages the members with the same pager as every list', () => {
    const many = Array.from({ length: 25 }, (_unused, index) => ({
      ...props.members[0],
      id: `person-${index + 1}@example.com`,
      email: `person-${index + 1}@example.com`,
    }));
    render(<MembersSection {...props} members={many} />);
    expect(screen.getByText('1–20 of 25 members')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('21–25 of 25 members')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});

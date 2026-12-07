import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConnectionsSection } from '#ui/screens/settings/sections/connections-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';

const editing: Editing = {
  readOnly: true,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};

const tokens = [
  { id: 'tok_laptop', name: 'laptop', access: 'write', created: 'Mon', lastUsed: '10:02' },
  { id: 'tok_bot', name: 'bot', access: 'read', created: 'Yesterday' },
] as const;

describe('ConnectionsSection', () => {
  test('lists each token with what it may do and when it was used, and revokes the one asked', () => {
    const revoked: string[] = [];
    render(
      <ConnectionsSection
        data={{ tokens, address: null }}
        editing={editing}
        onMake={() => undefined}
        onRevoke={(tokenId) => {
          revoked.push(tokenId);
        }}
        onRetry={() => undefined}
        onCopy={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revoke: bot' }));
    expect([
      screen.getByText('Acts with your roles · made Mon · last used 10:02').textContent,
      screen.getByText('Read only · made Yesterday · never used').textContent,
      screen.queryByText(/Only Admins can change settings/),
      revoked,
    ]).toEqual([
      'Acts with your roles · made Mon · last used 10:02',
      'Read only · made Yesterday · never used',
      null,
      ['tok_bot'],
    ]);
  });

  test('offers one Make a token when there is none, and Retry when the tokens did not load', () => {
    let made = 0;
    const { rerender } = render(
      <ConnectionsSection
        data={{ tokens: [], address: null }}
        editing={editing}
        onMake={() => {
          made += 1;
        }}
        onRevoke={() => undefined}
        onRetry={() => undefined}
        onCopy={() => undefined}
      />,
    );
    const make = screen.getAllByRole('button', { name: 'Make a token' });
    make[0]?.click();
    rerender(
      <ConnectionsSection
        data={undefined}
        editing={editing}
        onMake={() => undefined}
        onRevoke={() => undefined}
        onRetry={() => undefined}
        onCopy={() => undefined}
      />,
    );
    expect([make.length, made, screen.getByRole('button', { name: 'Retry' }).textContent]).toEqual([
      1,
      1,
      'Retry',
    ]);
  });
});

describe('ConnectionsSection server address', () => {
  test('shows the address MCP clients connect to with a copy, and how to find it when the deployment sets none', () => {
    const copied: string[] = [];
    const { rerender } = render(
      <ConnectionsSection
        data={{ tokens: [], address: 'https://edgar.example.com/mcp' }}
        editing={editing}
        onMake={() => undefined}
        onRevoke={() => undefined}
        onRetry={() => undefined}
        onCopy={(text) => {
          copied.push(text);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Server address' }));
    rerender(
      <ConnectionsSection
        data={{ tokens: [], address: null }}
        editing={editing}
        onMake={() => undefined}
        onRevoke={() => undefined}
        onRetry={() => undefined}
        onCopy={() => undefined}
      />,
    );
    expect([
      copied,
      screen.getByText('Use the address people reach EDGAR at, followed by /mcp.').textContent,
    ]).toEqual([
      ['https://edgar.example.com/mcp'],
      'Use the address people reach EDGAR at, followed by /mcp.',
    ]);
  });
});

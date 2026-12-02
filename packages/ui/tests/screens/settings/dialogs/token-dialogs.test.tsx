import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { MakeTokenDialog } from '#ui/screens/settings/dialogs/token-dialogs';
import type { MadeToken, NewToken } from '#ui/screens/settings/types';

const token = `edgar_pat_${'Q'.repeat(43)}`;

describe('MakeTokenDialog', () => {
  test('asks for a name, makes the token, then shows it once with the command that connects Claude Code', async () => {
    const asked: NewToken[] = [];
    const copied: string[] = [];
    render(
      <MakeTokenDialog
        open
        onOpenChange={() => undefined}
        address="https://edgar.example.com/mcp"
        onMake={async (input): Promise<MadeToken> => {
          asked.push(input);
          return { ok: true, token };
        }}
        onCopy={(text) => {
          copied.push(text);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Make token' }));
    const refusal = await screen.findByText('Give the token a name, like laptop.');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' laptop ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make token' }));
    await screen.findByText('Copy your token now');
    const command = `claude mcp add --transport http edgar https://edgar.example.com/mcp --header "Authorization: Bearer ${token}"`;
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Connect Claude Code' }));
    expect([refusal.textContent, asked, screen.getByText(command).textContent, copied]).toEqual([
      'Give the token a name, like laptop.',
      [{ name: 'laptop', access: 'read' }],
      command,
      [command],
    ]);
  });

  test('keeps the form open with the server refusal', async () => {
    render(
      <MakeTokenDialog
        open
        onOpenChange={() => undefined}
        address={null}
        onMake={async (): Promise<MadeToken> => ({ ok: false, message: 'Refused here.' })}
        onCopy={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make token' }));
    expect((await screen.findByText('Refused here.')).textContent).toBe('Refused here.');
  });
});

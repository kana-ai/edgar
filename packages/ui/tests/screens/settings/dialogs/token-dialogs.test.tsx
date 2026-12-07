import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { MakeTokenDialog } from '#ui/screens/settings/dialogs/token-dialogs';
import type { MadeToken, NewToken } from '#ui/screens/settings/types';

const token = `edgar_pat_${'Q'.repeat(43)}`;

describe('MakeTokenDialog', () => {
  test('asks for a name, makes the token, then shows it once with the server address', async () => {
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
    const address = 'https://edgar.example.com/mcp';
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Token' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Server address' }));
    expect([refusal.textContent, asked, screen.getByText(address).textContent, copied]).toEqual([
      'Give the token a name, like laptop.',
      [{ name: 'laptop', access: 'read' }],
      address,
      [token, address],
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

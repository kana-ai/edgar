import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { AddKeyDialog } from '#ui/screens/settings/dialogs/key-dialogs';
import { KEY_PROVIDERS } from '#ui/screens/fixtures/settings';
import type { NewModelKey } from '#ui/screens/settings/types';

const loginFile = `{\n  "auth_mode": "chatgpt",\n  "tokens": { "access_token": "sentinel-access" }\n}\n`;

/**
 * Chooses an option of one of the dialog's selects, with the pointer steps a person's click makes.
 * @param label The select's name.
 * @param option The option's label.
 */
async function choose(label: string, option: RegExp): Promise<void> {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const chosen = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(chosen);
  fireEvent.mouseDown(chosen);
  fireEvent.pointerUp(chosen);
  fireEvent.mouseUp(chosen);
  fireEvent.click(chosen);
}

describe('AddKeyDialog', () => {
  test('takes a ChatGPT login as the whole pasted file, in a text area, and sends it unchanged', async () => {
    const added: NewModelKey[] = [];
    render(
      <AddKeyDialog
        open
        onOpenChange={() => undefined}
        providers={KEY_PROVIDERS}
        onAdd={(key) => {
          added.push(key);
          return { ok: true };
        }}
      />,
    );
    await choose('Provider', /OpenAI/);
    await choose('Kind', /Subscription/);
    const field = screen.getByLabelText('Login file');
    fireEvent.change(field, { target: { value: loginFile } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    expect([
      field.tagName,
      field.getAttribute('autocomplete'),
      field.getAttribute('spellcheck'),
      screen.queryByText(/edgar credentials add/),
      added,
    ]).toEqual([
      'TEXTAREA',
      'off',
      'false',
      null,
      [{ provider: 'openai', kind: 'subscription', value: loginFile }],
    ]);
  });

  test('keeps an API key in one hidden line and trims it', async () => {
    const added: NewModelKey[] = [];
    render(
      <AddKeyDialog
        open
        onOpenChange={() => undefined}
        providers={KEY_PROVIDERS}
        onAdd={(key) => {
          added.push(key);
          return { ok: true };
        }}
      />,
    );
    const field = screen.getByLabelText('Key');
    fireEvent.change(field, { target: { value: ' sk-ant-sentinel \n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check and add' }));
    expect([field.getAttribute('type'), added]).toEqual([
      'password',
      [{ provider: 'anthropic', kind: 'api_key', value: 'sk-ant-sentinel' }],
    ]);
  });
});

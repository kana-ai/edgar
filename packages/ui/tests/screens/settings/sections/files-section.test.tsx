import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { FilesSection } from '#ui/screens/settings/sections/files-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';

const editing: Editing = {
  readOnly: false,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};
const toml = '[workspace]\nname = "acme"\n';

describe('FilesSection', () => {
  test('shows edgar.toml read-only on View, and no Save or Discard', () => {
    render(<FilesSection files={{ config: 'export default {};', toml }} editing={editing} />);
    fireEvent.click(screen.getByRole('button', { name: 'View, edgar.toml' }));
    const editor = screen.getByRole('textbox', { name: 'edgar.toml' });
    expect([
      editor.hasAttribute('readonly'),
      screen.getByRole('button', { name: 'Hide, edgar.toml' }).getAttribute('aria-expanded'),
      screen.queryByRole('textbox', { name: 'edgar.config.ts' }),
      screen.queryByRole('button', { name: /Save|Discard/ }),
    ]).toEqual([true, 'true', null, null]);
  });

  test('lists .env by name with set or not set on View names', () => {
    const variables = [
      { name: 'EDGAR_DATABASE_URL', set: true },
      { name: 'OPENAI_API_KEY', set: false },
    ];
    render(<FilesSection files={{ toml, variables }} editing={editing} />);
    fireEvent.click(screen.getByRole('button', { name: 'View names, .env' }));
    const items = screen.getByRole('list', { name: '.env names' }).querySelectorAll('li');
    expect([...items].map((item) => item.textContent)).toEqual([
      'EDGAR_DATABASE_URLSet',
      'OPENAI_API_KEYNot set',
    ]);
  });

  test('says plainly that an absent edgar.config.ts is not in this deployment, with no button', () => {
    render(<FilesSection files={{ toml, variables: [] }} editing={editing} />);
    expect([
      screen.getByText('Not in this deployment').textContent,
      screen.queryByRole('button', { name: 'View, edgar.config.ts' }),
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ]).toEqual(['Not in this deployment', null, ['View, edgar.toml', 'View names, .env']]);
  });
});

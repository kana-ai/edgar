import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { FilesSection } from '#ui/screens/settings/sections/files-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';
import type { SettingsFile } from '#ui/screens/settings/types';

const editing: Editing = {
  readOnly: false,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};
const note = 'edgar.config.ts is code, so it is changed on the server, then edgard restarts.';
const toml: SettingsFile = {
  name: 'edgar.toml',
  language: 'toml',
  saved: '[workspace]\nname = "acme"\n',
};

describe('FilesSection', () => {
  test('shows edgar.config.ts read-only with its note, and no Save or Discard', () => {
    const code: SettingsFile = {
      name: 'edgar.config.ts',
      language: 'plain',
      saved: 'export default {};',
      note,
    };
    render(
      <FilesSection
        files={[code, toml]}
        written="sha256 aaaaaaaaaaaa"
        editing={editing}
        onChange={() => undefined}
        onSave={() => undefined}
        onDiscard={() => undefined}
      />,
    );
    const editor = screen.getByRole('textbox', { name: 'edgar.config.ts' });
    expect([
      screen.getAllByRole('tab').map((tab) => tab.textContent),
      editor.hasAttribute('readonly'),
      screen.getByText(note).textContent,
      screen.queryByRole('button', { name: /Save/ }),
      screen.queryByRole('button', { name: 'Discard' }),
      screen.queryByText('sha256 aaaaaaaaaaaa'),
    ]).toEqual([['edgar.config.ts', 'edgar.toml'], true, note, null, null, null]);
  });

  test('says plainly that an absent edgar.config.ts is not there, with no editor', () => {
    const absent = 'edgar.config.ts is not in the workspace root.';
    const code: SettingsFile = {
      name: 'edgar.config.ts',
      language: 'plain',
      saved: '',
      absent: true,
      note: absent,
    };
    render(
      <FilesSection
        files={[code, toml]}
        written=""
        editing={editing}
        onChange={() => undefined}
        onSave={() => undefined}
        onDiscard={() => undefined}
      />,
    );
    expect([
      screen.getByRole('heading', { name: 'No edgar.config.ts' }).tagName,
      screen.getByText(absent).textContent,
      screen.queryByRole('textbox'),
      screen.getByRole('img').getAttribute('aria-label'),
    ]).toEqual(['H3', absent, null, 'An empty filing drawer']);
  });
});

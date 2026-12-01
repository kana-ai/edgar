import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { GeneralSection } from '#ui/screens/settings/sections/general-section';
import type { Editing } from '#ui/screens/settings/sections/settings-rows';

const editing: Editing = {
  readOnly: true,
  admin: 'ada',
  change: undefined,
  justChanged: undefined,
  onEdit: () => undefined,
};

describe('GeneralSection', () => {
  test('lists every check, with no Load more', () => {
    const data = {
      name: 'demo',
      lastCheck: '1 of 2 passed',
      checks: [{ name: 'EDGAR_HOST is set', state: 'ok' }],
    } as const;
    render(<GeneralSection data={data} editing={editing} onOpenFiles={() => undefined} />);
    expect([
      screen.getByText('EDGAR_HOST is set').textContent,
      screen.queryByRole('button', { name: 'Load more' }),
    ]).toEqual(['EDGAR_HOST is set', null]);
  });

  test('shows the problem with a new name under the field, and never offers to edit the slug', () => {
    const problem = 'Keep the name to 60 characters.';
    const writable: Editing = { ...editing, readOnly: false };
    const change = {
      key: 'workspace.title',
      value: 'x'.repeat(61),
      file: 'edgar.toml',
      where: 'General',
      diff: { lines: [], added: 0, removed: 0 },
      command: 'edgar config set workspace.title x',
      problem,
      state: { kind: 'editing' },
    } as const;
    const data = { name: 'acme', title: 'Acme Robotics', lastCheck: '1 of 1 passed' };
    const { rerender } = render(
      <GeneralSection data={data} editing={writable} onOpenFiles={() => undefined} />,
    );
    const before = [
      screen.getByDisplayValue('Acme Robotics').getAttribute('aria-label'),
      screen.queryByRole('textbox', { name: 'Slug' }),
      screen.getByText('acme').tagName,
      screen.queryByRole('alert'),
    ];
    rerender(
      <GeneralSection
        data={data}
        editing={{ ...writable, change }}
        onOpenFiles={() => undefined}
      />,
    );
    expect([
      ...before,
      screen.getByRole('alert').textContent,
      screen.getByRole('textbox', { name: 'Name' }).getAttribute('aria-invalid'),
    ]).toEqual(['Name', null, 'CODE', null, problem, 'true']);
  });

  test('says a deployment with no public address has none', () => {
    render(
      <GeneralSection
        data={{ name: 'demo', publicAddress: null, lastCheck: '1 of 1 passed' }}
        editing={editing}
        onOpenFiles={() => undefined}
      />,
    );
    expect(screen.getByText('Public address').textContent).toBe('Public address');
    expect(screen.getByText('Not set').textContent).toBe('Not set');
  });

  test('hides the rows it has no source for, and marks a failed last check', () => {
    render(
      <GeneralSection
        data={{ name: 'demo', lastCheck: '9 of 10 passed, 1 skipped', lastCheckFailed: true }}
        editing={editing}
        onOpenFiles={() => undefined}
      />,
    );
    expect([
      screen.queryByText('Default time zone'),
      screen.queryByText('Working hours'),
      screen.queryByText('Version'),
      screen.queryByText('Public address'),
      screen.queryByText('Sign-in'),
      screen.getByText('Name').textContent,
      screen.getByText('9 of 10 passed, 1 skipped').textContent,
      screen.getByText('Failed').textContent,
    ]).toEqual([null, null, null, null, null, 'Name', 'Failed9 of 10 passed, 1 skipped', 'Failed']);
  });
});

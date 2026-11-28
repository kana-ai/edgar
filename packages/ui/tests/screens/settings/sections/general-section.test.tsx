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
  test('lists the checks of this page, with Load more only when there is a next page', () => {
    const data = {
      name: 'demo',
      lastCheck: '1 of 2 passed',
      checks: [{ name: 'EDGAR_HOST is set', state: 'ok' }],
    } as const;
    const { rerender } = render(
      <GeneralSection
        data={data}
        editing={editing}
        onOpenFiles={() => undefined}
        checksMore={{ note: '1 of 2 checks', onLoad: () => undefined }}
      />,
    );
    const first = [
      screen.getByText('EDGAR_HOST is set').textContent,
      screen.queryByRole('button', { name: 'Load more' }) !== null,
    ];
    rerender(<GeneralSection data={data} editing={editing} onOpenFiles={() => undefined} />);
    expect([...first, screen.queryByRole('button', { name: 'Load more' })]).toEqual([
      'EDGAR_HOST is set',
      true,
      null,
    ]);
  });

  test('shows the name rule as a quiet hint, then the problem under the field in its place', () => {
    const rule = 'Use lowercase letters, digits and dashes, starting with a letter or digit.';
    const writable: Editing = { ...editing, readOnly: false };
    const change = {
      key: 'workspace.name',
      value: 'ACME',
      file: 'edgar.toml',
      where: 'General',
      diff: { lines: [], added: 0, removed: 0 },
      command: 'edgar config set workspace.name ACME',
      problem: rule,
      state: { kind: 'editing' },
    } as const;
    const data = { name: 'acme', nameRule: rule, lastCheck: '1 of 1 passed' };
    const { rerender } = render(
      <GeneralSection data={data} editing={writable} onOpenFiles={() => undefined} />,
    );
    const quiet = [
      screen.getByText(rule).tagName,
      screen.queryByRole('alert'),
      screen.getByRole('textbox', { name: 'Workspace name' }).getAttribute('aria-invalid'),
    ];
    rerender(
      <GeneralSection
        data={data}
        editing={{ ...writable, change }}
        onOpenFiles={() => undefined}
      />,
    );
    expect([
      ...quiet,
      screen.getByRole('alert').textContent,
      screen.getAllByText(rule).length,
      screen.getByRole('textbox', { name: 'Workspace name' }).getAttribute('aria-invalid'),
    ]).toEqual(['SPAN', null, null, rule, 1, 'true']);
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
      screen.queryByText('Time zone'),
      screen.queryByText('Working hours'),
      screen.queryByText('Version'),
      screen.getByText('Workspace name').textContent,
      screen.getByText('9 of 10 passed, 1 skipped').textContent,
      screen.getByText('Failed').textContent,
    ]).toEqual([null, null, null, 'Workspace name', 'Failed9 of 10 passed, 1 skipped', 'Failed']);
  });
});

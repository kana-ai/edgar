import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { ExtensionList } from '#ui/screens/integrations/list/extension-list';
import type { Extension } from '#ui/screens/integrations/types';

const row = (id: string, kind: Extension['kind']): Extension => ({
  id,
  name: id,
  sub: kind,
  logo: 'inbox',
  kind,
  health: { kind: 'healthy' },
  lastSignal: 'Version 1.0.0',
  end: { kind: 'none' },
});

describe('ExtensionList', () => {
  test('ends with Load more only when there is a next page', () => {
    const list = (more?: { note: string; onLoad: () => void }) => (
      <ExtensionList
        extensions={[row('github', 'repository')]}
        canManage
        onOpen={() => undefined}
        onAction={() => undefined}
        onFeeder={() => undefined}
        more={more}
      />
    );
    const { rerender } = render(list({ note: '1 of 2 extensions', onLoad: () => undefined }));
    const first = screen.getByText('1 of 2 extensions').textContent;
    rerender(list());
    expect([first, screen.queryByRole('button', { name: 'Load more' })]).toEqual([
      '1 of 2 extensions',
      null,
    ]);
  });

  test('groups sign-in extensions under their own heading', () => {
    render(
      <ExtensionList
        extensions={[row('google-iap', 'signIn'), row('github', 'repository')]}
        canManage
        onOpen={() => undefined}
        onAction={() => undefined}
        onFeeder={() => undefined}
      />,
    );
    expect(
      screen.getAllByRole('region').map((region) => region.getAttribute('aria-label')),
    ).toEqual(['Repositories', 'Sign-in']);
  });
});

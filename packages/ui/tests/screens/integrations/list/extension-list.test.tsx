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

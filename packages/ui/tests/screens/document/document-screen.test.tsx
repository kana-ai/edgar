import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { type DocumentFrame, DocumentScreen } from '#ui/screens/document/index';
import type { ScreenDocument } from '#ui/screens/document/types';

const nothing = () => undefined;

const frame: DocumentFrame = {
  current: 'releases',
  waitingCount: 0,
  accountName: 'Ada Park',
  nav: {
    onNavigate: nothing,
    onSearch: nothing,
    onSettings: nothing,
    onTheme: nothing,
    theme: 'system',
    onCollapse: nothing,
  },
};

const show = (document: ScreenDocument, query: string) => {
  const went: string[] = [];
  render(
    <DocumentScreen
      frame={frame}
      document={document}
      query={query}
      onNavigate={(href) => {
        went.push(href);
      }}
      onCall={() => Promise.resolve({ ok: true })}
    />,
  );
  return went;
};

describe('DocumentScreen', () => {
  test('the way back is taken as written, not merged into the query', () => {
    const went = show(
      { title: 'Release notes', back: { label: 'Notes', href: '?tab=notes' }, blocks: [] },
      'view=notes&draft=2',
    );
    fireEvent.click(screen.getByRole('link', { name: 'Notes' }));
    expect(went).toEqual(['?tab=notes']);
  });

  test('a tab link merges into the query', () => {
    const went = show(
      {
        title: 'Releases',
        blocks: [
          {
            kind: 'tabs',
            items: [
              { label: 'Releases', href: '?tab=releases', selected: true },
              { label: 'Notes', href: '?tab=notes', selected: false },
            ],
          },
        ],
      },
      'project=web-api&tab=releases',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(went).toEqual(['?project=web-api&tab=notes']);
  });

  test('a table with no rows draws its empty state and no pager', () => {
    show(
      {
        title: 'Releases',
        blocks: [
          {
            kind: 'table',
            columns: [{ label: 'Tag' }],
            rows: [],
            pager: { page: 1, size: 10, total: 0 },
            empty: {
              kind: 'state',
              figure: 'sieve',
              title: 'No releases match',
              text: 'Clear the filters.',
            },
          },
        ],
      },
      '',
    );
    expect(screen.getByRole('heading', { name: 'No releases match' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  });
});

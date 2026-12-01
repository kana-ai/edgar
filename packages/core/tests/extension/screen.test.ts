import { describe, expect, test } from 'bun:test';
import { ScreenAction, ScreenDocument } from '../../src/index';

/**
 * Builds a link button to an address.
 * @param href The address.
 * @returns The action as an extension would send it.
 */
function linkTo(href: string) {
  return { kind: 'link', label: 'Open', href };
}

describe('a screen document', () => {
  test('parses a list with a pager, a filter and an empty state', () => {
    const parsed = ScreenDocument.safeParse({
      title: 'Releases',
      meta: 'Last deploy today at 14:20',
      blocks: [
        {
          kind: 'toolbar',
          filters: [{ name: 'fleet', label: 'Fleet', options: [{ value: 'prod', label: 'prod' }] }],
          clear: '?',
        },
        {
          kind: 'table',
          columns: [{ label: 'Release' }, { label: 'Merged', width: 112, align: 'end' }],
          rows: [
            {
              cells: [
                { kind: 'link', text: 'prod/2026-11-19--14h41', href: '?release=1' },
                {
                  kind: 'text',
                  text: 'Move every payments caller to idempotency keys',
                  detail: 'The old payments SDK call is removed.',
                  tags: [{ text: 'Breaking', tone: 'bad' }],
                },
                { kind: 'time', at: '2026-11-19T19:41:00Z' },
              ],
              footer: [{ kind: 'status', text: 'Live on prod', tone: 'ok' }],
            },
          ],
          pager: { page: 1, size: 10, total: 41, noun: 'releases' },
          empty: {
            kind: 'state',
            figure: 'drawer',
            title: 'No releases yet',
            text: 'Tags show here.',
          },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  test.each([
    'javascript:alert(1)',
    '//evil.example',
    '/\\evil.example',
    'http://plain.example',
    'data:text/html,x',
  ])('refuses a link to %s', (href) => {
    expect(ScreenAction.safeParse(linkTo(href)).success).toBe(false);
  });

  test.each(['?page=2', '/runs/r1', 'https://github.com/o/r/pull/1'])(
    'allows a link to %s',
    (href) => {
      expect(ScreenAction.safeParse(linkTo(href)).success).toBe(true);
    },
  );

  test('refuses a page size outside 10, 20 and 50', () => {
    const parsed = ScreenDocument.safeParse({
      title: 'Releases',
      blocks: [
        {
          kind: 'table',
          columns: [{ label: 'Release' }],
          rows: [],
          pager: { page: 1, size: 25, total: 0 },
          empty: { kind: 'state', figure: 'drawer', title: 'None', text: 'None yet.' },
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });

  test('refuses a download whose file name could leave its folder', () => {
    const parsed = ScreenAction.safeParse({
      kind: 'download',
      label: 'Download',
      filename: '../notes.md',
      text: '# Notes',
    });
    expect(parsed.success).toBe(false);
  });

  test('refuses a table column with no name, which a screen reader could not say', () => {
    const parsed = ScreenDocument.safeParse({
      title: 'Releases',
      blocks: [
        {
          kind: 'table',
          columns: [{ label: 'Release' }, { label: '' }],
          rows: [],
          empty: { kind: 'state', figure: 'drawer', title: 'None', text: 'None yet.' },
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});

import { describe, expect, test } from 'bun:test';
import { catalogDrift, cellsOf, type Catalog } from '../../src/check/catalogs';

const catalog: Catalog = {
  path: 'extensions/acme/src/error.ts',
  entries: {
    error_acme_down: {
      kind: 'unavailable',
      description: 'Acme at #{host} did not answer.',
      fix: 'Start Acme | retry.',
    },
    error_acme_denied: { kind: 'denied', description: 'Acme refused.', fix: 'Check the token.' },
  },
};

/**
 * Writes errors.md with one section for the acme catalog.
 * @param rows The table rows under its header.
 * @returns The page.
 */
function docOf(...rows: readonly string[]): string {
  return [
    '## acme extension',
    '',
    'Source: `extensions/acme/src/error.ts`',
    '',
    '| Code | Kind | Meaning | Fix |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

const down = `| ${cellsOf('error_acme_down', catalog.entries['error_acme_down'] ?? { kind: '', description: '', fix: '' }).join(' | ')} |`;
const denied = '| `error_acme_denied` | denied | Acme refused. | Check the token. |';

describe('cellsOf', () => {
  test('shows placeholders as <name> and escapes pipes', () => {
    expect(down).toBe(
      '| `error_acme_down` | unavailable | Acme at `<host>` did not answer. | Start Acme \\| retry. |',
    );
  });
});

describe('catalogDrift', () => {
  test('passes when every code has its row, whatever the padding', () => {
    expect(catalogDrift(docOf(down, denied.replaceAll(' | ', '   |   ')), [catalog])).toEqual([]);
  });

  test('names a missing row with the row to add', () => {
    expect(catalogDrift(docOf(down), [catalog]).map((each) => [each.code, each.fix])).toEqual([
      [
        'error_docs_code_undocumented',
        `Add this row to the section whose Source line names extensions/acme/src/error.ts: ${denied}`,
      ],
    ]);
  });

  test('names a changed row by its line, and an extra row', () => {
    const changed = '| `error_acme_denied` | denied | Acme said no. | Check the token. |';
    const extra = '| `error_acme_gone` | not_found | Gone. | None. |';
    expect(
      catalogDrift(docOf(down, changed, extra), [catalog]).map((each) => each.message),
    ).toEqual([
      'docs/reference/errors.md:8 shows error_acme_denied differently from extensions/acme/src/error.ts.',
      'docs/reference/errors.md:9 lists error_acme_gone, which extensions/acme/src/error.ts does not have.',
    ]);
  });

  test('names a catalog with no section, and a section with no catalog', () => {
    expect(
      catalogDrift(docOf(down, denied), [{ path: 'packages/core/src/error.ts', entries: {} }]),
    ).toMatchObject([
      { code: 'error_docs_catalog_undocumented' },
      { code: 'error_docs_source_unknown' },
    ]);
  });
});

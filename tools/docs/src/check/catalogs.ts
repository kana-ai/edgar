import { problem, type Problem, type Problems } from '@edgar/core';
import { errors } from '../error';

/** One entry of an error catalog, as errors.md shows it. */
export interface Entry {
  readonly kind: string;
  readonly description: string;
  readonly fix: string;
}

/** A package's error catalog, by the path of its file from the repository root. */
export interface Catalog {
  readonly path: string;
  readonly entries: Readonly<Record<string, Entry>>;
}

interface Row {
  readonly line: number;
  readonly cells: readonly string[];
}

/**
 * Writes the cells errors.md shows for one code: placeholders as `<name>`, and pipes escaped.
 * @param code The code.
 * @param entry Its catalog entry.
 * @returns The code, kind, meaning and fix cells.
 */
export function cellsOf(code: string, entry: Entry): readonly string[] {
  const cell = (text: string): string =>
    text.replace(/#\{(\w+)\}/g, '`<$1>`').replaceAll('|', '\\|');
  return [`\`${code}\``, entry.kind, cell(entry.description), cell(entry.fix)];
}

/**
 * Reads the rows of errors.md under each Source line.
 * @param doc The text of errors.md.
 * @returns Each section's line and rows by code, keyed by its catalog path.
 */
function sectionsOf(doc: string): ReadonlyMap<string, { line: number; rows: Map<string, Row> }> {
  const sections = new Map<string, { line: number; rows: Map<string, Row> }>();
  let rows: Map<string, Row> | undefined;
  doc.split('\n').forEach((text, index) => {
    const source = /^Source: `(.+)`$/.exec(text)?.[1];
    if (source !== undefined) {
      rows = new Map();
      sections.set(source, { line: index + 1, rows });
    } else if (text.startsWith('#')) rows = undefined;
    else if (rows !== undefined && text.startsWith('|')) {
      const cells = text
        .trim()
        .replace(/^\||\|$/g, '')
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim());
      const code = /^`(error_\w+)`$/.exec(cells[0] ?? '')?.[1];
      if (code !== undefined && !rows.has(code)) rows.set(code, { line: index + 1, cells });
    }
  });
  return sections;
}

/**
 * Compares errors.md with every error catalog, row by row.
 * @param doc The text of docs/reference/errors.md.
 * @param catalogs Every catalog of the repository.
 * @returns One problem per missing section, missing, changed or extra row, and unknown Source.
 */
export function catalogDrift(doc: string, catalogs: readonly Catalog[]): Problems {
  const sections = sectionsOf(doc);
  const drift: Problem[] = [];
  for (const catalog of catalogs) {
    const section = sections.get(catalog.path);
    if (section === undefined) {
      drift.push(problem(errors, 'error_docs_catalog_undocumented', { catalog: catalog.path }));
      continue;
    }
    for (const [code, entry] of Object.entries(catalog.entries)) {
      const cells = cellsOf(code, entry);
      const row = `| ${cells.join(' | ')} |`;
      const shown = section.rows.get(code);
      if (shown === undefined)
        drift.push(
          problem(errors, 'error_docs_code_undocumented', { code, catalog: catalog.path, row }),
        );
      else if (shown.cells.join('|') !== cells.join('|'))
        drift.push(
          problem(errors, 'error_docs_code_stale', {
            line: shown.line,
            code,
            catalog: catalog.path,
            row,
          }),
        );
    }
    for (const [code, shown] of section.rows)
      if (catalog.entries[code] === undefined)
        drift.push(
          problem(errors, 'error_docs_code_orphan', {
            line: shown.line,
            code,
            catalog: catalog.path,
          }),
        );
  }
  const known = new Set(catalogs.map((catalog) => catalog.path));
  for (const [path, section] of sections)
    if (!known.has(path))
      drift.push(
        problem(errors, 'error_docs_source_unknown', { line: section.line, catalog: path }),
      );
  return drift;
}

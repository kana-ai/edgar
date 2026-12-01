import { problem, type Problem, type Problems } from '@edgar/core';
import { errors } from '../error';
import type { Page } from './links';

/**
 * Finds each EDGAR_ variable the source names that environment.md does not list. A name the source builds from a prefix, such as EDGAR_SECRET_, is listed when the page names any variable with that prefix.
 * @param sources The source files, by path from the repository root.
 * @param doc The text of docs/reference/environment.md.
 * @returns One problem per variable, at its first use.
 */
export function undocumentedVariables(sources: readonly Page[], doc: string): Problems {
  const listed = [...new Set(doc.match(/EDGAR_[A-Z0-9_]+/g))];
  const reported = new Set<string>();
  const missing: Problem[] = [];
  for (const source of sources)
    for (const match of source.text.matchAll(/EDGAR_[A-Z0-9_]*[A-Z0-9]_?/g)) {
      const variable = match[0];
      const documented = variable.endsWith('_')
        ? listed.some((name) => name.startsWith(variable))
        : listed.includes(variable);
      if (documented || reported.has(variable)) continue;
      reported.add(variable);
      const line = source.text.slice(0, match.index).split('\n').length;
      missing.push(
        problem(errors, 'error_docs_variable_undocumented', { file: source.path, line, variable }),
      );
    }
  return missing;
}

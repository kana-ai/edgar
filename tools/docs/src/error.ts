import type { ErrorCatalog } from '@edgar/core';

/** Every way the docs can disagree with the repository, by code. */
export const errors = {
  error_docs_link_missing: {
    kind: 'invalid',
    description: '#{file}:#{line} links to #{target}, which does not exist.',
    fix: 'Point the link at a file that exists. A link in a change entry is relative to the repository root, since the entry moves into CHANGELOG.md.',
  },
  error_docs_anchor_missing: {
    kind: 'invalid',
    description:
      '#{file}:#{line} links to #{target}, but #{page} has no heading with the anchor #{anchor}.',
    fix: 'Link to a heading of #{page}, written as GitHub writes its anchor: lowercase, punctuation removed, spaces as dashes, and -1, -2 after a repeated heading.',
  },
  error_docs_catalog_undocumented: {
    kind: 'invalid',
    description: 'docs/reference/errors.md has no section whose Source line names #{catalog}.',
    fix: 'Add a section whose Source line names #{catalog}, with a row for each of its codes.',
  },
  error_docs_source_unknown: {
    kind: 'invalid',
    description:
      'docs/reference/errors.md:#{line} names #{catalog} as a Source, which is not an error catalog.',
    fix: 'Fix the path on the Source line, or remove the section.',
  },
  error_docs_code_undocumented: {
    kind: 'invalid',
    description: '#{code} in #{catalog} has no row in docs/reference/errors.md.',
    fix: 'Add this row to the section whose Source line names #{catalog}: #{row}',
  },
  error_docs_code_stale: {
    kind: 'invalid',
    description: 'docs/reference/errors.md:#{line} shows #{code} differently from #{catalog}.',
    fix: 'Replace the row with: #{row}',
  },
  error_docs_code_orphan: {
    kind: 'invalid',
    description: 'docs/reference/errors.md:#{line} lists #{code}, which #{catalog} does not have.',
    fix: 'Remove the row, or move it under the section of the catalog that has the code.',
  },
  error_docs_variable_undocumented: {
    kind: 'invalid',
    description:
      '#{file}:#{line} names #{variable}, which docs/reference/environment.md does not list.',
    fix: 'Add #{variable} to docs/reference/environment.md, with what it does and its default.',
  },
  error_docs_files_unlisted: {
    kind: 'unavailable',
    description: 'git ls-files failed in #{root}: #{output}',
    fix: 'Run bun run check from a Git checkout of the repository, with git on the PATH.',
  },
} as const satisfies ErrorCatalog;

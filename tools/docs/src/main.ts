import { problem, type Problems } from '@edgar/core';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { catalogDrift, type Catalog } from './check/catalogs';
import { brokenLinks, type Page } from './check/links';
import { undocumentedVariables } from './check/variables';
import { errors } from './error';

const catalogModule = z.object({
  errors: z.record(
    z.string(),
    z.object({ kind: z.string(), description: z.string(), fix: z.string() }),
  ),
});

/**
 * Reads files of the repository.
 * @param root The repository root.
 * @param paths Their paths from the root.
 * @returns Each path with its text.
 */
async function pagesOf(root: string, paths: readonly string[]): Promise<readonly Page[]> {
  return Promise.all(
    paths.map(async (path) => ({ path, text: await Bun.file(join(root, path)).text() })),
  );
}

/**
 * Runs every docs check on the repository.
 * @param root The repository root.
 * @returns Every problem found, or why the files could not be listed.
 */
async function problemsOf(root: string): Promise<Problems> {
  const listed = Bun.spawnSync(
    ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
    },
  );
  if (listed.exitCode !== 0)
    return [
      problem(errors, 'error_docs_files_unlisted', {
        root,
        output: listed.stderr.toString().trim(),
      }),
    ];
  const paths = listed.stdout
    .toString()
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(root, path)));
  const pages = await pagesOf(
    root,
    paths.filter((path) => path.endsWith('.md')),
  );
  const sources = await pagesOf(
    root,
    paths.filter((path) => /^(apps|packages|extensions|tools)\/[^/]+\/src\/.+\.tsx?$/.test(path)),
  );
  const catalogs: Catalog[] = [];
  for (const path of paths.filter((path) =>
    /^(apps|packages|extensions|tools)\/[^/]+\/src\/error\.ts$/.test(path),
  )) {
    const loaded: unknown = await import(join(root, path));
    catalogs.push({ path, entries: catalogModule.parse(loaded).errors });
  }
  const text = (path: string): string => pages.find((page) => page.path === path)?.text ?? '';
  return [
    ...brokenLinks(pages, (path) => existsSync(join(root, path))),
    ...catalogDrift(text('docs/reference/errors.md'), catalogs),
    ...undocumentedVariables(sources, text('docs/reference/environment.md')),
  ];
}

const found = await problemsOf(fileURLToPath(new URL('../../../', import.meta.url)));
for (const each of found) console.error(`${each.message}\nfix: ${each.fix}\n`);
process.exitCode = found.length === 0 ? 0 : 1;

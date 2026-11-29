import { isAbsolute, join, normalize } from 'node:path';

/** One entry of the assembled release, by its path under the release folder. */
export interface Entry {
  readonly path: string;
  readonly kind: 'file' | 'directory' | 'link';
  readonly target?: string;
}

/** What a tarball ships: compiled binaries, where a source file is a leak, or a package's sources, which are its content. */
export type Ships = 'binaries' | 'sources';

/**
 * Tells why one entry must not ship, if it must not.
 * @param entry The entry.
 * @param ships What the tarball ships.
 * @returns The reason, or undefined when it may ship.
 */
function reasonOf(entry: Entry, ships: Ships): string | undefined {
  const parts = entry.path.split('/');
  const name = parts.at(-1) ?? '';
  if (parts.some((part) => /^\.env(\..*)?$/.test(part))) return 'an environment file';
  if (parts.some((part) => part === 'tests' || part === '__tests__')) return 'a tests folder';
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return 'a test file';
  const modules = parts.indexOf('node_modules');
  if (modules !== -1 && parts[0] !== 'web') return 'node_modules outside the web server';
  if (
    ships === 'binaries' &&
    modules === -1 &&
    /\.[cm]?tsx?$/.test(name) &&
    !/\.d\.[cm]?ts$/.test(name)
  )
    return 'a source file';
  if (entry.kind === 'link') {
    const target = entry.target ?? '';
    const resolved = normalize(join(entry.path, '..', target));
    if (isAbsolute(target) || resolved.startsWith('..')) return 'a link that leaves the release';
  }
  return undefined;
}

/**
 * Finds every entry a tarball must not ship: environment files, tests, sources unless it ships a package's sources, node_modules outside the web server, and links that leave the tarball.
 * @param entries The assembled tarball's entries.
 * @param ships What the tarball ships.
 * @returns One line per forbidden entry, empty when the tarball is clean.
 */
export function forbiddenEntries(
  entries: readonly Entry[],
  ships: Ships = 'binaries',
): readonly string[] {
  return entries.flatMap((entry) => {
    const reason = reasonOf(entry, ships);
    return reason === undefined ? [] : [`${entry.path} (${reason})`];
  });
}

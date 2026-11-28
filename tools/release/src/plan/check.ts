import { isAbsolute, join, normalize } from 'node:path';

/** One entry of the assembled release, by its path under the release folder. */
export interface Entry {
  readonly path: string;
  readonly kind: 'file' | 'directory' | 'link';
  readonly target?: string;
}

/**
 * Tells why one entry must not ship, if it must not.
 * @param entry The entry.
 * @returns The reason, or undefined when it may ship.
 */
function reasonOf(entry: Entry): string | undefined {
  const parts = entry.path.split('/');
  const name = parts.at(-1) ?? '';
  if (parts.some((part) => /^\.env(\..*)?$/.test(part))) return 'an environment file';
  if (parts.some((part) => part === 'tests' || part === '__tests__')) return 'a tests folder';
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return 'a test file';
  const modules = parts.indexOf('node_modules');
  if (modules !== -1 && parts[0] !== 'web') return 'node_modules outside the web server';
  if (modules === -1 && /\.[cm]?tsx?$/.test(name) && !/\.d\.[cm]?ts$/.test(name))
    return 'a source file';
  if (entry.kind === 'link') {
    const target = entry.target ?? '';
    const resolved = normalize(join(entry.path, '..', target));
    if (isAbsolute(target) || resolved.startsWith('..')) return 'a link that leaves the release';
  }
  return undefined;
}

/**
 * Finds every entry the release must not ship: environment files, tests, sources, node_modules outside the web server, and links that leave the release.
 * @param entries The assembled release's entries.
 * @returns One line per forbidden entry, empty when the release is clean.
 */
export function forbiddenEntries(entries: readonly Entry[]): readonly string[] {
  return entries.flatMap((entry) => {
    const reason = reasonOf(entry);
    return reason === undefined ? [] : [`${entry.path} (${reason})`];
  });
}

/** The registry answers recorded once from the real registries, each trimmed to the fields the check reads, by file name in the registries folder. */
export type RecordedAnswer = 'pypi.json' | 'npm.json' | 'crates.txt' | 'go.txt' | 'pseudo.json';

/**
 * Reads one recorded registry answer's body.
 * @param name The file's name.
 * @returns The body.
 */
export async function recorded(name: RecordedAnswer): Promise<string> {
  return Bun.file(new URL(`./registries/${name}`, import.meta.url)).text();
}

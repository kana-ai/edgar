import type { DiffLine } from '@edgar/ui/data-display';

/** What mounting a built-in extension takes: the name it is imported under, where from, and the call in the extensions list. */
export type MountLines = {
  readonly exportName: string;
  readonly importFrom: string;
  readonly call: string;
};

/** The change that mounts an extension: the added lines with one line of context each side, numbered as in the new file, and how many lines it adds. */
export type MountChange = { readonly lines: readonly DiffLine[]; readonly added: number };

const importEnd =
  /^\s*(import\b.*\bfrom\s*['"][^'"]+['"]|\}\s*from\s*['"][^'"]+['"]|import\s*['"][^'"]+['"])\s*;?\s*$/;
const listStart = /^(\s*)extensions\s*:\s*\[\s*$/;

/**
 * Escapes a text for use inside a regular expression.
 * @param text The text.
 * @returns The text with every special character escaped.
 */
function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Writes the import line as `edgar init` writes it.
 * @param mount The extension's import.
 * @returns The import line.
 */
export function importLineOf(mount: Pick<MountLines, 'exportName' | 'importFrom'>): string {
  return `import { ${mount.exportName} } from '${mount.importFrom}';`;
}

/**
 * Picks the added lines and one line of context each side, numbered as in the new file.
 * @param marked Every line of the new file, with whether it is added.
 * @returns The diff lines.
 */
function hunksOf(marked: readonly { text: string; add: boolean }[]): DiffLine[] {
  const near = (index: number) =>
    [index - 1, index, index + 1].some((at) => marked[at]?.add === true);
  return marked.flatMap((line, index): DiffLine[] =>
    near(index) ? [{ kind: line.add ? 'add' : 'context', number: index + 1, text: line.text }] : [],
  );
}

/**
 * Adds an extension's import and call to edgar.config.ts as `edgar init` writes them: the import after the last import, the call last in the extensions list; a line already there is not added again.
 * shortcut: only a list written over several lines, as `edgar init` writes it, is found, and only a one-line import counts as already there; an inline `extensions: [...]` gives undefined, so the page shows the two lines alone.
 * @param content The text of edgar.config.ts.
 * @param mount The extension's import and call.
 * @returns The change, or undefined when the file has no extensions list to add to.
 */
export function mountChange(content: string, mount: MountLines): MountChange | undefined {
  const lines = content.split('\n');
  const start = lines.findIndex((line) => listStart.test(line));
  const indent = listStart.exec(lines[start] ?? '')?.[1] ?? '';
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith(`${indent}]`));
  if (start === -1 || length === -1) return undefined;
  const end = start + 1 + length;
  const name = escaped(mount.exportName);
  const imported = new RegExp(
    `^\\s*import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]${escaped(mount.importFrom)}['"]`,
  );
  const called = new RegExp(`^\\s*${name}\\s*\\(`);
  const additions = [
    ...(lines.slice(start + 1, end).some((line) => called.test(line))
      ? []
      : [{ at: end, text: `${indent}  ${mount.call},` }]),
    ...(lines.some((line) => imported.test(line))
      ? []
      : [
          {
            at: lines.findLastIndex((line) => importEnd.test(line)) + 1,
            text: importLineOf(mount),
          },
        ]),
  ].toSorted((left, right) => right.at - left.at);
  const marked = lines.map((text) => ({ text, add: false }));
  for (const addition of additions)
    marked.splice(addition.at, 0, { text: addition.text, add: true });
  return { lines: hunksOf(marked), added: additions.length };
}

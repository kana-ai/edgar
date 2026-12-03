import { describeThrown, err, fromThrowing, ok, type Result } from '@edgar/core';
import { parseArgs } from 'node:util';
import { readConfined, type Read } from '../code/file';
import { languageOf, supportedExtensions } from '../code/languages';
import { numbered, parseRange, splitLines } from '../code/lines';
import { find, outline, type Entry } from '../code/outline';
import { exitCodes, type Output } from './terminal';

const usage = `Usage:
  edgar code outline <file> [--root <folder>]              list functions, classes and types with their lines
  edgar code symbol <file> <name> [--root <folder>]        print one symbol whole, by name or Class.method
  edgar code lines <file> <a-b> [<a-b> ...] [--root <folder>]   print line ranges of any text file`;

/**
 * Parses a file's outline, refusing a language the parser does not read.
 * @param file The file read under the root.
 * @returns The outline, or why there is none.
 */
async function entriesOf(file: Read): Promise<Result<readonly Entry[], string>> {
  const language = languageOf(file.path);
  if (language === undefined)
    return err(
      `${file.path}: outline and symbol read ${supportedExtensions.join(' ')} files only; use edgar code lines`,
    );
  const entries = await outline(file.text, language);
  return entries.ok ? entries : err(`${file.path}: ${entries.error}`);
}

/**
 * Prints the outline: the line count, then one symbol per line, indented by nesting.
 * @param file The file read under the root.
 * @returns The text, or why there is none.
 */
async function printOutline(file: Read): Promise<Result<string, string>> {
  const entries = await entriesOf(file);
  if (!entries.ok) return entries;
  const head = `${file.path}  ${splitLines(file.text).length} lines`;
  const rows = entries.value.map(
    (entry) =>
      `${'  '.repeat(entry.depth)}${entry.start}-${entry.end}  ${entry.kind}  ${entry.qualified}`,
  );
  return ok([head, ...rows].join('\n'));
}

/**
 * Prints every symbol a name matches, whole, with line numbers.
 * @param file The file read under the root.
 * @param name A plain or dotted name.
 * @returns The text, or why there is none.
 */
async function printSymbol(file: Read, name: string): Promise<Result<string, string>> {
  const entries = await entriesOf(file);
  if (!entries.ok) return entries;
  const matches = find(entries.value, name);
  if (matches.length === 0)
    return err(`${file.path} has no symbol named ${name}; run edgar code outline ${file.path}`);
  const lines = splitLines(file.text);
  return ok(
    matches
      .map(
        (entry) =>
          `${file.path}:${entry.start}-${entry.end}  ${entry.kind}  ${entry.qualified}\n${numbered(lines, entry)}`,
      )
      .join('\n\n'),
  );
}

/**
 * Prints each line range of a file, with line numbers.
 * @param file The file read under the root.
 * @param ranges The ranges as written.
 * @returns The text, or the first range that is not one.
 */
function printLines(file: Read, ranges: readonly string[]): Result<string, string> {
  const lines = splitLines(file.text);
  const parts: string[] = [];
  for (const text of ranges) {
    const range = parseRange(text, lines.length);
    if (!range.ok) return err(`${file.path}: ${range.error}`);
    parts.push(
      `${file.path}:${range.value.start}-${range.value.end}\n${numbered(lines, range.value)}`,
    );
  }
  return ok(parts.join('\n\n'));
}

/**
 * Runs the action a file was read for.
 * @param action The word after `edgar code`.
 * @param file The file read under the root.
 * @param rest The words after the file.
 * @returns The text, or why there is none.
 */
function act(action: string, file: Read, rest: readonly string[]): Promise<Result<string, string>> {
  const [name] = rest;
  if (action === 'outline') return printOutline(file);
  if (action === 'symbol' && name !== undefined) return printSymbol(file, name);
  return Promise.resolve(printLines(file, rest));
}

/**
 * Reads code without a model turn per slice: an outline with line ranges, one symbol whole, or several line ranges in one call; it reads only files under `--root` (default: the current folder), symlinks resolved, up to 5 MB.
 * @param argv The words after `code`.
 * @param cwd The current folder, the default root.
 * @param output Where to write.
 * @returns The exit code.
 */
export async function code(argv: readonly string[], cwd: string, output: Output): Promise<number> {
  const parsed = fromThrowing(
    () =>
      parseArgs({
        args: [...argv],
        allowPositionals: true,
        options: { root: { type: 'string' } },
      }),
    describeThrown,
  );
  const [action = '', path, ...rest] = parsed.ok ? parsed.value.positionals : [];
  const known =
    (action === 'outline' && rest.length === 0) ||
    (action === 'symbol' && rest.length === 1) ||
    (action === 'lines' && rest.length > 0);
  if (!parsed.ok || path === undefined || !known) {
    output.fail(parsed.ok ? usage : `edgar code: ${parsed.error}\n\n${usage}`);
    return exitCodes.usage;
  }
  const file = await readConfined(parsed.value.values.root ?? cwd, path);
  const text = file.ok ? await act(action, file.value, rest) : file;
  if (!text.ok) {
    output.fail(`edgar code: ${text.error}`);
    return exitCodes.failed;
  }
  output.print(text.value);
  return exitCodes.ok;
}

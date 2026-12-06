/** The escapes git uses in a quoted path, besides octal bytes; any other escaped character, such as a quote or a backslash, stands for itself. */
const escapes: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  a: '\x07',
  b: '\b',
  f: '\f',
  v: '\v',
};

/**
 * Decodes the body of a path git quoted: C escapes and octal bytes, read as UTF-8.
 * @param body The path between its quotes.
 * @returns The path.
 */
function unquoted(body: string): string {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index += 1) {
    const char = body.charAt(index);
    const octal = char === '\\' ? /^[0-7]{3}/.exec(body.slice(index + 1)) : null;
    const next = body.charAt(index + 1);
    if (octal !== null) bytes.push(Number.parseInt(octal[0], 8));
    else if (char === '\\') bytes.push(...encoder.encode(escapes[next] ?? next));
    else bytes.push(...encoder.encode(char));
    if (octal !== null) index += 3;
    else if (char === '\\') index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * Reads one name as git wrote it in a diff: quoted when it holds a tab, a newline, a quote, a backslash or, unless `core.quotePath` is off, a non-ASCII byte; else as it is.
 * @param name The name, with its `a/` or `b/` prefix.
 * @returns The name decoded, prefix and all.
 */
function nameOf(name: string): string {
  const quoted = name.length > 1 && name.startsWith('"') && name.endsWith('"');
  return quoted ? unquoted(name.slice(1, -1)) : name;
}

/**
 * Reads the path a `--- ` or `+++ ` line of a git diff names: quoted or not, followed by a tab when it holds a space, prefixed `a/` or `b/`.
 * @param line The diff line.
 * @returns The path, or nothing for any other line and for the empty side of an added or deleted file.
 */
export function diffHeaderPath(line: string): string | undefined {
  if (!line.startsWith('--- ') && !line.startsWith('+++ ')) return undefined;
  const name = nameOf(line.slice(4).split('\t')[0] ?? '');
  if (name === '/dev/null' || name === '') return undefined;
  return /^[ab]\//.test(name) ? name.slice(2) : name;
}

/**
 * Reads the path a `diff --git` line names when both its sides name the same path, quoted or not, which is all such a line can say for sure, since a name may hold ` b/`; a file whose change has no `---` and `+++` lines, such as an empty new file, is named only there.
 * @param line The diff line.
 * @returns The path, or nothing for any other line and for one whose sides differ.
 */
export function diffGitPath(line: string): string | undefined {
  if (!line.startsWith('diff --git ')) return undefined;
  const rest = line.slice('diff --git '.length);
  const quoted = /^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/.exec(rest);
  const sides =
    quoted === null
      ? [rest.slice(0, (rest.length - 1) / 2), rest.slice((rest.length + 1) / 2)]
      : [unquoted(quoted[1] ?? ''), unquoted(quoted[2] ?? '')];
  const [old = '', name = ''] = sides;
  const agree = old.startsWith('a/') && name.startsWith('b/') && old.slice(2) === name.slice(2);
  return agree && name.length > 2 ? name.slice(2) : undefined;
}

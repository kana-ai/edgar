import { expandFlags, lexShell, type Redirect } from './lexer';

/** The tools whose `command` input is a shell line, read by the lexer. */
export const shellTools: ReadonlySet<string> = new Set([
  'shell',
  'shell.readonly',
  'shell.scratch',
]);

/** The commands a shell line really runs, each as its words, and the redirects of the lines they came from. */
export interface RealCommands {
  readonly commands: readonly (readonly string[])[];
  readonly redirects: readonly Redirect[];
}

/** How a command that runs another one is read: its options that take a value, a lone `-` it takes as an option, and how many plain words come before the command it runs. */
interface Wrapper {
  readonly valued: ReadonlySet<string>;
  readonly lone?: boolean;
  readonly before: number;
}

/** The most commands one line may nest, through wrappers and shell strings, before the guard stops reading it. */
const nestLimit = 8;

/** A wrapper with no option that takes a value and no word before its command. */
const plain: Wrapper = { valued: new Set<string>(), before: 0 };

/** The commands that only run the command their later words name. */
const wrappers: ReadonlyMap<string, Wrapper> = new Map([
  ['timeout', { valued: new Set(['-s', '--signal', '-k', '--kill-after']), before: 1 }],
  ['env', { valued: new Set(['-u', '--unset', '-C', '--chdir']), lone: true, before: 0 }],
  ['nice', { valued: new Set(['-n', '--adjustment']), before: 0 }],
  ['nohup', plain],
  ['stdbuf', { valued: new Set(['-i', '-o', '-e']), before: 0 }],
  ['time', { valued: new Set(['-f', '--format', '-o', '--output']), before: 0 }],
  ['command', plain],
  ['exec', { valued: new Set(['-a']), before: 0 }],
  ['setsid', plain],
  [
    'ionice',
    { valued: new Set(['-c', '--class', '-n', '--classdata', '-p', '-P', '-u']), before: 0 },
  ],
  ['taskset', { valued: new Set<string>(), before: 1 }],
  ['chrt', { valued: new Set(['-T', '-P', '-D']), before: 1 }],
  ['flock', { valued: new Set(['-w', '--timeout', '-E', '--conflict-exit-code']), before: 1 }],
  [
    'xargs',
    {
      valued: new Set([
        '-I',
        '-n',
        '-P',
        '-L',
        '-d',
        '-E',
        '-s',
        '-a',
        '--max-args',
        '--max-procs',
      ]),
      before: 0,
    },
  ],
  ['busybox', plain],
  ['builtin', plain],
]);

/** The shells whose `-c` runs a string as a shell line, with their options that take a value. */
const shells: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  ['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash'].map((name) => [
    name,
    new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']),
  ]),
);

/** The `find` actions that run a command up to a `;` or `+`. */
const finds = new Set(['-exec', '-execdir', '-ok', '-okdir']);

/**
 * Drops the variable assignments that lead a command, so `A=1 git push` is read as `git push`.
 * @param words The command's words.
 * @returns The words from the command name on.
 */
function withoutAssignments(words: readonly string[]): readonly string[] {
  const name = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  return name === -1 ? [] : words.slice(name);
}

/**
 * Takes out the copies of each grouped flag's letters the lexer puts after it, so `-lc -l -c` reads as `-lc` and the word after a flag is its value.
 * @param words The command's words, as the lexer gives them.
 * @returns The words without those copies.
 */
function collapsed(words: readonly string[]): readonly string[] {
  const kept: string[] = [];
  let index = 0;
  while (index < words.length) {
    const word = words[index] ?? '';
    const copies = expandFlags(word).slice(1);
    const follows = copies.length > 0 && copies.every((copy, at) => words[index + 1 + at] === copy);
    kept.push(word);
    index += 1 + (follows ? copies.length : 0);
  }
  return kept;
}

/**
 * Gives one command as the guard judges it, with each grouped flag's letters after it again, so a rule can name either.
 * @param words The command's words.
 * @returns The command.
 */
function plainly(words: readonly string[]): RealCommands {
  return { commands: [words.flatMap(expandFlags)], redirects: [] };
}

/**
 * Names a command by its last path part, so `/usr/bin/env` is read as `env`.
 * @param word The command's first word.
 * @returns The name.
 */
export function commandName(word: string | undefined): string {
  return (word ?? '').split('/').at(-1) ?? '';
}

/**
 * Finds where a wrapper's options end: a `--` ends them, a word that does not start with `-` is the next plain word, and an option the wrapper names takes the word after it.
 * @param words The wrapper's words, its name first.
 * @param wrapper How the wrapper is read.
 * @returns The index of the first word after the options.
 */
function afterOptions(words: readonly string[], wrapper: Wrapper): number {
  let index = 1;
  while (index < words.length) {
    const word = words[index] ?? '';
    if (word === '--') return index + 1;
    if (!(word === '-' && wrapper.lone === true) && !/^-./.test(word)) return index;
    index += wrapper.valued.has(word) ? 2 : 1;
  }
  return index;
}

/**
 * Reads a shell line run from a string, one level deeper.
 * @param line The line.
 * @param depth How deep the string is nested.
 * @returns The commands it runs, or undefined when it cannot be read.
 */
function lexed(line: string, depth: number): RealCommands | undefined {
  const parsed = lexShell(line);
  if (!parsed.ok) return undefined;
  const commands: (readonly string[])[] = [];
  const redirects: Redirect[] = [];
  for (const command of parsed.value) {
    const real = realCommands(command.words, depth + 1);
    if (real === undefined) return undefined;
    commands.push(...real.commands);
    redirects.push(...command.redirects, ...real.redirects);
  }
  return { commands, redirects };
}

/**
 * Reads what a shell runs: with `-c`, alone or in a short cluster, the first word after its options as a shell line; with a script, the shell as it is; with `-s` or no script, its input, which the guard cannot read.
 * @param words The shell's words, its name first.
 * @param valued The shell's options that take a value.
 * @param depth How deep the shell is nested.
 * @returns The commands it runs, or undefined when it cannot be read.
 */
function shellString(
  words: readonly string[],
  valued: ReadonlySet<string>,
  depth: number,
): RealCommands | undefined {
  let index = 1;
  let string = false;
  let input = false;
  while (index < words.length) {
    const word = words[index] ?? '';
    if (word === '--') {
      index += 1;
      break;
    }
    if (!/^[-+]./.test(word)) break;
    if (word === '--version' || word === '--help') return plainly(words);
    if (/^-[a-zA-Z]+$/.test(word)) {
      string ||= word.includes('c');
      input ||= word.includes('s');
    }
    index += valued.has(word) ? 2 : 1;
  }
  const next = words[index];
  if (string) return next === undefined ? undefined : lexed(next, depth);
  return input || next === undefined ? undefined : plainly(words);
}

/**
 * Reads what `find` runs: itself, and each command an `-exec`, `-execdir`, `-ok` or `-okdir` runs up to its `;` or `+`.
 * @param words The find's words.
 * @param depth How deep it is nested.
 * @returns The commands, or undefined when an action never ends.
 */
function found(words: readonly string[], depth: number): RealCommands | undefined {
  const commands: (readonly string[])[] = [words.flatMap(expandFlags)];
  const redirects: Redirect[] = [];
  let index = 0;
  while (index < words.length) {
    if (!finds.has(words[index] ?? '')) {
      index += 1;
      continue;
    }
    const end = words.findIndex((word, at) => at > index && (word === ';' || word === '+'));
    if (end === -1) return undefined;
    const real = realCommands(words.slice(index + 1, end), depth + 1);
    if (real === undefined) return undefined;
    commands.push(...real.commands);
    redirects.push(...real.redirects);
    index = end + 1;
  }
  return { commands, redirects };
}

/**
 * Reads what one command of a shell line really runs, so a rule matches `timeout 20 curl`, `sh -c 'curl'`, `xargs curl` or `find -exec curl` as `curl`: the leading assignments dropped, each wrapper with its options, a shell's `-c` string, `eval`, `watch` and `flock -c` read as shell lines, and `find` actions; `command -v` only looks a name up.
 * shortcut: a wrapper is known by its name in the tables above; one whose command cannot be read, such as `env -S` or a shell reading its input, is refused, and a command the tables do not name is judged as it is. Not read, so the network sandbox stays their boundary: script files the session writes (`bash x.sh`, `./x.sh`, `. x`), interpreters (`python -c`, `node -e`), and other spellings of a command a rule names (`npm ci` for `npm install`).
 * @param words The command's words.
 * @param depth How deep it is nested; none at the top.
 * @returns The commands, or undefined when the guard cannot read what runs.
 */
export function realCommands(words: readonly string[], depth = 0): RealCommands | undefined {
  if (depth > nestLimit) return undefined;
  const rest = collapsed(withoutAssignments(words));
  const name = commandName(rest[0]);
  const shell = shells.get(name);
  if (shell !== undefined) return shellString(rest, shell, depth);
  if (name === 'eval') return lexed(rest.slice(1).join(' '), depth);
  if (name === 'watch') return lexed(rest.slice(afterOptions(rest, watchOptions)).join(' '), depth);
  if (name === 'find') return found(rest, depth);
  if (name === 'command' && /^-[a-zA-Z]+$/.test(rest[1] ?? '') && /[vV]/.test(rest[1] ?? ''))
    return plainly(rest);
  const wrapper = wrappers.get(name);
  if (wrapper === undefined) return plainly(rest);
  const end = afterOptions(rest, wrapper);
  if (name === 'env' && rest.slice(1, end).some(splitsString)) return undefined;
  const inner = rest.slice(end + wrapper.before);
  if (name === 'flock' && /^(-c|--command)$/.test(inner[0] ?? ''))
    return inner[1] === undefined ? undefined : lexed(inner[1], depth);
  return inner.length === 0 ? plainly(rest) : realCommands(inner, depth + 1);
}

/**
 * Tells whether an option of `env` runs a string it splits into a command, which the guard cannot read: `-S`, a short cluster holding `S`, or `--split-string`.
 * @param word The option.
 * @returns Whether it splits a string.
 */
function splitsString(word: string): boolean {
  return word.startsWith('--split') || (!word.startsWith('--') && word.includes('S'));
}

/** How `watch` is read: its options that take a value, before the command it runs as a shell line. */
const watchOptions: Wrapper = {
  valued: new Set(['-n', '--interval', '-q', '--equexit']),
  before: 0,
};

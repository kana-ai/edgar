import { fromThrowing } from '@edgar/core';
import { z } from 'zod';

/** A tool a checkout needs: its name in the tool registry, the version asked for or latest, and the file or command that asks for it. */
export interface WantedTool {
  readonly name: string;
  readonly version: string;
  readonly source: string;
}

/** A project command whose programs a checkout needs: a check or a setup step, by name. */
export interface ToolCommand {
  readonly kind: 'check' | 'setup';
  readonly name: string;
  readonly run: string;
}

/** The files at a checkout's root that can pin a tool version. */
export const pinFiles = [
  'mise.toml',
  '.mise.toml',
  '.tool-versions',
  '.nvmrc',
  '.node-version',
  'package.json',
  'rust-toolchain.toml',
  'rust-toolchain',
  '.python-version',
] as const;

/** A tool name mise takes: a registry name, or an aqua package such as aqua:rhysd/actionlint. */
const toolName = /^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._/-]*)?$/i;

/** A version mise takes as a plain version, a prefix, an alias such as lts, or latest; never a path or a source reference. */
const toolVersion = /^[a-z0-9][a-z0-9._+-]*$/i;

/** A program word that can name a tool; a bare number never does. */
const programWord = /^(?!\d+$)[a-z0-9][a-z0-9._+-]*$/i;

/** Shell builtins and keywords, which no tool provides. */
const builtins = new Set([
  '.',
  ':',
  '[',
  '[[',
  ']]',
  '}',
  'alias',
  'break',
  'case',
  'cd',
  'continue',
  'declare',
  'done',
  'echo',
  'esac',
  'eval',
  'exit',
  'export',
  'false',
  'fi',
  'for',
  'function',
  'getopts',
  'hash',
  'kill',
  'let',
  'local',
  'printf',
  'pwd',
  'read',
  'readonly',
  'return',
  'select',
  'set',
  'shift',
  'source',
  'test',
  'trap',
  'true',
  'type',
  'ulimit',
  'umask',
  'unset',
  'wait',
]);

/** Words that run the command after them, so the next word is the program. */
const prefixes = new Set([
  '!',
  '{',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  'command',
  'exec',
  'env',
  'time',
  'nohup',
]);

/** Programs that come with a tool of another name. */
const programTools: Readonly<Record<string, string>> = {
  gofmt: 'go',
  npm: 'node',
  npx: 'node',
  corepack: 'node',
  python3: 'python',
  pip: 'python',
  pip3: 'python',
  cargo: 'rust',
  rustc: 'rust',
  rustfmt: 'rust',
  bunx: 'bun',
  rg: 'ripgrep',
};

/** A version as mise.toml writes it: a string, a number, a list whose first entry wins, or a table with a version. */
const PinVersion = z.union([z.string(), z.number()]).transform(String);

/** The part of mise.toml Edgar reads: its tools. */
const MiseFile = z.object({
  tools: z
    .record(
      z.string(),
      z.union([
        PinVersion,
        z.array(PinVersion).transform((versions) => versions[0] ?? ''),
        z.object({ version: PinVersion }).transform((entry) => entry.version),
      ]),
    )
    .optional(),
});

/** The part of package.json Edgar reads: the node engine and the package manager. */
const PackageFile = z.object({
  engines: z.object({ node: z.string().optional() }).optional(),
  packageManager: z.string().optional(),
});

/** The part of rust-toolchain.toml Edgar reads: its channel. */
const RustFile = z.object({ toolchain: z.object({ channel: z.string() }) });

/**
 * Reads a TOML or JSON text through a schema; a text that does not parse or match reads as nothing.
 * @param text The text.
 * @param parse Parses the text.
 * @param schema The part read.
 * @returns The value, or undefined.
 */
function parsed<Schema extends z.ZodType>(
  text: string,
  parse: (text: string) => unknown,
  schema: Schema,
): z.output<Schema> | undefined {
  const raw = fromThrowing(
    () => parse(text),
    () => undefined,
  );
  const checked = schema.safeParse(raw.ok ? raw.value : undefined);
  return checked.success ? checked.data : undefined;
}

/**
 * Reads the first line of a file that is not empty or a comment.
 * @param text The file.
 * @returns The line, trimmed.
 */
function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.replace(/#.*$/, '').trim())
      .find((line) => line !== '') ?? ''
  );
}

/**
 * Reads a version of node as .nvmrc writes it, in the words mise takes.
 * @param text The file.
 * @returns The version.
 */
function nodeVersion(text: string): string {
  const line = firstLine(text).replace(/^v(?=\d)/, '');
  if (line === 'node' || line === 'stable') return 'latest';
  return line === 'lts/*' ? 'lts' : line.replace(/^lts\//, 'lts-');
}

/**
 * Reads the node version a package.json engine range asks for: the version of a plain or caret range, latest for a lower bound alone.
 * shortcut: any other range, such as one with || or an upper bound, pins nothing; read it whole if a project needs one.
 * @param range The range.
 * @returns The version, or undefined.
 */
function engineVersion(range: string): string | undefined {
  const trimmed = range.trim();
  const plain = /^[v^~=]*(\d+(?:\.\d+){0,2})(?:\.[x*])*$/.exec(trimmed)?.[1];
  if (plain !== undefined) return plain;
  return /^>=?\s*v?\d[\d.]*$/.test(trimmed) ? 'latest' : undefined;
}

/**
 * Reads a version's numbers, so 1.27.10 is newer than 1.27.3.
 * @param version The version.
 * @returns Its numbers.
 */
function versionNumbers(version: string): readonly number[] {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  return match === null ? [] : match.slice(1).map((part) => Number(part ?? 0));
}

/**
 * Tells whether one version is newer than another.
 * @param version The version.
 * @param than The version it is compared with.
 * @returns True when it is newer.
 */
function newer(version: string, than: string): boolean {
  const [left, right] = [versionNumbers(version), versionNumbers(than)];
  const at = left.findIndex((part, index) => part !== (right[index] ?? 0));
  return at !== -1 && (left[at] ?? 0) > (right[at] ?? 0);
}

/**
 * Reads the newest Go version the go and toolchain lines of a checkout's go.mod files ask for, since a newer Go builds every module that asks for an older one.
 * @param texts The go.mod files.
 * @returns The version, or undefined when no line names one.
 */
function goVersion(texts: readonly string[]): string | undefined {
  let newest: string | undefined;
  for (const line of texts.flatMap((text) => text.split('\n'))) {
    const version = /^\s*(?:go\s+|toolchain\s+go)(\d+\.\d+(?:\.\d+)?)\s*(?:\/\/.*)?$/.exec(
      line,
    )?.[1];
    if (version !== undefined && (newest === undefined || newer(version, newest))) newest = version;
  }
  return newest;
}

/**
 * Reads the tools one pin file names, as name and version.
 * @param file The file's name.
 * @param text The file.
 * @returns The pins.
 */
function pinsIn(
  file: (typeof pinFiles)[number],
  text: string,
): readonly (readonly [string, string])[] {
  switch (file) {
    case 'mise.toml':
    case '.mise.toml':
      return Object.entries(parsed(text, Bun.TOML.parse, MiseFile)?.tools ?? {});
    case '.tool-versions':
      return text.split('\n').flatMap((line) => {
        const [name, version] = line.replace(/#.*$/, '').trim().split(/\s+/);
        return name === undefined || version === undefined ? [] : [[name, version] as const];
      });
    case '.nvmrc':
    case '.node-version':
      return [['node', nodeVersion(text)]];
    case 'package.json':
      return packagePins(parsed(text, JSON.parse, PackageFile));
    case 'rust-toolchain.toml':
    case 'rust-toolchain': {
      const channel = parsed(text, Bun.TOML.parse, RustFile)?.toolchain.channel ?? firstLine(text);
      return [['rust', channel]];
    }
    case '.python-version':
      return [['python', firstLine(text)]];
    default:
      file satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Reads the node engine and the package manager a package.json names.
 * @param file The parsed file.
 * @returns The pins.
 */
function packagePins(
  file: z.output<typeof PackageFile> | undefined,
): readonly (readonly [string, string])[] {
  const node = file?.engines?.node === undefined ? undefined : engineVersion(file.engines.node);
  const manager = /^(pnpm|yarn|bun)@([^+\s]+)/.exec(file?.packageManager ?? '');
  return [
    ...(node === undefined ? [] : [['node', node] as const]),
    ...(manager?.[1] === undefined || manager[2] === undefined
      ? []
      : [[manager[1], manager[2]] as const]),
  ];
}

/**
 * Splits a shell line into its simple commands, as words, across ;, &&, ||, |, &, parentheses and new lines; quotes and backslashes join words as the shell does, a command substitution stays inside its word, and a comment ends at the line's end. Nothing is run or expanded.
 * @param line The shell line.
 * @returns The words of each simple command.
 */
function simpleCommands(line: string): readonly (readonly string[])[] {
  const commands: string[][] = [[]];
  let word: string | undefined;
  let quote = '';
  let depth = 0;
  const end = () => {
    if (word !== undefined) commands.at(-1)?.push(word);
    word = undefined;
  };
  for (let at = 0; at < line.length; at += 1) {
    const char = line.charAt(at);
    if (quote === '"' && char === '\\') {
      word = (word ?? '') + char + line.charAt(at + 1);
      at += 1;
    } else if (quote !== '' || depth > 0) {
      if (quote !== '' && char === quote) quote = '';
      else if (quote === '' && char === '(') depth += 1;
      else if (quote === '' && char === ')') depth -= 1;
      word = (word ?? '') + char;
    } else if (char === '\\') {
      word = (word ?? '') + line.charAt(at + 1);
      at += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === '$' && line.charAt(at + 1) === '(') {
      word = `${word ?? ''}$(`;
      depth = 1;
      at += 1;
    } else if (char === '#' && word === undefined) {
      const next = line.indexOf('\n', at);
      at = next === -1 ? line.length : next - 1;
    } else if (char === '&' && /[<>]$/.test(word ?? '')) {
      word = `${word ?? ''}&`;
    } else if (';&|()\n'.includes(char)) {
      end();
      commands.push([]);
    } else if (/\s/.test(char)) end();
    else word = (word ?? '') + char;
  }
  end();
  return commands.filter((words) => words.length > 0);
}

/**
 * Lists the programs a shell line runs: the first word of each simple command, after variable assignments and words such as env or if that run the next word.
 * @param line The shell line.
 * @returns The program words, in order, as written.
 */
export function commandPrograms(line: string): readonly string[] {
  return simpleCommands(line).flatMap((words) => {
    const program = programOf(words);
    return program === undefined ? [] : [program];
  });
}

/**
 * Finds the program of one simple command: its first word that is no variable assignment, redirection, option or word that runs the next one; a bare redirection takes the word after it.
 * @param words The command's words.
 * @returns The program, or undefined.
 */
function programOf(words: readonly string[]): string | undefined {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    if (/^\d*(>>?|<<?)$/.test(word)) at += 1;
    else if (
      !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) &&
      !/^\d*[<>]/.test(word) &&
      !prefixes.has(word) &&
      !word.startsWith('-')
    )
      return word;
  }
  return undefined;
}

/**
 * Lists the tools a checkout needs: every tool its files pin, the first pin of a tool winning in the order of pinFiles with go.mod after .tool-versions, then, at the latest version, the tool of every program a command runs that is not already found, such as on the session PATH or in the checkout.
 * @param files The pin files the checkout holds, by name.
 * @param goModules The checkout's go.mod files.
 * @param commands The project's checks and setup steps.
 * @param present Tells whether a program is found without Edgar.
 * @returns The tools, each once.
 */
export function wantedTools(
  files: ReadonlyMap<string, string>,
  goModules: readonly string[],
  commands: readonly ToolCommand[],
  present: (program: string) => boolean,
): readonly WantedTool[] {
  const wanted = new Map<string, WantedTool>();
  const want = (name: string, version: string, source: string) => {
    if (toolName.test(name) && toolVersion.test(version) && !wanted.has(name))
      wanted.set(name, { name, version, source });
  };
  const go = goVersion(goModules);
  for (const file of pinFiles) {
    const text = files.get(file);
    if (text !== undefined)
      for (const [name, version] of pinsIn(file, text)) want(name, version, file);
    if (file === '.tool-versions' && go !== undefined) want('go', go, 'go.mod');
  }
  for (const command of commands)
    for (const program of commandPrograms(command.run))
      if (programWord.test(program) && !builtins.has(program) && !present(program))
        want(programTools[program] ?? program, 'latest', `${command.kind} ${command.name}`);
  return [...wanted.values()];
}

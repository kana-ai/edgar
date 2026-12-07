import { poetrySpecifier } from './python';
import { semverRange, type Ecosystem } from './versions';

/** One dependency a changed manifest line asks for: its ecosystem, its package's name as its registry knows it, and the versions it accepts in that ecosystem's own syntax, empty for any. */
export interface Requirement {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly specifier: string;
}

/** A manifest's lines with which of them the change added, by their 1-based number. */
interface Lines {
  readonly lines: readonly string[];
  readonly added: ReadonlySet<number>;
}

/** A quoted string of a JSON or TOML line. */
const quoted = /"(?:[^"\\]|\\.)*"|'[^']*'/g;

/** A PEP 508 requirement: a name, extras, then a specifier, maybe in parentheses, and markers after a semicolon. */
const pep508 =
  /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*\(?\s*([^;()]*?)\s*\)?\s*(?:;.*)?$/;

/** A PEP 440 specifier: clauses joined by commas, or nothing. */
const pep440 =
  /^(?:(?:===|==|!=|~=|>=|<=|>|<)\s*[A-Za-z0-9.!+_*-]+(?:\s*,\s*(?:===|==|!=|~=|>=|<=|>|<)\s*[A-Za-z0-9.!+_*-]+)*)?$/;

/**
 * Names a Python package as its registry does: lower case, with each run of `-`, `_` and `.` as one `-`.
 * @param name The name as written.
 * @returns The name.
 */
function pythonName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/**
 * Reads one PEP 508 requirement, as a requirements file or a project file writes it; a URL, a path or an option is no registry requirement.
 * @param text The requirement.
 * @returns The requirement, or undefined.
 */
function pythonRequirement(text: string): Requirement | undefined {
  const bare = text
    .replace(/(?:^|\s)#.*$/, '')
    .replace(/\\\s*$/, '')
    .trim();
  if (bare === '' || bare.startsWith('-') || bare.includes('://') || /\s@\s/.test(bare))
    return undefined;
  const found = pep508.exec(bare);
  const [, name, specifier = ''] = found ?? [];
  if (name === undefined || !pep440.test(specifier)) return undefined;
  return { ecosystem: 'python', name: pythonName(name), specifier: specifier.replace(/\s+/g, '') };
}

/**
 * Lists the quoted strings of a line, without their quotes.
 * @param line The line.
 * @returns The strings.
 */
function strings(line: string): string[] {
  return (line.match(quoted) ?? []).map((text) => text.slice(1, -1));
}

/** A requirements file's option that points pip at another index or a folder of files, which then may serve any of its packages. */
const indexOption = /^\s*(?:-[if]|--(?:index-url|extra-index-url|find-links|no-index))/;

/**
 * Reads the requirements a requirements file's added lines ask for; a file that names another index or a folder of files asks nothing of PyPI.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function requirementsFile(file: Lines): Requirement[] {
  if (file.lines.some((line) => indexOption.test(line))) return [];
  return file.lines.flatMap((line, index) => {
    const found = file.added.has(index + 1) ? pythonRequirement(line) : undefined;
    return found === undefined ? [] : [found];
  });
}

/**
 * Reads the table a TOML line opens, as its dotted name.
 * @param line The line.
 * @returns The name, or undefined when the line opens none.
 */
function tableOf(line: string): string | undefined {
  return /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line)?.[1]?.replace(/["'\s]/g, '');
}

/** One table of a TOML file: its dotted name, empty before the first, and its lines, each with its number from 1. */
interface TomlTable {
  readonly name: string;
  readonly lines: readonly { readonly text: string; readonly number: number }[];
}

/**
 * Splits a TOML file into its tables.
 * @param lines The file's lines.
 * @returns The tables, in order.
 */
function tomlTables(lines: readonly string[]): TomlTable[] {
  const tables: { name: string; lines: { text: string; number: number }[] }[] = [
    { name: '', lines: [] },
  ];
  for (const [index, text] of lines.entries()) {
    const name = tableOf(text);
    if (name !== undefined) tables.push({ name, lines: [] });
    else tables.at(-1)?.lines.push({ text, number: index + 1 });
  }
  return tables;
}

/**
 * Reads the key of a TOML line, as `name = ...`, quoted or not.
 * @param line The line.
 * @returns The key, or undefined when the line sets none.
 */
function keyOf(line: string): string | undefined {
  return /^\s*["']?([A-Za-z0-9_.-]+?)["']?\s*(?:[:=]|$)/.exec(line.split('=')[0] ?? '')?.[1];
}

/**
 * Tells whether a project file's array under a table and key lists PEP 508 requirements: the project's dependencies and optional ones, dependency groups, and the build's requirements.
 * @param table The table.
 * @param key The key.
 * @returns True when it lists requirements.
 */
function requirementArray(table: string, key: string): boolean {
  return (
    (table === 'project' && key === 'dependencies') ||
    table === 'project.optional-dependencies' ||
    table === 'dependency-groups' ||
    (table === 'build-system' && key === 'requires')
  );
}

/**
 * Reads the requirement of a line in a Poetry dependency table, as `name = "^1.2"` or `name = { version = "^1.2" }`; the Python version and a package from another source, a path, git or a URL ask nothing of the registry.
 * @param line The line.
 * @returns The requirement, or undefined.
 */
function poetryLine(line: string): Requirement | undefined {
  const found = /^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=\s*(.+)$/.exec(line);
  const [, name, value = ''] = found ?? [];
  if (name === undefined || name.toLowerCase() === 'python') return undefined;
  if (/\b(?:source|path|git|url|develop)\s*=/.test(value)) return undefined;
  const inline = /^\{.*\bversion\s*=\s*["']([^"']*)["']/.exec(value)?.[1];
  const written = inline ?? /^["']([^"']*)["']/.exec(value)?.[1];
  if (written === undefined) return undefined;
  const specifier = poetrySpecifier(written).replace(/\s+/g, '');
  if (!pep440.test(specifier)) return undefined;
  return { ecosystem: 'python', name: pythonName(name), specifier };
}

/** Where a project file is while it is read: its table, and the key of the requirement array a line is inside, if any. */
interface TomlPlace {
  table: string;
  array: string | undefined;
}

/**
 * Reads the requirements one line of a project file asks for, and moves the place on past it.
 * @param place The place before the line.
 * @param line The line.
 * @param added Whether the change added the line.
 * @returns The requirements of the line.
 */
function projectLine(place: TomlPlace, line: string, added: boolean): Requirement[] {
  const table = tableOf(line);
  if (table !== undefined) {
    place.table = table;
    place.array = undefined;
    return [];
  }
  const opened = /^\s*"?([A-Za-z0-9_.-]+)"?\s*=\s*\[(.*)$/.exec(line);
  const inside = opened?.[2] ?? line;
  if (opened?.[1] !== undefined && requirementArray(place.table, opened[1]))
    place.array = opened[1];
  const listed = place.array !== undefined;
  if (listed && inside.replace(quoted, '').includes(']')) place.array = undefined;
  if (!added) return [];
  if (listed)
    return strings(inside.replace(/\{[^}]*\}/g, '')).flatMap(
      (text) => pythonRequirement(text) ?? [],
    );
  const poetry = /^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/.test(place.table);
  const found = poetry ? poetryLine(line) : undefined;
  return found === undefined ? [] : [found];
}

/**
 * Tells whether a Python project file names an index besides PyPI that any of its packages may come from: a Poetry or PDM source, or a uv index, that is not kept for the packages that name it, or an index option of uv.
 * @param tables The file's tables.
 * @returns True when any package may come from elsewhere.
 */
function otherIndex(tables: readonly TomlTable[]): boolean {
  return tables.some(({ name, lines }) => {
    const texts = lines.map((line) => line.text);
    if (name === 'tool.poetry.source')
      return !texts.some((text) => /^\s*priority\s*=\s*["']explicit["']/.test(text));
    if (name === 'tool.uv.index')
      return !texts.some((text) => /^\s*explicit\s*=\s*true/.test(text));
    if (name === 'tool.uv' || name === 'tool.uv.pip')
      return texts.some((text) =>
        /^\s*(?:index|index-url|extra-index-url|find-links|no-index)\s*=/.test(text),
      );
    return name === 'tool.pdm.source';
  });
}

/**
 * Lists the packages a Python project file tells uv to take from elsewhere than PyPI.
 * @param tables The file's tables.
 * @returns Their names as the registry knows them.
 */
function uvSourced(tables: readonly TomlTable[]): ReadonlySet<string> {
  return new Set(
    tables.flatMap(({ name, lines }) => {
      const own = /^tool\.uv\.sources\.(.+)$/.exec(name)?.[1];
      if (own !== undefined) return [pythonName(own)];
      if (name !== 'tool.uv.sources') return [];
      return lines.flatMap(({ text }) => {
        const key = keyOf(text);
        return key === undefined ? [] : [pythonName(key)];
      });
    }),
  );
}

/**
 * Reads the requirements a Python project file's added lines ask for; a file whose packages may come from another index asks nothing of PyPI, and a package uv takes from elsewhere is left out.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function projectFile(file: Lines): Requirement[] {
  const tables = tomlTables(file.lines);
  if (otherIndex(tables)) return [];
  const sourced = uvSourced(tables);
  const place: TomlPlace = { table: '', array: undefined };
  return file.lines
    .flatMap((line, index) => projectLine(place, line, file.added.has(index + 1)))
    .filter((requirement) => !sourced.has(requirement.name));
}

/** The sections of a package.json whose entries the registry serves. */
const nodeSections =
  /^\s*"(dependencies|devDependencies|optionalDependencies|peerDependencies)"\s*:\s*\{/;

/**
 * Reads the requirement of one entry of a package.json dependency section; a version from a path, a git host, a URL, the workspace or a dist tag asks nothing of the registry, and an alias asks for the package it names.
 * @param name The entry's name.
 * @param written The version as written.
 * @returns The requirement, or undefined.
 */
function nodeRequirement(name: string, written: string): Requirement | undefined {
  const alias = /^npm:((?:@[^/@\s]+\/)?[^@\s]+)(?:@(.*))?$/.exec(written);
  const target = alias?.[1] ?? name;
  const specifier = alias === null ? written : (alias[2] ?? '');
  if (!semverRange(specifier)) return undefined;
  return { ecosystem: 'node', name: target, specifier: specifier.trim() };
}

/**
 * Reads the requirements a package.json's added lines ask for, from its dependency sections only.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function packageFile(file: Lines): Requirement[] {
  let depth = 0;
  let section = false;
  return file.lines.flatMap((line, index) => {
    if (depth === 1 && nodeSections.test(line)) section = true;
    const entry = /^\s*"([^"]+)"\s*:\s*"([^"]*)"/.exec(line);
    const found =
      section && depth === 2 && file.added.has(index + 1) && entry !== null
        ? nodeRequirement(entry[1] ?? '', entry[2] ?? '')
        : undefined;
    const bare = line.replace(quoted, '');
    depth += (bare.match(/\{/g) ?? []).length - (bare.match(/\}/g) ?? []).length;
    if (depth < 2) section = false;
    return found === undefined ? [] : [found];
  });
}

/**
 * Lists the modules a go.mod replaces, which then come from elsewhere than the module proxy.
 * @param lines The file's lines.
 * @returns The module paths.
 */
function replacedModules(lines: readonly string[]): ReadonlySet<string> {
  const replaced = new Set<string>();
  let block = false;
  for (const line of lines) {
    if (/^\s*replace\s*\(\s*$/.test(line)) block = true;
    else if (block && /^\s*\)\s*$/.test(line)) block = false;
    const found = (block ? /^\s*(\S+)[^=]*=>/ : /^\s*replace\s+(\S+)[^=]*=>/).exec(line);
    if (found?.[1] !== undefined) replaced.add(found[1]);
  }
  return replaced;
}

/**
 * Reads the requirements a go.mod's added lines ask for: each required module at its exact version, unless the file replaces it.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function goFile(file: Lines): Requirement[] {
  const replaced = replacedModules(file.lines);
  let block = false;
  return file.lines.flatMap((line, index) => {
    if (/^\s*require\s*\(\s*$/.test(line)) block = true;
    else if (block && /^\s*\)\s*$/.test(line)) block = false;
    const found = (block ? /^\s*([^\s/]\S*)\s+(v\S+)/ : /^\s*require\s+([^\s/]\S*)\s+(v\S+)/).exec(
      line,
    );
    const [, name, version] = found ?? [];
    if (name === undefined || version === undefined || !file.added.has(index + 1)) return [];
    return replaced.has(name) ? [] : [{ ecosystem: 'go' as const, name, specifier: version }];
  });
}

/** A Cargo dependency's key that takes it from elsewhere than crates.io: a path, git, another registry or the workspace's own entry. */
const cargoSource = /\b(?:path|git|registry|workspace)\s*=/;

/**
 * Lists the crates a Cargo.toml patches or replaces, inline or in a table of their own, which then may come from elsewhere than crates.io; any key of such a table counts, so a crate is left out rather than judged against the wrong source.
 * @param tables The file's tables.
 * @returns The crates' names, in small letters.
 */
function cargoPatched(tables: readonly TomlTable[]): ReadonlySet<string> {
  return new Set(
    tables.flatMap(({ name, lines }) => {
      if (!name.startsWith('patch.') && name !== 'replace') return [];
      const keys = lines.flatMap(({ text }) => keyOf(text) ?? []);
      return [name.slice(name.lastIndexOf('.') + 1), ...keys].map((key) => key.toLowerCase());
    }),
  );
}

/**
 * Reads the requirement of a dependency line of a Cargo.toml, as `name = "1.2"` or `name = { version = "1.2", package = "other" }`; a dependency from a path, git, another registry or the workspace asks nothing of crates.io, even when it also names a version.
 * @param line The line.
 * @returns The requirement, or undefined.
 */
function cargoLine(line: string): Requirement | undefined {
  const found = /^\s*"?([A-Za-z0-9_-]+)"?\s*=\s*(.+)$/.exec(line);
  const [, key, value = ''] = found ?? [];
  if (key === undefined || cargoSource.test(value)) return undefined;
  const version =
    /^\{.*\bversion\s*=\s*"([^"]*)"/.exec(value)?.[1] ?? /^"([^"]*)"/.exec(value)?.[1];
  if (version === undefined) return undefined;
  const name = /\bpackage\s*=\s*"([^"]+)"/.exec(value)?.[1] ?? key;
  return { ecosystem: 'rust', name: name.toLowerCase(), specifier: version.trim() };
}

/**
 * Reads the requirement of a table of one dependency's own, as `[dependencies.name]`, when the change added its version line: read from every line of the table, so a path, git, another registry or the workspace written anywhere in it takes it from elsewhere, and `package` names the crate.
 * @param key The dependency's key.
 * @param table The table.
 * @param added The numbers of the lines the change added.
 * @returns The requirement, or undefined.
 */
function cargoOwn(
  key: string,
  table: TomlTable,
  added: ReadonlySet<number>,
): Requirement | undefined {
  const texts = table.lines.map((line) => line.text);
  if (texts.some((text) => cargoSource.test(text))) return undefined;
  const line = table.lines.find((entry) => /^\s*version\s*=/.test(entry.text));
  const version = /^\s*version\s*=\s*"([^"]*)"/.exec(line?.text ?? '')?.[1];
  if (line === undefined || version === undefined || !added.has(line.number)) return undefined;
  const name = texts.map((text) => /^\s*package\s*=\s*"([^"]+)"/.exec(text)?.[1]).find(Boolean);
  return { ecosystem: 'rust', name: (name ?? key).toLowerCase(), specifier: version.trim() };
}

/**
 * Reads the requirements a Cargo.toml's added lines ask for, from its dependency tables, a target's included, and from a table of one dependency's own; a crate the file patches or replaces is left out.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function cargoFile(file: Lines): Requirement[] {
  const tables = tomlTables(file.lines);
  const patched = cargoPatched(tables);
  return tables
    .flatMap((table) => {
      if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(table.name))
        return table.lines.flatMap((line) =>
          file.added.has(line.number) ? (cargoLine(line.text) ?? []) : [],
        );
      const own = /(?:^|\.)(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(table.name)?.[1];
      return own === undefined ? [] : (cargoOwn(own, table, file.added) ?? []);
    })
    .filter((requirement) => !patched.has(requirement.name));
}

/**
 * Picks the reader of a manifest the check knows by its file name; a lockfile is evidence of what resolved, never a request, so it has none.
 * @param path The file's path.
 * @returns The reader, or undefined for any other file.
 */
function readerOf(path: string): ((file: Lines) => Requirement[]) | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (/^requirements[\w.-]*\.txt$/i.test(name)) return requirementsFile;
  if (name === 'pyproject.toml') return projectFile;
  if (name === 'package.json') return packageFile;
  if (name === 'go.mod') return goFile;
  if (name === 'Cargo.toml') return cargoFile;
  return undefined;
}

/**
 * Tells whether a path is a manifest the dependency check reads.
 * @param path The path.
 * @returns True for a manifest.
 */
export function isManifest(path: string): boolean {
  return readerOf(path) !== undefined;
}

/**
 * Reads the requirements the added lines of a manifest ask for.
 * @param path The manifest's path.
 * @param text The manifest as the change leaves it.
 * @param added The numbers of the lines the change added, from 1.
 * @returns The requirements, none for a file that is not a manifest.
 */
export function changedRequirements(
  path: string,
  text: string,
  added: ReadonlySet<number>,
): readonly Requirement[] {
  return readerOf(path)?.({ lines: text.split('\n'), added }) ?? [];
}

/** A settings file that may point an ecosystem at another registry or source, and the line that shows it does. */
interface Setting {
  readonly file: string;
  readonly points: RegExp;
}

/** The settings files of each ecosystem that send its packages elsewhere than its public registry: another index, a mirror or a replaced source. */
const settings: Readonly<Record<Ecosystem, readonly Setting[]>> = {
  python: [
    { file: 'pip.conf', points: /^\s*(?:index-url|extra-index-url|find-links|no-index)\s*=/m },
    {
      file: 'uv.toml',
      points: /^\s*(?:index|index-url|extra-index-url|find-links|no-index)\s*=|^\s*\[\[index\]\]/m,
    },
  ],
  node: [
    { file: '.npmrc', points: /^\s*(?:@[^:\s]+:)?registry\s*=/m },
    { file: '.yarnrc.yml', points: /^\s*(?:npmRegistryServer|npmScopes)\s*:/m },
    { file: '.yarnrc', points: /^\s*["']?(?:@[^:\s"']+:)?registry["']?\s/m },
    { file: 'bunfig.toml', points: /^\s*registry\s*=|^\s*\[install\.scopes\]/m },
  ],
  go: [{ file: 'go.work', points: /^\s*replace\b/m }],
  rust: [
    { file: '.cargo/config.toml', points: /^\s*\[(?:source|patch)\b/m },
    { file: '.cargo/config', points: /^\s*\[(?:source|patch)\b/m },
  ],
};

/**
 * Lists the folders from a file's own up to the checkout's root, each as a prefix ending in `/`, the root as an empty one.
 * @param path The file's path.
 * @returns The folders, nearest first.
 */
export function folders(path: string): readonly string[] {
  const parts = path.split('/').slice(0, -1);
  return parts
    .map((_part, index) => `${parts.slice(0, parts.length - index).join('/')}/`)
    .concat('');
}

/**
 * Joins a relative folder onto a folder, reading `.` and `..`.
 * @param folder The folder, as a prefix ending in `/` or empty for the root.
 * @param relative The relative folder.
 * @returns The folder, as a prefix ending in `/` or empty for the root.
 */
export function joined(folder: string, relative: string): string {
  const parts: string[] = [];
  for (const part of `${folder}${relative}`.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  return parts.length === 0 ? '' : `${parts.join('/')}/`;
}

/**
 * Lists the folders a go.work uses, from its single `use` lines and its `use ( ... )` blocks.
 * @param text The go.work.
 * @returns The folders, relative to the go.work.
 */
export function usedFolders(text: string): readonly string[] {
  const used: string[] = [];
  let block = false;
  for (const line of text.split('\n').map((entry) => entry.replace(/\/\/.*$/, '').trim())) {
    if (/^use\s*\($/.test(line)) {
      block = true;
      continue;
    }
    if (block && line === ')') block = false;
    const found = (block ? /^(\S+)$/ : /^use\s+(\S+)$/).exec(line)?.[1];
    if (found !== undefined) used.push(found.replace(/^"|"$/g, ''));
  }
  return used;
}

/**
 * Lists the settings files that would send a manifest's packages elsewhere than their public registry, in the manifest's folder and every folder above it up to the checkout's root, each with the line that shows it does.
 * @param path The manifest's path.
 * @param ecosystem The manifest's ecosystem.
 * @returns Each file's path and its line.
 */
export function sourceSettings(
  path: string,
  ecosystem: Ecosystem,
): readonly { readonly path: string; readonly points: RegExp }[] {
  return folders(path).flatMap((at) =>
    settings[ecosystem].map(({ file, points }) => ({ path: `${at}${file}`, points })),
  );
}

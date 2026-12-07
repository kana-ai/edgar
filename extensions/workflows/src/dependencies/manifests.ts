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

/**
 * Reads the requirements a requirements file's added lines ask for.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function requirementsFile(file: Lines): Requirement[] {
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
 * Reads the requirement of a line in a Poetry dependency table, as `name = "^1.2"` or `name = { version = "^1.2" }`; the Python version and a package from a path or git ask nothing of the registry.
 * @param line The line.
 * @returns The requirement, or undefined.
 */
function poetryLine(line: string): Requirement | undefined {
  const found = /^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=\s*(.+)$/.exec(line);
  const [, name, value = ''] = found ?? [];
  if (name === undefined || name.toLowerCase() === 'python') return undefined;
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
  if (listed) return strings(inside).flatMap((text) => pythonRequirement(text) ?? []);
  const poetry = /^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/.test(place.table);
  const found = poetry ? poetryLine(line) : undefined;
  return found === undefined ? [] : [found];
}

/**
 * Reads the requirements a Python project file's added lines ask for.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function projectFile(file: Lines): Requirement[] {
  const place: TomlPlace = { table: '', array: undefined };
  return file.lines.flatMap((line, index) => projectLine(place, line, file.added.has(index + 1)));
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

/**
 * Reads the requirement of a dependency line of a Cargo.toml, as `name = "1.2"` or `name = { version = "1.2", package = "other" }`; a dependency from a path, git or another registry asks nothing of crates.io.
 * @param line The line.
 * @returns The requirement, or undefined.
 */
function cargoLine(line: string): Requirement | undefined {
  const found = /^\s*"?([A-Za-z0-9_-]+)"?\s*=\s*(.+)$/.exec(line);
  const [, key, value = ''] = found ?? [];
  if (key === undefined || /\bregistry\s*=/.test(value)) return undefined;
  const version =
    /^\{.*\bversion\s*=\s*"([^"]*)"/.exec(value)?.[1] ?? /^"([^"]*)"/.exec(value)?.[1];
  if (version === undefined) return undefined;
  const name = /\bpackage\s*=\s*"([^"]+)"/.exec(value)?.[1] ?? key;
  return { ecosystem: 'rust', name: name.toLowerCase(), specifier: version.trim() };
}

/**
 * Reads the requirements a Cargo.toml's added lines ask for, from its dependency tables, a target's included, and from a table of one dependency's own.
 * @param file The file's lines and the added ones.
 * @returns The requirements.
 */
function cargoFile(file: Lines): Requirement[] {
  let table = '';
  return file.lines.flatMap((line, index) => {
    table = tableOf(line) ?? table;
    if (!file.added.has(index + 1) || tableOf(line) !== undefined) return [];
    if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(table)) return cargoLine(line) ?? [];
    const own = /(?:^|\.)(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(table)?.[1];
    const version = /^\s*version\s*=\s*"([^"]*)"/.exec(line)?.[1];
    if (own === undefined || version === undefined) return [];
    return [{ ecosystem: 'rust' as const, name: own.toLowerCase(), specifier: version.trim() }];
  });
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

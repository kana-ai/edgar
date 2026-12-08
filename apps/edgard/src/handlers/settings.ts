import type { Scope } from '@edgar/access';
import type { OutputOf } from '@edgar/contracts';
import { parseTomlFile, WorkspaceFile } from '@edgar/configuration';
import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Environment,
  type Problem,
  type Result,
} from '@edgar/core';
import { open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';
import type { Handler, ParsedOf } from '../http/pipeline';
import type { AuditKeeping, KeepAudit } from './audit';
import { reportOf, type DoctorRun } from './doctor';
import { changedLeaves } from './leaves';
import { memberOf } from './pause';

/** What the settings handlers need: the workspace root edgar.toml lives in, the doctor, the variables the configuration declares by name, and the variables edgard started with. */
export interface SettingsDependencies extends DoctorRun {
  readonly root: string;
  readonly variables: readonly string[];
  readonly environment: Environment;
}

/** This deployment as Settings shows it: the release it runs and the public address its links start with, when it has one. */
export interface DeploymentFacts {
  readonly release: string;
  readonly publicAddress?: string | undefined;
}

/** The workspace's edgar.toml as it is on disk, and the hash a change must name. */
interface SavedFile {
  readonly content: string;
  readonly sha256: string;
}

const fileName = 'edgar.toml';
const codeName = 'edgar.config.ts';
const context = 3;
const largestTable = 1_000_000;
const lockName = `${fileName}.lock`;
const staleLock = 30_000;
const mostVariables = 500;

const restart = {
  name: 'restart',
  status: 'warn',
  detail: 'edgard read edgar.toml when it started, so it uses this change after a restart.',
  fix: 'Restart the edgard service.',
} as const;

/**
 * Hashes a text as a change names its base.
 * @param text The text.
 * @returns The hex SHA-256.
 */
function sha256Of(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

/**
 * Reads edgar.toml from the workspace root; a missing file reads as empty.
 * @param root The workspace root.
 * @returns The file and its hash, or `error_settings_unreadable`.
 */
async function readSaved(root: string): Promise<Result<SavedFile, Problem>> {
  const read = await fromPromise(async () => {
    const handle = Bun.file(join(root, fileName));
    return (await handle.exists()) ? handle.text() : '';
  }, describeThrown);
  if (!read.ok) return err(problem(errors, 'error_settings_unreadable', { reason: read.error }));
  return ok({ content: read.value, sha256: sha256Of(read.value) });
}

/**
 * Reads edgar.config.ts from the workspace root to show, never to change: a missing file, or one that resolves anywhere but the root's own edgar.config.ts through a link, is left out.
 * shortcut: a read that fails answers `error_settings_unreadable`, whose sentence names edgar.toml; give it a file parameter when the catalog's owner next edits it.
 * @param root The workspace root.
 * @returns The file and its hash, undefined when it is left out, or `error_settings_unreadable`.
 */
async function readCode(root: string): Promise<Result<SavedFile | undefined, Problem>> {
  const read = await fromPromise(async () => {
    const path = join(root, codeName);
    if (!(await Bun.file(path).exists())) return undefined;
    const [inside, resolved] = await Promise.all([realpath(root), realpath(path)]);
    return resolved === join(inside, codeName) ? Bun.file(resolved).text() : undefined;
  }, describeThrown);
  if (!read.ok) return err(problem(errors, 'error_settings_unreadable', { reason: read.error }));
  const content = read.value;
  return ok(content === undefined ? undefined : { content, sha256: sha256Of(content) });
}

/**
 * Checks that a change was edited from edgar.toml as it is now, refusing `edgar.config.ts` and a base hash that is not the file's.
 * @param saved edgar.toml as it is now.
 * @param change The change.
 * @returns The saved file, or why the change is refused.
 */
function checkBase(
  saved: SavedFile,
  change: ParsedOf<'settingsChange'>,
): Result<SavedFile, Problem> {
  if (change.file !== fileName) {
    return err(problem(errors, 'error_settings_file_refused', { file: change.file }));
  }
  return saved.sha256 === change.baseSha256
    ? ok(saved)
    : err(problem(errors, 'error_settings_stale'));
}

/**
 * Reads the file a change was edited from, refusing `edgar.config.ts` and a base hash that is not the file's now.
 * @param root The workspace root.
 * @param change The change.
 * @returns The saved file, or why the change is refused.
 */
async function baseOf(
  root: string,
  change: ParsedOf<'settingsChange'>,
): Promise<Result<SavedFile, Problem>> {
  const saved = await readSaved(root);
  return saved.ok ? checkBase(saved.value, change) : saved;
}

/**
 * Checks a proposed edgar.toml against the workspace schema, as the server does when it starts.
 * shortcut: the project files a new project names are not looked for; the doctor finds them after the write.
 * @param content The proposed text.
 * @returns A passing report, or one failing check per problem.
 */
function checksOf(content: string): OutputOf<'settings'>['report'] {
  const parsed = parseTomlFile(fileName, content, WorkspaceFile);
  if (parsed.ok) {
    return {
      ok: true,
      checks: [{ name: fileName, status: 'pass', detail: 'edgar.toml matches the schema.' }],
    };
  }
  return {
    ok: false,
    checks: parsed.error.map((entry) => ({
      name: fileName,
      status: 'fail',
      detail: entry.message,
      fix: entry.fix,
      code: entry.code,
    })),
  };
}

/**
 * Writes edgar.toml whole beside the old one, with its mode, then moves it into place, so a reader sees the old file or the new one; a write that fails removes its temporary file.
 * @param root The workspace root.
 * @param content The new text.
 * @returns Nothing, or `error_settings_unwritable`.
 */
export async function writeSettings(root: string, content: string): Promise<Result<void, Problem>> {
  const target = join(root, fileName);
  const temporary = `${target}.${crypto.randomUUID()}`;
  const written = await fromPromise(async () => {
    const { mode } = await stat(target);
    await writeFile(temporary, content, { mode });
    await rename(temporary, target);
  }, describeThrown);
  if (written.ok) return ok(undefined);
  await fromPromise(() => rm(temporary, { force: true }), describeThrown);
  return err(problem(errors, 'error_settings_unwritable', { reason: written.error }));
}

/**
 * Tells whether a thrown file error says the file is there already.
 * @param thrown What the file call threw.
 * @returns True for EEXIST.
 */
function existed(thrown: unknown): boolean {
  return thrown instanceof Error && 'code' in thrown && thrown.code === 'EEXIST';
}

/**
 * Creates the lock file only when no file of that name is there, as O_EXCL does.
 * @param path The lock file.
 * @returns True when this call made it, false when another writer holds it, or `error_settings_unwritable`.
 */
async function createLock(path: string): Promise<Result<boolean, Problem>> {
  const created = await fromPromise(
    async () => {
      const handle = await open(path, 'wx');
      await handle.close();
    },
    (thrown) => thrown,
  );
  if (created.ok) return ok(true);
  if (existed(created.error)) return ok(false);
  const reason = describeThrown(created.error);
  return err(problem(errors, 'error_settings_unwritable', { reason }));
}

/**
 * Takes the lock beside edgar.toml, taking over one older than 30 seconds, as left by a writer that died.
 * shortcut: two writers taking over the same stale lock at once can both hold it; make the take-over a rename to a unique name when crashed writers are common.
 * @param path The lock file.
 * @returns Nothing once held, `error_settings_busy` while another writer holds it, or `error_settings_unwritable`.
 */
async function takeLock(path: string): Promise<Result<void, Problem>> {
  const first = await createLock(path);
  if (!first.ok) return first;
  if (first.value) return ok(undefined);
  const age = await fromPromise(
    async () => Date.now() - (await stat(path)).mtimeMs,
    describeThrown,
  );
  if (age.ok && age.value < staleLock) return err(problem(errors, 'error_settings_busy'));
  await fromPromise(() => rm(path, { force: true }), describeThrown);
  const second = await createLock(path);
  if (!second.ok) return second;
  return second.value ? ok(undefined) : err(problem(errors, 'error_settings_busy'));
}

/**
 * Parses a text of edgar.toml against the workspace schema, as the server does when it starts.
 * @param content The text.
 * @returns The parsed file, or `error_settings_invalid` with every problem's sentence.
 */
function parseSettings(content: string): Result<WorkspaceFile, Problem> {
  const parsed = parseTomlFile(fileName, content, WorkspaceFile);
  if (parsed.ok) return parsed;
  const reason = parsed.error.map((entry) => entry.message).join(' ');
  return err(problem(errors, 'error_settings_invalid', { reason }));
}

/** Turns edgar.toml as it is now into the text to write, or refuses the change. */
type SettingsEdit = (saved: SavedFile) => Promise<Result<string, Problem>>;

/** Keeps a change of edgar.toml in the audit log before the file moves, given the text before and after. */
type KeepChange = (before: string, after: string) => Promise<Result<void, Problem>>;

/**
 * Writes an edit while holding the lock: the read, the edit, the schema check, the audit entries and the move into place, so a second writer between them is refused and no change lands that the audit log did not keep.
 * shortcut: the entries stay when the move then fails, so the log can name a change that did not land; record the outcome once the audit log can mark an entry.
 * @param root The workspace root.
 * @param edit The edit.
 * @param keep Keeps the change in the audit log.
 * @returns Nothing, or why the edit is refused.
 */
async function saveLocked(
  root: string,
  edit: SettingsEdit,
  keep: KeepChange,
): Promise<Result<void, Problem>> {
  const saved = await readSaved(root);
  if (!saved.ok) return saved;
  const content = await edit(saved.value);
  if (!content.ok) return content;
  const parsed = parseSettings(content.value);
  if (!parsed.ok) return parsed;
  const kept = await keep(saved.value.content, content.value);
  if (!kept.ok) return kept;
  return writeSettings(root, content.value);
}

/**
 * Edits edgar.toml as the one writer of the file does: holding a lock file beside it from the read to the move, and removing the lock after, whatever the outcome.
 * @param root The workspace root.
 * @param edit The edit.
 * @param keep Keeps the change in the audit log before the move.
 * @returns Nothing, or why the edit is refused.
 */
async function editSettings(
  root: string,
  edit: SettingsEdit,
  keep: KeepChange,
): Promise<Result<void, Problem>> {
  const lock = join(root, lockName);
  const held = await takeLock(lock);
  if (!held.ok) return held;
  const written = await saveLocked(root, edit, keep);
  await fromPromise(() => rm(lock, { force: true }), describeThrown);
  return written;
}

/**
 * Builds the table of the longest common lines of two texts, read from the end.
 * @param before The old lines.
 * @param after The new lines.
 * @returns The lookup of the common length from any two positions.
 */
function commonTable(
  before: readonly string[],
  after: readonly string[],
): (i: number, j: number) => number {
  const width = after.length + 1;
  const table = new Uint32Array((before.length + 1) * width);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        before[i] === after[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  return at;
}

/**
 * Diffs the changed middle of two texts line by line, removals before additions.
 * shortcut: past a million line pairs the middle is shown as all removed then all added; use a linear diff when files grow that large.
 * @param before The old lines.
 * @param after The new lines.
 * @returns The lines, each marked with a space, a minus or a plus.
 */
function middleLines(before: readonly string[], after: readonly string[]): string[] {
  if (before.length * after.length > largestTable) {
    return [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)];
  }
  const at = commonTable(before, after);
  const lines: string[] = [];
  let [i, j] = [0, 0];
  while (i < before.length || j < after.length) {
    const [left, right] = [before[i], after[j]];
    if (left !== undefined && left === right) {
      lines.push(` ${left}`);
      [i, j] = [i + 1, j + 1];
    } else if (left !== undefined && (right === undefined || at(i + 1, j) >= at(i, j + 1))) {
      lines.push(`-${left}`);
      i += 1;
    } else {
      lines.push(`+${right ?? ''}`);
      j += 1;
    }
  }
  return lines;
}

/**
 * Diffs two versions of edgar.toml as one unified hunk with three lines of context.
 * @param before The text on disk.
 * @param after The proposed text.
 * @returns The diff, or an empty text when nothing changes.
 */
export function diffText(before: string, after: string): string {
  if (before === after) return '';
  const [a, b] = [before.split('\n'), after.split('\n')];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end += 1;
  }
  const lead = a.slice(Math.max(0, start - context), start);
  const tail = a.slice(a.length - end, a.length - end + context);
  const first = start - lead.length + 1;
  const [removed, added] = [a.length - start - end, b.length - start - end];
  const shown = lead.length + tail.length;
  return [
    `--- a/${fileName}`,
    `+++ b/${fileName}`,
    `@@ -${first},${shown + removed} +${first},${shown + added} @@`,
    ...lead.map((line) => ` ${line}`),
    ...middleLines(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...tail.map((line) => ` ${line}`),
  ].join('\n');
}

/**
 * Lists declared variables by name, sorted and each once, with whether edgard started with a non-empty value; the value itself never leaves this test.
 * @param names The declared names.
 * @param environment The variables edgard started with.
 * @returns The variables, at most 500.
 */
function variablesOf(
  names: readonly string[],
  environment: Environment,
): OutputOf<'settings'>['variables'] {
  return [...new Set(names)]
    .toSorted((left, right) => (left < right ? -1 : 1))
    .slice(0, mostVariables)
    .map((name) => ({ name, set: (environment[name] ?? '') !== '' }));
}

/**
 * Builds the handler that answers edgar.toml and, when the root holds one, edgar.config.ts, each with its hash, the declared variables by name and whether each is set, and the doctor's report run anew. The route is for admins; edgar.config.ts is answered to read, since a change to it is refused as code. No other file is read: .env is never opened here, and no variable's value is answered.
 * shortcut: a literal written in edgar.config.ts reaches an admin's browser; keep secrets in the environment, and redact literals here if workspaces start writing them in code.
 * @param dependencies The workspace root, the doctor, the release and the public address.
 * @returns The handler.
 */
export function createSettings(
  dependencies: SettingsDependencies & DeploymentFacts,
): Handler<'settings'> {
  return async () => {
    const [saved, code] = await Promise.all([
      readSaved(dependencies.root),
      readCode(dependencies.root),
    ]);
    if (!saved.ok) return saved;
    if (!code.ok) return code;
    const report = reportOf(await dependencies.runDoctor());
    const files: OutputOf<'settings'>['files'] = [{ file: fileName, ...saved.value }];
    if (code.value !== undefined) files.push({ file: codeName, ...code.value });
    const { release, publicAddress } = dependencies;
    const deployment = publicAddress === undefined ? { release } : { release, publicAddress };
    const variables = variablesOf(dependencies.variables, dependencies.environment);
    return ok({ deployment, files, variables, report });
  };
}

/**
 * Builds the handler that previews a change to edgar.toml: its diff against the file on disk and the problems a parse raises, writing nothing.
 * @param dependencies The workspace root.
 * @returns The handler.
 */
export function createSettingsPreview(
  dependencies: Pick<SettingsDependencies, 'root'>,
): Handler<'settingsPreview'> {
  return async (input) => {
    const base = await baseOf(dependencies.root, input);
    if (!base.ok) return base;
    return ok({
      diff: diffText(base.value.content, input.content),
      report: checksOf(input.content),
    });
  };
}

/**
 * Keeps one `setting.changed` entry in the audit log per setting a change of edgar.toml changed: its dotted key as the target, and its value before and after.
 * @param keepAudit The keeper.
 * @param scope Who made the change; the server's own command line is no member.
 * @param before The text the change replaced.
 * @param after The text to write.
 * @returns Nothing, or why the entries were not kept.
 */
async function keepChanges(
  keepAudit: KeepAudit,
  scope: Scope,
  before: string,
  after: string,
): Promise<Result<void, Problem>> {
  const actor = memberOf(scope);
  return keepAudit(
    changedLeaves(before, after).map(({ key, before: was, after: is }) => ({
      actor,
      action: 'setting.changed',
      target: key,
      detail: { before: was, after: is },
    })),
  );
}

/**
 * Builds the handler that writes a change to edgar.toml through `editSettings` when it parses and names the file's current hash, after the audit log kept each changed setting, then runs the doctor. A change the audit log cannot keep is refused and the file stays as it was. edgard reads edgar.toml when it starts, so the report ends with a warning that a restart applies the change.
 * @param dependencies The workspace root, the doctor and the audit keeper.
 * @returns The handler.
 */
export function createSettingsChange(
  dependencies: Pick<SettingsDependencies, 'root' | 'runDoctor'> & AuditKeeping,
): Handler<'settingsChange'> {
  return async (input, context) => {
    const written = await editSettings(
      dependencies.root,
      async (saved) => {
        const base = checkBase(saved, input);
        return base.ok ? ok(input.content) : base;
      },
      (before, after) => keepChanges(dependencies.keepAudit, context.scope, before, after),
    );
    if (!written.ok) return written;
    const report = reportOf(await dependencies.runDoctor());
    return ok({
      outcome: 'applied',
      report: { ok: report.ok, checks: [...report.checks.slice(0, 499), restart] },
    });
  };
}

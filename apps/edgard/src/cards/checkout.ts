import type { CardPorts, SlotFacts } from '@edgar/extension-workflows';
import {
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  inside,
  ok,
  problem,
  type CallFailure,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { scanDiff, type GitPort, type Repository, type Slots } from '@edgar/runtime';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { errors } from '../error';
import { failure } from './records';
import type { Prepare } from './setup';

/** What a run's checkout is made and read with: the slot service, git, the run's repository and project, and the runs folder. */
export interface CheckoutContext {
  readonly slots: Slots;
  readonly git: GitPort;
  readonly repositoryOf: (
    runId: RunId,
  ) => Promise<
    Result<
      { readonly repository: Repository; readonly base?: string; readonly project: string },
      Problem
    >
  >;
  readonly runsRoot: string;
  /** Readies a new slot of a project before any session runs in it: its toolchains, then its setup steps; it resolves whether the setup finished, which only the base proof acts on, since a run's own checkout goes on and its checks say what is missing. */
  readonly prepare?: Prepare;
}

/** One line of a file's diff: its kind, its line number (the old one for a removed line), and its text. */
interface DiffLine {
  readonly kind: 'context' | 'add' | 'remove';
  readonly number: number;
  readonly text: string;
}

/** One changed file of the slot against its base, filled while the diff is read: its path, its lines added and removed, and its diff lines. */
interface ChangedFile {
  path: string;
  added: number;
  removed: number;
  readonly lines: DiffLine[];
}

/** The slot's diff against its base, as git printed it and parsed by file. */
export interface SlotDiff {
  readonly text: string;
  readonly files: readonly ChangedFile[];
}

/** The file the changes are recorded in, in the run's folder, in the shape the changes routes read. */
const changesFile = 'changes.json';

/** The part of the changes file the tree reads back: the recorded paths. */
const Recorded = z.object({ files: z.array(z.object({ path: z.string().min(1) })) });

/** A hunk header, with the first old and new line numbers. */
const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The escapes git uses in a quoted path, besides octal bytes. */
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
 * Decodes the body of a quoted path: C escapes and octal bytes, read as UTF-8.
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
 * Reads a path from a diff header the way git wrote it: quoted when it holds unusual bytes, followed by a tab when it holds a space, prefixed a/ or b/.
 * @param header The header's path part.
 * @returns The path.
 */
function pathOf(header: string): string {
  const name = header.split('\t')[0] ?? '';
  const quoted = name.length > 1 && name.startsWith('"') && name.endsWith('"');
  const path = quoted ? unquoted(name.slice(1, -1)) : name;
  return /^[ab]\//.test(path) ? path.slice(2) : path;
}

/**
 * Reads one line of a file's header, which names the file; the new name wins, and the old one names a deletion.
 * @param file The file being read; updated.
 * @param line The header line.
 */
function headerLine(file: ChangedFile, line: string): void {
  if (line.startsWith('--- ') && line !== '--- /dev/null') file.path = pathOf(line.slice(4));
  if (line.startsWith('+++ ') && line !== '+++ /dev/null') file.path = pathOf(line.slice(4));
}

/**
 * Reads one line of a hunk into the file's lines and counts.
 * @param file The file being read; updated.
 * @param numbers The next old and new line numbers; updated.
 * @param line The hunk line.
 */
function hunkLine(file: ChangedFile, numbers: { old: number; new: number }, line: string): void {
  const marker = line.charAt(0);
  const text = line.slice(1);
  if (marker === '+') {
    file.lines.push({ kind: 'add', number: numbers.new, text });
    file.added += 1;
    numbers.new += 1;
  } else if (marker === '-') {
    file.lines.push({ kind: 'remove', number: numbers.old, text });
    file.removed += 1;
    numbers.old += 1;
  } else if (marker === ' ') {
    file.lines.push({ kind: 'context', number: numbers.new, text });
    numbers.old += 1;
    numbers.new += 1;
  }
}

/**
 * Parses a unified diff by file; a line is a header until the file's first hunk, so a removed line that looks like a header stays a removed line.
 * shortcut: a file whose only change is its mode has no name lines and is left out; such changes are not committed either.
 * @param text The diff.
 * @returns Each file, in git's order.
 */
function parseDiff(text: string): readonly ChangedFile[] {
  const files: ChangedFile[] = [];
  let file: ChangedFile | undefined;
  let numbers: { old: number; new: number } | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: '', added: 0, removed: 0, lines: [] };
      numbers = undefined;
      files.push(file);
      continue;
    }
    if (file === undefined) continue;
    const hunk = hunkHeader.exec(line);
    if (hunk !== null) numbers = { old: Number(hunk[1]), new: Number(hunk[2]) };
    else if (numbers === undefined) headerLine(file, line);
    else hunkLine(file, numbers, line);
  }
  return files.filter((entry) => entry.path !== '');
}

/**
 * Diffs the slot's working tree against its base, untracked files included: they are marked intent-to-add first in the slot's index, which sessions can only read. Text conversion and external diff tools are off, binary files are diffed as text, and paths are literal.
 * @param git The git port.
 * @param slot The slot.
 * @param paths The paths to diff; none means every path.
 * @returns The diff, or git's failure.
 */
export async function diffOf(
  git: GitPort,
  slot: SlotFacts,
  paths: readonly string[] = [],
): Promise<Result<SlotDiff, Problem>> {
  const at = ['-C', slot.path, '--literal-pathspecs'];
  const intended = await git.run([...at, 'add', '--intent-to-add', '--all', '--', '.']);
  if (!intended.ok) return intended;
  const options = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--text'];
  const wanted = paths.length === 0 ? ['.'] : paths;
  const text = await git.run([...at, 'diff', ...options, slot.base, '--', ...wanted]);
  if (!text.ok) return text;
  return ok({ text: text.value, files: parseDiff(text.value) });
}

/**
 * Marks a problem as a failure; git's own failure is worth another attempt, since a slot git could not make is removed and made again.
 * @param found The problem.
 * @returns The failure.
 */
function gitFailure(found: Problem): Problem & CallFailure {
  return failure(found, found.code === 'error_git_failed' ? 'temporary' : 'permanent');
}

/**
 * Builds the port that makes the run's checkout at a full commit id, from the mirror of the run's repository; idempotent per run. A checkout whose setup did not finish is kept: the setup logged why, and the checks that need it fail and say so.
 * @param context The slot service and the run's repository.
 * @returns The port.
 */
export function slotOf(context: CheckoutContext): CardPorts['slot'] {
  return async (step, repository, base, signal) => {
    const found = await context.repositoryOf(step.runId);
    if (!found.ok) return err(failure(found.error));
    const {
      repository: { name },
      project,
    } = found.value;
    if (name !== repository)
      return err(
        failure(
          problem(errors, 'error_checkout_repository_changed', {
            expected: repository,
            found: name,
          }),
        ),
      );
    const made = await context.slots.create(step.runId, found.value.repository, base);
    if (!made.ok) return err(gitFailure(made.error));
    await context.prepare?.(made.value.path, project, signal, step.runId);
    return ok(made.value.path);
  };
}

/** The identity git needs to start a merge; it never commits, since the forge makes the merge commit. */
const mergeIdentity = ['-c', 'user.name=Edgar', '-c', 'user.email=edgar@example.invalid'];

/**
 * Merges a base commit into a checkout at a head with git, never a rebase: the checkout fetches its mirror, takes the head over anything it held, drops files git does not track or ignore, merges without a commit, lists what git could not merge, and puts the index back at the head with the merged files left in the tree.
 * @param git The git port.
 * @param path The checkout.
 * @param commits The pull request's head and the base commit to merge.
 * @returns The unmerged paths, none for a clean merge, or git's failure, a merge it refused for another reason too.
 */
async function mergedIn(
  git: GitPort,
  path: string,
  commits: { readonly head: string; readonly base: string },
): Promise<Result<readonly string[], Problem>> {
  const at = ['-C', path];
  const prepare = [
    ['fetch', '--quiet', 'origin'],
    ['reset', '--quiet', '--hard', commits.head],
    ['clean', '--quiet', '--force', '-d'],
  ];
  for (const args of prepare) {
    const ran = await git.run([...at, ...args]);
    if (!ran.ok) return ran;
  }
  const merge = ['merge', '--no-commit', '--no-ff', '--quiet', commits.base];
  const merged = await git.run([...at, ...mergeIdentity, ...merge]);
  const unmerged = await git.run([...at, 'diff', '--name-only', '--diff-filter=U', '-z']);
  if (!unmerged.ok) return unmerged;
  const conflicts = unmerged.value.split('\0').filter((entry) => entry !== '');
  if (!merged.ok && conflicts.length === 0) return merged;
  const reset = await git.run([...at, 'reset', '--quiet']);
  return reset.ok ? ok(conflicts) : reset;
}

/**
 * Builds the port that puts the run's checkout at the pull request's head and merges the base commit into it, never a rebase, from the run's mirror fetched fresh; the merged change is recorded against the base, so the agent, the checks and the forge's merge commit read it against the commit it merges.
 * shortcut: the abort signal is not passed to git, which reads local folders only.
 * @param context The slot service, git, the run's repository and the runs folder.
 * @returns The port.
 */
export function mergeOf(context: CheckoutContext): CardPorts['merge'] {
  return async (step, repository, commits, signal) => {
    const found = await context.repositoryOf(step.runId);
    if (!found.ok) return err(failure(found.error));
    const fetched = await context.slots.fetchMirror(found.value.repository);
    if (!fetched.ok) return err(gitFailure(fetched.error));
    const path = await slotOf(context)(step, repository, commits.head, signal);
    if (!path.ok) return path;
    const merged = await mergedIn(context.git, path.value, commits);
    if (!merged.ok) return err(gitFailure(merged.error));
    const recorded = await recordChanges(context, { path: path.value, base: commits.base });
    if (!recorded.ok) return err(failure(recorded.error));
    return ok({ path: path.value, conflicts: merged.value });
  };
}

/**
 * Tells a missing file from any other failure to reach it.
 * @param thrown What the file system threw.
 * @returns "missing" for no such file, else why it failed.
 */
function missingOr(thrown: unknown): string {
  return thrown instanceof Error && 'code' in thrown && thrown.code === 'ENOENT'
    ? 'missing'
    : describeThrown(thrown);
}

/**
 * Reads the paths recorded before the checks, from the run's changes file.
 * @param runsRoot The runs folder.
 * @param slot The slot, whose folder is named by its run.
 * @returns The recorded paths, undefined when no check has run, or why the file cannot be read.
 */
async function recordedOf(
  runsRoot: string,
  slot: SlotFacts,
): Promise<Result<readonly string[] | undefined, Problem>> {
  const run = basename(slot.path);
  const text = await fromPromise(
    () => readFile(join(runsRoot, run, changesFile), 'utf8'),
    missingOr,
  );
  if (!text.ok)
    return text.error === 'missing'
      ? ok(undefined)
      : err(problem(errors, 'error_changes_unreadable', { run, reason: text.error }));
  const parsed = fromThrowing(
    () => Recorded.parse(JSON.parse(text.value)),
    () => 'not the recorded shape',
  );
  if (!parsed.ok)
    return err(problem(errors, 'error_changes_unreadable', { run, reason: parsed.error }));
  return ok(parsed.value.files.map((file) => file.path));
}

/**
 * Builds the port that reads the slot's tree against its base. With no changes file no check has run yet, so nothing but the agents wrote the tree and every changed path counts as recorded.
 * shortcut: the abort signal is not passed to git, which reads a local checkout only.
 * @param context Git and the runs folder.
 * @returns The port.
 */
export function treeOf(context: CheckoutContext): CardPorts['tree'] {
  return async (slot) => {
    const diff = await diffOf(context.git, slot);
    if (!diff.ok) return err(gitFailure(diff.error));
    const recorded = await recordedOf(context.runsRoot, slot);
    if (!recorded.ok) return err(failure(recorded.error));
    const changed = diff.value.files.map((file) => file.path);
    return ok({
      recorded: recorded.value ?? changed,
      changed,
      diffLines: diff.value.files.reduce((sum, file) => sum + file.added + file.removed, 0),
      fingerprint: {
        kind: 'computed',
        value: createHash('sha256').update(diff.value.text).digest('hex'),
      },
      text: diff.value.text,
    });
  };
}

/**
 * Records the slot's changed files with their diff lines in the run's changes file, which the changes routes show and the commit keeps to; written whole, then moved into place.
 * @param context Git and the runs folder.
 * @param slot The slot.
 * @returns The changed paths, or why the changes could not be read or written.
 */
export async function recordChanges(
  context: CheckoutContext,
  slot: SlotFacts,
): Promise<Result<readonly string[], Problem>> {
  const diff = await diffOf(context.git, slot);
  if (!diff.ok) return diff;
  const run = basename(slot.path);
  const folder = join(context.runsRoot, run);
  const files = diff.value.files.map(({ path, added, removed, lines }) => ({
    path,
    added,
    removed,
    lines,
  }));
  const written = await fromPromise(async () => {
    await mkdir(folder, { recursive: true });
    const temporary = join(folder, changesFile + '.' + crypto.randomUUID());
    await writeFile(temporary, JSON.stringify({ files }), { mode: 0o640 });
    await rename(temporary, join(folder, changesFile));
  }, describeThrown);
  return written.ok
    ? ok(files.map((file) => file.path))
    : err(problem(errors, 'error_changes_unwritable', { run, reason: written.error }));
}

/**
 * Reads one regular file of a checkout, never through a link, so a file the agent pointed elsewhere is never read or committed.
 * shortcut: a link swapped in between the check and the read is not seen; agents and checks have ended by the time a commit reads.
 * @param root The checkout.
 * @param path The path inside it.
 * @returns The bytes, null when the file does not exist, or why it is refused or unreadable.
 */
export async function readInside(
  root: string,
  path: string,
): Promise<Result<Uint8Array | null, Problem>> {
  const refused = err(problem(errors, 'error_checkout_path_refused', { path }));
  if (!inside(root, path)) return refused;
  const full = resolve(root, path);
  const unreadable = (reason: string) =>
    err(problem(errors, 'error_checkout_unreadable', { path, reason }));
  const found = await fromPromise(() => lstat(full), missingOr);
  if (!found.ok) return found.error === 'missing' ? ok(null) : unreadable(found.error);
  if (!found.value.isFile()) return refused;
  const real = await fromPromise(
    () => Promise.all([realpath(root), realpath(full)]),
    describeThrown,
  );
  if (!real.ok) return unreadable(real.error);
  const [realRoot, target] = real.value;
  if (target !== join(realRoot, relative(root, full))) return refused;
  const bytes = await fromPromise(() => readFile(full), describeThrown);
  return bytes.ok ? ok(new Uint8Array(bytes.value)) : unreadable(bytes.error);
}

/**
 * Builds the port that reads one file of the slot, or null when the change deletes it.
 * @returns The port.
 */
export function readOf(): CardPorts['read'] {
  return async (slot, path) => {
    const read = await readInside(slot.path, path);
    return read.ok ? read : err(failure(read.error));
  };
}

/**
 * Hands a whole diff to the scanner as one chunk.
 * @param text The diff.
 * @yields Its bytes.
 */
async function* chunked(text: string): AsyncGenerator<Uint8Array> {
  yield new TextEncoder().encode(text);
}

/**
 * Builds the port that scans the diff of the given paths for key shapes and stored values; it names each finding's file, line and rule, never the matched text.
 * @param context Git.
 * @param secrets The credential values to look for.
 * @returns The port.
 */
export function scanOf(context: CheckoutContext, secrets: readonly string[]): CardPorts['scan'] {
  return async (slot, paths, signal) => {
    if (paths.length === 0) return ok(undefined);
    const diff = await diffOf(context.git, slot, paths);
    if (!diff.ok) return err({ reason: 'unreadable' });
    const scanned = await scanDiff(chunked(diff.value.text), secrets, { signal });
    if (scanned.ok) return scanned;
    if (scanned.error.reason !== 'secrets') return err({ reason: scanned.error.reason });
    const found = scanned.error.findings.map(
      (finding) => finding.file + ':' + String(finding.line) + ' (' + finding.rule + ')',
    );
    return err({ reason: 'secrets in ' + found.join(', ') });
  };
}

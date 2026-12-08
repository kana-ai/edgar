import { changeHash, type CardPorts, type SlotFacts } from '@edgar/extension-workflows';
import {
  describeThrown,
  diffHeaderPath,
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type CallFailure,
  type CommitFile,
  type CommitRequest,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  atCommit,
  readWithin,
  savedRef,
  scanDiff,
  takeOver,
  type GitPort,
  type Repository,
  type Slots,
} from '@edgar/runtime';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import { failure } from './records';
import type { Prepare } from './setup';

/** What a run's checkout is made and read with: the slot service, git, the run's repository and project, and the runs folder. */
export interface CheckoutContext {
  readonly slots: Slots;
  readonly git: GitPort;
  readonly repositoryOf: (runId: RunId) => Promise<
    Result<
      {
        readonly repository: Repository;
        readonly base?: string;
        readonly project: string;
        /** The run whose checkout a retry from the checks works in; none for the run's own. */
        readonly checkout?: RunId;
        /** The commit a retry's checkout is put back at, the one its stage saved last; none when it saved none, so the checkout is taken as it is. */
        readonly resumeAt?: string;
      },
      Problem
    >
  >;
  readonly runsRoot: string;
  /** Where a history sent as one commit is told. */
  readonly logger?: Pick<Logger, 'log'>;
  /** Readies a new slot of a project before any session runs in it: its toolchains, then its setup steps; it resolves whether the setup finished, which only the base proof acts on, since a run's own checkout goes on and its checks say what is missing. */
  readonly prepare?: Prepare;
}

/** One line of a file's diff: its kind, its line number (the old one for a removed line), and its text. */
interface DiffLine {
  readonly kind: 'context' | 'add' | 'remove';
  readonly number: number;
  readonly text: string;
}

/** One range of base lines a change replaces: its first base line, how many base lines it replaces, 0 for lines inserted after that line, the line before it, the lines it removes and adds, and the line after it once read. */
interface BaseRange {
  start: number;
  count: number;
  readonly before: string;
  readonly removed: string[];
  readonly added: string[];
  after: string;
}

/** One changed file of the slot against its base, filled while the diff is read: its path, its lines added and removed, its diff lines, the base ranges it replaces, and whether the change adds or deletes it whole. */
interface ChangedFile {
  path: string;
  added: number;
  removed: number;
  readonly lines: DiffLine[];
  readonly ranges: BaseRange[];
  whole: boolean;
}

/** Where the reading of a hunk stands: the next old and new line numbers, whether the line before was a change, so the next change extends its range, and the hunk's last unchanged line, empty at its start. */
interface HunkPosition {
  old: number;
  new: number;
  changing: boolean;
  context: string;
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

/**
 * Reads one line of a file's header, which names the file; the new name wins, the old one names a deletion, and either side missing marks the file added or deleted whole.
 * @param file The file being read; updated.
 * @param line The header line.
 */
function headerLine(file: ChangedFile, line: string): void {
  if (line === '--- /dev/null' || line === '+++ /dev/null') file.whole = true;
  const path = diffHeaderPath(line);
  if (path !== undefined) file.path = path;
}

/**
 * Adds one changed line to the base ranges the file replaces, as a diff with no context gives them: a change right after another extends its range, a removed line starts a range at itself, and an added line starts an insertion after the line before it, line 0 for a file that was empty, whose hunk git starts at 0.
 * @param file The file being read; updated.
 * @param numbers Where the hunk's reading stands; updated.
 * @param line The changed line: removed when it starts with a minus, else added.
 */
function rangeLine(file: ChangedFile, numbers: HunkPosition, line: string): void {
  const removed = line.startsWith('-');
  const last = file.ranges.at(-1);
  const text = line.slice(1);
  if (!numbers.changing || last === undefined) {
    const start = removed ? numbers.old : Math.max(0, numbers.old - 1);
    const lines = { removed: removed ? [text] : [], added: removed ? [] : [text] };
    const before = numbers.context;
    file.ranges.push({ start, count: removed ? 1 : 0, before, ...lines, after: '' });
    numbers.changing = true;
    return;
  }
  if (!removed) {
    last.added.push(text);
    return;
  }
  if (last.count === 0) last.start = numbers.old;
  last.count += 1;
  last.removed.push(text);
}

/**
 * Names a range by `changeHash`, from the lines around it and the lines it removes and adds, so two changes tell the same change from another without storing the lines.
 * @param range The range.
 * @returns The range as a round stores it, with the name, empty for a range of only blank, brace or punctuation lines.
 */
function storedRange(range: BaseRange): { start: number; count: number; added: string } {
  return { start: range.start, count: range.count, added: changeHash(range) };
}

/**
 * Reads one line of a hunk into the file's lines, counts and base ranges.
 * @param file The file being read; updated.
 * @param numbers Where the hunk's reading stands; updated.
 * @param line The hunk line.
 */
function hunkLine(file: ChangedFile, numbers: HunkPosition, line: string): void {
  const marker = line.charAt(0);
  const text = line.slice(1);
  if (marker === '+' || marker === '-') rangeLine(file, numbers, line);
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
    const last = file.ranges.at(-1);
    if (numbers.changing && last !== undefined) last.after = text;
    numbers.changing = false;
    numbers.context = text;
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
  let numbers: HunkPosition | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: '', added: 0, removed: 0, lines: [], ranges: [], whole: false };
      numbers = undefined;
      files.push(file);
      continue;
    }
    if (file === undefined) continue;
    const hunk = hunkHeader.exec(line);
    if (hunk !== null)
      numbers = { old: Number(hunk[1]), new: Number(hunk[2]), changing: false, context: '' };
    else if (numbers === undefined) headerLine(file, line);
    else hunkLine(file, numbers, line);
  }
  return files.filter((entry) => entry.path !== '');
}

/**
 * Diffs the slot's working tree against its base, untracked files included: they are marked intent-to-add first in the slot's index, which sessions can only read. Text conversion and external diff tools are off, binary files are diffed as text, paths are literal, and a blank context line keeps its leading space, so no blank line shifts the line numbers.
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
  const blank = ['-c', 'diff.suppressBlankEmpty=false'];
  const text = await git.run([...at, ...blank, 'diff', ...options, slot.base, '--', ...wanted]);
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
 * Builds the port that makes the run's checkout at a full commit id, from the mirror of the run's repository; idempotent per run; a checkout that holds work at another commit is refused for good with `error_slot_not_at_base`; for a retry from the checks it is the checkout of the run it retried, refused with `error_retry_checkout_gone` once that checkout is gone. A checkout whose setup did not finish is kept: the setup logged why, and the checks that need it fail and say so.
 * @param context The slot service and the run's repository.
 * @returns The port.
 */
export function slotOf(context: CheckoutContext): CardPorts['slot'] {
  return (step, repository, base, signal) => slotted(context, step, repository, base, signal);
}

/**
 * Makes the run's checkout as `slotOf` does, at a full commit id, or, with none, as it is or as first cloned.
 * @param context The slot service and the run's repository.
 * @param step The step's context.
 * @param repository The repository the run works on.
 * @param base The full commit id, or none to leave the checkout where it is.
 * @param signal Stops the setup.
 * @returns The checkout's path, or the failure.
 */
async function slotted(
  context: CheckoutContext,
  step: Parameters<CardPorts['slot']>[0],
  repository: string,
  base: string | undefined,
  signal: AbortSignal,
): Promise<Result<string, CallFailure>> {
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
  const { checkout } = found.value;
  if (checkout !== undefined && !(await context.slots.check(checkout)).ok)
    return err(
      failure(problem(errors, 'error_retry_checkout_gone', { run: step.runId, checkout })),
    );
  const made = await context.slots.create(checkout ?? step.runId, found.value.repository, base);
  if (!made.ok) return err(gitFailure(made.error));
  const ready = await readied(context.prepare, made.value.path, project, signal, step.runId);
  return ready.ok ? ok(made.value.path) : ready;
}

/**
 * Readies a checkout and says how its step goes on when that failed: a slot environment another run holds waits, queued, as the checks' wait does; a setup step that did not finish is tried again within the step's tries, since a registry may blink; anything else ends the step.
 * @param prepare Readies the checkout, none on a worker that readies nothing.
 * @param path The checkout.
 * @param project The project's name.
 * @param signal Stops the setup.
 * @param run The run whose checkout it is.
 * @returns Nothing, or the step's failure.
 */
async function readied(
  prepare: Prepare | undefined,
  path: string,
  project: string,
  signal: AbortSignal,
  run: RunId,
): Promise<Result<void, Problem & CallFailure>> {
  const ready = (await prepare?.(path, project, signal, run)) ?? ok(undefined);
  if (ready.ok) return ok(undefined);
  const found = ready.error;
  if (found.code === 'error_slot_environment_busy')
    return err({
      ...found,
      kind: 'unavailable',
      retry: 'temporary',
      progress: 'not_sent',
      queued: true,
    });
  return err(failure(found, found.code === 'error_setup_failed' ? 'temporary' : 'permanent'));
}

/**
 * Builds the port that takes over the checkout a retry goes on in before its first step reads it, once per retry, at the commit its stage saved last, or as it is when the stage saved none, less the untracked files the run before wrote after its checks recorded the change; refused with `error_retry_checkout_gone` once that checkout is gone, and a run in its own checkout is left as it is.
 * @param context The slots, git and the run's repository.
 * @returns The port.
 */
export function borrowOf(context: CheckoutContext): CardPorts['borrow'] {
  return async (step, slot) => {
    const found = await context.repositoryOf(step.runId);
    if (!found.ok) return err(failure(found.error));
    const { checkout, resumeAt } = found.value;
    if (checkout === undefined) return ok(undefined);
    if (!(await context.slots.check(checkout)).ok)
      return err(
        failure(problem(errors, 'error_retry_checkout_gone', { run: step.runId, checkout })),
      );
    const recorded =
      resumeAt === undefined ? await recordedOf(context.runsRoot, slot) : ok(undefined);
    if (!recorded.ok) return err(failure(recorded.error));
    const start = resumeAt === undefined ? { keep: recorded.value } : { at: resumeAt };
    const taken = await takeOver(context.git, slot.path, step.runId, start);
    return taken.ok ? taken : err(gitFailure(taken.error));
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
 * Builds the port that puts the run's checkout at the pull request's head and merges the base commit into it, never a rebase, from the run's mirror fetched fresh, taking the checkout as it is first, since the merge resets it to the head over anything it held, and readies it only then, so it has what the merged tree needs; the merged change is recorded against the base, so the agent, the checks and the forge's merge commit read it against the commit it merges.
 * shortcut: the abort signal is not passed to git, which reads local folders only.
 * @param context The slot service, git, the run's repository and the runs folder.
 * @returns The port.
 */
export function mergeOf(context: CheckoutContext): CardPorts['merge'] {
  const { prepare, ...unready } = context;
  return async (step, repository, commits, signal) => {
    const found = await context.repositoryOf(step.runId);
    if (!found.ok) return err(failure(found.error));
    const fetched = await context.slots.fetchMirror(found.value.repository);
    if (!fetched.ok) return err(gitFailure(fetched.error));
    const path = await slotted(unready, step, repository, undefined, signal);
    if (!path.ok) return path;
    const merged = await mergedIn(context.git, path.value, commits);
    if (!merged.ok) return err(gitFailure(merged.error));
    const ready = await readied(prepare, path.value, found.value.project, signal, step.runId);
    if (!ready.ok) return ready;
    const recorded = await recordChanges(context, { path: path.value, base: commits.base });
    if (!recorded.ok) return err(failure(recorded.error));
    return ok({ path: path.value, conflicts: merged.value });
  };
}

/**
 * Puts a checkout exactly at a commit over anything it held, as a retry's takeover does: it fetches from its mirror, resets HEAD and every tracked file there, removes untracked files and moves the saved ref there, and then reads HEAD back.
 * @param git The git port.
 * @param path The checkout.
 * @param head The full commit id.
 * @returns Nothing, `error_checkout_not_at_head` when HEAD is then another commit, or git's failure.
 */
async function placedAt(git: GitPort, path: string, head: string): Promise<Result<void, Problem>> {
  const at = ['-C', path];
  for (const args of [['fetch', '--quiet', 'origin'], ...atCommit(head)]) {
    const ran = await git.run([...at, ...args]);
    if (!ran.ok) return ran;
  }
  const read = await git.run([...at, 'rev-parse', 'HEAD']);
  if (!read.ok) return read;
  const found = read.value.trim();
  if (found === head) return ok(undefined);
  return err(problem(errors, 'error_checkout_not_at_head', { head, found: found || 'none' }));
}

/**
 * Builds the port that puts the run's checkout exactly at a commit, from the run's mirror fetched fresh once, over anything it held, and readies it only then, so a step that judges a pull request's head never reads an older tree; HEAD is read back and must be that commit. A commit the mirror does not hold yet is a git failure the step retries.
 * shortcut: a checkout first cloned here fetches the mirror twice, once to clone and once to place; place runs after a run made its checkout, so that is rare.
 * @param context The slot service, git and the run's repository.
 * @returns The port.
 */
export function placeOf(context: CheckoutContext): CardPorts['place'] {
  const { prepare, ...unready } = context;
  return async (step, repository, head, signal) => {
    const path = await slotted(unready, step, repository, undefined, signal);
    if (!path.ok) return path;
    const found = await context.repositoryOf(step.runId);
    if (!found.ok) return err(failure(found.error));
    const fetched = await context.slots.fetchMirror(found.value.repository);
    if (!fetched.ok) return err(gitFailure(fetched.error));
    const placed = await placedAt(context.git, path.value, head);
    if (!placed.ok) return err(failure(placed.error, 'temporary'));
    const ready = await readied(prepare, path.value, found.value.project, signal, step.runId);
    return ready.ok ? ok(path.value) : ready;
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
 * The base ranges each file the push sends replaces, as a round stores them: a file added or deleted whole has no range, which stands for the whole file, and a file a check wrote, which is never pushed, is left out.
 * @param files The changed files.
 * @param pushed The paths the push sends: those recorded before the checks.
 * @returns The changed lines of each pushed file.
 */
function hunksOf(
  files: readonly ChangedFile[],
  pushed: readonly string[],
): { path: string; ranges: ReturnType<typeof storedRange>[] }[] {
  return files
    .filter((file) => pushed.includes(file.path))
    .map((file) => ({ path: file.path, ranges: file.whole ? [] : file.ranges.map(storedRange) }));
}

/**
 * Tells why a diff of the slot failed: a checkout git reaches that does not hold its base commit, as one a reused slot left at an older commit, is refused for good with `error_checkout_off_base`, since no attempt brings the commit there; any other failure, a checkout git cannot reach at all included, is git's own.
 * @param git The git port.
 * @param slot The slot.
 * @param found The diff's failure.
 * @returns The failure.
 */
async function diffFailure(
  git: GitPort,
  slot: SlotFacts,
  found: Problem,
): Promise<Problem & CallFailure> {
  const at = ['-C', slot.path];
  const reached = await git.run([...at, 'rev-parse', '--git-dir']);
  if (!reached.ok) return gitFailure(found);
  const held = await git.run([...at, 'cat-file', '-e', `${slot.base}^{commit}`]);
  if (held.ok) return gitFailure(found);
  return failure(problem(errors, 'error_checkout_off_base', { base: slot.base }));
}

/**
 * Builds the port that reads the slot's tree against its base, with the base lines each pushed file replaces and a hash of the lines each range adds. With no changes file no check has run yet, so nothing but the agents wrote the tree and every changed path counts as recorded.
 * shortcut: the abort signal is not passed to git, which reads a local checkout only.
 * @param context Git and the runs folder.
 * @returns The port.
 */
export function treeOf(context: CheckoutContext): CardPorts['tree'] {
  return async (slot) => {
    const diff = await diffOf(context.git, slot);
    if (!diff.ok) return err(await diffFailure(context.git, slot, diff.error));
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
      hunks: hunksOf(diff.value.files, recorded.value ?? changed),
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
 * Builds the port that reads one file of the slot, or null when the change deletes it.
 * @returns The port.
 */
export function readOf(): CardPorts['read'] {
  return async (slot, path) => {
    const read = await readWithin(slot.path, path);
    return read.ok ? ok(read.value?.bytes ?? null) : err(failure(read.error));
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

/** How a local commit is made: Edgar's identity, no signing and no hooks, since the forge makes the commits a branch gets. */
const saveSettings = [
  ...mergeIdentity,
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.hooksPath=/dev/null',
];

/**
 * Reads where a checkout's HEAD stands against the commit the last round saved: on it, on a commit the saved ref names whose only parent it is, which a save left when it stopped before its round was stored, or anywhere else, which means something else committed or rewrote the history. The saved ref is trusted because the card workflow saves only under a sandbox whose contract protects the checkout's history, as the session unit sandbox does by mounting `.git` read-only in every session and check, so only edgard writes the checkout's refs.
 * @param git The git port.
 * @param at The checkout's arguments.
 * @param after The commit the last round saved.
 * @returns HEAD and whether a save left it, `error_history_rewritten`, or git's failure.
 */
async function headOf(
  git: GitPort,
  at: readonly string[],
  after: string,
): Promise<Result<{ readonly head: string; readonly left: boolean }, Problem>> {
  const head = await git.run([...at, 'rev-parse', 'HEAD']);
  if (!head.ok) return head;
  const found = head.value.trim();
  if (found === after) return ok({ head: found, left: false });
  const parents = await git.run([...at, 'rev-list', '--parents', '--max-count=1', found]);
  if (!parents.ok) return parents;
  const kept = await git.run([...at, 'rev-parse', '--verify', '--quiet', savedRef]);
  const left =
    parents.value.trim() === `${found} ${after}` && kept.ok && kept.value.trim() === found;
  return left
    ? ok({ head: found, left: true })
    : err(problem(errors, 'error_history_rewritten', { expected: after, found }));
}

/**
 * Saves the given paths of a checkout as one local commit on the commit the last round saved, and keeps it on the saved ref; the index is put back at HEAD first, since the diff marks every new file and deletion in it, so only the given paths are saved. A commit a save left before its round was stored is replaced, under the same parent, so a pass is never saved twice.
 * @param git The git port.
 * @param path The checkout.
 * @param commit The message, the commit the last round saved, and the paths to save.
 * @returns The new HEAD, HEAD itself when nothing changed, `error_history_rewritten`, or git's failure.
 */
async function savedNow(
  git: GitPort,
  path: string,
  commit: { readonly message: string; readonly after: string; readonly paths: readonly string[] },
): Promise<Result<string, Problem>> {
  const at = ['-C', path, '--literal-pathspecs'];
  const found = await headOf(git, at, commit.after);
  if (!found.ok) return found;
  const reset = await git.run([...at, 'reset', '--quiet']);
  if (!reset.ok) return reset;
  if (commit.paths.length > 0) {
    const added = await git.run([...at, 'add', '--all', '--', ...commit.paths]);
    if (!added.ok) return added;
  }
  const staged = await git.run([...at, 'diff', '--cached', '--name-only', '-z', 'HEAD']);
  if (!staged.ok) return staged;
  if (staged.value === '') return ok(found.value.head);
  const amend = found.value.left ? ['--amend'] : [];
  const message = ['commit', '--quiet', '--no-verify', ...amend, '-m', commit.message];
  const made = await git.run([...at, ...saveSettings, ...message]);
  if (!made.ok) return made;
  const now = await git.run([...at, 'rev-parse', 'HEAD']);
  if (!now.ok) return now;
  const kept = await git.run([...at, 'update-ref', savedRef, now.value.trim()]);
  return kept.ok ? ok(now.value.trim()) : kept;
}

/**
 * Builds the port that saves the given paths of the slot as a local commit on its HEAD; git's own failure is worth another attempt, a rewritten history is not.
 * shortcut: the abort signal is not passed to git, which writes a local checkout only.
 * @param context Git.
 * @returns The port.
 */
export function saveOf(context: CheckoutContext): CardPorts['save'] {
  return async (slot, commit) => {
    const saved = await savedNow(context.git, slot.path, commit);
    return saved.ok ? saved : err(gitFailure(saved.error));
  };
}

/** One tree entry as `git ls-tree -z` prints it: a regular file's mode and its blob. */
const blobEntry = /^(100644|100755) blob ([0-9a-f]{40})\t/;

/**
 * Reads one file of a commit exactly as git holds it, executable when git marks it so: a deletion is null; a file whose bytes the text git prints does not give back, checked against the blob's own id, or a link or a submodule, is undefined.
 * @param git The git port.
 * @param at The checkout's arguments.
 * @param commit The commit.
 * @param path The file's path.
 * @returns The file, undefined when it cannot be sent exactly, or git's failure.
 */
async function exactFile(
  git: GitPort,
  at: readonly string[],
  commit: string,
  path: string,
): Promise<Result<CommitFile | undefined, Problem>> {
  if (path.includes('\uFFFD')) return ok(undefined);
  const entry = await git.run([...at, 'ls-tree', '-z', commit, '--', path]);
  if (!entry.ok) return entry;
  if (entry.value === '') return ok({ path, contents: null });
  const blob = blobEntry.exec(entry.value)?.[2];
  if (blob === undefined) return ok(undefined);
  const text = await git.run([...at, 'cat-file', 'blob', blob]);
  if (!text.ok) return text;
  const contents = new TextEncoder().encode(text.value);
  const header = `blob ${contents.byteLength}\0`;
  const id = createHash('sha1').update(header).update(contents).digest('hex');
  const executable = blobEntry.exec(entry.value)?.[1] === '100755' ? { executable: true } : {};
  return ok(id === blob ? { path, contents, ...executable } : undefined);
}

/**
 * Reads one local commit: its message and each file it changed against its parent, as git holds it.
 * @param git The git port.
 * @param at The checkout's arguments.
 * @param commit The commit.
 * @returns The commit, undefined when a file cannot be sent exactly, or git's failure.
 */
async function commitAt(
  git: GitPort,
  at: readonly string[],
  commit: string,
): Promise<Result<Pick<CommitRequest, 'message' | 'files'> | undefined, Problem>> {
  const message = await git.run([...at, 'log', '-1', '--format=%B', commit]);
  if (!message.ok) return message;
  const listing = ['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z'];
  const paths = await git.run([...at, ...listing, commit]);
  if (!paths.ok) return paths;
  const files: CommitFile[] = [];
  for (const path of paths.value.split('\0').filter((entry) => entry !== '')) {
    const file = await exactFile(git, at, commit, path);
    if (!file.ok || file.value === undefined) return file.ok ? ok(undefined) : file;
    files.push(file.value);
  }
  return ok({ message: message.value.trimEnd(), files });
}

/**
 * Reads the local commits from a checkout's base to a head, oldest first; none, which is logged with why, when HEAD moved off the head, the tree holds changes beyond it, or a file cannot be sent exactly.
 * @param context Git and the logger.
 * @param slot The checkout.
 * @param head The commit the last round saved.
 * @returns The commits, or git's failure.
 */
async function savedCommits(
  context: Pick<CheckoutContext, 'git' | 'logger'>,
  slot: SlotFacts,
  head: string,
): Promise<Result<readonly Pick<CommitRequest, 'message' | 'files'>[], Problem>> {
  const { git } = context;
  const single = (reason: string): Result<readonly [], Problem> => {
    context.logger?.log('warn', 'review rounds sent as one commit', {
      run: basename(slot.path),
      reason,
    });
    return ok([]);
  };
  const at = ['-C', slot.path, '--literal-pathspecs'];
  const now = await git.run([...at, 'rev-parse', 'HEAD']);
  if (!now.ok) return now;
  const status = await git.run([...at, 'status', '--porcelain']);
  if (!status.ok) return status;
  if (now.value.trim() !== head || status.value.trim() !== '') return single('moved');
  const range = ['rev-list', '--reverse', '--first-parent', `${slot.base}..${head}`];
  const listed = await git.run([...at, ...range]);
  if (!listed.ok) return listed;
  const commits: Pick<CommitRequest, 'message' | 'files'>[] = [];
  for (const commit of listed.value.split('\n').filter((line) => line !== '')) {
    const read = await commitAt(git, at, commit);
    if (!read.ok) return read;
    if (read.value === undefined) return single('inexact');
    commits.push(read.value);
  }
  return ok(commits);
}

/**
 * Builds the port that reads the commits the review rounds saved in the slot, for the push to lay on the branch.
 * shortcut: the text git prints is checked against each blob's id, so a binary or non-UTF-8 file sends the change as one commit; read blobs as bytes if that ever matters.
 * @param context Git and the logger.
 * @returns The port.
 */
export function historyOf(context: CheckoutContext): CardPorts['history'] {
  return async (slot, head) => {
    const read = await savedCommits(context, slot, head);
    return read.ok ? read : err(gitFailure(read.error));
  };
}

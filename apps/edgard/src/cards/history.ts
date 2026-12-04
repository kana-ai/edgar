import type { CardPorts, SlotFacts } from '@edgar/extension-workflows';
import {
  describeThrown,
  type CallFailure,
  err,
  fromPromise,
  ok,
  problem,
  type CommitFile,
  type CommitRequest,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import type { GitPort } from '@edgar/runtime';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { errors } from '../error';
import type { Logger } from '../process/logger';

/** The folder of a run's folder that holds the commits its review rounds saved. */
const storeName = 'history.git';

/** The ref of the store that names the commit the last save made. */
const savedRef = 'refs/edgar/saved';

/** The setting of the store that names the retry that took the checkout over, so it is put back once per retry. */
const adoptedKey = 'edgar.adopted';

/** How a saved commit is made: Edgar's identity and no signing; the git port already turns hooks off. */
const saveSettings = [
  '-c',
  'user.name=Edgar',
  '-c',
  'user.email=edgar@example.invalid',
  '-c',
  'commit.gpgsign=false',
];

/** A saved commit as the push lays it. */
type Saved = Pick<CommitRequest, 'message' | 'files'>;

/** What the store needs: git and the runs folder, and where a history sent as one commit is told. */
interface StoreContext {
  readonly git: Pick<GitPort, 'run'>;
  readonly runsRoot: string;
  readonly logger?: Pick<Logger, 'log'>;
}

/**
 * Marks a problem as a failure; git's own failure is worth another attempt.
 * @param found The problem.
 * @returns The failure.
 */
function gitFailure(found: Problem): Problem & CallFailure {
  const retry = found.code === 'error_git_failed' ? 'temporary' : 'permanent';
  return { ...found, retry, progress: 'not_sent' };
}

/**
 * Opens the store of a checkout's saved commits, making it the first time, since making it again keeps what it holds: a bare repository in the folder of the run the checkout is named by, under the runs folder, which no session can write, so only Edgar makes, names or replaces its commits. It reads the checkout's objects by content id only, through its alternates, never the checkout's refs, config or replacements, and works on the checkout's files.
 * @param context Git and the runs folder.
 * @param path The checkout.
 * @returns The git arguments that work on the store and the checkout, or the failure.
 */
async function storeOf(
  context: StoreContext,
  path: string,
): Promise<Result<readonly string[], Problem>> {
  const store = join(context.runsRoot, basename(path), storeName);
  const made = await context.git.run(['init', '--quiet', '--bare', store]);
  if (!made.ok) return made;
  const info = join(store, 'objects', 'info');
  const linked = await fromPromise(async () => {
    await mkdir(info, { recursive: true });
    await writeFile(join(info, 'alternates'), `${join(path, '.git', 'objects')}\n`);
  }, describeThrown);
  if (!linked.ok)
    return err(problem(errors, 'error_history_store_failed', { store, reason: linked.error }));
  return ok(['-C', path, `--git-dir=${store}`, `--work-tree=${path}`, '--literal-pathspecs']);
}

/**
 * Reads one line git prints, trimmed.
 * @param git The git port.
 * @param args The arguments.
 * @returns The line, undefined when git refused, as for a ref that is not there.
 */
async function line(
  git: Pick<GitPort, 'run'>,
  args: readonly string[],
): Promise<string | undefined> {
  const ran = await git.run(args);
  return ran.ok ? ran.value.trim() : undefined;
}

/**
 * Finds the commit an earlier attempt of the same save made, which stopped before its round was stored: the store's last saved commit, when it sits on `after` and holds exactly this tree.
 * @param git The git port.
 * @param at The store's arguments.
 * @param after The commit the save goes on.
 * @param tree The tree the save makes.
 * @returns The commit, or undefined.
 */
async function madeBefore(
  git: Pick<GitPort, 'run'>,
  at: readonly string[],
  after: string,
  tree: string,
): Promise<string | undefined> {
  const last = await line(git, [...at, 'rev-parse', '--verify', '--quiet', savedRef]);
  if (last === undefined) return undefined;
  const parents = await line(git, [...at, 'rev-list', '--parents', '--max-count=1', last]);
  const held = await line(git, [...at, 'rev-parse', `${last}^{tree}`]);
  return parents === `${last} ${after}` && held === tree ? last : undefined;
}

/**
 * Saves the given paths of a checkout as one commit in its store, on `after`, the commit the last round saved, never on anything the checkout's own git names; an earlier attempt of the same save that stopped before its round was stored is found by its tree, so a round is saved once.
 * @param git The git port.
 * @param at The store's arguments.
 * @param commit The message, the commit the last round saved, and the paths to save.
 * @returns The saved commit, `after` itself when nothing changed, or git's failure.
 */
async function savedNow(
  git: Pick<GitPort, 'run'>,
  at: readonly string[],
  commit: { readonly message: string; readonly after: string; readonly paths: readonly string[] },
): Promise<Result<string, Problem>> {
  const read = await git.run([...at, 'read-tree', commit.after]);
  if (!read.ok) return read;
  if (commit.paths.length > 0) {
    const added = await git.run([...at, 'add', '--all', '--', ...commit.paths]);
    if (!added.ok) return added;
  }
  const written = await git.run([...at, 'write-tree']);
  if (!written.ok) return written;
  const tree = written.value.trim();
  if ((await line(git, [...at, 'rev-parse', `${commit.after}^{tree}`])) === tree)
    return ok(commit.after);
  const before = await madeBefore(git, at, commit.after, tree);
  if (before !== undefined) return ok(before);
  const made = await git.run([
    ...at,
    ...saveSettings,
    'commit-tree',
    tree,
    '-p',
    commit.after,
    '-m',
    commit.message,
  ]);
  if (!made.ok) return made;
  const kept = await git.run([...at, 'update-ref', savedRef, made.value.trim()]);
  return kept.ok ? ok(made.value.trim()) : kept;
}

/**
 * Builds the port that saves the given paths of the slot as a commit in the slot's store; git's own failure is worth another attempt.
 * shortcut: the abort signal is not passed to git, which writes local folders only.
 * @param context Git and the runs folder.
 * @returns The port.
 */
export function saveOf(context: StoreContext): CardPorts['save'] {
  return async (slot, commit) => {
    const at = await storeOf(context, slot.path);
    const saved = at.ok ? await savedNow(context.git, at.value, commit) : at;
    return saved.ok ? saved : err(gitFailure(saved.error));
  };
}

/**
 * Puts a checkout's files back at a commit of its store, untracked files removed, and names it the last saved commit.
 * @param git The git port.
 * @param at The store's arguments.
 * @param commit The commit.
 * @returns Nothing, or git's failure.
 */
async function putBack(
  git: Pick<GitPort, 'run'>,
  at: readonly string[],
  commit: string,
): Promise<Result<void, Problem>> {
  const steps = [
    ['reset', '--quiet', '--hard', commit],
    ['clean', '--quiet', '--force', '-d'],
    ['update-ref', savedRef, commit],
  ];
  for (const args of steps) {
    const ran = await git.run([...at, ...args]);
    if (!ran.ok) return ran;
  }
  return ok(undefined);
}

/**
 * Takes over the checkout of a retried run for its retry, once: when the store saved past the commit the retry starts from, the files are put back at the commit right after it, which a round saved from exactly the state the retry starts with, or else at that commit itself; a store that saved nothing past it keeps the files as they are, since they hold the work the stage started with.
 * @param context Git and the runs folder.
 * @param path The checkout.
 * @param run The retry.
 * @param resumeAt The commit the retry starts from: the one its stage saved last, or the base.
 * @returns Nothing, or the failure.
 */
export async function adoptedCheckout(
  context: StoreContext,
  path: string,
  run: RunId,
  resumeAt: string,
): Promise<Result<void, Problem>> {
  const at = await storeOf(context, path);
  if (!at.ok) return at;
  const { git } = context;
  if ((await line(git, [...at.value, 'config', '--get', adoptedKey])) === run) return ok(undefined);
  const last = await line(git, [...at.value, 'rev-parse', '--verify', '--quiet', savedRef]);
  if (last !== undefined && last !== resumeAt) {
    const parents = await line(git, [...at.value, 'rev-list', '--parents', '--max-count=1', last]);
    const back = await putBack(git, at.value, parents === `${last} ${resumeAt}` ? last : resumeAt);
    if (!back.ok) return back;
  }
  const kept = await git.run([...at.value, 'config', adoptedKey, run]);
  return kept.ok ? ok(undefined) : kept;
}

/** One tree entry as `git ls-tree -z` prints it: a regular file's mode and its blob. */
const blobEntry = /^(100644|100755) blob ([0-9a-f]{40})\t/;

/**
 * Reads one file of a saved commit exactly as the store holds it, executable when git marks it so: a deletion is null; a file whose bytes the text git prints does not give back, checked against the blob's own id, or a link or a submodule, is undefined.
 * @param git The git port.
 * @param at The store's arguments.
 * @param commit The commit.
 * @param path The file's path.
 * @returns The file, undefined when it cannot be sent exactly, or git's failure.
 */
async function exactFile(
  git: Pick<GitPort, 'run'>,
  at: readonly string[],
  commit: string,
  path: string,
): Promise<Result<CommitFile | undefined, Problem>> {
  if (path.includes('�')) return ok(undefined);
  const entry = await git.run([...at, 'ls-tree', '-z', commit, '--', path]);
  if (!entry.ok) return entry;
  if (entry.value === '') return ok({ path, contents: null });
  const [, mode, blob] = blobEntry.exec(entry.value) ?? [];
  if (blob === undefined) return ok(undefined);
  const text = await git.run([...at, 'cat-file', 'blob', blob]);
  if (!text.ok) return text;
  const contents = new TextEncoder().encode(text.value);
  const header = `blob ${contents.byteLength}\0`;
  const id = createHash('sha1').update(header).update(contents).digest('hex');
  const executable = mode === '100755' ? { executable: true } : {};
  return ok(id === blob ? { path, contents, ...executable } : undefined);
}

/**
 * Reads one saved commit: its message and each file it changed against its parent, as the store holds it.
 * @param git The git port.
 * @param at The store's arguments.
 * @param commit The commit.
 * @returns The commit, undefined when a file cannot be sent exactly, or git's failure.
 */
async function commitAt(
  git: Pick<GitPort, 'run'>,
  at: readonly string[],
  commit: string,
): Promise<Result<Saved | undefined, Problem>> {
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
 * Reads the saved commits from a checkout's base to a head, oldest first, from its store alone; none when the checkout's files differ from the head or hold files it does not, such as a check's output, which the logger hears, or when a file cannot be sent exactly.
 * @param context Git, the runs folder and the logger.
 * @param slot The checkout.
 * @param head The commit the last round saved.
 * @returns The commits, or git's failure.
 */
async function savedCommits(
  context: StoreContext,
  slot: SlotFacts,
  head: string,
): Promise<Result<readonly Saved[], Problem>> {
  const { git } = context;
  const at = await storeOf(context, slot.path);
  if (!at.ok) return at;
  const read = await git.run([...at.value, 'read-tree', head]);
  if (!read.ok) return read;
  const listing = ['ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z'];
  const status = await git.run([...at.value, ...listing]);
  if (!status.ok) return status;
  if (status.value !== '') {
    const files = new Set(status.value.split('\0').filter((entry) => entry !== '')).size;
    context.logger?.log('warn', 'review rounds sent as one commit', {
      run: basename(slot.path),
      files,
    });
    return ok([]);
  }
  const range = ['rev-list', '--reverse', '--first-parent', `${slot.base}..${head}`];
  const listed = await git.run([...at.value, ...range]);
  if (!listed.ok) return listed;
  const commits: Saved[] = [];
  for (const commit of listed.value.split('\n').filter((entry) => entry !== '')) {
    const one = await commitAt(git, at.value, commit);
    if (!one.ok || one.value === undefined) return one.ok ? ok([]) : one;
    commits.push(one.value);
  }
  return ok(commits);
}

/**
 * Builds the port that reads the commits the review rounds saved in the slot's store, for the push to lay on the branch.
 * shortcut: the text git prints is checked against each blob's id, so a binary or non-UTF-8 file sends the change as one commit; read blobs as bytes if that ever matters.
 * @param context Git, the runs folder and the logger.
 * @returns The port.
 */
export function historyOf(context: StoreContext): CardPorts['history'] {
  return async (slot, head) => {
    const read = await savedCommits(context, slot, head);
    return read.ok ? read : err(gitFailure(read.error));
  };
}

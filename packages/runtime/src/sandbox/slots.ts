import { err, ok, problem, type Problem, type Result, type RunId } from '@edgar/core';
import { join } from 'node:path';
import { errors } from '../error';
import type { SandboxContract } from './unit';

/** Runs git with a fixed environment and no system or global config, makes the folders a slot needs, and runs work under a lock every process on the host shares; the real one spawns git, tests pass a fake. */
export interface GitPort {
  readonly run: (args: readonly string[]) => Promise<Result<string, Problem>>;
  readonly exists: (path: string) => Promise<boolean>;
  readonly remove: (path: string) => Promise<void>;
  readonly folder: (path: string, mode: number) => Promise<Result<void, Problem>>;
  readonly lock: <T>(
    path: string,
    work: () => Promise<Result<T, Problem>>,
  ) => Promise<Result<T, Problem>>;
}

/** The session home inside a slot's `.git`, which the launcher requires as a real folder. */
const homeFolder = join('.git', 'edgar-home');

/** The home's mode: the agent uid reaches it through the slot ACL, the service user owns it. */
const homeMode = 0o770;

/** A repository a run works on: its name, which names its mirror, and where to fetch it. */
export interface Repository {
  readonly name: string;
  readonly url: string;
}

/** A run's checkout; sessions borrow it. */
export interface SlotHandle {
  readonly runId: RunId;
  readonly path: string;
}

/** The slot folders of a host. */
export interface SlotFolders {
  readonly slots: string;
  readonly mirrors: string;
}

/** The ref a slot keeps the run's own local commits on, so a later attempt finds them and a reused slot is never moved off them. */
export const savedRef = 'refs/edgar/saved';

/** The config every slot is cloned with: no hooks, no fsmonitor, no pager, no attribute filters from outside the repository, and no trust in change times, which the launcher touches on every file when it hands the checkout to a session's agent user and back. */
export const cloneConfig: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.trustctime=false',
  'core.pager=cat',
  'core.attributesFile=/dev/null',
  'filter.lfs.process=',
  'filter.lfs.smudge=',
  'filter.lfs.required=false',
];

/** Creates, checks and removes slots, fetching each mirror once at a time, across the processes of a host too. */
export interface Slots {
  /** Clones the repository for a run, at `base` when given (a full commit id or a branch name), else at the default branch's head. A run's slot that already exists is moved to `base` when it holds no work; one that holds work stays where it is for a branch, which only says where a new slot starts, and for a full commit id is handed back only when that commit is under the work, else refused with `error_slot_not_at_base`, so a caller never gets a checkout at another commit than the one it asked for. */
  readonly create: (
    runId: RunId,
    repository: Repository,
    base?: string,
  ) => Promise<Result<SlotHandle, Problem>>;
  readonly check: (runId: RunId) => Promise<Result<SlotHandle, Problem>>;
  readonly remove: (runId: RunId) => Promise<void>;
  readonly fetchMirror: (repository: Repository) => Promise<Result<string, Problem>>;
}

/**
 * Fetches a mirror, cloning it bare the first time.
 * @param git The git port.
 * @param mirror The mirror path.
 * @param repository The repository.
 * @returns The mirror path, or why git failed.
 */
async function refresh(
  git: GitPort,
  mirror: string,
  repository: Repository,
): Promise<Result<string, Problem>> {
  const fetched = (await git.exists(mirror))
    ? await git.run(['-C', mirror, 'fetch', '--prune', '--quiet', 'origin'])
    : await git.run(['clone', '--mirror', '--quiet', repository.url, mirror]);
  return fetched.ok
    ? ok(mirror)
    : err(problem(errors, 'error_git_failed', { operation: 'fetch', target: repository.name }));
}

const commitPattern = /^[0-9a-f]{40}$/;

const branchPattern = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,255}$/;

/**
 * Resolves a base to a full commit id: a commit is kept, a branch name is read from the mirror, so a project's configured branch can be the base.
 * @param git The git port.
 * @param mirror The fetched mirror.
 * @param base A full commit id or a branch name.
 * @returns The commit, or `error_git_failed` when the mirror has no such branch.
 */
async function commitOf(
  git: GitPort,
  mirror: string,
  base: string,
): Promise<Result<string, Problem>> {
  if (commitPattern.test(base)) return ok(base);
  const read = await git.run([
    '-C',
    mirror,
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/heads/${base}^{commit}`,
  ]);
  const commit = read.ok ? read.value.trim() : '';
  return commitPattern.test(commit)
    ? ok(commit)
    : err(problem(errors, 'error_git_failed', { operation: 'checkout', target: base }));
}

/**
 * Detaches a fresh slot at a commit, removing the slot when git cannot, so a retry clones again.
 * @param git The git port.
 * @param slot The fresh slot.
 * @param base The full commit id.
 * @returns The slot, or why git failed.
 */
async function checkout(
  git: GitPort,
  slot: SlotHandle,
  base: string,
): Promise<Result<SlotHandle, Problem>> {
  const moved = await git.run(['-C', slot.path, 'checkout', '--quiet', '--detach', base]);
  if (moved.ok) return ok(slot);
  await git.remove(slot.path);
  return err(problem(errors, 'error_git_failed', { operation: 'checkout', target: base }));
}

/**
 * Tells whether a reused slot holds work moving it would lose: changes in its tree, or, under a sandbox that protects the checkout's history, the run's own commits on its saved ref.
 * @param git The git port.
 * @param at The slot's arguments.
 * @param sandbox What the sandbox sessions run in promises.
 * @returns Whether it holds work, or why git could not tell.
 */
async function holdsWork(
  git: GitPort,
  at: readonly string[],
  sandbox: SandboxContract | undefined,
): Promise<Result<boolean, Problem>> {
  const status = await git.run([...at, 'status', '--porcelain']);
  if (!status.ok) return status;
  if (status.value.trim() !== '') return ok(true);
  if (sandbox?.protectsCheckoutHistory !== true) return ok(false);
  return ok((await git.run([...at, 'rev-parse', '--verify', '--quiet', savedRef])).ok);
}

/**
 * Hands back a reused slot that holds work, which is never moved: for a branch, which only says where a new slot starts, as it is; for a full commit id, only when that commit is HEAD's or one HEAD's own commits sit on.
 * @param git The git port.
 * @param slot The reused slot.
 * @param base The full commit id or branch name asked for.
 * @param head The commit HEAD is at.
 * @returns The slot, or `error_slot_not_at_base` when it holds work at another commit.
 */
async function workOnBase(
  git: GitPort,
  slot: SlotHandle,
  base: string,
  head: string,
): Promise<Result<SlotHandle, Problem>> {
  if (!commitPattern.test(base)) return ok(slot);
  const under = await git.run(['-C', slot.path, 'merge-base', '--is-ancestor', base, 'HEAD']);
  if (under.ok) return ok(slot);
  const facts = { run: slot.runId, base, head: head || 'none' };
  return err(problem(errors, 'error_slot_not_at_base', facts));
}

/**
 * Moves a reused slot to the base it is asked for when it sits at another commit, as when the default branch moved after an analysis session made the slot; a slot that holds work stays where it is, since moving it would lose the work, as `workOnBase` says, so a caller that needs a fresh checkout at the base resets it, as the merge and place ports do.
 * @param git The git port.
 * @param slot The reused slot.
 * @param base The full commit id or branch name asked for.
 * @param mirror Fetches the run's mirror.
 * @param sandbox What the sandbox sessions run in promises.
 * @returns The slot, `error_slot_not_at_base`, or why git could not move it.
 */
async function atBase(
  git: GitPort,
  slot: SlotHandle,
  base: string,
  mirror: () => Promise<Result<string, Problem>>,
  sandbox: SandboxContract | undefined,
): Promise<Result<SlotHandle, Problem>> {
  const at = ['-C', slot.path];
  const head = await git.run([...at, 'rev-parse', 'HEAD']);
  const current = head.ok ? head.value.trim() : '';
  if (current === base) return ok(slot);
  const held = await holdsWork(git, at, sandbox);
  if (!held.ok) return held;
  if (held.value) return workOnBase(git, slot, base, current);
  const fetched = await mirror();
  if (!fetched.ok) return fetched;
  const commit = await commitOf(git, fetched.value, base);
  if (!commit.ok) return commit;
  if (current === commit.value) return ok(slot);
  const pulled = await git.run([...at, 'fetch', '--quiet', 'origin']);
  const moved = pulled.ok
    ? await git.run([...at, 'checkout', '--quiet', '--detach', commit.value])
    : pulled;
  return moved.ok
    ? ok(slot)
    : err(problem(errors, 'error_git_failed', { operation: 'checkout', target: commit.value }));
}

/** The setting of a slot that names the retry that last took it over, so it is put back once per retry. */
const takenKey = 'edgar.taken';

/**
 * Takes over a slot a retry goes on in, once per retry, before the retry's first step reads it. At a commit, HEAD and every tracked file go back there, untracked files are removed and the saved ref moves there, so work the run before left after it, such as a round it saved later, is gone. Kept as it is, only the untracked files outside the kept paths are removed, such as a check's output or a reproduction written after the change was recorded. Ignored files, such as installed dependencies, stay either way. Only edgard runs it, never a session.
 * @param git The git port.
 * @param path The slot.
 * @param retry The retry.
 * @param start The full id of the commit the retry starts from, or the paths of the change to keep, every untracked file when none were recorded.
 * @returns Nothing, or git's failure.
 */
export async function takeOver(
  git: Pick<GitPort, 'run'>,
  path: string,
  retry: string,
  start: { readonly at: string } | { readonly keep: readonly string[] | undefined },
): Promise<Result<void, Problem>> {
  const slot = ['-C', path, '--literal-pathspecs'];
  const taken = await git.run([...slot, 'config', '--get', takenKey]);
  if (taken.ok && taken.value.trim() === retry) return ok(undefined);
  const steps = 'at' in start ? ok(atCommit(start.at)) : await outside(git, slot, start.keep);
  if (!steps.ok) return steps;
  for (const args of [...steps.value, ['config', takenKey, retry]]) {
    const ran = await git.run([...slot, ...args]);
    if (!ran.ok) return ran;
  }
  return ok(undefined);
}

/**
 * Lists the git calls that put a slot back at a commit.
 * @param at The full commit id.
 * @returns The calls.
 */
export function atCommit(at: string): readonly (readonly string[])[] {
  return [
    ['reset', '--quiet', '--hard', at],
    ['clean', '--quiet', '-d', '--force'],
    ['update-ref', savedRef, at],
  ];
}

/**
 * Lists the git call that removes a slot's untracked files outside the kept paths; none when every untracked file is kept. The index goes back to HEAD first, since a diff of the slot marks every new file in it.
 * @param git The git port.
 * @param slot The slot's arguments.
 * @param keep The paths to keep, or undefined to keep every file.
 * @returns The calls, or git's failure.
 */
async function outside(
  git: Pick<GitPort, 'run'>,
  slot: readonly string[],
  keep: readonly string[] | undefined,
): Promise<Result<readonly (readonly string[])[], Problem>> {
  if (keep === undefined) return ok([]);
  const unmarked = await git.run([...slot, 'reset', '--quiet']);
  if (!unmarked.ok) return unmarked;
  const listed = await git.run([...slot, 'ls-files', '--others', '--exclude-standard', '-z']);
  if (!listed.ok) return listed;
  const kept = new Set(keep);
  const gone = listed.value.split('\0').filter((file) => file !== '' && !kept.has(file));
  return ok(gone.length === 0 ? [] : [['clean', '--quiet', '--force', '--', ...gone]]);
}

/**
 * Hands back a run's slot that already exists, at the base when one is asked for, with a real session home.
 * @param git The git port.
 * @param found The checked slot, or why it is lost.
 * @param base The base asked for, if any.
 * @param mirror Fetches the run's mirror.
 * @param sandbox What the sandbox sessions run in promises.
 * @returns The slot, or why it cannot be used.
 */
async function reused(
  git: GitPort,
  found: Result<SlotHandle, Problem>,
  base: string | undefined,
  mirror: () => Promise<Result<string, Problem>>,
  sandbox: SandboxContract | undefined,
): Promise<Result<SlotHandle, Problem>> {
  if (!found.ok) return found;
  const placed = base === undefined ? found : await atBase(git, found.value, base, mirror, sandbox);
  return placed.ok ? withHome(git, placed.value) : placed;
}

/**
 * Clones a slot from its mirror with the clone config.
 * @param git The git port.
 * @param mirror The mirror path.
 * @param path The slot path.
 * @param repository The repository, for the failure.
 * @returns Nothing, or why git failed.
 */
async function cloneSlot(
  git: GitPort,
  mirror: string,
  path: string,
  repository: Repository,
): Promise<Result<void, Problem>> {
  const config = cloneConfig.flatMap((entry) => ['--config', entry]);
  const cloned = await git.run(['clone', '--quiet', '--no-hardlinks', ...config, mirror, path]);
  return cloned.ok
    ? ok(undefined)
    : err(problem(errors, 'error_git_failed', { operation: 'clone', target: repository.name }));
}

/**
 * Leaves a real session home in a slot, replacing a symlink or file there; a slot whose home cannot be made is removed, so a retry clones again.
 * @param git The git port.
 * @param slot The slot.
 * @returns The slot, or `error_slot_home_failed`.
 */
async function withHome(git: GitPort, slot: SlotHandle): Promise<Result<SlotHandle, Problem>> {
  const made = await git.folder(join(slot.path, homeFolder), homeMode);
  if (made.ok) return ok(slot);
  await git.remove(slot.path);
  return made;
}

/**
 * Finds a run's slot: its folder must be a git checkout.
 * @param git The git port.
 * @param runId The run.
 * @param path The slot's folder.
 * @returns The slot, or `error_slot_lost`.
 */
async function checkedSlot(
  git: GitPort,
  runId: RunId,
  path: string,
): Promise<Result<SlotHandle, Problem>> {
  const inside = await git.run(['-C', path, 'rev-parse', '--is-inside-work-tree']);
  return inside.ok && inside.value.trim() === 'true'
    ? ok({ runId, path })
    : err(problem(errors, 'error_slot_lost', { run: runId, path }));
}

/** Removes a run's slot in place of the git port, on a host where plain folder removal cannot. */
type Release = (runId: RunId) => Promise<void>;

/**
 * Builds the slot service over a git port: create is idempotent per run id, remove is idempotent, a lost slot is one typed error.
 * @param folders Where slots and mirrors live.
 * @param git The git port.
 * @param release Removes a run's slot when plain folder removal cannot, as on a host whose sessions write as agent users; the git port removes it otherwise.
 * @param sandbox What the sandbox sessions run in promises; one that states nothing promises nothing.
 * @returns The service.
 */
export function slots(
  folders: SlotFolders,
  git: GitPort,
  release?: Release,
  sandbox?: SandboxContract,
): Slots {
  const inFlight = new Map<string, Promise<Result<string, Problem>>>();
  const pathOf = (runId: RunId): string => join(folders.slots, runId);
  const fetchMirror = (repository: Repository): Promise<Result<string, Problem>> => {
    const running = inFlight.get(repository.name);
    if (running !== undefined) return running;
    const mirror = join(folders.mirrors, `${repository.name}.git`);
    const started = git
      .lock(mirror, () => refresh(git, mirror, repository))
      .finally(() => {
        inFlight.delete(repository.name);
      });
    inFlight.set(repository.name, started);
    return started;
  };
  const check = (runId: RunId): Promise<Result<SlotHandle, Problem>> =>
    checkedSlot(git, runId, pathOf(runId));
  const create = async (
    runId: RunId,
    repository: Repository,
    base?: string,
  ): Promise<Result<SlotHandle, Problem>> => {
    const path = pathOf(runId);
    if (base !== undefined && !commitPattern.test(base) && !branchPattern.test(base))
      return err(problem(errors, 'error_git_failed', { operation: 'checkout', target: base }));
    if (await git.exists(path))
      return reused(git, await check(runId), base, () => fetchMirror(repository), sandbox);
    const mirror = await fetchMirror(repository);
    if (!mirror.ok) return mirror;
    const commit = base === undefined ? ok(undefined) : await commitOf(git, mirror.value, base);
    if (!commit.ok) return commit;
    const cloned = await cloneSlot(git, mirror.value, path, repository);
    if (!cloned.ok) return cloned;
    const placed =
      commit.value === undefined
        ? ok({ runId, path })
        : await checkout(git, { runId, path }, commit.value);
    return placed.ok ? withHome(git, placed.value) : placed;
  };
  return { create, check, remove: release ?? ((runId) => git.remove(pathOf(runId))), fetchMirror };
}

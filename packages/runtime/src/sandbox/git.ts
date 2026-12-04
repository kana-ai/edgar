import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Problem,
  type Result,
  type Secret,
} from '@edgar/core';
import { readFileSync, rmSync } from 'node:fs';
import { chmod, lstat, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import { cloneConfig, type GitPort } from './slots';

/** The only environment git runs with: no system or global config, no prompts, no pager, and no replacement objects, so a `refs/replace` ref in a checkout never stands in for a commit or a file. */
export const gitEnvironment: Readonly<Record<string, string>> = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/nonexistent',
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GIT_ASKPASS: '/bin/false',
  GIT_NO_REPLACE_OBJECTS: '1',
};

/**
 * Builds a git command line that carries the clone config on every call, so a config the agent wrote into the slot's `.git` cannot turn hooks, fsmonitor or filters back on.
 * @param args The arguments.
 * @returns The argv.
 */
export function gitArgv(args: readonly string[]): readonly string[] {
  return ['git', ...cloneConfig.flatMap((entry) => ['-c', entry]), ...args];
}

/** The credentials of one git host; the token is handed to git's credential helper through the child's environment only. */
export interface GitCredentials {
  readonly host: string;
  readonly username: string;
  readonly token: Secret;
}

/** Where the credentials of one git host come from: the token is asked for at each call that reaches the remote, so a short-lived token is never stale, and never kept in a URL or a file. */
export interface GitCredentialSource {
  readonly host: string;
  readonly username: string;
  readonly token: () => Promise<Result<Secret, Problem>>;
}

/** How a git port reaches remotes, with credentials for one host or with none, and where it warns. */
export interface GitPortOptions {
  readonly credentials?: GitCredentialSource;
  readonly warn?: Warn;
}

/** The fixed credential helper: it answers `get` with the username and token from its own environment, so neither is ever in argv, a URL or a config file. */
export const credentialHelper =
  '!f() { test "$1" = get || exit 0; printf \'username=%s\\npassword=%s\\n\' "$EDGAR_GIT_USERNAME" "$EDGAR_GIT_TOKEN"; }; f';

/**
 * Names a git failure by its operation and target.
 * @param args The arguments.
 * @returns `error_git_failed`.
 */
function gitFailure(args: readonly string[]): Problem {
  const operation = args[0] === '-C' ? (args[2] ?? 'git') : (args[0] ?? 'git');
  return problem(errors, 'error_git_failed', { operation, target: args.at(-1) ?? '' });
}

/**
 * Tells whether git reaches a remote: only a mirror clone or a fetch does.
 * @param args The arguments.
 * @returns True for those two commands.
 */
function reachesRemote(args: readonly string[]): boolean {
  const verb = args[0] === '-C' ? args[2] : args[0];
  return verb === 'fetch' || (verb === 'clone' && args.includes('--mirror'));
}

/**
 * Asks the source for a token when the command reaches the remote, and for nothing otherwise.
 * @param args The arguments.
 * @param source The host's credential source, if any.
 * @returns The credentials for this one call, undefined when it needs none, or why the token cannot be had.
 */
export async function credentialsFor(
  args: readonly string[],
  source: GitCredentialSource | undefined,
): Promise<Result<GitCredentials | undefined, Problem>> {
  if (source === undefined || !reachesRemote(args)) return ok(undefined);
  const token = await source.token();
  if (!token.ok) return token;
  return ok({ host: source.host, username: source.username, token: token.value });
}

/** One git child as it would be spawned. */
export interface GitCommand {
  readonly argv: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * Builds one git child: only a mirror clone or a fetch, the commands that reach a remote, gets the credential helper and the token in its environment; every other command gets the fixed environment alone.
 * @param args The arguments.
 * @param credentials The host's credentials, if any.
 * @returns The command, or `error_git_failed` for an HTTP URL that carries a user or token itself.
 */
export function gitCommand(
  args: readonly string[],
  credentials: GitCredentials | undefined,
): Result<GitCommand, Problem> {
  if (args.some((arg) => /^https?:\/\/[^/]*@/i.test(arg))) return err(gitFailure(args));
  if (credentials === undefined || !reachesRemote(args))
    return ok({ argv: gitArgv(args), environment: gitEnvironment });
  if (!/^[a-z0-9.-]+$/.test(credentials.host)) return err(gitFailure(args));
  return ok({
    argv: gitArgv([
      '-c',
      'credential.helper=',
      '-c',
      `credential.https://${credentials.host}.helper=${credentialHelper}`,
      '-c',
      'credential.useHttpPath=false',
      ...args,
    ]),
    environment: {
      ...gitEnvironment,
      EDGAR_GIT_USERNAME: credentials.username,
      EDGAR_GIT_TOKEN: credentials.token.reveal(),
    },
  });
}

/**
 * Runs git once, with a token asked for just before when it reaches the remote.
 * @param args The arguments.
 * @param source The host's credential source, if any.
 * @returns Its output, `error_git_failed` naming the operation, or why the token cannot be had.
 */
async function runGit(
  args: readonly string[],
  source: GitCredentialSource | undefined,
): Promise<Result<string, Problem>> {
  const credentials = await credentialsFor(args, source);
  if (!credentials.ok) return credentials;
  const command = gitCommand(args, credentials.value);
  if (!command.ok) return command;
  const failed = gitFailure(args);
  const ran = await fromPromise(
    async () => {
      const child = Bun.spawn([...command.value.argv], {
        env: { ...command.value.environment },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const output = await new Response(child.stdout).text();
      return { output, code: await child.exited };
    },
    () => failed,
  );
  if (!ran.ok) return ran;
  return ran.value.code === 0 ? ok(ran.value.output) : err(failed);
}

/**
 * Makes a real folder with a mode: a symlink or file in its place is removed, never followed, and the result is checked again.
 * @param path The folder.
 * @param mode Its mode, set after creation so the umask cannot narrow it.
 * @returns Nothing, or `error_slot_home_failed`.
 */
export async function realFolder(path: string, mode: number): Promise<Result<void, Problem>> {
  const failed = problem(errors, 'error_slot_home_failed', { path });
  const made = await fromPromise(
    async () => {
      const found = await fromPromise(
        () => lstat(path),
        () => undefined,
      );
      const folder = found.ok && found.value.isDirectory();
      if (found.ok && !folder) await rm(path, { force: true });
      if (!folder) await mkdir(path, { mode });
      await chmod(path, mode);
      return lstat(path);
    },
    () => failed,
  );
  if (!made.ok) return made;
  return made.value.isDirectory() && (made.value.mode & 0o7777) === mode
    ? ok(undefined)
    : err(failed);
}

/** How old a lock is before a waiter takes it over, as left by a process that died while it held it. */
const staleLock = 15 * 60 * 1000;

/** How long a waiter sleeps between tries for a lock. */
const lockPause = 250;

/** The file inside a lock folder that holds its holder's token, so a holder lets go only of its own lock. */
const lockOwner = 'owner';

/**
 * Makes the lock folder with this holder's token in it.
 * @param lock The lock folder.
 * @param token This holder's token.
 * @param failed The problem of a lock that cannot be made.
 * @returns True once made, false while another holder has it, or `error_git_failed`.
 */
async function makeLock(
  lock: string,
  token: string,
  failed: Problem,
): Promise<Result<boolean, Problem>> {
  const made = await fromPromise(
    () => mkdir(lock),
    (thrown) => thrown,
  );
  if (!made.ok)
    return made.error instanceof Error && 'code' in made.error && made.error.code === 'EEXIST'
      ? ok(false)
      : err(failed);
  const named = await fromPromise(
    () => writeFile(join(lock, lockOwner), token, { flag: 'wx' }),
    () => failed,
  );
  if (named.ok) return ok(true);
  const removed = await fromPromise(
    () => rm(lock, { recursive: true, force: true }),
    () => failed,
  );
  return removed.ok ? named : removed;
}

/**
 * Moves a stale lock aside under a name of its own, so only one waiter takes it over, then deletes it; a rename that fails means another waiter moved it first, and the caller tries again.
 * @param lock The lock folder.
 * @param failed The problem of a moved lock that cannot be deleted.
 * @returns Nothing, or `error_git_failed` when the moved lock cannot be deleted.
 */
async function moveAside(lock: string, failed: Problem): Promise<Result<void, Problem>> {
  const aside = `${lock}.stale-${crypto.randomUUID()}`;
  const moved = await fromPromise(
    () => rename(lock, aside),
    () => failed,
  );
  if (!moved.ok) return ok(undefined);
  return fromPromise(
    () => rm(aside, { recursive: true, force: true }),
    () => failed,
  );
}

/**
 * Makes the lock folder, waiting while another process holds it, and taking over one whose age was read as {@link staleLock} or more.
 * @param lock The lock folder.
 * @param token This holder's token.
 * @returns Nothing once held, or `error_git_failed` when the folder cannot be made.
 */
async function takeLock(lock: string, token: string): Promise<Result<void, Problem>> {
  const failed = problem(errors, 'error_git_failed', { operation: 'lock', target: lock });
  const parent = await fromPromise(
    () => mkdir(dirname(lock), { recursive: true }),
    () => failed,
  );
  if (!parent.ok) return parent;
  for (let tries = 0; tries <= (2 * staleLock) / lockPause; tries += 1) {
    const made = await makeLock(lock, token, failed);
    if (!made.ok) return made;
    if (made.value) return ok(undefined);
    const age = await fromPromise(
      async () => Date.now() - (await stat(lock)).mtimeMs,
      () => failed,
    );
    if (!age.ok || age.value < staleLock) {
      await Bun.sleep(lockPause);
      continue;
    }
    const cleared = await moveAside(lock, failed);
    if (!cleared.ok) return cleared;
  }
  return err(failed);
}

/** Writes a warning line with its fields. */
export type Warn = (message: string, fields: Readonly<Record<string, string>>) => void;

/**
 * Lets go of the lock when it still holds this holder's token, and warns when it cannot; it runs synchronously so a `finally` can call it.
 * @param lock The lock folder.
 * @param token This holder's token.
 * @param warn Where the warning goes, if anywhere.
 * @returns Nothing; a lock left behind is taken over once stale.
 */
function letGo(lock: string, token: string, warn: Warn | undefined): void {
  const released = fromThrowing(
    () => {
      if (readFileSync(join(lock, lockOwner), 'utf8') === token)
        rmSync(lock, { recursive: true, force: true });
    },
    () => problem(errors, 'error_git_failed', { operation: 'unlock', target: lock }),
  );
  if (!released.ok) warn?.('a lock could not be let go', { code: released.error.code, lock });
}

/**
 * Runs work while holding a lock folder beside a path, so the processes of one host take turns on it: making a folder is atomic, so only one process makes it.
 * shortcut: a lock older than fifteen minutes is taken over, so work that runs longer can overlap the next, and a waiter that read the age just before another took the lock over can move the new lock aside; move to a kernel lock through a host helper if mirror fetches run that long.
 * @param path The path the lock guards; the lock is the folder `<path>.lock`.
 * @param work What runs while the lock is held.
 * @param warn Where a lock that cannot be let go is warned about.
 * @returns What the work returns, or `error_git_failed` when the lock cannot be taken.
 */
export async function heldLock<T>(
  path: string,
  work: () => Promise<Result<T, Problem>>,
  warn?: Warn,
): Promise<Result<T, Problem>> {
  const lock = `${path}.lock`;
  const token = crypto.randomUUID();
  const taken = await takeLock(lock, token);
  if (!taken.ok) return taken;
  return Promise.resolve()
    .then(work)
    .finally(() => {
      letGo(lock, token, warn);
    });
}

/**
 * Builds the real git port: it spawns git, so the slot service is unit tested with a fake, and the commands and the folder maker on their own.
 * @param options The credentials of the one host remotes are fetched from, if any.
 * @returns The port.
 */
export function gitPortFor(options: GitPortOptions): GitPort {
  return {
    run: (args) => runGit(args, options.credentials),
    exists: async (path) =>
      (
        await fromPromise(
          () => stat(path),
          () => undefined,
        )
      ).ok,
    remove: (path) => rm(path, { recursive: true, force: true }),
    folder: realFolder,
    lock: (path, work) => heldLock(path, work, options.warn),
  };
}

/** The git port with no credentials, for public remotes. */
export const gitPort: GitPort = gitPortFor({});

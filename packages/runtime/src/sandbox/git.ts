import { err, fromPromise, ok, problem, type Problem, type Result, type Secret } from '@edgar/core';
import { chmod, lstat, mkdir, rm, stat } from 'node:fs/promises';
import { errors } from '../error';
import { cloneConfig, type GitPort } from './slots';

/** The only environment git runs with: no system or global config, no prompts, no pager. */
export const gitEnvironment: Readonly<Record<string, string>> = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/nonexistent',
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GIT_ASKPASS: '/bin/false',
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

/** How a git port reaches remotes: with credentials for one host, or with none. */
export interface GitPortOptions {
  readonly credentials?: GitCredentialSource;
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
  };
}

/** The git port with no credentials, for public remotes. */
export const gitPort: GitPort = gitPortFor({});

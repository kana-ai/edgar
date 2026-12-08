import { isOwnTool, type OwnTool, type ToolName } from '@edgar/agents';
import { err, problem, type Problem, type Result } from '@edgar/core';
import {
  shellTools,
  type Asker,
  type DeclaredChecks,
  type Desk,
  type Effect,
  type GuardOptions,
  type GuardServer,
  type PathGlobs,
  type PermissionPolicy,
  type Rule,
  type RuntimeEvent,
  type SlotAccess,
  type ToolDecided,
} from '@edgar/runtime';
import { errors } from '../error';
import type { Logger } from '../process/logger';

/** Starts a guard on its socket; edgard passes the runtime's `startGuard`, tests a fake. */
export type Listen = (options: GuardOptions) => Result<GuardServer, string>;

/** How long the guard waits for the reviewer; less than the 120 s the guard hook waits for the guard. */
const askTimeoutMilliseconds = 100_000;

/** What the guard does with each of EDGAR's own tools an agent names, a mounted tool being allowed: every named tool is allowed, the sandbox being the boundary, and an unnamed tool is denied; a tool set to `ask` here would go to the reviewer. */
const toolEffects = {
  'fs.read': 'allow',
  'fs.search': 'allow',
  'fs.edit': 'allow',
  shell: 'allow',
  'shell.readonly': 'allow',
  'shell.scratch': 'allow',
  'memory.recall': 'allow',
  'memory.capture': 'allow',
  'logs.read': 'allow',
} as const satisfies Record<OwnTool, Effect>;

/** Whether each of EDGAR's own tools writes the slot, which a mounted tool never does; an agent holding none of these gets the slot read-only. */
const writesSlot = {
  'fs.read': false,
  'fs.search': false,
  'fs.edit': true,
  shell: true,
  'shell.readonly': false,
  'shell.scratch': false,
  'memory.recall': false,
  'memory.capture': false,
  'logs.read': false,
} as const satisfies Record<OwnTool, boolean>;

/** Why the shell refuses an install, the group a project with `allow_installs` drops. */
const installReason =
  'an install runs package code or writes outside the slot; dependencies come from the project setup step, and a Go module version from go get';

/**
 * The shell commands every shell tool is denied, by why; a rule's first word must lead the command and the rest may come anywhere after it; shortcut: words only, so a command run through another (`env`, `sh -c`, a script) is not seen, and the sandbox stays the boundary; read the shell's syntax tree if a deny must hold on its own.
 */
const shellDenies = {
  "git history, remotes and configuration are not the agent's to change; EDGAR commits and pushes the change itself":
    [
      ...[
        'push',
        'commit',
        'remote',
        'config',
        'reset',
        'clean',
        'rebase',
        'merge',
        'tag',
        'fetch',
        'pull',
        'clone',
        'checkout',
        'switch',
        'stash',
        'am',
        'cherry-pick',
        'revert',
        'worktree',
        'submodule',
        'update-ref',
        'gc',
        'add',
        'rm',
        'mv',
      ].map((word) => ['git', word]),
      ['git', 'apply', '--index'],
      ['git', 'apply', '--cached'],
    ],
  'network tools are refused in the session': [
    'curl',
    'wget',
    'nc',
    'ncat',
    'netcat',
    'ssh',
    'scp',
    'sftp',
    'rsync',
    'telnet',
    'ftp',
    'socat',
  ].map((word) => [word]),
  [installReason]: [
    ...['npm', 'pnpm', 'bun'].flatMap((tool) => [
      [tool, 'install'],
      [tool, 'i'],
      [tool, 'add'],
    ]),
    ['npm', 'ci'],
    ['yarn', 'install'],
    ['yarn', 'add'],
    ['pip', 'install'],
    ['pip3', 'install'],
    ['python', '-m', 'pip', 'install'],
    ['python3', '-m', 'pip', 'install'],
    ['go', 'install'],
    ['cargo', 'install'],
    ['gem', 'install'],
    ['apt'],
    ['apt-get'],
    ['apk'],
    ['brew'],
    ['dnf'],
    ['yum'],
  ],
  'the sandbox grants no privileges and may not be changed': [
    'sudo',
    'su',
    'doas',
    'pkexec',
    'systemctl',
    'systemd-run',
    'mount',
    'umount',
    'chown',
    'chgrp',
    'chroot',
    'nsenter',
    'unshare',
    'setcap',
  ].map((word) => [word]),
} as const satisfies Record<string, readonly (readonly string[])[]>;

/**
 * The shell commands that write the files their words name, refused on a protected path with a reason the agent reads; shortcut: words only, so a write through another program (`python3`, `node -e`, `awk -i`, `ex`, `dd of=`, `git apply` or `git restore`), a script, a `cd` first, a `$PWD` or `$(pwd)` path or a glob is not seen here; the session's unit makes each protected file that exists read-only to every program, and the question before the pull request puts any other change to a person.
 */
const fileWriters = [
  'cp',
  'mv',
  'rm',
  'tee',
  'touch',
  'truncate',
  'ln',
  'install',
  'sed',
  'perl',
  'patch',
  'chmod',
  'unlink',
  'rmdir',
  'mkdir',
] as const;

/**
 * Builds the deny rules of a project's protected paths: an edit of one, a redirect into one, and a shell command that writes one.
 * @param tools The agent's tools.
 * @param paths The slot and the project's protected globs.
 * @returns The rules, none when the project protects nothing.
 */
function protectedRules(tools: readonly ToolName[], paths: PathGlobs): readonly Rule[] {
  if (paths.globs.length === 0) return [];
  const reason =
    'the project marks this path protected: agents never edit it, and a person makes any change to it';
  const writes = tools
    .filter((tool) => shellTools.has(tool))
    .flatMap((tool) =>
      fileWriters.map((word): Rule => ({ effect: 'deny', tool, args: [word], paths, reason })),
    );
  return [{ effect: 'deny', tool: 'fs.edit', paths, reason }, ...writes];
}

/**
 * Narrows the tools of a session on a pinned checkout to those that neither write the slot nor run a shell, so the guard refuses every edit, build and install there.
 * @param tools The session's tools.
 * @returns The tools that only read.
 */
export function pinnedTools(tools: readonly ToolName[]): readonly ToolName[] {
  return tools.filter((tool) => !(isOwnTool(tool) && writesSlot[tool]) && !shellTools.has(tool));
}

/**
 * Builds the deny rules of one shell tool.
 * @param tool The shell tool.
 * @param installs Whether installs are allowed, which drops their group.
 * @returns One rule per denied command, with its reason.
 */
function shellDenyRules(tool: ToolName, installs: boolean): readonly Rule[] {
  return Object.entries(shellDenies)
    .filter(([reason]) => !installs || reason !== installReason)
    .flatMap(([reason, commands]) =>
      commands.map((args): Rule => ({ effect: 'deny', tool, args, reason })),
    );
}

/**
 * Builds a session's permission policy from the tools its agent names: each is allowed, a tool set to `ask` is also asked, each shell tool gets the shell deny rules, and the project's protected paths are denied to every write.
 * @param tools The agent's tools.
 * @param paths The slot and the project's protected globs; none by default.
 * @param installs Whether the project's `allow_installs` lets its sessions install, which drops the install deny rules.
 * @returns The policy.
 */
export function policyOf(
  tools: readonly ToolName[],
  paths: PathGlobs = { root: '/', globs: [] },
  installs = false,
): PermissionPolicy {
  const allows = tools.map((tool): Rule => ({ effect: 'allow', tool }));
  const narrowed = tools.flatMap((tool): readonly Rule[] => {
    const effect: Effect = isOwnTool(tool) ? toolEffects[tool] : 'allow';
    return effect === 'allow' ? [] : [{ effect, tool }];
  });
  const denies = tools
    .filter((tool) => shellTools.has(tool))
    .flatMap((tool) => shellDenyRules(tool, installs));
  return {
    version: 1,
    rules: [...allows, ...narrowed, ...denies, ...protectedRules(tools, paths)],
  };
}

/**
 * Names how a session may touch its slot.
 * @param tools The agent's tools.
 * @returns `read-write` when a tool writes the slot, otherwise `read-only`.
 */
export function accessOf(tools: readonly ToolName[]): SlotAccess {
  return tools.some((tool) => isOwnTool(tool) && writesSlot[tool]) ? 'read-write' : 'read-only';
}

/**
 * Builds the asker of a session's `ask` calls; shortcut: no person is asked yet, so an ask goes to the reviewer when one is configured and is otherwise denied with a logged reason; ask a person once interactive runs land.
 * @param reviewer The configured reviewer, if any.
 * @param logger Where a denial's reason goes.
 * @param sessionId The session, for the log line.
 * @returns The asker.
 */
export function askerOf(reviewer: Asker | undefined, logger: Logger, sessionId: string): Asker {
  if (reviewer !== undefined) return reviewer;
  return (request) => {
    logger.log('warn', 'tool call denied: no reviewer is configured', {
      session: sessionId,
      callId: request.callId,
      tool: request.tool,
    });
    return Promise.resolve({
      decision: 'deny',
      clearedBy: 'reviewer',
      reason: 'no reviewer is configured',
    });
  };
}

/**
 * Opens a session's guard on its socket, logging each decision with the session and its reason, and journaling each denial; the project's checks, run in the slot, need no judge.
 * @param listen Starts the guard.
 * @param session The socket, the policy, the asker, the logger, the session id, the project's checks, where denials are journaled, and the desk that runs the session's mounted tools.
 * @returns The listening guard, or `error_session_guard_unavailable`.
 */
export function openGuard(
  listen: Listen,
  session: {
    readonly socket: string;
    readonly policy: PermissionPolicy;
    readonly ask: Asker;
    readonly logger: Logger;
    readonly sessionId: string;
    readonly checks: DeclaredChecks;
    readonly journal: (event: ToolDecided) => void;
    readonly desk?: Desk | undefined;
  },
): Result<GuardServer, Problem> {
  const { socket, logger, sessionId } = session;
  const started = listen({
    socket,
    policy: session.policy,
    ask: session.ask,
    askTimeoutMilliseconds,
    checks: session.checks,
    ...(session.desk === undefined ? {} : { desk: session.desk }),
    record: (event, reason) => {
      if (event.decision === 'deny') session.journal({ ...event, reason });
      logger.log('info', 'tool decided', {
        session: sessionId,
        callId: event.callId,
        decision: event.decision,
        clearedBy: event.clearedBy,
        reason,
      });
    },
  });
  return started.ok
    ? started
    : err(problem(errors, 'error_session_guard_unavailable', { socket, reason: started.error }));
}

/**
 * Puts the guard's denials into a turn's events, each before the next event the runtime sends, so the session's transcript in the step's journal keeps every denial with its reason; a runtime's own report of a call the guard denied is replaced by the guard's.
 * @param events The runtime's events.
 * @param denials The denials the guard journaled and the turn has not yet passed on; the turn is their one reader.
 * @returns The events.
 */
export async function* journalDenials(
  events: AsyncIterable<RuntimeEvent>,
  denials: ToolDecided[],
): AsyncGenerator<RuntimeEvent> {
  for await (const event of events) {
    const passed = denials.splice(0);
    yield* passed;
    const reported =
      event.type === 'tool.decided' && passed.some((denial) => denial.callId === event.callId);
    if (!reported) yield event;
  }
}

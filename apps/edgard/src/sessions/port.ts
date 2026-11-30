import {
  effectiveTools,
  modelOf,
  type AgentDefinition,
  type Registry,
  type RunMode,
  type SkillCatalog,
  type ToolName,
} from '@edgar/agents';
import { cardAgents } from '@edgar/extension-workflows';
import {
  err,
  ok,
  problem,
  runId as runIdSchema,
  sessionId as sessionIdSchema,
  type ExtensionMount,
  type Problem,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import { DEFAULT_STAGE_TIMEOUT_MINUTES } from '@edgar/configuration';
import type { AgentPort, AgentRequest, OpenedSession } from '@edgar/engine';
import {
  buildPrefix,
  redactor,
  runtimeOf,
  watchTurn,
  type Asker,
  type DeclaredCheck,
  type GitPort,
  type PermissionPolicy,
  type Repository,
  type Runtime,
  type RuntimeAdapter,
  type RuntimeName,
  type SessionHandle,
  type SessionSpec,
  type Slots,
  type ToolDecided,
  type TurnWatch,
  type Wait,
} from '@edgar/runtime';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { errors } from '../error';
import { startWithFallback } from './fallback';
import { readGuidance, withGuidance, withSection, type Guidance, type Section } from './guidance';
import { readLogs, type ProjectLog } from './logs';
import type { Logger } from '../process/logger';
import {
  accessOf,
  askerOf,
  journalDenials,
  openGuard,
  pinnedTools,
  policyOf,
  type Listen,
} from './guard';
import { runtimeHost, type HostDependencies } from './host';
import type { ModelProxy } from './proxy';

/** The timeout each stage of a project names, by agent step. */
type Stages = Readonly<Record<string, { readonly timeout_minutes: number }>>;

/** What the agent port is built from; every outside effect is injected, the clock the turns are watched on included. `projectSkills` holds each project's own skills, which every agent of that project's runs reads; none when absent. `logs` gives a project's log sources by its name. */
export interface PortDependencies {
  readonly registry: Registry;
  readonly projectSkills?: ReadonlyMap<string, SkillCatalog>;
  readonly mounts: readonly ExtensionMount[];
  readonly edgar: RuntimeAdapter;
  readonly slots: Pick<Slots, 'create' | 'remove'>;
  readonly git: Pick<GitPort, 'run'>;
  readonly repositoryOf: (runId: RunId) => Promise<
    Result<
      {
        readonly repository: Repository;
        readonly base?: string;
        readonly project: string;
        readonly checks: readonly DeclaredCheck[];
        readonly stages: Stages;
        readonly seenCommit?: string;
        readonly protected?: readonly string[];
      },
      Problem
    >
  >;
  readonly wait: Wait;
  readonly now: () => number;
  readonly listen: Listen;
  readonly reviewer: ReviewerFactory | undefined;
  readonly guardRoot: string;
  readonly share: (socket: string) => Result<void, string>;
  readonly proxy: Omit<ModelProxy, 'stop'>;
  readonly host: Omit<HostDependencies, 'proxy'>;
  readonly workspace: Readonly<Record<string, string>>;
  readonly runsRoot: string;
  readonly logger: Logger;
  readonly modeOf: (runId: RunId) => Promise<Result<RunAccess, Problem>>;
  readonly logs: (project: string) => readonly ProjectLog[];
}

/** One session's reviewer of guard asks, and its dispose, which ends what it holds such as its own proxy token. */
interface SessionReviewer {
  readonly ask: Asker;
  readonly dispose: () => Promise<void>;
}

/** Builds the reviewer of one session from its request. */
export type ReviewerFactory = (request: AgentRequest) => SessionReviewer;

/** The agent port and a dispose that closes every session still open. */
export interface SessionPort {
  readonly port: AgentPort;
  readonly dispose: () => Promise<void>;
}

/** The port's own state: each runtime built once, and the sessions still open. */
interface PortState {
  readonly runtimes: Map<RuntimeName, Runtime>;
  readonly live: Set<SessionHandle>;
}

/** What a session is opened from once its agent, runtime, slot and project are known; `pinned` is the commit of a pinned checkout, undefined on the run checkout, and `protected` the project's globs no session writes. */
interface Prepared {
  readonly request: AgentRequest;
  readonly definition: AgentDefinition;
  readonly runtime: Runtime;
  readonly slot: string;
  readonly project: string;
  readonly checks: readonly DeclaredCheck[];
  readonly timeoutMinutes: number;
  readonly protected: readonly string[];
  readonly tools: readonly ToolName[];
  readonly guidance: readonly Guidance[];
  readonly logs: Section;
  readonly pinned: string | undefined;
}

/**
 * Turns a problem found before any session started into the port's failure.
 * @param cause The problem.
 * @param operation The step of opening that failed.
 * @param target What it failed on.
 * @returns The permanent, unsent failure.
 */
function refused(cause: Problem, operation: string, target: string): ProviderError {
  return {
    ...cause,
    retry: 'permanent',
    progress: 'not_sent',
    provider: 'edgard',
    operation,
    vendorCode: undefined,
    target,
    cause: undefined,
  };
}

/**
 * Picks an agent's runtime: the mounted adapter of that name, else the built-in one for `edgar`; each is built once on its host.
 * @param dependencies The mounts, the built-in runtime and the host.
 * @param runtimes The runtimes built so far.
 * @param definition The agent.
 * @returns The runtime, or `error_session_runtime_missing` or the adapter's refusal.
 */
function runtimeFor(
  dependencies: PortDependencies,
  runtimes: Map<RuntimeName, Runtime>,
  definition: AgentDefinition,
): Result<Runtime, ProviderError> {
  const name = definition.frontmatter.runtime;
  const built = runtimes.get(name);
  if (built !== undefined) return ok(built);
  const mounted = dependencies.mounts.flatMap((mount) => {
    const adapter = runtimeOf(mount.runtime);
    return adapter.ok && adapter.value.name === name ? [adapter.value] : [];
  });
  const adapter = mounted[0] ?? (name === 'edgar' ? dependencies.edgar : undefined);
  if (adapter === undefined)
    return err(
      refused(
        problem(errors, 'error_session_runtime_missing', {
          agent: definition.frontmatter.name,
          runtime: name,
        }),
        'runtime',
        name,
      ),
    );
  const created = adapter.create(
    runtimeHost({ ...dependencies.host, proxy: dependencies.proxy }, name),
  );
  if (!created.ok) return err(refused(created.error, 'runtime', name));
  runtimes.set(name, created.value);
  return ok(created.value);
}

/** The agents that analyse a card before any change is written; they read the code at the commit the problem was seen on, when the run names one. */
const analysisAgents: ReadonlySet<string> = new Set([
  cardAgents.triage,
  cardAgents.analyze,
  cardAgents.plan,
]);

/** The card.to-pr steps that analyse a card, whichever agent a project's `[stages]` gives them. */
const analysisSteps: ReadonlySet<string> = new Set(['triage', 'analyze', 'plan']);

/** A full commit id. */
const fullCommit = /^[0-9a-f]{40}$/;

/**
 * Names the slot of a run's pinned checkout with a UUID made from the run id, so every analysis session of the run, a resumed one too, finds the same folder.
 * @param run The run.
 * @returns The slot's id.
 */
function pinnedId(run: RunId): RunId {
  const hex = createHash('sha256').update(`seen:${run}`).digest('hex');
  const parts = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
  ];
  return runIdSchema.parse([...parts, hex.slice(20, 32)].join('-'));
}

/**
 * Makes the read-only checkout a run's analysis reads: a slot of its own, cloned from the mirror and detached at the commit the problem was seen on, so every line read is a line that ran; idempotent per run. A commit the repository does not hold removes the slot again.
 * shortcut: the run never removes the slot; the slot sweep does once it is a day untouched, since no run row names its folder.
 * @param dependencies The slots and git.
 * @param run The run.
 * @param repository The run's repository.
 * @param seen The full id of the commit the problem was seen on.
 * @returns The slot's path and the full commit it is at, `error_seen_commit_unknown`, or why the slot could not be made.
 */
async function pinnedSlot(
  dependencies: PortDependencies,
  run: RunId,
  repository: Repository,
  seen: string,
): Promise<Result<{ readonly path: string; readonly commit: string }, Problem>> {
  const id = pinnedId(run);
  const made = await dependencies.slots.create(id, repository);
  if (!made.ok) return made;
  const at = ['-C', made.value.path];
  const read = await dependencies.git.run([
    ...at,
    'rev-parse',
    '--verify',
    '--quiet',
    `${seen}^{commit}`,
  ]);
  const commit = read.ok ? read.value.trim() : '';
  if (!fullCommit.test(commit)) {
    await dependencies.slots.remove(id);
    const facts = { commit: seen, repository: repository.name };
    return err(problem(errors, 'error_seen_commit_unknown', facts));
  }
  const moved = await dependencies.git.run([...at, 'checkout', '--quiet', '--detach', commit]);
  return moved.ok ? ok({ path: made.value.path, commit }) : moved;
}

/**
 * Borrows the slot a session reads: for an analysis agent of a run whose item names the commit it was seen on, the run's pinned checkout at that commit; otherwise, or when the pinned checkout cannot be made, which is logged with its code, the run's slot at the repository and base commit the workflow chose. The run owns the slot, so a failed open leaves it.
 * @param dependencies The repository resolver, the slots, git and the logger.
 * @param request The step's request.
 * @returns The slot path, the commit of the pinned checkout or undefined for the run's slot, the run's project, its protected globs, its check commands and its stages, or why the slot could not be made.
 */
async function slotFor(
  dependencies: PortDependencies,
  request: AgentRequest,
): Promise<
  Result<
    {
      readonly path: string;
      readonly project: string;
      readonly pinned: string | undefined;
      readonly protected: readonly string[];
      readonly checks: readonly DeclaredCheck[];
      readonly stages: Stages;
    },
    ProviderError
  >
> {
  const { runId } = request;
  const target = await dependencies.repositoryOf(runId);
  if (!target.ok) return err(refused(target.error, 'slot', runId));
  const {
    repository,
    base,
    project,
    checks,
    stages,
    seenCommit,
    protected: globs = [],
  } = target.value;
  const analysis = analysisAgents.has(request.agent) || analysisSteps.has(request.step);
  if (seenCommit !== undefined && analysis) {
    const pinned = await pinnedSlot(dependencies, runId, repository, seenCommit);
    if (pinned.ok)
      return ok({
        path: pinned.value.path,
        project,
        pinned: pinned.value.commit,
        protected: globs,
        checks,
        stages,
      });
    dependencies.logger.log('warn', 'analysis reads the run checkout, not the seen commit', {
      run: runId,
      code: pinned.error.code,
    });
  }
  const slot = await dependencies.slots.create(runId, repository, base);
  return slot.ok
    ? ok({ path: slot.value.path, project, pinned: undefined, protected: globs, checks, stages })
    : err(refused(slot.error, 'slot', repository.name));
}

/**
 * The folder in a slot's session home that holds the copies of the session's skills.
 * @param slot The slot.
 * @returns The folder.
 */
function skillsFolder(slot: string): string {
  return join(slot, '.git', 'edgar-home', 'skills');
}

/**
 * Picks an agent's skills: the shared ones it names, then every skill its run's project holds.
 * @param dependencies The registry and the project skills.
 * @param definition The agent.
 * @param project The run's project.
 * @returns The agent's skills.
 */
function skillsOf(
  dependencies: Pick<PortDependencies, 'registry' | 'projectSkills'>,
  definition: AgentDefinition,
  project: string,
): SkillCatalog {
  const named = dependencies.registry.skills.filter((skill) =>
    definition.frontmatter.skills.includes(skill.name),
  );
  return [...named, ...(dependencies.projectSkills?.get(project) ?? [])];
}

/**
 * Copies an agent's skills, each whole folder, into its slot's session home before the session starts, one at a time, so the session can read each SKILL.md and the files beside it; each copy replaces the last. A skill the agent names that the registry does not hold refuses the session before any copy, so it never starts without a guide its instructions name.
 * @param dependencies The registry and the project skills.
 * @param definition The agent.
 * @param slot The slot and the run's project.
 * @returns Nothing, or `error_session_skill_missing`, or the first copy that failed.
 */
async function placeSkills(
  dependencies: Pick<PortDependencies, 'registry' | 'projectSkills'>,
  definition: AgentDefinition,
  slot: { readonly path: string; readonly project: string },
): Promise<Result<void, ProviderError>> {
  const skills = skillsOf(dependencies, definition, slot.project);
  const held = new Set<string>(skills.map((skill) => skill.name));
  const missing = definition.frontmatter.skills.filter((name) => !held.has(name)).join(', ');
  if (missing !== '')
    return err(
      refused(
        problem(errors, 'error_session_skill_missing', {
          agent: definition.frontmatter.name,
          skills: missing,
        }),
        'skills',
        missing,
      ),
    );
  const folder = skillsFolder(slot.path);
  for (const skill of skills) {
    const copied = await skill.copy(folder);
    if (!copied.ok) return err(refused(copied.error, 'skills', skill.name));
  }
  return ok(undefined);
}

/**
 * Adds to an agent's instructions the commit its pinned checkout holds, so an agent is told of the commit only when its checkout really is at it, and never after a fallback to the run checkout.
 * @param instructions The agent's instructions.
 * @param commit The commit of the pinned checkout, or undefined on the run checkout.
 * @returns The instructions, with one sentence more on a pinned checkout.
 */
function pinnedInstructions(instructions: string, commit: string | undefined): string {
  if (commit === undefined) return instructions;
  return `${instructions.trimEnd()}\n\nThe code you read is commit ${commit.slice(0, 7)}, which was running when the problem was seen; the change itself will be made on the project's current branch, so a plan must name paths that still exist there.`;
}

/**
 * Builds what a runtime needs to start a session; each skill is listed with the path of its copy in the slot.
 * @param dependencies The registry and workspace facts.
 * @param prepared The request, the agent and the slot.
 * @param guard The session's guard socket and policy.
 * @returns The spec.
 */
function specOf(
  dependencies: PortDependencies,
  prepared: Prepared,
  guard: { readonly socket: string; readonly policy: PermissionPolicy },
): SessionSpec {
  const { request, definition } = prepared;
  const front = definition.frontmatter;
  const folder = skillsFolder(prepared.slot);
  const skills = skillsOf(dependencies, definition, prepared.project).map((skill) => ({
    name: skill.name,
    description: skill.description,
    path: join(folder, skill.name),
  }));
  return {
    sessionId: request.sessionId,
    runId: request.runId,
    stepId: request.stepId,
    parent: null,
    agent: {
      name: front.name,
      model: modelOf(front.model),
      ...(front.effort === undefined ? {} : { effort: front.effort }),
      definitionSha256: definition.definitionSha256,
    },
    access: accessOf(prepared.tools),
    prefix: buildPrefix({
      instructions: pinnedInstructions(definition.instructions, prepared.pinned),
      skills,
      tools: prepared.tools,
      facts: dependencies.workspace,
    }),
    tools: prepared.tools,
    policy: guard.policy,
    slot: prepared.slot,
    project: prepared.project,
    ...(prepared.protected.length === 0 ? {} : { protected: prepared.protected }),
    guardSocket: guard.socket,
    budget: { sessionCapMicroUsd: request.capMicroUsd, runCapMicroUsd: null },
    deadline: request.deadline,
    resume: request.resume,
  };
}

/**
 * Wraps a started session so each turn carries the guard's denials into the step's journal and is watched for silence and its step's timeout, and disposing it disposes the session, then the guard, then revokes the token, once.
 * @param session The runtime's session.
 * @param close Stops the guard and revokes the token.
 * @param live The sessions still open.
 * @param denials The denials the guard journaled that no turn has passed on yet.
 * @param watch The watch over each turn.
 * @returns The handle the engine holds.
 */
function closing(
  session: SessionHandle,
  close: () => Promise<void>,
  live: Set<SessionHandle>,
  denials: ToolDecided[],
  watch: TurnWatch,
): SessionHandle {
  let closed: Promise<void> | undefined;
  const dispose = async (): Promise<void> => {
    await session[Symbol.asyncDispose]();
    await close();
    live.delete(handle);
  };
  const handle: SessionHandle = {
    id: session.id,
    turn: (input, signal) =>
      watchTurn((inner) => journalDenials(session.turn(input, inner), denials), watch, signal),
    [Symbol.asyncDispose]: async () => {
      closed ??= dispose();
      await closed;
    },
  };
  live.add(handle);
  return handle;
}

/** A session's open guard: its socket, the denials it journaled that no turn has passed on yet, and a stop that also disposes the session's reviewer. */
interface OpenGuard {
  readonly socket: string;
  readonly denials: ToolDecided[];
  readonly stop: () => Promise<void>;
}

/**
 * Opens a session's guard, with its reviewer, on a socket of its own in the guard folder, never in the slot or the session's home, where a session could swap it for a fake guard; the name is new on each open, so a socket a crash left never blocks a resume, and the socket is shared with the agent user only after it is bound, since the folder guards it. The project's checks, run in the slot, are allowed without the reviewer.
 * @param dependencies The session root, the guard starter, the reviewer and the logger.
 * @param prepared The request, the slot and the project's checks.
 * @param policy The session's permission policy.
 * @returns The open guard, or `error_session_guard_unavailable`.
 */
async function guardFor(
  dependencies: PortDependencies,
  prepared: Prepared,
  policy: PermissionPolicy,
): Promise<Result<OpenGuard, ProviderError>> {
  const { logger } = dependencies;
  const sessionId = prepared.request.sessionId;
  const reviewer = dependencies.reviewer?.(prepared.request);
  const ask = askerOf(reviewer?.ask, logger, sessionId);
  const name = `${sessionId}.${crypto.randomUUID().slice(0, 8)}.sock`;
  const socket = join(dependencies.guardRoot, name);
  const denials: ToolDecided[] = [];
  const guard = openGuard(dependencies.listen, {
    socket,
    policy,
    ask,
    logger,
    sessionId,
    checks: { folder: prepared.slot, commands: prepared.checks },
    journal: (event) => {
      denials.push(event);
    },
  });
  if (!guard.ok) {
    await reviewer?.dispose();
    return err(refused(guard.error, 'guard', socket));
  }
  const stop = async (): Promise<void> => {
    await guard.value[Symbol.asyncDispose]();
    await reviewer?.dispose();
  };
  const shared = dependencies.share(socket);
  if (shared.ok) return ok({ socket, denials, stop });
  await stop();
  const reason = `it could not be shared with the agent user: ${shared.error}`;
  return err(
    refused(
      problem(errors, 'error_session_guard_unavailable', { socket, reason }),
      'guard',
      socket,
    ),
  );
}

/** What the runtime sessions of one step are started from: the step's request, its runtime and spec, and the proxy tokens issued so far, the first for the step's own session id. */
interface Launches {
  readonly request: AgentRequest;
  readonly runtime: Runtime;
  readonly spec: SessionSpec;
  readonly tokens: string[];
}

/**
 * Builds the watch over a session's turns: its runtime, its step, the timeout of the step's stage and the run's deadline, on the port's clock.
 * @param dependencies The port's clock.
 * @param prepared The request, the runtime and the stage's timeout.
 * @returns The watch.
 */
function watchOf(dependencies: PortDependencies, prepared: Prepared): TurnWatch {
  return {
    runtime: prepared.runtime.name,
    step: prepared.request.step,
    timeoutMinutes: prepared.timeoutMinutes,
    deadline: prepared.request.deadline,
    now: dependencies.now,
    wait: dependencies.wait,
  };
}

/**
 * Starts one runtime session of a step on a model under a proxy token of its own: the first on the step's session id, a fallback on a new one, since a runtime keys its conversation by that id; a failed start revokes its token.
 * @param proxy The model proxy.
 * @param launches The request, the runtime, the spec and the tokens so far.
 * @param model The model the session runs.
 * @param signal Cancels the start.
 * @returns The runtime session, or why it did not start.
 */
async function launch(
  proxy: PortDependencies['proxy'],
  launches: Launches,
  model: string,
  signal: AbortSignal,
): Promise<Result<SessionHandle, ProviderError>> {
  const { request, runtime, spec, tokens } = launches;
  const sessionId =
    tokens.length === 0 ? request.sessionId : sessionIdSchema.parse(crypto.randomUUID());
  const { runId, capMicroUsd, record } = request;
  const token = await proxy.register({ runId, sessionId, model, capMicroUsd, record });
  if (!token.ok) return err(refused(token.error, 'proxy', sessionId));
  tokens.push(token.value);
  const started = await runtime.start(
    { ...spec, sessionId, agent: { ...spec.agent, model } },
    signal,
  );
  if (!started.ok) proxy.revoke(token.value);
  return started;
}

/**
 * Picks the models a session starts on: the agent's model, and its fallback model unless the session resumes, since the fallback does not hold the conversation.
 * @param request The step's request.
 * @param definition The agent.
 * @returns The main model and the fallback model, or undefined.
 */
function modelsOf(
  request: AgentRequest,
  definition: AgentDefinition,
): { readonly main: string; readonly fallback: string | undefined } {
  const { model, fallback_model: fallback } = definition.frontmatter;
  const usable = fallback === undefined || request.resume ? undefined : modelOf(fallback);
  return { main: modelOf(model), fallback: usable };
}

/**
 * Opens the session's guard and starts the runtime under a proxy token, on the agent's fallback model once when its model fails the start or first turn; a failure stops what was made, newest first.
 * @param dependencies The port's dependencies.
 * @param state The open sessions.
 * @param prepared The request, the agent, the runtime and the slot.
 * @param signal Cancels the start.
 * @returns The opened session, or the first failure.
 */
async function startSession(
  dependencies: PortDependencies,
  state: PortState,
  prepared: Prepared,
  signal: AbortSignal,
): Promise<Result<OpenedSession, ProviderError>> {
  const { request, definition, runtime } = prepared;
  const { proxy } = dependencies;
  const policy = policyOf(prepared.tools, { root: prepared.slot, globs: prepared.protected });
  const guard = await guardFor(dependencies, prepared, policy);
  if (!guard.ok) return guard;
  const { socket, stop: stopGuard, denials } = guard.value;
  const spec = specOf(dependencies, prepared, { socket, policy });
  const launches: Launches = { request, runtime, spec, tokens: [] };
  const started = await startWithFallback({
    ...modelsOf(request, definition),
    launch: (model) => launch(proxy, launches, model, signal),
  });
  if (!started.ok) {
    await stopGuard();
    return started;
  }
  const close = async (): Promise<void> => {
    await stopGuard();
    for (const token of launches.tokens) proxy.revoke(token);
  };
  const { handle, answered } = started.value;
  const guided = withGuidance(
    withSection(handle, prepared.logs, spec.prefix),
    prepared.guidance,
    spec.prefix,
  );
  return ok({
    runtime: runtime.name,
    resumes: runtime.capabilities.resume,
    model: answered().model,
    prefixSha256: spec.prefix.sha256,
    definitionSha256: definition.definitionSha256,
    handle: closing(guided, close, state.live, denials, watchOf(dependencies, prepared)),
    runFolder: join(dependencies.runsRoot, request.runId),
    redact: (value) => redactor([...proxy.secrets(), ...launches.tokens])(value),
    answered,
  });
}

/**
 * Opens one agent session: the agent's definition, its runtime, the run's slot, the copies of its skills and the repository's guidance for a new session's first turn (logged by file name, so a run shows which guidance its agents got), then the guard, the proxy token and the runtime session. A session left open on a runtime that cannot resume, such as Codex, opens again from the start, with guidance and logs as a new one, since the step then sends the task again.
 * @param dependencies The port's dependencies.
 * @param state The runtimes built and the open sessions.
 * @param request The step's request.
 * @param signal Cancels the start.
 * @returns The opened session, or the first failure, with what it made stopped.
 */
async function open(
  dependencies: PortDependencies,
  state: PortState,
  request: AgentRequest,
  signal: AbortSignal,
): Promise<Result<OpenedSession, ProviderError>> {
  const definition = dependencies.registry.agents.find(
    (agent) => agent.frontmatter.name === request.agent,
  );
  if (definition === undefined)
    return err(
      refused(
        problem(errors, 'error_session_agent_unknown', { agent: request.agent }),
        'agent',
        request.agent,
      ),
    );
  const tools = await toolsFor(dependencies, request, definition);
  if (!tools.ok) return tools;
  const runtime = runtimeFor(dependencies, state.runtimes, definition);
  if (!runtime.ok) return runtime;
  const opening = runtime.value.capabilities.resume ? request : { ...request, resume: false };
  const slot = await slotFor(dependencies, opening);
  if (!slot.ok) return slot;
  const placed = await placeSkills(dependencies, definition, slot.value);
  if (!placed.ok) return placed;
  const guidance = await guidanceFor(dependencies, opening, slot.value.path, runtime.value.name);
  const logs = await logsFor(dependencies, opening, tools.value, slot.value.project, signal);
  return startSession(
    dependencies,
    state,
    {
      request: opening,
      definition,
      runtime: runtime.value,
      slot: slot.value.path,
      project: slot.value.project,
      checks: slot.value.checks,
      timeoutMinutes:
        request.timeoutMinutes ??
        slot.value.stages[request.step]?.timeout_minutes ??
        DEFAULT_STAGE_TIMEOUT_MINUTES,
      protected: slot.value.protected,
      tools: slot.value.pinned === undefined ? tools.value.tools : pinnedTools(tools.value.tools),
      guidance,
      logs,
      pinned: slot.value.pinned,
    },
    signal,
  );
}

/**
 * Reads the repository's guidance for a new session and logs which files it got, never their text; a resumed session already holds it.
 * @param dependencies The port's logger.
 * @param request The step's request.
 * @param slot The slot's path.
 * @param runtime The session's runtime.
 * @returns The guidance files, none for a resumed session.
 */
async function guidanceFor(
  dependencies: PortDependencies,
  request: AgentRequest,
  slot: string,
  runtime: RuntimeName,
): Promise<readonly Guidance[]> {
  if (request.resume) return [];
  const guidance = await readGuidance(slot, runtime);
  if (guidance.length > 0)
    dependencies.logger.log('info', 'repository guidance added', {
      run: request.runId,
      step: request.step,
      agent: request.agent,
      files: guidance.map((file) => file.name),
    });
  return guidance;
}

/** A run's mode and the tools the workspace's modes allow it. */
export interface RunAccess {
  readonly mode: RunMode;
  readonly allowed: readonly ToolName[];
}

/** The run's mode, the tools it allows and the tools its session gets. */
interface Access extends RunAccess {
  readonly tools: readonly ToolName[];
}

/**
 * Picks the tools a session gets: the tools its agent names that its run's mode allows, so a run started from an outside author's text gets only the read tools its agent names, whatever the AGENT.md lists, and that text never drives an edit or a shell.
 * @param dependencies The run's mode lookup.
 * @param request The request.
 * @param definition The agent.
 * @returns The run's mode and the tools, or the failed lookup.
 */
async function toolsFor(
  dependencies: PortDependencies,
  request: AgentRequest,
  definition: AgentDefinition,
): Promise<Result<Access, ProviderError>> {
  const access = await dependencies.modeOf(request.runId);
  if (!access.ok) return err(refused(access.error, 'mode', request.runId));
  const { mode, allowed } = access.value;
  const tools = definition.frontmatter.tools;
  return ok({ mode, allowed, tools: effectiveTools(tools, allowed) });
}

/**
 * Reads the project's logs for a new session whose agent names logs.read in a run whose mode allows it, and logs which sources it read, never their lines. An outside author's run never gets them, so its text cannot steer internal log lines into a public pull request, and a public repository has none to give; window.investigate reads its own window in its flow; a resumed session already holds them.
 * @param dependencies The project's log sources, the clock and the logger.
 * @param request The step's request.
 * @param access The run's mode and the session's tools.
 * @param project The run's project.
 * @param signal Cancels the reads.
 * @returns The logs section, with no block when the session gets none or the project has no log source.
 */
async function logsFor(
  dependencies: PortDependencies,
  request: AgentRequest,
  access: Access,
  project: string,
  signal: AbortSignal,
): Promise<Section> {
  const reads =
    !request.resume &&
    access.mode !== 'investigate' &&
    effectiveTools(access.tools, access.allowed).includes('logs.read');
  const sources = reads ? dependencies.logs(project) : [];
  const section = await readLogs(sources, dependencies.now(), signal);
  if (sources.length > 0)
    dependencies.logger.log('info', 'project logs added', {
      run: request.runId,
      step: request.step,
      agent: request.agent,
      sources: sources.map((entry) => entry.source),
    });
  return section;
}

/**
 * Builds the host side of agent sessions: each engine agent step becomes a guarded, sandboxed runtime session with its own proxy token.
 * @param dependencies The registry, mounts, built-in runtime, slots, repository resolver, guard, reviewer, proxy, host, workspace facts, runs folder and logger.
 * @returns The port, and a dispose that closes every session still open.
 */
export function createAgentPort(dependencies: PortDependencies): SessionPort {
  const state: PortState = { runtimes: new Map(), live: new Set() };
  return {
    port: { open: (request, signal) => open(dependencies, state, request, signal) },
    dispose: async () => {
      await Promise.all(
        [...state.live].map(async (handle) => {
          await handle[Symbol.asyncDispose]();
        }),
      );
    },
  };
}

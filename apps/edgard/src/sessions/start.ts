import type { AgentDefinition } from '@edgar/agents';
import {
  err,
  ok,
  problem,
  sessionId as sessionIdSchema,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { AgentRequest, OpenedSession } from '@edgar/engine';
import {
  redactor,
  watchTurn,
  type PermissionPolicy,
  type Redact,
  modelOf,
  type Runtime,
  type SessionHandle,
  type SessionSpec,
  type ToolDecided,
  type TurnWatch,
} from '@edgar/runtime';
import { join } from 'node:path';
import { errors } from '../error';
import { deskOf } from './desk';
import { startWithFallback } from './fallback';
import { withGuidance, withSection } from './guidance';
import { askerOf, journalDenials, openGuard, policyOf } from './guard';
import { refused, type PortDependencies, type PortState, type Prepared } from './opening';
import { specOf } from './spec';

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
 * @param tokens The session's proxy tokens, added to as its runtime starts; each is also the key its desk admits.
 * @returns The open guard, or `error_session_guard_unavailable`.
 */
async function guardFor(
  dependencies: PortDependencies,
  prepared: Prepared,
  policy: PermissionPolicy,
  tokens: readonly string[],
): Promise<Result<OpenGuard, ProviderError>> {
  const { logger, proxy, secrets, tools: offered } = dependencies;
  const sessionId = prepared.request.sessionId;
  const reviewer = dependencies.reviewer?.(prepared.request, prepared.checks);
  const ask = askerOf(reviewer?.ask, logger, sessionId);
  const name = `${sessionId}.${crypto.randomUUID().slice(0, 8)}.sock`;
  const socket = join(dependencies.guardRoot, name);
  const denials: ToolDecided[] = [];
  const redact: Redact = (value) => redactor([...secrets, ...proxy.secrets(), ...tokens])(value);
  const guard = openGuard(dependencies.listen, {
    socket,
    policy,
    ask,
    logger,
    sessionId,
    desk: deskOf({ offered, held: prepared.tools, tokens, redact, logger, sessionId }),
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
 * @param providers The model providers of the mounted runtimes, whose short model names are read.
 * @param request The step's request.
 * @param definition The agent.
 * @returns The main model and the fallback model, or undefined.
 */
function modelsOf(
  providers: PortDependencies['proxy']['providers'],
  request: AgentRequest,
  definition: AgentDefinition,
): { readonly main: string; readonly fallback: string | undefined } {
  const { model, fallback_model: fallback } = definition.frontmatter;
  const usable =
    fallback === undefined || request.resume ? undefined : modelOf(fallback, providers);
  return { main: modelOf(model, providers), fallback: usable };
}

/**
 * Acquires again the slot environment of a run that gave it back while it waited, before its session starts, so the session reaches the run's stack as its checks do; a run that gave nothing back, and a session with no slot, start as they are.
 * @param dependencies The port's dependencies.
 * @param prepared The request, the slot and the project.
 * @param signal Cancels the acquire.
 * @returns Nothing, or the acquire's failure, temporary when the provider was busy, such as a full stack pool.
 */
async function resumed(
  dependencies: PortDependencies,
  prepared: Prepared,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  if (prepared.slot === '') return ok(undefined);
  const { project, slot: checkout, request } = prepared;
  const environment = await dependencies.host.resume({
    project,
    runId: request.runId,
    checkout,
    signal,
  });
  if (environment.ok) return ok(undefined);
  const failure = refused(environment.error, 'environment', checkout);
  const busy = environment.error.code === 'error_slot_environment_busy';
  return err(busy ? { ...failure, retry: 'temporary' } : failure);
}

/**
 * Acquires again the environment of a run that gave it back while it waited, then opens the session's guard and starts the runtime under a proxy token, on the agent's fallback model once when its model fails the start or first turn; a failure stops what was made, newest first.
 * @param dependencies The port's dependencies.
 * @param state The open sessions.
 * @param prepared The request, the agent, the runtime and the slot.
 * @param signal Cancels the start.
 * @returns The opened session, or the first failure.
 */
export async function startSession(
  dependencies: PortDependencies,
  state: PortState,
  prepared: Prepared,
  signal: AbortSignal,
): Promise<Result<OpenedSession, ProviderError>> {
  const { request, definition, runtime } = prepared;
  const { proxy } = dependencies;
  const policy = policyOf(
    prepared.tools,
    { root: prepared.slot, globs: prepared.protected },
    prepared.allowInstalls,
  );
  const environment = await resumed(dependencies, prepared, signal);
  if (!environment.ok) return environment;
  const tokens: string[] = [];
  const guard = await guardFor(dependencies, prepared, policy, tokens);
  if (!guard.ok) return guard;
  const { socket, stop: stopGuard, denials } = guard.value;
  const spec = specOf(dependencies, prepared, { socket, policy });
  const launches: Launches = { request, runtime, spec, tokens };
  const started = await startWithFallback({
    ...modelsOf(proxy.providers, request, definition),
    launch: (model) => launch(proxy, launches, model, signal),
  });
  if (!started.ok) {
    await stopGuard();
    return started;
  }
  const close = async (): Promise<void> => {
    await stopGuard();
    for (const token of tokens) proxy.revoke(token);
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
    redact: (value) => redactor([...proxy.secrets(), ...tokens])(value),
    answered,
  });
}

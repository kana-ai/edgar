import { effectiveTools, isOwnTool, type AgentDefinition, type ToolName } from '@edgar/agents';
import { err, ok, problem, type ProviderError, type Result } from '@edgar/core';
import { DEFAULT_STAGE_TIMEOUT_MINUTES } from '@edgar/configuration';
import type { AgentPort, AgentRequest, OpenedSession } from '@edgar/engine';
import { runtimeOf, type Runtime, type RuntimeName } from '@edgar/runtime';
import { errors } from '../error';
import { readGuidance, type Guidance, type Section } from './guidance';
import { readLogs } from './logs';
import { pinnedTools } from './guard';
import { runtimeHost } from './host';
import { refused, type PortDependencies, type PortState, type RunAccess } from './opening';
import { placeSkills } from './skills';
import { slotFor } from './slots';
import { startSession } from './start';

/** The agent port and a dispose that closes every session still open. */
export interface SessionPort {
  readonly port: AgentPort;
  readonly dispose: () => Promise<void>;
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
    runtimeHost({ ...dependencies.host, proxy: dependencies.proxy }, adapter),
  );
  if (!created.ok) return err(refused(created.error, 'runtime', name));
  runtimes.set(name, created.value);
  return ok(created.value);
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
  const runtime = runtimeFor(dependencies, state.runtimes, definition);
  if (!runtime.ok) return runtime;
  const tools = await toolsFor(dependencies, request, definition, runtime.value);
  if (!tools.ok) return tools;
  const opening = runtime.value.capabilities.resume ? request : { ...request, resume: false };
  const slot = await slotFor(dependencies, opening);
  if (!slot.ok) return slot;
  const placed = await placeSkills(dependencies, definition, slot.value);
  if (!placed.ok) return placed;
  const guidance = await guidanceFor(dependencies, opening, slot.value.path, runtime.value);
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
      allowInstalls: slot.value.allowInstalls,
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
  runtime: Pick<Runtime, 'capabilities'>,
): Promise<readonly Guidance[]> {
  if (request.resume) return [];
  const guidance = await readGuidance(slot, runtime.capabilities.guidance);
  if (guidance.length > 0)
    dependencies.logger.log('info', 'repository guidance added', {
      run: request.runId,
      step: request.step,
      agent: request.agent,
      files: guidance.map((file) => file.name),
    });
  return guidance;
}

/** The run's mode, the tools it allows and the tools its session gets. */
interface Access extends RunAccess {
  readonly tools: readonly ToolName[];
}

/**
 * Picks the tools a session gets: the tools its agent names that its run's mode allows, so a run started from an outside author's text gets only the read tools its agent names, whatever the AGENT.md lists, and that text never drives an edit or a shell. A runtime that cannot offer the tools of mounts gets none of them, so its agent is told of none, and the log names those left out.
 * @param dependencies The run's mode lookup and the logger.
 * @param request The request.
 * @param definition The agent.
 * @param runtime The session's runtime.
 * @returns The run's mode and the tools, or the failed lookup.
 */
async function toolsFor(
  dependencies: PortDependencies,
  request: AgentRequest,
  definition: AgentDefinition,
  runtime: Pick<Runtime, 'capabilities'>,
): Promise<Result<Access, ProviderError>> {
  const access = await dependencies.modeOf(request.runId);
  if (!access.ok) return err(refused(access.error, 'mode', request.runId));
  const { mode, allowed } = access.value;
  const tools = effectiveTools(definition.frontmatter.tools, allowed);
  const offers = runtime.capabilities.mountedTools === true;
  const held = tools.filter((tool) => offers || isOwnTool(tool));
  if (held.length < tools.length)
    dependencies.logger.log('warn', 'tools left out: the runtime cannot offer them', {
      run: request.runId,
      step: request.step,
      agent: request.agent,
      tools: tools.filter((tool) => !held.includes(tool)),
    });
  return ok({ mode, allowed, tools: held });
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

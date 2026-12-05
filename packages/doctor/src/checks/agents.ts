import { loadProjectSkills, loadRegistry, resolveModes, type AgentDefinition } from '@edgar/agents';
import type { Workspace } from '@edgar/configuration';
import { problem, type ExtensionMount } from '@edgar/core';
import { runtimeOf } from '@edgar/runtime';
import { errors } from '../error';
import { failures, pass, skip, warning, type Check } from '../report/check';

/** Loads a workspace's agents and skills; replaced in tests. */
export type LoadRegistry = typeof loadRegistry;

/**
 * Lists names for a check's detail.
 * @param names The names.
 * @returns The names joined, or "none".
 */
function listed(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

/** The agent checks, and the agents, known only when they loaded. */
export interface AgentsCheck {
  readonly checks: readonly Check[];
  readonly agents?: readonly AgentDefinition[];
}

/**
 * Checks a workspace's permanent agents, its shared skills and each project's own skills, and lists them.
 * @param workspace The workspace, when it loaded.
 * @param load Loads the agents and skills.
 * @returns One line for the agents, one for the skills and one for the project skills when a project holds any, or one failing line per problem, and the agents.
 */
export async function checkAgents(
  workspace: Workspace | undefined,
  load: LoadRegistry = loadRegistry,
): Promise<AgentsCheck> {
  if (workspace === undefined) return { checks: [skip('agents', 'the workspace did not load')] };
  const loaded = await load(workspace.root);
  if (!loaded.ok) return { checks: failures('agents', loaded.error) };
  const { agents } = loaded.value;
  const projects = await loadProjectSkills(
    workspace.projects.map((project) => ({
      name: project.file.project.name,
      folder: project.folder,
    })),
    loaded.value.skills,
  );
  if (!projects.ok) return { checks: failures('skills', projects.error), agents };
  const owned = [...projects.value].map(
    ([project, skills]) => `${project}: ${skills.map((skill) => skill.name).join(', ')}`,
  );
  const checks = [
    pass('agents', listed(agents.map((agent) => agent.frontmatter.name))),
    pass('skills', listed(loaded.value.skills.map((skill) => skill.name))),
    ...(owned.length === 0 ? [] : [pass('project skills', owned.join('; '))]),
  ];
  return { checks, agents };
}

/** The runtime EDGAR itself provides, which no extension mounts. */
const builtIn = 'edgar';

/**
 * Lists the runtimes agents can run on: EDGAR's own and those mounted extensions provide.
 * @param mounts The mounted extensions.
 * @returns Their names.
 */
export function providedRuntimes(
  mounts: readonly Pick<ExtensionMount, 'runtime'>[],
): ReadonlySet<string> {
  const mounted = mounts.flatMap((mount) => {
    const adapter = runtimeOf(mount.runtime);
    return adapter.ok ? [adapter.value.name] : [];
  });
  return new Set([builtIn, ...mounted]);
}

/**
 * Checks that a mounted extension provides the runtime each agent names, since an agent on any other runtime cannot start a session; a workspace that mounts fewer runtimes than its agents name still works for the rest, so this only warns.
 * @param agents The agents, or undefined when they did not load.
 * @param mounts The mounted extensions, or undefined when the configuration did not load.
 * @returns One warning per agent with no runtime, or one pass that names the runtimes, or one skip.
 */
export function checkRuntimes(
  agents: readonly AgentDefinition[] | undefined,
  mounts: readonly Pick<ExtensionMount, 'runtime'>[] | undefined,
): readonly Check[] {
  const name = 'agent runtimes';
  if (agents === undefined) return [skip(name, 'skipped until the agents load')];
  if (mounts === undefined) return [skip(name, 'the extensions did not load')];
  const provided = providedRuntimes(mounts);
  const named = agents.map(({ frontmatter }) => ({
    agent: frontmatter.name,
    runtime: frontmatter.runtime,
  }));
  const missing = named.filter(({ runtime }) => !provided.has(runtime));
  if (missing.length > 0)
    return missing.map((found) =>
      warning(name, problem(errors, 'error_agent_runtime_missing', found)),
    );
  return [pass(name, listed([...new Set(named.map(({ runtime }) => runtime))].toSorted()))];
}

/**
 * Checks that some mode an automated run uses, every mode but `interactive`, allows each tool an agent lists, since a session holds only the tools its agent lists that its run's mode allows, and a tool no mode allows is silently missing; a `[modes]` table that does not resolve is the workspace check's to report.
 * @param workspace The workspace, when it loaded.
 * @param agents The agents, or undefined when they did not load.
 * @returns One warning per agent that lists such tools, or one pass, or one skip.
 */
export function checkModes(
  workspace: Workspace | undefined,
  agents: readonly AgentDefinition[] | undefined,
): readonly Check[] {
  const name = 'agent tools';
  if (workspace === undefined || agents === undefined)
    return [skip(name, 'skipped until the workspace and the agents load')];
  const modes = resolveModes(workspace.file.modes);
  if (!modes.ok) return [skip(name, 'the [modes] table did not resolve')];
  const { interactive: _interactive, ...runs } = modes.value;
  const allowed = new Set(Object.values(runs).flat());
  const found = agents.flatMap(({ frontmatter }) => {
    const tools = frontmatter.tools.filter((tool) => !allowed.has(tool));
    return tools.length === 0 ? [] : [{ agent: frontmatter.name, tools: tools.join(', ') }];
  });
  if (found.length > 0)
    return found.map((each) => warning(name, problem(errors, 'error_agent_tool_unallowed', each)));
  return [pass(name, 'every tool an agent lists is allowed by a mode')];
}

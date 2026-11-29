import { loadProjectSkills, loadRegistry, type AgentDefinition } from '@edgar/agents';
import type { Workspace } from '@edgar/configuration';
import { failures, pass, skip, type Check } from '../report/check';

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

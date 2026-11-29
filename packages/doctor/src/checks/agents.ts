import { loadProjectSkills, loadRegistry } from '@edgar/agents';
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

/**
 * Checks a workspace's permanent agents, its shared skills and each project's own skills, and lists them.
 * @param workspace The workspace, when it loaded.
 * @param load Loads the agents and skills.
 * @returns One line for the agents, one for the skills and one for the project skills when a project holds any, or one failing line per problem.
 */
export async function checkAgents(
  workspace: Workspace | undefined,
  load: LoadRegistry = loadRegistry,
): Promise<readonly Check[]> {
  if (workspace === undefined) return [skip('agents', 'the workspace did not load')];
  const loaded = await load(workspace.root);
  if (!loaded.ok) return failures('agents', loaded.error);
  const projects = await loadProjectSkills(
    workspace.projects.map((project) => ({
      name: project.file.project.name,
      folder: project.folder,
    })),
    loaded.value.skills,
  );
  if (!projects.ok) return failures('skills', projects.error);
  const owned = [...projects.value].map(
    ([project, skills]) => `${project}: ${skills.map((skill) => skill.name).join(', ')}`,
  );
  return [
    pass('agents', listed(loaded.value.agents.map((agent) => agent.frontmatter.name))),
    pass('skills', listed(loaded.value.skills.map((skill) => skill.name))),
    ...(owned.length === 0 ? [] : [pass('project skills', owned.join('; '))]),
  ];
}

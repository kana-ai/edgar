import { loadRegistry } from '@edgar/agents';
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
 * Checks a workspace's permanent agents and shared skills, and lists them.
 * @param workspace The workspace, when it loaded.
 * @param load Loads the agents and skills.
 * @returns One line for the agents and one for the skills, or one failing line per problem.
 */
export async function checkAgents(
  workspace: Workspace | undefined,
  load: LoadRegistry = loadRegistry,
): Promise<readonly Check[]> {
  if (workspace === undefined) return [skip('agents', 'the workspace did not load')];
  const loaded = await load(workspace.root);
  if (!loaded.ok) return failures('agents', loaded.error);
  return [
    pass('agents', listed(loaded.value.agents.map((agent) => agent.frontmatter.name))),
    pass('skills', listed(loaded.value.skills.map((skill) => skill.name))),
  ];
}

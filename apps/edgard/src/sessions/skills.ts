import type { AgentDefinition, SkillCatalog } from '@edgar/agents';
import { err, ok, problem, type ProviderError, type Result } from '@edgar/core';
import { join } from 'node:path';
import { errors } from '../error';
import { refused, type PortDependencies } from './opening';

/**
 * The folder in a slot's session home that holds the copies of the session's skills.
 * @param slot The slot.
 * @returns The folder.
 */
export function skillsFolder(slot: string): string {
  return join(slot, '.git', 'edgar-home', 'skills');
}

/**
 * Picks an agent's skills: the shared ones it names, then every skill its run's project holds.
 * @param dependencies The registry and the project skills.
 * @param definition The agent.
 * @param project The run's project.
 * @returns The agent's skills.
 */
export function skillsOf(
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
export async function placeSkills(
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

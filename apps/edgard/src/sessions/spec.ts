import { buildPrefix, modelOf, type PermissionPolicy, type SessionSpec } from '@edgar/runtime';
import { join } from 'node:path';
import { accessOf } from './guard';
import type { PortDependencies, Prepared } from './opening';
import { skillsFolder, skillsOf } from './skills';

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
export function specOf(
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
    headings: skill.headings,
  }));
  const cap = dependencies.agents?.toolOutputCap;
  return {
    sessionId: request.sessionId,
    runId: request.runId,
    stepId: request.stepId,
    parent: null,
    agent: {
      name: front.name,
      model: modelOf(front.model, dependencies.proxy.providers),
      ...(front.effort === undefined ? {} : { effort: front.effort }),
      definitionSha256: definition.definitionSha256,
    },
    access: accessOf(prepared.tools),
    prefix: buildPrefix({
      instructions: pinnedInstructions(definition.instructions, prepared.pinned),
      skills,
      tools: prepared.tools,
      facts: dependencies.workspace,
      skillsOnDemand: dependencies.agents?.skillsOnDemand ?? false,
    }),
    tools: prepared.tools,
    policy: guard.policy,
    slot: prepared.slot,
    project: prepared.project,
    ...(prepared.protected.length === 0 ? {} : { protected: prepared.protected }),
    ...(cap === undefined ? {} : { toolOutputCap: cap }),
    guardSocket: guard.socket,
    budget: { sessionCapMicroUsd: request.capMicroUsd, runCapMicroUsd: null },
    deadline: request.deadline,
    resume: request.resume,
  };
}

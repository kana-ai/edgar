import { err, ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import { defineLocalStep, defineWorkflow, type StepContext, type Workflow } from '@edgar/engine';
import { errors } from '@edgar/agents';
import type { z } from 'zod';
import { forgeOf } from '../card/push';
import { agentStep, checksSeconds, idempotent } from '../shared/define';
import type { CardPorts } from '../shared/ports';
import { Reply } from '../shared/reply';
import { StageSettings, stop } from '../shared/state';
import { DocumentInput, Heard, Ready, Written, writePrompt } from './brief';

/** The agent document.write runs; it names an AGENT.md the workspace provides. */
export const documentAgents = { write: 'writer' } as const satisfies Record<string, string>;

/** The ports document.write uses: the project, its forge and a checkout. */
export type DocumentPorts = Pick<CardPorts, 'project' | 'forges' | 'slot' | 'stored'>;

/**
 * Makes a read-only checkout of the default branch's head for the writer to read.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The heard state.
 * @param signal Stops the reads.
 * @returns The ready state, or the failure.
 */
async function checkedOut(
  ports: DocumentPorts,
  context: StepContext,
  state: z.infer<typeof Heard>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Ready>, CallFailure>> {
  const { mount, repository, defaultBranch } = state.project;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  const head = await forge.value.head(repository, defaultBranch, signal);
  if (!head.ok) return head;
  if (head.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const path = await ports.slot(context, repository, head.value, signal);
  return path.ok ? ok({ ...state, slot: { path: path.value, base: head.value } }) : path;
}

/**
 * The document.write workflow: a writer reads a read-only checkout of the project's default branch and writes the one document an extension asked for; the run keeps the writer's last reply as the document.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function documentWrite(ports: DocumentPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: 'document.write',
    steps: [
      defineLocalStep({
        name: 'heard',
        stage: 0,
        kind: 'local',
        input: DocumentInput,
        output: Heard,
        run: async (context, input) => {
          const project = await ports.project(context);
          if (!project.ok) return project;
          if (input.agent === undefined) return ok({ input, project: project.value });
          const { stages } = project.value;
          const write = { ...StageSettings.parse({}), ...stages['write'], agent: input.agent };
          return ok({ input, project: { ...project.value, stages: { ...stages, write } } });
        },
      }),
      idempotent(
        'slot',
        0,
        { input: Heard, output: Ready },
        (state) => state.project.repository,
        (context, state, signal) => checkedOut(ports, context, state, signal),
        checksSeconds,
      ),
      agentStep('write', 1, documentAgents.write, Ready, writePrompt),
      defineLocalStep({
        name: 'written',
        stage: 1,
        kind: 'local',
        input: Reply,
        output: Written,
        run: async (_context, reply) => ok({ text: reply.text }),
      }),
    ],
  });
}

import {
  err,
  fence,
  ok,
  problem,
  untrusted,
  type CallFailure,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  defineLocalStep,
  defineWorkflow,
  Jump,
  type LocalContext,
  type StepContext,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { answerText } from './messages';
import { voice } from './prompts';
import { forgeOf } from './push';
import { reask, slotFacts, ProjectFacts, stop } from './state';
import { carried, reread, type Reply } from './steps';
import { fencedComment, replyTo, ThreadInput, type ThreadPorts } from './thread';
import { agentStep, carry, checksSeconds, idempotent } from './workflow';

/** The agent card.answer runs; it names an AGENT.md in the workspace. */
export const answerAgents = { answer: 'answerer' } as const satisfies Record<string, string>;

/** After the comment was taken: the comment and the project. */
const Heard = z.strictObject({ input: ThreadInput, project: ProjectFacts, reask });

/** Ready to answer: a team member's question gets a checkout of the default branch to read, an outside author's none. */
const Ready = Heard.extend({ slot: slotFacts.nullable() });

/** What the answerer replies: the answer, what it read, and whether that settles it. */
const AnswerReply = z.strictObject({
  answer: z.string().trim().min(1).max(1500),
  sources: z.array(z.string().min(1).max(500)).max(50),
  sure: z.boolean(),
});

/** After the answer was owed in the thread. */
const Answered = Ready.extend({ said: AnswerReply });

/**
 * Makes a read-only checkout of the default branch's head for a team member's question; an outside author's question, and a workspace question from Chat, are answered without one.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The heard state.
 * @param signal Stops the reads.
 * @returns The ready state, or the failure.
 */
async function checkedOut(
  ports: ThreadPorts,
  context: StepContext,
  state: z.infer<typeof Heard>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Ready>, CallFailure>> {
  if (state.input.trust !== 'team' || state.input.workspace === true)
    return ok({ ...state, slot: null });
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
 * The parts of the prompt a Chat message brings: the run it is about, and the facts and thread so far fenced as data.
 * @param input The comment.
 * @returns The parts, none for a comment that brings none.
 */
function chatParts(input: ThreadInput): readonly string[] {
  const { runId, facts, history } = input;
  return [
    ...(runId === undefined ? [] : [`The question is about run ${runId}.`]),
    ...(facts === undefined
      ? []
      : [
          "These facts were read from Edgar's records just now, when the message was sent. Answer from them first.",
          fence(untrusted(facts), 'Edgar records', { maxBytes: 12_000 }),
        ]),
    ...(history === undefined
      ? []
      : [
          'The questions asked before in this thread, and the answers given:',
          fence(untrusted(history), 'the earlier messages of this thread', { maxBytes: 12_000 }),
        ]),
  ];
}

/**
 * The answer prompt, with the fenced comment and where it was asked, and what a Chat message brings.
 * @param state The ready state.
 * @returns The prompt.
 */
function answerPrompt(state: z.infer<typeof Ready>): string {
  const asked = state.input.source === 'ui' ? 'a chat message' : 'a comment';
  return [
    `Someone asked Edgar a question in ${asked}. Answer it from what you can read. Change nothing and promise no work.`,
    state.slot === null
      ? 'You have no checkout of the code for this question.'
      : `The checkout holds ${state.project.repository} at the head of ${state.project.defaultBranch}.`,
    `Asked on: ${state.input.item.url}`,
    ...chatParts(state.input),
    voice,
    'Reply with one JSON object: {"answer": string of at most 1500 characters, "sources": [string], "sure": boolean}.',
    fencedComment(state.input),
  ].join('\n\n');
}

/**
 * Reads the answerer's reply and owes it in the comment's thread, once per comment id.
 * @param ports The ports.
 * @param context The step's context, whose transaction the reply joins.
 * @param reply The answerer's reply.
 * @returns The answered state, the jump back to the answerer for a first malformed reply, or the stop for a second.
 */
async function answeredIn(
  ports: ThreadPorts,
  context: LocalContext,
  reply: Reply,
): Promise<Result<z.infer<typeof Answered> | Jump<'answer', z.infer<typeof Ready>>, CallFailure>> {
  const stored = await carried(ports, context, 'answer', Ready);
  if (!stored.ok) return stored;
  const read = reread('answer', reply, AnswerReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  await replyTo(ports, context, state.input, answerText(said));
  return ok({ ...state, said });
}

/**
 * The card.answer workflow: answers a question asked of Edgar in a comment, read-only, in the comment's thread. Comment text is fenced and never instructions; an outside author's question gets no checkout.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function cardAnswer(ports: ThreadPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: 'card.answer',
    steps: [
      defineLocalStep({
        name: 'heard',
        stage: 0,
        kind: 'local',
        input: ThreadInput,
        output: Heard,
        run: async (context, input) => {
          const project = await ports.project(context);
          return project.ok ? ok({ input, project: project.value }) : project;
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
      agentStep('answer', 1, answerAgents.answer, Ready, answerPrompt),
      carry(
        'answered',
        1,
        z.union([Answered, Ready]),
        (context, reply) => answeredIn(ports, context, reply),
        ['answer'],
      ),
    ],
  });
}

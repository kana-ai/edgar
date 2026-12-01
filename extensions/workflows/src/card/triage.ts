import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { declinedNotice, declinedText, stoppedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { forgeOf } from './push';
import {
  Asking,
  Seen,
  type AskAnswer,
  type Halt,
  type Triaged,
  type ProjectFacts,
} from '../shared/state';
import { halted, moved } from './tracker';
import { carried, replyJson, Reply, reread } from '../shared/reply';
import { factName, parseTriage, TriageAnswer } from '../verdicts/triage';

/** A triage reply, with each commit a decline cites that Edgar could not confirm on the project's default branch; a reply stored before the check read as none. */
export const Confirmed = Reply.extend({
  unconfirmed: z.array(z.string().min(1).max(300)).max(20).default([]),
});

/**
 * Says how many facts a decline cited that could not be read.
 * @param count How many.
 * @returns The clause.
 */
function unreadableFacts(count: number): string {
  return count === 1
    ? 'one fact it cited could not be read'
    : `${count} facts it cited could not be read`;
}

/**
 * Checks the facts a "nothing" decline rests on before the run ends on it: each commit it cites must be in the project's repository and on its default branch, read through the forge, and any other fact it cites cannot be checked here, so it is listed, as is a fact that could not be read. A decline that cites no fact, and every other decision, passes as it is. A temporary forge failure is returned, so the step is tried again; anything else that cannot be confirmed is listed.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply Triage's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with the commits that could not be confirmed, or a temporary failure.
 */
export async function confirmed(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Confirmed>, CallFailure>> {
  const json = replyJson(reply.text);
  const verdict = parseTriage(json.ok ? json.value : undefined);
  if (verdict.decision !== 'nothing') return ok({ text: reply.text, unconfirmed: [] });
  const commits = verdict.facts.flatMap((fact) => (fact.kind === 'commit' ? [fact] : []));
  const unconfirmed = verdict.facts.flatMap((fact) =>
    fact.kind === 'commit' ? [] : [`${factName(fact)} cannot be checked at triage`],
  );
  if (verdict.unreadable > 0) unconfirmed.push(unreadableFacts(verdict.unreadable));
  if (commits.length === 0) return ok({ text: reply.text, unconfirmed });
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const { project } = stored.value;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const head = await forge.value.head(project.repository, project.defaultBranch, signal);
  if (!head.ok && head.error.retry === 'temporary') return head;
  const tip = head.ok ? head.value : undefined;
  for (const fact of commits) {
    const short = fact.sha.slice(0, 12);
    const compare = forge.value.contains;
    if (fact.repository.toLowerCase() !== project.repository.toLowerCase()) {
      unconfirmed.push(`${short} is in ${fact.repository}, not in ${project.repository}`);
      continue;
    }
    if (tip === undefined || compare === undefined) {
      unconfirmed.push(`${short} could not be compared with ${project.defaultBranch}`);
      continue;
    }
    const held = await compare(project.repository, fact.sha, tip, signal);
    if (!held.ok && held.error.retry === 'temporary') return held;
    if (!held.ok) unconfirmed.push(`${short} could not be found in ${project.repository}`);
    else if (!held.value) unconfirmed.push(`${short} is not on ${project.defaultBranch}`);
  }
  return ok({ text: reply.text, unconfirmed });
}

/**
 * Names the step after triage decides to work: the analyst when the project turns analysis on, else the planner.
 * @param project The run's project.
 * @returns The step.
 */
export function afterTriage(project: ProjectFacts): 'analyze' | 'plan' {
  return project.analyze ? 'analyze' : 'plan';
}

/**
 * Reads triage's answer: "work" goes on to the plan, and "nothing" tells the card why and ends the run, unless a commit it cites could not be confirmed on the default branch, when the card is worked instead; "person" also tells a person where questions go. No person is asked first, since an assigned card means go. A reply that cannot be read goes back to triage once, and a second one counts as "person".
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment or question joins.
 * @param reply Triage's reply.
 * @returns The jump to the plan, the jump back to triage, or the jump that ends the run.
 */
export async function triaged(
  ports: CardPorts,
  context: LocalContext,
  reply: z.infer<typeof Confirmed>,
): Promise<
  Result<
    Jump<
      'analyze' | 'plan' | 'ended' | 'triage',
      z.infer<typeof Triaged> | z.infer<typeof Halt> | z.infer<typeof Seen>
    >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const read = reread('triage', reply, TriageAnswer, stored.value);
  if (read.ok && read.value instanceof Jump) return ok(read.value);
  const { reask: _reask, ...seen } = stored.value;
  const json = replyJson(reply.text);
  const { decision, reason, facts } = parseTriage(json.ok ? json.value : undefined);
  const refuted = decision === 'nothing' && reply.unconfirmed.length > 0;
  const acted = refuted ? 'work' : decision;
  switch (acted) {
    case 'work': {
      await moved(ports, context, seen, 'working');
      const why = refuted
        ? `${reason}\n\nTriage declined the card as already done, but Edgar could not confirm it: ${reply.unconfirmed.join('; ')}. So the card is worked.`
        : reason;
      return ok(new Jump(afterTriage(seen.project), { ...seen, reason: why, replan: null, facts }));
    }
    case 'nothing':
    case 'person': {
      const found = problem(errors, 'error_flow_declined', { step: 'triage', reason });
      const text = declinedText('triage', reason);
      if (decision === 'person')
        await ports.notify(context, declinedNotice(seen.input, reason), 'declined');
      return ok(await halted(ports, context, seen, text, found));
    }
    default:
      acted satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Follows a person's answer to triage's question: work goes on to the plan with the question and the person's instruction in triage's reason; stop tells the card and ends the run.
 * shortcut: triage no longer asks, so only a run parked on this question before it stopped asking reaches it; delete it with the `ask` wait when card.to-pr's stages are renumbered (plan W3.2), since that changes the fingerprint anyway.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The state for the plan, the jump to the end, or the failure.
 */
export async function asked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof AskAnswer>,
): Promise<
  Result<
    Jump<'analyze' | 'plan' | 'ended', z.infer<typeof Triaged> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'ask', Asking);
  if (!state.ok) return state;
  const { question, ...seen } = state.value;
  if (answer.answer === 'work') {
    await moved(ports, context, seen, 'working');
    const reason =
      answer.text === undefined ? question : `${question}\n\nA person answered: ${answer.text}`;
    return ok(new Jump(afterTriage(seen.project), { ...seen, reason, replan: null }));
  }
  const found = problem(errors, 'error_flow_stopped', { step: 'the question from triage' });
  return ok(await halted(ports, context, seen, stoppedText, found));
}

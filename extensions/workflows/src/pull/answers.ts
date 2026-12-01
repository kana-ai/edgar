import { ok, operationId, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { forgeOf } from '../card/push';
import { ask } from '../card/questions';
import { comment, halted } from '../card/tracker';
import { briefOf, plain, prose } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { carried, reread, type Reply } from '../shared/reply';
import { ApplyOption, type ApplyAnswer, type Halt } from '../shared/state';
import { exchangeLimit, Posted } from './state';

/** How each answer to the question after a review reads. */
const applyLabels = {
  apply_all: 'Apply all',
  apply: 'Apply',
  skip: 'Skip',
} satisfies Record<z.infer<typeof ApplyOption>, string>;

/** The question's comment the first time it is asked: how to answer, how to talk, and who approves. */
const applyComment = [
  'Which of my findings should I apply? Reply with one of these on the first line:',
  '',
  '- `Apply all` to apply every finding.',
  '- `Apply` and the finding ids, such as `Apply F1 F3`, to apply only those.',
  '- `Skip` to apply none.',
  '',
  'Ask me anything about a finding in a reply, and I will answer here. Only the author of this pull request can approve changes. The "Commit suggestion" button on a note works too.',
].join('\n');

/** The question's comment each later time, after an answer or a reply. */
const againComment =
  'When you are ready, reply `Apply all`, `Apply` and the finding ids, or `Skip`.';

/** What the run says to an approval from someone other than the pull request's author. */
export const authorOnlyText = 'Only the author of this pull request can approve these changes.';

/** What the run says to an `Apply` whose ids it cannot match. */
const unclearText =
  'I could not tell which findings to apply. Reply `Apply` and ids from my review, such as `Apply F1 F3`.';

/** What the run says when the discussion reached its limit. */
const cappedText = `We have gone back and forth ${exchangeLimit} times, so I am stopping here and pushing nothing. Ask me for a new review when you are ready.`;

/** What the run says when the branch moved between the review and the fix. */
const movedText = 'The branch moved since my review; ask me again to review the new head.';

/** What the reviewer answers a person on its review: its reply, and each suggestion it changed. */
const DiscussAnswer = z.strictObject({
  reply: prose(3000),
  revised: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(100),
        suggestion: z.string().max(20_000),
        why: prose(1000),
      }),
    )
    .max(70),
});

/**
 * Reads the pull request's head before a fix, to tell whether its branch moved since the review.
 * @param ports The ports.
 * @param state The posted state.
 * @param signal Stops the read.
 * @returns Whether the head moved, or the failure.
 */
async function headMoved(
  ports: CardPorts,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<boolean, CallFailure>> {
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const pull = await forge.value.pull(state.project.repository, state.pull.number, signal);
  return pull.ok ? ok(pull.value.headSha !== state.pull.head) : pull;
}

/**
 * Posts each suggestion the reviewer changed in a discussion into its note's thread, once per exchange, and keeps it on its finding; a finding with no note, or a forge that cannot reply in a thread, keeps it only. Before a fix the author chose, it reads whether the branch moved since the review.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the calls.
 * @returns The state with the suggestions kept, or the failure.
 */
export async function noted(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const { review } = state;
  const reply = forge.value.replyNote;
  for (const revision of review.revised) {
    const note = review.findings.find((finding) => finding.id === revision.id)?.note;
    if (note === undefined || reply === undefined) continue;
    const key = `${context.runId}:note:${revision.id}:${review.exchanges}`;
    const sent = await reply(
      {
        repository: state.project.repository,
        pull: state.pull.number,
        note,
        body: `Here is a new suggestion for ${revision.id}. ${plain(revision.why)}`,
        suggestion: revision.suggestion,
        operationId: operationId(key, 0),
      },
      signal,
    );
    if (!sent.ok) return sent;
  }
  const findings = review.findings.map((finding) => {
    const revision = review.revised.find((entry) => entry.id === finding.id);
    return revision === undefined ? finding : { ...finding, ...revision, id: finding.id };
  });
  const kept = { ...review, findings, revised: [] };
  if (review.chosen === undefined || review.chosen.length === 0)
    return ok({ ...state, review: kept });
  const moved = await headMoved(ports, state, signal);
  return moved.ok ? ok({ ...state, review: { ...kept, moved: moved.value } }) : moved;
}

/**
 * Goes on after the review or a discussion: a review with no finding goes to the reply, a choice the author made goes to the fix unless the branch moved, which ends the run declined, and otherwise the question is asked, in full the first time and in one line after.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The posted state.
 * @returns The state the question waits with, or the jump.
 */
export async function offered(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
): Promise<
  Result<Posted | Jump<'replied' | 'fix' | 'ended', Posted | z.infer<typeof Halt>>, CallFailure>
> {
  const { review } = state;
  if (review.findings.length === 0) return ok(new Jump('replied', state));
  if (review.chosen !== undefined) {
    if (review.moved !== true) return ok(new Jump('fix', state));
    const reason = 'the branch moved since the review';
    const found = problem(errors, 'error_flow_declined', { step: 'apply', reason });
    return ok(await halted(ports, context, state, movedText, found));
  }
  const first = !state.asked.includes('apply');
  const options = ApplyOption.options.map((option) => ({
    optionId: option,
    label: applyLabels[option],
  }));
  const question =
    'I posted my review. Which findings should I apply? Answer Apply all, Apply with the finding ids, or Skip.';
  const brief = briefOf(
    'Which findings should I apply?',
    `I reviewed pull request #${state.pull.number}`,
  );
  const comment = first ? applyComment : againComment;
  return ok(
    await ask(ports, context, state, {
      waitStep: 'apply',
      prompt: question,
      brief,
      options,
      comment,
    }),
  );
}

/**
 * One turn of a review's discussion, cut to the length a turn keeps.
 * @param from Who said it.
 * @param text What they said.
 * @returns The turn.
 */
function turn(from: 'person' | 'edgar', text: string): Posted['review']['turns'][number] {
  return { from, text: text.slice(0, 4000) };
}

/** What an answer to the question after a review asks for. */
type Choice =
  | { readonly kind: 'apply'; readonly ids: readonly string[]; readonly text?: string }
  | { readonly kind: 'skip' }
  | { readonly kind: 'unclear' }
  | { readonly kind: 'discuss'; readonly text: string };

/**
 * Reads finding ids from a line, each matched to a posted finding whatever its case.
 * @param line The line, such as "F1 F3" or "f1, f3".
 * @param ids The posted findings' ids.
 * @returns The matched ids, or nothing when a word names no finding.
 */
function idsIn(line: string, ids: readonly string[]): readonly string[] | undefined {
  const words = line.split(/[\s,]+/).filter((word) => word !== '');
  const matched = words.map((word) => ids.find((id) => id.toLowerCase() === word.toLowerCase()));
  const found = matched.filter((id) => id !== undefined);
  return words.length === 0 || found.length < words.length ? undefined : [...new Set(found)];
}

/**
 * Splits a text into its first line and the lines after it, trimmed.
 * @param text The text.
 * @returns The first line and the rest, the rest absent when empty.
 */
function firstLine(text: string): { readonly head: string; readonly rest?: string } {
  const [head = '', ...lines] = text.trim().split('\n');
  const rest = lines.join('\n').trim();
  return rest === '' ? { head: head.trim() } : { head: head.trim(), rest };
}

/**
 * Reads what an answer asks for: every finding, the findings an `Apply` names on its next line, or on its own line as `Apply F1 F3`, none, or a discussion; an `Apply` that names no posted finding is unclear.
 * @param answer The answer.
 * @param ids The posted findings' ids.
 * @returns The choice.
 */
function choiceOf(answer: z.infer<typeof ApplyAnswer>, ids: readonly string[]): Choice {
  const picked = answer.answer;
  switch (picked) {
    case 'apply_all':
      return { kind: 'apply', ids, ...(answer.text === undefined ? {} : { text: answer.text }) };
    case 'skip':
      return { kind: 'skip' };
    case 'apply': {
      const { head, rest } = firstLine(answer.text ?? '');
      const named = idsIn(head, ids);
      if (named === undefined) return { kind: 'unclear' };
      return { kind: 'apply', ids: named, ...(rest === undefined ? {} : { text: rest }) };
    }
    case 'discuss': {
      const text = answer.text ?? '';
      const { head, rest } = firstLine(text);
      const [word, ...after] = head.split(/\s+/);
      const named = word?.toLowerCase() === 'apply' ? idsIn(after.join(' '), ids) : undefined;
      if (named === undefined) return { kind: 'discuss', text };
      return { kind: 'apply', ids: named, ...(rest === undefined ? {} : { text: rest }) };
    }
    default:
      picked satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Counts one more exchange of the discussion; past the limit, says so on the pull request and ends the run declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The posted state.
 * @returns The state with the exchange counted, or the jump that ends the run.
 */
async function exchanged(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
): Promise<Posted | Jump<'ended', z.infer<typeof Halt>>> {
  const exchanges = state.review.exchanges + 1;
  if (exchanges <= exchangeLimit) return { ...state, review: { ...state.review, exchanges } };
  const reason = `the discussion reached ${exchangeLimit} exchanges`;
  const found = problem(errors, 'error_flow_declined', { step: 'apply', reason });
  return halted(ports, context, state, cappedText, found);
}

/**
 * Follows a person's answer to the question after a review: Apply all, Apply with ids, or Skip counts only from the pull request's author, so any other, and a web answer, which names nobody, is told so and asked again; an Apply whose ids match no finding is asked again too; words alone go to the reviewer, from anyone on the team. A refusal and a discussion each count toward the limit.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param answer The person's answer.
 * @returns The jump to the reviewer, the fix's head check, the question, the reply or the end, or the failure.
 */
export async function chosen(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof ApplyAnswer>,
): Promise<
  Result<
    Jump<'discuss' | 'noted' | 'offered' | 'replied' | 'ended', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'apply', Posted);
  if (!stored.ok) return stored;
  const state = stored.value;
  const choice = choiceOf(
    answer,
    state.review.findings.map((finding) => finding.id),
  );
  const author = answer.by !== undefined && answer.by === state.input.item.authorId;
  if (choice.kind === 'discuss' || !author || choice.kind === 'unclear') {
    const counted = await exchanged(ports, context, state);
    if (counted instanceof Jump) return ok(counted);
    const { review } = counted;
    if (choice.kind === 'discuss') {
      const turns = [...review.turns, turn('person', choice.text)];
      return ok(new Jump('discuss', { ...counted, review: { ...review, turns } }));
    }
    const said = author ? unclearText : authorOnlyText;
    await comment(ports, context, state, `refused-${review.exchanges}`, said, 'source');
    return ok(new Jump('offered', counted));
  }
  if (choice.kind === 'skip')
    return ok(new Jump('replied', { ...state, review: { ...state.review, chosen: [] } }));
  const text = choice.text === undefined ? {} : { text: choice.text };
  return ok(
    new Jump('noted', { ...state, review: { ...state.review, chosen: [...choice.ids], ...text } }),
  );
}

/**
 * Reads the reviewer's answer to a person: owes its reply on the pull request, escaped, keeps it as a turn, and hands the suggestions it changed on to be posted in their threads; a reply that does not match goes back to the reviewer once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the reply joins.
 * @param reply The reviewer's reply.
 * @returns The jump to the posting of the changed suggestions, the jump back to the reviewer, or the failure.
 */
export async function discussed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<Result<Jump<'noted' | 'discuss', Posted>, CallFailure>> {
  const stored = await carried(ports, context, 'discuss', Posted);
  if (!stored.ok) return stored;
  const read = reread('discuss', reply, DiscussAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  const { review } = state;
  const text = said.reply
    .split(/\n\s*\n/)
    .map(plain)
    .filter((paragraph) => paragraph !== '')
    .join('\n\n');
  const event = `discussed-${review.exchanges}`;
  await comment(ports, context, state, event, text || 'I have nothing to add.', 'source');
  const ids = new Set(review.findings.map((finding) => finding.id));
  const revised = said.revised.filter((entry) => ids.has(entry.id));
  const turns = [...review.turns, turn('edgar', said.reply)];
  return ok(new Jump('noted', { ...state, review: { ...review, turns, revised } }));
}

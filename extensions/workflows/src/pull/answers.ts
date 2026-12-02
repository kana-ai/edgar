import { ok, operationId, problem, type CallFailure, type Forge, type Result } from '@edgar/core';
import { answerWords, Jump, replyAnswer, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { forgeOf } from '../card/push';
import { ask } from '../card/questions';
import { comment, halted } from '../card/tracker';
import { briefOf, cutAtWord, plain, prose } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { carried, reread, type Reply } from '../shared/reply';
import { ApplyAnswer, ApplyOption, type Halt, upheldLimit } from '../shared/state';
import { catchUpLimit, exchangeLimit, Posted } from './state';
import { idsIn, plainAnswer, type PlainAnswer } from './words';

/** The answers the question after a review offers as buttons; applying some findings is written as `Apply F1 F3`, since a button carries no finding ids. */
const OfferedOption = ApplyOption.exclude(['apply']);

/** How each answer the question offers reads. */
const applyLabels = {
  apply_all: 'Apply all',
  skip: 'Skip',
} satisfies Record<z.infer<typeof OfferedOption>, string>;

/** The answers the question after a review offers, as a comment or the web app names them. */
const applyOptions = OfferedOption.options.map((option) => ({
  optionId: option,
  label: applyLabels[option],
}));

/** The question's comment the first time it is asked: how to answer, how to talk, and who approves. */
const applyComment = [
  'Which of my findings should I apply? Reply with one of these on the first line:',
  '',
  '- `Apply all` to apply every finding.',
  '- `Apply` and the finding ids, such as `Apply F1 F3`, to apply only those.',
  '- `Skip` to apply none.',
  '',
  "Or reply `fix it` or `skip` under a finding's note to apply or leave only that one.",
  '',
  'Ask me anything about a finding in a reply, and I will answer here. Only the author of this pull request or a workspace Admin can approve changes.',
  '',
  'If you commit a suggestion yourself with its "Commit suggestion" button, the branch moves: what you choose after it goes on top of the new commit, which this review does not read.',
].join('\n');

/** The question's comment each later time, after an answer or a reply. */
const againComment =
  'When you are ready, reply `Apply all`, `Apply` and the finding ids, or `Skip`.';

/** What the run says to an approval from someone other than the pull request's author or a workspace Admin. */
export const authorOnlyText =
  'Only the author of this pull request or a workspace Admin can approve these changes.';

/** What the run says to an approval from the web app or chat whose person's grant links no forge account, so it cannot be matched to the author. */
export const unlinkedText =
  "I can't tell this answer came from the author of this pull request, since the Edgar account that sent it is not linked to theirs here. If it is yours, reply here on the pull request, or ask an Edgar admin to link your account.";

/**
 * Why an approval from someone who may not be the author is refused: one that names a person is not the author's, and one that names nobody came from an account linked to none.
 * @param by Who answered, if the answer says.
 * @returns The text.
 */
function refusedText(by: string | undefined): string {
  return by === undefined ? unlinkedText : authorOnlyText;
}

/**
 * What the run says to an `Apply` whose ids it cannot match, with the ids it can.
 * @param findings The posted findings.
 * @returns The text.
 */
function unclearText(findings: Posted['review']['findings']): string {
  const ids = findings.map((finding) => finding.id).join(', ');
  return `I could not tell which findings to apply. Reply \`Apply\` and ids from my review: ${ids}.`;
}

/** Words after `Apply all` that take findings out of it, such as `Apply all but F2`. */
const narrowing = new Set(['but', 'except', 'not', 'without']);

/** What the run says when the discussion reached its limit. */
const cappedText = `We have gone back and forth ${exchangeLimit} times, so I am stopping here and pushing nothing. Ask me for a new review when you are ready.`;

/** What the run says when the branch moved again after the run caught up with it as often as it may. */
export const movedText = 'The branch moved since my review; ask me again to review the new head.';

/** What the run says when a review ends: a later answer reaches no run, so how to go on. */
export const doneText = 'This review is done: ask me for a new review to change more.';

/** A finding a fix round applied, with the commit that applied it, absent when there was nothing to change. */
type Landed = NonNullable<Posted['review']['done']>[number];

/**
 * Joins finding ids in plain words.
 * @param ids The ids.
 * @returns The ids, as "F1", "F1 and F2" or "F1, F2 and F3".
 */
export function listed(ids: readonly string[]): string {
  return ids.length < 2 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`;
}

/**
 * Says one sentence for each commit of the applied findings, in the order they were pushed.
 * @param done The applied findings.
 * @param said Words the sentence for the ids of one commit, absent for those with nothing to change.
 * @returns The sentences.
 */
function byCommit(
  done: readonly Landed[],
  said: (ids: readonly string[], commit: string | undefined) => string,
): readonly string[] {
  const commits = [...new Set(done.map((each) => each.commit))];
  return commits.map((commit) =>
    said(
      done.filter((each) => each.commit === commit).map((each) => each.id),
      commit?.slice(0, 7),
    ),
  );
}

/**
 * Says what the fix rounds applied and in which commit.
 * @param done The applied findings.
 * @returns The sentences, none when nothing was applied.
 */
export function appliedText(done: readonly Landed[]): readonly string[] {
  return byCommit(done, (ids, commit) =>
    commit === undefined
      ? `I found nothing to change for ${listed(ids)}.`
      : `I applied ${listed(ids)} in ${commit}.`,
  );
}

/**
 * Lists the findings no fix round applied yet, in the review's order.
 * @param review The posted review.
 * @returns Their ids.
 */
export function openIds(review: Posted['review']): readonly string[] {
  const done = new Set((review.done ?? []).map((each) => each.id));
  return review.findings.map((finding) => finding.id).filter((id) => !done.has(id));
}

/**
 * Lists the open findings the review still asks about: those it asks a person about, every finding on a review that asked before it fixed, that no fix round applied and the author did not leave.
 * @param review The posted review.
 * @returns Their ids.
 */
export function askIds(review: Posted['review']): readonly string[] {
  const left = new Set(review.left ?? []);
  const asked = new Set(review.asks ?? review.findings.map((finding) => finding.id));
  return openIds(review).filter((id) => asked.has(id) && !left.has(id));
}

/**
 * Says which findings are still open and how to apply or skip them, after what came before.
 * @param review The posted review.
 * @param lead The sentences before it.
 * @returns The comment.
 */
function openText(review: Posted['review'], lead: readonly string[]): string {
  const open = askIds(review);
  const only = open.length === 1 ? open[0] : undefined;
  const how =
    only === undefined
      ? `${listed(open)} are still open. Reply \`Apply all\` for all of them, \`Apply\` and the finding ids, or \`Skip\` to leave them open.`
      : `${only} is still open. Reply \`Apply ${only}\` to apply it, or \`Skip\` to leave it open.`;
  return [...lead, how].join(' ');
}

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
    .max(upheldLimit),
});

/**
 * Reads the pull request's head before a fix, to tell whether its branch moved since the review, or since the newest commit Edgar pushed to it, so only someone else's push counts.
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
  return pull.ok ? ok(pull.value.headSha !== (state.review.pushed ?? state.pull.head)) : pull;
}

/**
 * Tells whether the run catches up with a branch someone else pushed to: it moved, and the run has not caught up as often as it may.
 * @param review The review.
 * @returns True when it catches up rather than gives up.
 */
export function catchesUp(review: Posted['review']): boolean {
  return review.moved === true && (review.catchUps ?? 0) < catchUpLimit;
}

/**
 * Names the commit a review read and says the newer ones were not, once the run caught up with them.
 * @param state The posted state.
 * @returns The sentence, none when the run never caught up.
 */
export function unreadText(state: Posted): readonly string[] {
  const { reviewed } = state.review;
  if (reviewed === undefined) return [];
  return [
    `I reviewed ${reviewed.slice(0, 7)} and did not review the newer commits up to ${state.pull.head.slice(0, 7)}.`,
  ];
}

/**
 * Gives up the fix because of where the branch is: a review not posted yet goes on to be posted saying why, and otherwise the pull request is told why and the run ends declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The posted state.
 * @param why The step it stopped at, the reason the run ends with, and the sentence a person reads.
 * @returns The jump to the post, or the jump that ends the run.
 */
export async function givenUp(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
  why: { readonly step: string; readonly reason: string; readonly text: string },
): Promise<Jump<'threaded' | 'ended', Posted | z.infer<typeof Halt>>> {
  const { moved: _moved, ...review } = state.review;
  if (review.id === undefined)
    return new Jump('threaded', {
      ...state,
      review: { ...review, stopped: why.text.slice(0, 1000) },
    });
  const found = problem(errors, 'error_flow_declined', { step: why.step, reason: why.reason });
  const text = [why.text, ...unreadText(state)].join(' ');
  return halted(ports, context, state, text, found, 'source');
}

/**
 * Posts each suggestion the reviewer changed in a discussion into its note's thread, once per exchange; a finding with no note, a note someone deleted, and a forge that cannot reply in a thread get none.
 * @param forge The project's forge.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the calls.
 * @returns Nothing, or the failure.
 */
async function revisionsSent(
  forge: Forge,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  const { review } = state;
  const reply = forge.replyNote;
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
    if (!sent.ok && sent.error.kind !== 'not_found') return sent;
  }
  return ok(undefined);
}

/**
 * Tells whether an answer may approve changes: it names the pull request's author, or a workspace Admin, by the forge account a comment came from or the person's grant links.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read joins.
 * @param state The posted state.
 * @param by Who answered, if the answer says.
 * @returns True for the author or an Admin, or the failure to read the role.
 */
async function approver(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  by: string | undefined,
): Promise<Result<boolean, CallFailure>> {
  if (by === undefined) return ok(false);
  if (by === state.input.item.authorId) return ok(true);
  return ports.admin(context, by);
}

/** An Apply all, Apply with ids or Skip read from a comment, as the review keeps the author's choice, and the findings the author left. */
type Missed = Pick<Posted['review'], 'chosen' | 'text' | 'left'>;

/**
 * Reads what the pull request's author or a workspace Admin answered in the comments written since the comments were last read, oldest first; anyone else's comments are left.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param state The posted state.
 * @param signal Stops the read.
 * @returns Their choices, none when the forge cannot list comments, or the failure.
 */
async function answersSince(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<readonly Choice[], CallFailure>> {
  const { review } = state;
  if (review.read === undefined || forge.comments === undefined) return ok([]);
  const since = new Date(review.read);
  const listed = await forge.comments(state.project.repository, state.pull.number, since, signal);
  if (!listed.ok) return listed;
  const recent = listed.value.filter((comment) => Date.parse(comment.createdAt) > since.getTime());
  const allowed = new Set<string>();
  for (const id of new Set(recent.map((comment) => comment.author.id))) {
    const may = await approver(ports, context, state, id);
    if (!may.ok) return may;
    if (may.value) allowed.add(id);
  }
  return ok(
    recent
      .filter((comment) => allowed.has(comment.author.id))
      .flatMap((comment) => {
        const said = replyAnswer(comment.body, applyOptions);
        const thread = comment.replyTo === undefined ? {} : { thread: comment.replyTo };
        const answer = ApplyAnswer.safeParse({ ...said, by: comment.author.id, ...thread });
        return answer.success ? [choiceOf(answer.data, review.findings)] : [];
      }),
  );
}

/**
 * Lists finding ids in the order the review posted the findings, so the commit and the summary name F1 before F2 whatever order the author answered in.
 * @param findings The posted findings.
 * @param ids The ids to list.
 * @returns The ids among the findings, in their order.
 */
function inFindingOrder(
  findings: Posted['review']['findings'],
  ids: ReadonlySet<string>,
): string[] {
  return findings.map((finding) => finding.id).filter((id) => ids.has(id));
}

/**
 * Joins the author's answers into one choice: every finding an `Apply` under its note applied, the one that woke the run among them, together with the newest Apply all, Apply with ids or Skip in the conversation; a Skip counts only when no note was applied. Every finding the author left is kept left.
 * @param review The review, with the findings a reply under their notes applied.
 * @param choices The author's choices read since the last read, oldest first.
 * @returns The choice, nothing when there is none.
 */
function joined(review: Posted['review'], choices: readonly Choice[]): Missed {
  const leaves = choices.flatMap((choice) => (choice.kind === 'leave' ? choice.ids : []));
  const left = new Set([...(review.left ?? []), ...leaves]);
  const kept = leaves.length === 0 ? {} : { left: inFindingOrder(review.findings, left) };
  return { ...kept, ...choiceJoined(review, choices) };
}

/**
 * Joins the author's applies and skips into one choice, as `joined` says.
 * @param review The review, with the findings a reply under their notes applied.
 * @param choices The author's choices read since the last read, oldest first.
 * @returns The choice, nothing when there is none.
 */
function choiceJoined(review: Posted['review'], choices: readonly Choice[]): Missed {
  const woke = review.applied ?? [];
  const threads = choices.flatMap((choice) =>
    choice.kind === 'apply' && choice.threaded === true ? [choice] : [],
  );
  const last = choices
    .filter((choice) => choice.kind === 'skip' || (choice.kind === 'apply' && !choice.threaded))
    .at(-1);
  const applied = [...threads, ...(last?.kind === 'apply' ? [last] : [])];
  if (woke.length === 0 && applied.length === 0) return last?.kind === 'skip' ? { chosen: [] } : {};
  const ids = new Set([...woke, ...applied.flatMap((choice) => choice.ids)]);
  const chosen = inFindingOrder(review.findings, ids);
  const said = [...(woke.length === 0 ? [] : [review.text]), ...applied.map((each) => each.text)];
  const text = [...new Set(said.filter((each) => each !== undefined))].join('\n\n').slice(0, 4000);
  return text === '' ? { chosen } : { chosen, text };
}

/**
 * Reads the comments the pull request's author or a workspace Admin wrote since the comments were last read, for an Apply all, Apply with ids or Skip that came while no question waited, such as while the reviewer answered or a fix round ran, since only a waiting run is handed a comment, and for each `Apply` under a finding's note; the newest answer in the conversation counts, and every note applied counts with it. Other words in them, and anyone else's, are left: a person who wants an answer asks again.
 * shortcut: a comment written between this read and the question that follows it is handed to no run, and a reply under a note written after it waits for the next question; read again after the question is asked if that is ever seen.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param state The posted state.
 * @param signal Stops the read.
 * @returns The choice, nothing when there is none, or the failure.
 */
async function missedChoice(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Missed, CallFailure>> {
  if (state.review.chosen !== undefined) return ok({});
  const choices = await answersSince(ports, context, forge, state, signal);
  return choices.ok ? ok(joined(state.review, choices.value)) : choices;
}

/**
 * Posts each suggestion the reviewer changed in a discussion into its note's thread and keeps it on its finding, then reads whether the author chose while no question waited. Before a fix the author chose, it reads whether the branch moved since the review.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the calls.
 * @returns The state with the suggestions kept, the time the comments were read and any choice read from them, or the failure.
 */
export async function noted(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const read = ports.now().toISOString();
  const sent = await revisionsSent(forge.value, context, state, signal);
  if (!sent.ok) return sent;
  const missed = await missedChoice(ports, context, forge.value, state, signal);
  if (!missed.ok) return missed;
  const { applied: _applied, ...review } = state.review;
  const findings = review.findings.map((finding) => {
    const revision = review.revised.find((entry) => entry.id === finding.id);
    return revision === undefined ? finding : { ...finding, ...revision, id: finding.id };
  });
  const kept = { ...review, findings, revised: [], read, ...missed.value };
  if (kept.chosen === undefined || kept.chosen.length === 0) return ok({ ...state, review: kept });
  const moved = await headMoved(ports, state, signal);
  return moved.ok ? ok({ ...state, review: { ...kept, moved: moved.value } }) : moved;
}

/** What the question after a review asks, for the web app and the chat notice. */
const applyQuestion =
  'I posted my review. Which findings should I apply? Answer Apply all, Apply with the finding ids, or Skip.';

/** The choice the brief of the question after a review ends with. */
const applyBrief = 'Which findings should I apply?';

/** How many characters of a refusal's reason a brief keeps, so the reason and the choice fit in one brief. */
const reasonRoom = 200;

/**
 * Asks the question after a review: in full the first time, in one line after, and, once a fix round applied findings, as which findings are still open, after what was applied in which commit unless the review itself said so just before; the sentences given, such as why the last answer was refused, come first, in the comment and in the notice's text and brief, so the web app and chat say why too.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The posted state.
 * @param lead The sentences the comment starts with, if any.
 * @returns The state the question waits with.
 */
async function asked(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
  lead?: readonly string[],
): Promise<Posted> {
  const { review } = state;
  const first = !state.asked.includes('apply');
  const done = review.done ?? [];
  const said =
    done.length > 0
      ? openText(review, lead ?? (first ? [] : appliedText(done)))
      : lead === undefined
        ? undefined
        : [...lead, againComment].join(' ');
  const reason = lead?.join(' ');
  const why = reason === undefined ? [] : [reason, `${cutAtWord(reason, reasonRoom)}…`];
  const question = [reason, applyQuestion].filter((part) => part !== undefined).join(' ');
  const brief = briefOf(applyBrief, ...why, `I reviewed pull request #${state.pull.number}`);
  return ask(ports, context, state, {
    waitStep: 'apply',
    prompt: question,
    brief,
    options: applyOptions,
    comment: said ?? (first ? applyComment : againComment),
  });
}

/**
 * Follows the author's choice, or the review's own plan to fix: a Skip goes to the reply, findings an earlier round applied are told so and the question is asked again, counted as an exchange, and the rest go to the fix, after the run caught up with a branch that moved; one that moved more often than the run catches up is given up.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The posted state.
 * @param chosen The ids the author chose.
 * @returns The state the question waits with, or the jump.
 */
async function followed(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
  chosen: readonly string[],
): Promise<
  | Posted
  | Jump<'replied' | 'catch-up' | 'fix' | 'ended' | 'threaded', Posted | z.infer<typeof Halt>>
> {
  if (chosen.length === 0) return new Jump('replied', state);
  const done = state.review.done ?? [];
  const fresh = chosen.filter((id) => !done.some((each) => each.id === id));
  if (fresh.length === 0) {
    const counted = await exchanged(ports, context, state);
    if (counted instanceof Jump) return counted;
    const { chosen: _chosen, text: _text, ...review } = counted.review;
    const again = byCommit(
      done.filter((each) => chosen.includes(each.id)),
      (ids, commit) =>
        `${listed(ids)} ${ids.length === 1 ? 'is' : 'are'} already applied${commit === undefined ? ', with nothing to change' : ` in ${commit}`}.`,
    );
    return asked(ports, context, { ...counted, review }, again);
  }
  const next = { ...state, review: { ...state.review, chosen: fresh } };
  if (state.review.moved !== true) return new Jump('fix', next);
  if (catchesUp(state.review)) return new Jump('catch-up', next);
  const reason = 'the branch moved since the review';
  return givenUp(ports, context, next, { step: 'apply', reason, text: movedText });
}

/**
 * Goes on after the review, a discussion or a fix round: a review with no finding goes to the reply, a choice the author made is followed, and otherwise the question is asked, starting with why the last answer was refused, so a refusal and the question are one comment.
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
  Result<
    | Posted
    | Jump<'replied' | 'catch-up' | 'fix' | 'ended' | 'threaded', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const { said, ...review } = state.review;
  const next = { ...state, review };
  if (review.findings.length === 0) return ok(new Jump('replied', next));
  if (review.chosen !== undefined) return ok(await followed(ports, context, next, review.chosen));
  if (askIds(review).length === 0)
    return ok(new Jump('replied', { ...next, review: { ...review, chosen: [] } }));
  return ok(await asked(ports, context, next, said === undefined ? undefined : [said]));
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

/** What an answer to the question after a review asks for; an apply `threaded` came as a reply under its finding's note, and a leave keeps the findings it names open without asking about them again. */
type Choice =
  | {
      readonly kind: 'apply';
      readonly ids: readonly string[];
      readonly text?: string;
      readonly threaded?: boolean;
    }
  | { readonly kind: 'skip' }
  | { readonly kind: 'leave'; readonly ids: readonly string[] }
  | { readonly kind: 'unclear' }
  | { readonly kind: 'discuss'; readonly text: string };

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
 * Reads the first line of a reply that starts with `Apply`: `Apply all` with any words after it but one that takes findings out, such as `Apply all, thanks`, applies every finding; `Apply` and ids, with `and` or `&` between them, applies those; any other `Apply` is unclear.
 * @param words The first line, as `answerWords` folds it.
 * @param ids The posted findings' ids.
 * @param rest The lines after it.
 * @returns The choice.
 */
function applyChoice(words: string, ids: readonly string[], rest: string | undefined): Choice {
  const text = rest === undefined ? {} : { text: rest };
  const all = answerWords(applyLabels.apply_all);
  if (words === all || words.startsWith(`${all} `)) {
    const after = words.slice(all.length).split(' ');
    const narrowed = after.some((word) => narrowing.has(word) || idsIn(word, ids) !== undefined);
    return narrowed ? { kind: 'unclear' } : { kind: 'apply', ids, ...text };
  }
  const named = idsIn(words.slice('apply'.length), ids);
  return named === undefined ? { kind: 'unclear' } : { kind: 'apply', ids: named, ...text };
}

/**
 * Reads a plain-words answer in the conversation: an approval alone applies every finding, with the lines after it as the author's words, and `only` with ids applies those; a leave alone applies none, and `not` or `skip` with ids leaves those.
 * @param said The plain-words answer.
 * @param ids The posted findings' ids.
 * @param rest The lines after the first.
 * @returns The choice.
 */
function plainChoice(said: PlainAnswer, ids: readonly string[], rest: string | undefined): Choice {
  if (said.kind === 'leave')
    return said.ids === undefined ? { kind: 'skip' } : { kind: 'leave', ids: said.ids };
  return { kind: 'apply', ids: said.ids ?? ids, ...(rest === undefined ? {} : { text: rest }) };
}

/**
 * Reads what an answer in the conversation asks for: every finding, the findings an `Apply` names on its next line, or on its own line as `Apply F1 F3`, none, plain words such as `fix it`, `skip` or `not F2`, or a discussion; @handles and marks are read past, as the engine reads an answer, so `@edgar Apply: F1.` names F1; an `Apply` that names no posted finding is unclear.
 * @param answer The answer.
 * @param findings The posted findings.
 * @returns The choice.
 */
function conversationChoice(
  answer: z.infer<typeof ApplyAnswer>,
  findings: Posted['review']['findings'],
): Choice {
  const ids = findings.map((finding) => finding.id);
  const { head, rest } = firstLine(answer.text ?? '');
  const picked = answer.answer;
  switch (picked) {
    case 'apply_all':
      return { kind: 'apply', ids, ...(answer.text === undefined ? {} : { text: answer.text }) };
    case 'skip':
      return { kind: 'skip' };
    case 'apply':
      return applyChoice(`apply ${answerWords(head)}`, ids, rest);
    case 'discuss': {
      const said = plainAnswer(head, ids);
      if (said !== undefined) return plainChoice(said, ids, rest);
      const words = answerWords(head);
      if (words.split(' ')[0] !== 'apply') return { kind: 'discuss', text: answer.text ?? '' };
      return applyChoice(words, ids, rest);
    }
    default:
      picked satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Reads what an answer asks for. A reply under a finding's note whose first line approves alone, such as `Apply`, `fix it` or `yes`, applies that finding alone, with the lines after it as the author's words, and one that leaves alone, such as `Skip`, `no` or `leave it`, leaves that finding; one that reads as an answer in the conversation, such as `Apply all` or `Apply F2 F3`, is read as that answer; anything else is a discussion about the finding. A reply under any other note is read as a comment.
 * @param answer The answer.
 * @param findings The posted findings, with their notes.
 * @returns The choice.
 */
function choiceOf(
  answer: z.infer<typeof ApplyAnswer>,
  findings: Posted['review']['findings'],
): Choice {
  const noted = findings.find((each) => answer.thread !== undefined && each.note === answer.thread);
  const { head, rest } = firstLine(answer.text ?? '');
  const ids = findings.map((finding) => finding.id);
  const said = answer.answer === 'discuss' ? plainAnswer(head, ids) : undefined;
  const bare = said?.ids === undefined ? said?.kind : undefined;
  if (noted !== undefined && (answer.answer === 'skip' || bare === 'leave'))
    return { kind: 'leave', ids: [noted.id] };
  if (noted !== undefined && (answer.answer === 'apply' || bare === 'approve')) {
    const words = bare === undefined ? answer.text : rest;
    return {
      kind: 'apply',
      ids: [noted.id],
      threaded: true,
      ...(words === undefined ? {} : { text: words }),
    };
  }
  const choice = conversationChoice(answer, findings);
  if (noted === undefined || choice.kind !== 'discuss') return choice;
  return { kind: 'discuss', text: `About ${noted.id}: ${choice.text}` };
}

/**
 * Keeps the findings the author left open, so no question asks about them again; once none is left to ask about, goes to the reply as a Skip would.
 * @param state The posted state.
 * @param ids The findings the author left.
 * @returns The jump to the read of the comments before the next question, or to the reply.
 */
function leftOut(state: Posted, ids: readonly string[]): Jump<'noted' | 'replied', Posted> {
  const left = inFindingOrder(
    state.review.findings,
    new Set([...(state.review.left ?? []), ...ids]),
  );
  const review = { ...state.review, left };
  if (askIds(review).length > 0) return new Jump('noted', { ...state, review });
  return new Jump('replied', { ...state, review: { ...review, chosen: [] } });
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
  return halted(ports, context, state, cappedText, found, 'source');
}

/**
 * Follows a person's answer to the question after a review: Apply all, Apply with ids, or Skip counts only from the pull request's author or a workspace Admin, including a web or chat answer whose person's grant links their forge account, so any other is told so, and a web answer that names nobody is told its account is not linked; an Apply whose ids match no finding is told the ids that do. The reason goes at the start of the next question, so it is one comment. Either way the comments are read again before the question is asked again, so an answer the author wrote in the same moment, which the engine hands to no run once this one woke the wait, still counts. Words alone go to the reviewer, from anyone on the team. An `Apply` under a finding's note is kept as applied, so the next read joins it with the author's other answers. A refusal and a discussion each count toward the limit.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param answer The person's answer, or null once the question closed unanswered, which goes to the reply with what it asked still open.
 * @returns The jump to the reviewer, the read of the comments before the fix or the question, the reply or the end, or the failure.
 */
export async function chosen(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof ApplyAnswer> | null,
): Promise<
  Result<
    Jump<'discuss' | 'noted' | 'replied' | 'ended', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'apply', Posted);
  if (!stored.ok) return stored;
  const state = stored.value;
  if (answer === null)
    return ok(
      new Jump('replied', { ...state, review: { ...state.review, chosen: [], lapsed: true } }),
    );
  const choice = choiceOf(answer, state.review.findings);
  const allowed = await approver(ports, context, state, answer.by);
  if (!allowed.ok) return allowed;
  const author = allowed.value;
  if (choice.kind === 'discuss' || !author || choice.kind === 'unclear') {
    const counted = await exchanged(ports, context, state);
    if (counted instanceof Jump) return ok(counted);
    const { review } = counted;
    if (choice.kind === 'discuss') {
      const turns = [...review.turns, turn('person', choice.text)];
      return ok(new Jump('discuss', { ...counted, review: { ...review, turns } }));
    }
    const said = author ? unclearText(review.findings) : refusedText(answer.by);
    return ok(new Jump('noted', { ...counted, review: { ...review, said } }));
  }
  if (choice.kind === 'skip')
    return ok(new Jump('replied', { ...state, review: { ...state.review, chosen: [] } }));
  if (choice.kind === 'leave') return ok(leftOut(state, choice.ids));
  const text = choice.text === undefined ? {} : { text: choice.text };
  const listed = inFindingOrder(state.review.findings, new Set(choice.ids));
  const ids = choice.threaded === true ? { applied: listed } : { chosen: listed };
  return ok(new Jump('noted', { ...state, review: { ...state.review, ...ids, ...text } }));
}

/**
 * Puts code in a fence longer than every run of backticks inside it, so the code cannot close the fence early, as a forge fences a suggestion.
 * @param code The code.
 * @returns The fenced block.
 */
function fenced(code: string): string {
  const longest = (code.match(/`+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code === '' || code.endsWith('\n') ? code : `${code}\n`}${fence}`;
}

/**
 * Shows a suggestion the reviewer changed for a finding with no note, which has no thread to go in: why, escaped, then the code, fenced.
 * shortcut: the reply holds every such suggestion in full, so one past the forge's comment limit is refused; cut them if a reviewer ever revises that much at once.
 * @param revision The changed suggestion.
 * @returns The text.
 */
function suggestionText(revision: {
  readonly id: string;
  readonly suggestion: string;
  readonly why: string;
}): string {
  return `Here is a new suggestion for ${revision.id}. ${plain(revision.why)}\n\n${fenced(revision.suggestion)}`;
}

/**
 * Reads the reviewer's answer to a person: owes its reply on the pull request, escaped, with each suggestion it changed for a finding with no note in a code block after it, keeps it as a turn, and hands the suggestions it changed on to be posted in their threads; a reply that does not match goes back to the reviewer once.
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
  const ids = new Set(review.findings.map((finding) => finding.id));
  const revised = said.revised.filter((entry) => ids.has(entry.id));
  const unnoted = revised.filter(
    (entry) => review.findings.find((finding) => finding.id === entry.id)?.note === undefined,
  );
  const shown = [text || 'I have nothing to add.', ...unnoted.map(suggestionText)];
  const event = `discussed-${review.exchanges}`;
  await comment(ports, context, state, event, shown.join('\n\n'), 'source');
  const turns = [...review.turns, turn('edgar', said.reply)];
  return ok(new Jump('noted', { ...state, review: { ...review, turns, revised } }));
}

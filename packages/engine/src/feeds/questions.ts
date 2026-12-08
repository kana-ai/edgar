import { runId, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { budgetSignal } from '../steps/budget';
import { pullSignal, sendSignal } from '../store/signals';
import { filedCard, startedBy } from './family';
import { fedBy } from './moves';
import type { CommentFeed, CommentOptions } from './intake';
import { threadInput } from './runs';
import { clipUnits, longestInstruction } from './text';

/** The answers a question offers, as its row keeps them. */
const QuestionOptions = z.array(z.object({ optionId: z.string(), label: z.string() }));

/** A run waiting on a person's answer, with the signal its wait takes, the step that asks, which is the question's id, and the answers it offers; none means any text answers it. */
interface Asking {
  readonly id: string;
  readonly signal: string;
  readonly questionId: string;
  readonly options: z.infer<typeof QuestionOptions>;
}

/**
 * Folds a name for matching: lower case, an underscore read as a space, and every mark other than letters and digits dropped.
 * @param text The text.
 * @returns The folded words.
 */
function folded(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('_', ' ')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Reads a reply's line as an answer reads it: each @handle dropped, then folded, so `@edgar Apply: F1.` reads as `apply f1`.
 * @param line The line.
 * @returns The folded words.
 */
export function answerWords(line: string): string {
  return folded(line.replaceAll(/(^|\s)@[\w.-]+/g, ' '));
}

/**
 * Reads a reply to a question with answers as the web app sends an answer, dropping the lines it quotes: when its first line names one of the answers by its label or its id, with any @handle, case and marks aside, that answer, with the lines after it as the person's instruction; otherwise the whole reply as an instruction, which the waiting step takes or refuses.
 * @param body The reply's text.
 * @param options The answers the question offers.
 * @returns The answer and instruction, or undefined for a reply that only quotes.
 */
export function replyAnswer(
  body: string,
  options: z.infer<typeof QuestionOptions>,
): { readonly answer?: string; readonly text?: string } | undefined {
  const lines = body.split('\n').filter((line) => !line.trim().startsWith('>'));
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return undefined;
  const words = answerWords(lines[first] ?? '');
  const picked = options.find((option) =>
    [option.label, option.optionId].some((name) => folded(name) === words),
  );
  const rest = clipUnits(
    lines
      .slice(picked === undefined ? first : first + 1)
      .join('\n')
      .trim(),
    longestInstruction,
  );
  if (picked === undefined) return { text: rest };
  return rest === '' ? { answer: picked.optionId } : { answer: picked.optionId, text: rest };
}

/**
 * Finds the run whose open question a comment answers, with the answers that question offers: in the feed's project, waiting on a person at a question, never on its budget, which only the budget's own answer settles, and either about the card the comment is on (started from it, a revise run of this feed whose card it is, or a run whose card Edgar filed and the comment is on) or owning the pull request it is on.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @returns The newest such run, or undefined.
 */
export async function askingRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
): Promise<Asking | undefined> {
  const row = await open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .leftJoin('questions', (join) =>
      join
        .onRef('questions.run_id', '=', 'runs.id')
        .onRef('questions.wait_step', '=', 'steps.name'),
    )
    .select(['runs.id', 'runs.wait_signal', 'steps.id as questionId', 'questions.options'])
    .where(fedBy('runs', feed.project_id))
    .where('runs.status', '=', 'waiting')
    .where('runs.waiting_on', '=', 'person')
    .where('runs.wait_signal', '<>', budgetSignal)
    .where('steps.status', 'in', ['waiting', 'running'])
    .where((where) =>
      where.or([
        where.and([
          where('runs.ticket', '=', comment.on),
          where.or([
            startedBy('runs.trigger_key', `${feed.extension}:${comment.on}`),
            sql<boolean>`runs.settings->>'feed' = ${feed.name}`,
          ]),
        ]),
        filedCard(feed.mount ?? feed.extension, comment.on),
        sql<boolean>`exists (select 1 from steps p where p.run_id = runs.id and p.output->'pull'->>'url' = ${comment.onUrl})`,
      ]),
    )
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc')
    .orderBy('questions.asked_at', 'desc')
    .executeTakeFirst();
  const options = QuestionOptions.safeParse(row?.options ?? []);
  return row === undefined || row.wait_signal === null || !options.success
    ? undefined
    : { id: row.id, signal: row.wait_signal, questionId: row.questionId, options: options.data };
}

/**
 * Answers a run's open question with a team member's comment: a signal on its wait signal under the same dedupe key the web app's answer uses, so the first answer from anywhere wins and a later one changes nothing. A question asked while its run still watches its pull request, as about a held draft, takes only a reply that names one of its answers; any other reply is left to revise the pull request. A question with answers takes the reply as the web app sends an answer, `{answer, text}`, `{answer}` or `{text}`, with `by`, the comment author's id, so a wait can tell who answered, and `thread`, the id of the comment a reply in a thread answers, so a wait can tell which thread it came from, and the waiting step refuses one it cannot read, which frees the key for the next reply; a question with none takes the comment.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param asking The waiting run.
 * @param comment The comment.
 * @param options The release.
 * @returns The run, signalled, or undefined for a reply that only quotes or that a question about a pull request leaves to its revision.
 */
export async function answerQuestion(
  open: DatabaseTransaction,
  feed: CommentFeed,
  asking: Asking,
  comment: FeedComment,
  options: CommentOptions,
): Promise<RunId | undefined> {
  const id = runId.parse(asking.id);
  const answer =
    asking.options.length === 0 ? undefined : replyAnswer(comment.body, asking.options);
  if (asking.options.length > 0 && answer === undefined) return undefined;
  if (asking.signal === pullSignal && answer?.answer === undefined) return undefined;
  const sent = await sendSignal(open, {
    runId: id,
    name: asking.signal,
    dedupeKey: `question:${asking.questionId}`,
    payload:
      answer === undefined
        ? threadInput(feed, comment, 'team', { questionId: asking.questionId, runId: asking.id })
        : {
            ...answer,
            by: comment.author.id,
            ...(comment.replyTo === undefined ? {} : { thread: comment.replyTo }),
          },
    sender: { kind: 'feeder', id: feed.name },
    release: options.release,
    ...(comment.author.email === undefined
      ? {}
      : { answeredBy: comment.author.email, answer: comment.body }),
  });
  if (!sent.ok) throw new Error(`run ${id} vanished inside the transaction that read it`);
  return id;
}

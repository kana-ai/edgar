import type { Client, Outcome } from '@edgar/contracts';
import type { Question, RunSummary } from '@edgar/ui/screens';
import { questionOf } from '#web/library/rules/decide';
import { valueOf } from '#web/library/rules/outcome';
import { summaryOf } from '#web/library/rules/summary';

/** The answer page: the question, the run beside it, and the questions before and after it. */
export type AnswerLoad = {
  readonly questionId: string;
  readonly question: Question;
  readonly summary: RunSummary;
  readonly previous: string | undefined;
  readonly next: string | undefined;
};

/**
 * Reads the question a run asks, with its place among the runs waiting on a question.
 * @param client The client for this request.
 * @param runId The run from the address.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The page, undefined when the run is missing or asks nothing, or the server's refusal.
 */
export async function loadAnswer(
  client: Client,
  runId: string,
  now: Date,
  zone: string,
): Promise<Outcome<AnswerLoad | undefined>> {
  const detail = await client.call('runsGet', { runId });
  if (!detail.ok) {
    const missing = detail.error.code === 'not_found' || detail.error.code === 'invalid_input';
    return missing ? { ok: true, value: undefined } : detail;
  }
  if (detail.value.question === null) return { ok: true, value: undefined };
  const asked = detail.value.question;
  const [timeline, waiting] = await Promise.all([
    client.call('runsTimeline', { runId }),
    client.call('runsList', { state: 'waiting', limit: 200 }),
  ]);
  const others = waiting.ok
    ? waiting.value.runs.filter((run) => run.needs === 'question').map((run) => run.runId)
    : [];
  const queue = others.includes(runId) ? others : [runId, ...others];
  const index = queue.indexOf(runId);
  const value: AnswerLoad = {
    questionId: asked.questionId,
    question: questionOf(detail.value, asked, { index: index + 1, total: queue.length }),
    summary: summaryOf(detail.value, valueOf(timeline), now, zone),
    previous: queue[index - 1],
    next: queue[index + 1],
  };
  return { ok: true, value };
}

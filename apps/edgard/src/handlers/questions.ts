import { AskedQuestion } from '@edgar/contracts';
import { ok, type Problem, type Result } from '@edgar/core';
import { parseRow, read, type Database } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';

const Options = z.array(z.object({ optionId: z.string(), label: z.string() }));

const Said = z.object({ answer: z.string().optional(), text: z.string().optional() });

const shownLimit = 50;

/**
 * Says an answer in the person's words: the label of the option they chose, then their text, either alone when only one came.
 * @param options The options the question offered, as the questions table keeps them.
 * @param payload The answer signal's payload.
 * @returns The words, or undefined when the answer holds neither a known option nor text.
 */
export function answerText(options: unknown, payload: unknown): string | undefined {
  const said = Said.safeParse(payload);
  if (!said.success) return undefined;
  const offered = Options.safeParse(options);
  const label = offered.success
    ? offered.data.find((option) => option.optionId === said.data.answer)?.label
    : undefined;
  const words = [label, said.data.text?.trim()].filter(
    (part): part is string => part !== undefined && part !== '',
  );
  return words.length === 0 ? undefined : words.join(': ').slice(0, 4000);
}

/**
 * Reads every question a run asked, one per step that asked, oldest first, with the answer that step got once one came; a question asked again at the same step shows as last asked.
 * @param database The typed database.
 * @param runId The run's id.
 * @returns At most the latest fifty questions, or the problem.
 */
export async function askedQuestions(
  database: Database,
  runId: string,
): Promise<Result<z.output<typeof AskedQuestion>[], Problem>> {
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .innerJoin('questions', (join) =>
        join
          .onRef('questions.run_id', '=', 'steps.run_id')
          .onRef('questions.wait_step', '=', 'steps.name'),
      )
      .leftJoin('signals', (join) =>
        join
          .onRef('signals.run_id', '=', 'steps.run_id')
          .on(sql<boolean>`signals.dedupe_key = 'question:' || steps.id::text`),
      )
      .distinctOn('steps.id')
      .select(['steps.id as stepId', 'steps.seq', 'questions.prompt', 'questions.options'])
      .select(['questions.asked_at', 'signals.payload', 'signals.created_at as answered_at'])
      .where('steps.run_id', '=', runId)
      .orderBy('steps.id')
      .orderBy('questions.asked_at', 'desc')
      .execute(),
  );
  if (!rows.ok) return rows;
  const asked: z.output<typeof AskedQuestion>[] = [];
  for (const row of rows.value.toSorted((a, b) => a.seq - b.seq).slice(-shownLimit)) {
    const text =
      row.answered_at === null ? undefined : answerText(row.options, row.payload ?? null);
    const parsed = parseRow(AskedQuestion, 'questions', runId, {
      stepId: row.stepId,
      prompt: row.prompt,
      askedAt: row.asked_at.toISOString(),
      ...(text === undefined || row.answered_at === null
        ? {}
        : { answer: { text, at: row.answered_at.toISOString() } }),
    });
    if (!parsed.ok) return parsed;
    asked.push(parsed.value);
  }
  return ok(asked);
}

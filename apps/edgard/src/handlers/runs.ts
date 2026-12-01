import { OpenQuestion, type OutputOf } from '@edgar/contracts';
import { ok, type Problem, type Result } from '@edgar/core';
import { parseRow, read, runRow, type CorruptRow, type Database } from '@edgar/database';
import { deploySignal, pullSignal, watchTroubleSignal } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Handler } from '../http/pipeline';
import { decodeCursor, encodeCursor } from './cursor';
import { liveProjects, seesCosts, visibleProjects, type Visible } from './projects';
import { budgetOpenQuestion, budgetQuestion } from './budget';
import { askedQuestions } from './questions';
import { conditionsOf, type Counted, countsOf, noCounts } from './filters';
import { named, type NamingDependencies, type Titles } from './format';
import { factsOf } from './lookup';
import { findRun, type RunDependencies, type RunRecord } from './record';
import { listItem, runDetail } from './view';

/**
 * Parses run rows, stopping at the first that does not match.
 * @param rows The rows a query returned.
 * @returns The parsed runs, or the corrupt row.
 */
function parseRuns(rows: readonly { readonly id: string }[]): Result<RunRecord[], CorruptRow> {
  const runs: RunRecord[] = [];
  for (const row of rows) {
    const parsed = parseRow(runRow, 'runs', row.id, row);
    if (!parsed.ok) return parsed;
    runs.push(parsed.value);
  }
  return ok(runs);
}

/**
 * Builds the run list: newest first by creation time then id, filtered by state, Home group, starter (`me` or a member's email), project, ticket, the card's owner by name, repository and creation time, in visible projects only; a starter by email only narrows runs the caller can already see. A run a Chat message started answers in Chat and is never listed. A run records its repository only in a forge ticket such as `owner/name#12`, so the repository filter matches those tickets. The cursor is the creation time and id of the last run of the page before (see `encodeCursor`), and `offset` skips runs after it; one more row than the limit is read to know whether a next page exists. The page counts every run it matches, and what each tab matches without the state and group asked for. The local principal started no run, so `startedBy: 'me'` lists none for it.
 * @param dependencies The database and the titles of the mounted extensions.
 * @returns The handler.
 */
export function createRunsList(
  dependencies: RunDependencies & NamingDependencies,
): Handler<'runsList'> {
  const { database, titles } = dependencies;
  return async (input, context) => {
    const after = input.cursor === undefined ? ok(undefined) : decodeCursor(input.cursor);
    if (!after.ok) return after;
    const [visible, live] = await Promise.all([
      visibleProjects(database, context.scope),
      liveProjects(database, context.scope),
    ]);
    if (!visible.ok) return visible;
    if (!live.ok) return live;
    const offered = projectsOf(live.value);
    const projects = [...visible.value]
      .filter(([, slug]) => input.project === undefined || input.project === slug)
      .map(([id]) => id);
    const { principal } = context.scope;
    const member = principal.kind === 'member' ? principal.member : null;
    if (projects.length === 0 || (input.startedBy === 'me' && member === null))
      return ok({ runs: [], nextCursor: null, ...noCounts, projects: offered });
    const filter = {
      input,
      projects,
      after: after.value,
      member: input.startedBy === 'me' ? (member ?? undefined) : undefined,
    };
    const [rows, counted] = await Promise.all([
      read(database, (reader) =>
        reader
          .selectFrom('runs')
          .selectAll()
          .where((where) => where.and(conditionsOf(where, filter)))
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc')
          .limit(input.limit + 1)
          .offset(input.offset ?? 0)
          .execute(),
      ),
      countsOf(database, filter),
    ]);
    if (!rows.ok) return rows;
    if (!counted.ok) return counted;
    const page = { limit: input.limit, costs: seesCosts(context.scope), projects: offered, titles };
    return pageOf(database, rows.value, page, visible.value, counted.value);
  };
}

/**
 * Turns the rows of one list query into a page and its next cursor.
 * @param database The typed database.
 * @param rows The rows, one more than the limit when a next page exists.
 * @param page The page size, whether the reader may see costs, the projects a filter may offer and the extensions' titles.
 * @param visible The visible projects.
 * @param counted What the query and each tab match.
 * @returns The page, or the problem.
 */
async function pageOf(
  database: Database,
  rows: readonly { readonly id: string }[],
  page: {
    readonly limit: number;
    readonly costs: boolean;
    readonly projects: string[];
    readonly titles: Titles;
  },
  visible: Visible,
  counted: Counted,
): Promise<Result<OutputOf<'runsList'>, Problem>> {
  const runs = parseRuns(rows);
  if (!runs.ok) return runs;
  const { limit } = page;
  const shown = runs.value.slice(0, limit);
  const facts = await factsOf(database, shown, visible);
  if (!facts.ok) return facts;
  const now = new Date();
  const last = shown.at(-1);
  const more = runs.value.length > limit && last !== undefined;
  return ok({
    runs: facts.value.map((fact) => named(listItem(fact, now, page.costs), page.titles)),
    nextCursor: more ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
    ...counted,
    projects: page.projects,
  });
}

/**
 * Names the projects a filter may offer: every live visible one, sorted, at most a page of them. An archived project, one no longer in the workspace such as the demo project, keeps its runs readable but is not offered.
 * @param visible The live visible projects.
 * @returns Their slugs.
 */
function projectsOf(visible: Visible): string[] {
  return [...visible.values()].toSorted().slice(0, 200);
}

/**
 * Reads the open question of a run: the newest one asked for the step it waits at, keyed by that step, which is what an answer names; a run stopped at its budget asks whether to continue with more money or stop.
 * @param database The typed database.
 * @param runId The run's id.
 * @returns The question, null when the run waits at no step with a question, or the problem.
 */
export async function openQuestion(
  database: Database,
  runId: string,
): Promise<Result<z.output<typeof OpenQuestion> | null, Problem>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .innerJoin('questions', (join) =>
        join
          .onRef('questions.run_id', '=', 'steps.run_id')
          .onRef('questions.wait_step', '=', 'steps.name'),
      )
      .select(['steps.id as questionId', 'questions.prompt', 'questions.options'])
      .select('questions.recommendation')
      .where('steps.run_id', '=', runId)
      .where('steps.status', '=', 'waiting')
      .orderBy('questions.asked_at', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  if (row.value !== undefined) return parseRow(OpenQuestion, 'questions', runId, row.value);
  const budget = await budgetQuestion(database, runId);
  if (!budget.ok) return budget;
  return ok(budget.value === undefined ? null : budgetOpenQuestion(budget.value));
}

/** The watch behind each signal a run can wait on while a watch checks it. */
const watches: Readonly<Record<string, 'pull' | 'deploy'>> = {
  [pullSignal]: 'pull',
  [deploySignal]: 'deploy',
};

/** The reason a watch kept on a run, as it stores it. */
const KeptReason = z.object({
  watch: z.enum(['pull', 'deploy']),
  stage: z.string().max(40),
  code: z.string().max(80).optional(),
});

/**
 * Reads why the watch a run waits on cannot check it: the newest reason that watch kept on the run and has not cleared since, while the run still waits on it.
 * @param database The typed database.
 * @param run The run.
 * @returns The reason, undefined when there is none or the run waits on nothing a watch checks, or the database failure.
 */
async function waitProblemOf(
  database: Database,
  run: RunRecord,
): Promise<Result<OutputOf<'runsGet'>['waitProblem'], Problem>> {
  const watch = run.status === 'waiting' ? watches[run.wait_signal ?? ''] : undefined;
  if (watch === undefined) return ok(undefined);
  const row = await read(database, (reader) =>
    reader
      .selectFrom('signals')
      .select(['payload', 'created_at'])
      .where('run_id', '=', run.id)
      .where('name', '=', watchTroubleSignal)
      .where(sql<boolean>`payload ->> 'watch' = ${watch} AND NOT payload ? 'cleared'`)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  const kept = KeptReason.safeParse(row.value?.payload);
  if (row.value === undefined || !kept.success) return ok(undefined);
  return ok({ ...kept.data, at: row.value.created_at.toISOString() });
}

/**
 * Builds the handler that reads one run with its header facts, its open question and every question it asked.
 * @param dependencies The database and the titles of the mounted extensions.
 * @returns The handler.
 */
export function createRunsGet(
  dependencies: RunDependencies & NamingDependencies,
): Handler<'runsGet'> {
  const { database, titles } = dependencies;
  return async (input, context) => {
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    const visible = new Map([[found.value.run.project_id, found.value.project]]);
    const facts = await factsOf(database, [found.value.run], visible);
    if (!facts.ok) return facts;
    const fact = facts.value[0];
    if (fact === undefined) throw new Error('facts lost the run they were built for');
    const question = await openQuestion(database, found.value.run.id);
    if (!question.ok) return question;
    const waiting = await waitProblemOf(database, found.value.run);
    if (!waiting.ok) return waiting;
    const asked = await askedQuestions(database, found.value.run.id);
    if (!asked.ok) return asked;
    const detail = named(
      runDetail(fact, new Date(), seesCosts(context.scope), question.value),
      titles,
    );
    return ok({
      ...detail,
      ...(waiting.value === undefined ? {} : { waitProblem: waiting.value }),
      ...(asked.value.length === 0 ? {} : { asked: asked.value }),
    });
  };
}

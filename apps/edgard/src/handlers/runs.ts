import type { Scope } from '@edgar/access';
import {
  OpenQuestion,
  WebLink,
  type OutputOf,
  type RunListItem,
  type RunOutcome,
} from '@edgar/contracts';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import {
  parseRow,
  read,
  runRow,
  type CorruptRow,
  type Database,
  type DatabaseFailure,
  type JsonValue,
  type stepStatuses,
  type Tables,
} from '@edgar/database';
import { deploySignal, pullSignal, watchTroubleSignal } from '@edgar/engine';
import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { decodeCursor, encodeCursor, type Position } from './cursor';
import { canSee, visibleProjects, type Visible } from './projects';
import { askedQuestions } from './questions';

/** A parsed `runs` row. */
export type RunRecord = z.output<typeof runRow>;

/** A step state as the `steps` table stores it. */
export type StepStatus = (typeof stepStatuses)[number];

/** What a run row needs of one step: its zero-based stage, name and state, and when it started, which for a wait is when the wait began. */
export interface StepBrief {
  readonly stage: number;
  readonly name: string;
  readonly status: StepStatus;
  readonly started_at?: Date | null;
}

/** The short key and page of a run's card, as the newest run of its ticket that kept a key stored them. */
interface CardFacts {
  readonly key: string;
  readonly url?: string;
}

/** What became of a pull request a run opened, as its watch signalled it. */
const PullEndWord = z.enum(['merged', 'closed']);

/** A parsed pull request end. */
type PullEnd = z.output<typeof PullEndWord>;

/** What one run row is built from; `steps` are in their run order, `card` is the card another run of the ticket named, `origin` for a retry the source of its ticket's first run, `revision` which revision of its ticket the run is, `pullUrl` the pull request it opened, `pullEnd` what became of that pull request, and `replaced` whether a newer revision of its ticket started after it. */
export interface RunFacts {
  readonly run: RunRecord;
  readonly project: string;
  readonly requester: string | null;
  readonly steps: readonly StepBrief[];
  readonly card?: CardFacts;
  readonly origin?: string;
  readonly revision?: number;
  readonly pullUrl?: string;
  readonly pullEnd?: PullEnd;
  readonly replaced?: boolean;
}

/** What the run handlers read from. */
export interface RunDependencies {
  readonly database: Database;
}

const microUsdPerCent = 10_000;

/** The part of a run's input that holds its ticket's page, as a feeder stored it. */
const StoredItem = z.object({ item: z.object({ url: WebLink }) });

/** The part of a run's input that holds its card's short key, such as ENG-412, when the feeder gave one. */
const StoredKey = z.object({ item: z.object({ key: z.string().min(1) }) });

/** The part of a draft step's output that holds the pull request it opened. */
const StoredPull = z.object({ pull: z.object({ url: WebLink }) });

/** The part of a run's input that names the person whose request its card is. */
const StoredBehalf = z.object({
  item: z.object({ requestedBy: z.object({ name: z.string().trim().min(1) }) }),
});

/** The first word of a trigger key, such as `linear` in `linear:card-1`, which names what started the run. */
const sourcePattern = /^([a-z][a-z0-9-]{0,39}):/;

/** The trigger key of the first run of a retried run's ticket, selected beside a run joined as `runs`; null for a run that is no retry. */
export const originKey = sql<
  string | null
>`case when runs.trigger_key like 'retry:%' then (select earliest.trigger_key from runs as earliest where earliest.project_id = runs.project_id and earliest.ticket = runs.ticket order by earliest.created_at, earliest.id limit 1) end`.as(
  'origin_key',
);

/**
 * Says what started a run, and for a retry what started its ticket's first run.
 * @param triggerKey The run's trigger key.
 * @param origin The trigger key of its ticket's first run when it is a retry, else null.
 * @returns The first word of the run's trigger key, empty when it has none, and the origin's when it has one.
 */
export function startOf(
  triggerKey: string,
  origin: string | null,
): Pick<RunListItem, 'source' | 'origin'> {
  const first = origin === null ? undefined : sourcePattern.exec(origin)?.[1];
  return {
    source: sourcePattern.exec(triggerKey)?.[1] ?? '',
    ...(first === undefined ? {} : { origin: first }),
  };
}

/** The start of the trigger key of every run a Chat message starts; such a run answers in Chat and is never listed among the work runs. */
export const chatTriggerPrefix = 'answer:ui:';

/**
 * Rounds micro-dollars down to whole cents.
 * @param microUsd The amount in micro-dollars.
 * @returns The whole cents.
 */
export function cents(microUsd: number): number {
  return Math.floor(microUsd / microUsdPerCent);
}

/**
 * Counts the seconds from a start to an end, never below zero.
 * @param start The start, or null when nothing started.
 * @param end The end.
 * @returns The seconds, zero without a start.
 */
export function secondsBetween(start: Date | null, end: Date): number {
  return start === null ? 0 : Math.max(0, (end.getTime() - start.getTime()) / 1000);
}

/**
 * Reads the one-line summary of a stored failure: its message, else its code.
 * @param failure The `failure` column.
 * @returns The summary, or null when there is none.
 */
export function failureText(failure: JsonValue | null): string | null {
  if (failure === null || typeof failure !== 'object' || Array.isArray(failure)) return null;
  const summary = failure['message'] ?? failure['code'];
  return typeof summary === 'string' ? summary : null;
}

/**
 * Reads the code of a stored failure, when it is a well-formed problem code.
 * @param failure The `failure` column.
 * @returns The code as a field, or no field.
 */
function failureCodeOf(failure: JsonValue | null): { readonly failureCode?: string } {
  if (failure === null || typeof failure !== 'object' || Array.isArray(failure)) return {};
  const code = failure['code'];
  return typeof code === 'string' && /^error_[a-z0-9_]{1,74}$/.test(code)
    ? { failureCode: code }
    : {};
}

/**
 * Finds the step a run is at: the first one not done, else its last.
 * @param steps The run's steps in run order.
 * @returns The step, or undefined before the first step.
 */
export function currentStep<Step extends StepBrief>(steps: readonly Step[]): Step | undefined {
  return steps.find((step) => step.status !== 'succeeded') ?? steps.at(-1);
}

/**
 * Builds one run list row; the ticket links to the page the feeder stored for it, when that is an https address, and is named by the card's short key when the run kept one. A run that kept neither, such as a retry or a revision, takes them from its card. Stages show one-based. `version` is the run's `event_count`, which every guarded write raises, so actions compare it. The total counts the stages that have steps, since steps are written as the run reaches them. A person wait needs a question; no table holds approvals yet, so none is ever needed.
 * @param facts The run and what it needs of its project, requester and steps.
 * @param now The time elapsed is counted to while the run is not finished.
 * @returns The row.
 */
export function listItem(facts: RunFacts, now: Date): RunListItem {
  const { run } = facts;
  const current = currentStep(facts.steps);
  const detail = run.park_reason ?? failureText(run.failure) ?? current?.name ?? '';
  const stored = StoredItem.safeParse(run.input);
  const own = StoredKey.safeParse(run.input);
  const key = own.success ? own.data.item.key : facts.card?.key;
  const url = stored.success ? stored.data.item.url : facts.card?.url;
  return {
    runId: run.id,
    version: run.event_count,
    state: run.status,
    ticket: (run.ticket ?? '').slice(0, 40),
    title: run.title.slice(0, 200),
    detail: detail.slice(0, 300),
    needs: run.waiting_on === 'person' ? 'question' : null,
    who: (facts.requester ?? run.trigger_key).slice(0, 120),
    project: facts.project,
    stage: {
      current: current === undefined ? 0 : current.stage + 1,
      total: Math.max(0, ...facts.steps.map((step) => step.stage + 1)),
    },
    costCents: cents(run.spent_micro_usd),
    budgetCents:
      run.budget_micro_usd === Number.MAX_SAFE_INTEGER ? null : cents(run.budget_micro_usd),
    elapsedSeconds: secondsBetween(run.started_at, run.finished_at ?? now),
    createdAt: run.created_at.toISOString(),
    startedAt: run.started_at?.toISOString() ?? null,
    finishedAt: run.finished_at?.toISOString() ?? null,
    ...(url === undefined ? {} : { ticketUrl: url }),
    ...(key === undefined ? {} : { ticketKey: key.slice(0, 40) }),
    source: sourcePattern.exec(run.trigger_key)?.[1] ?? '',
    ...(facts.origin === undefined ? {} : { origin: facts.origin }),
    ...(facts.revision === undefined ? {} : { revision: facts.revision }),
    ...endingOf(facts, current),
  };
}

/**
 * Says what a run came to beyond its state: what became of its pull request, a card Edgar declined, a pull request that waits on a person, or a newer revision that took over once the run ended.
 * @param facts The run, its pull request's end and whether a newer revision started.
 * @returns The outcome, or undefined when the state says it all.
 */
export function outcomeOf(facts: RunFacts): RunOutcome | undefined {
  const { run } = facts;
  if (facts.pullEnd !== undefined) return facts.pullEnd;
  if (failureCodeOf(run.failure).failureCode === 'error_flow_declined') return 'declined';
  if (run.status === 'waiting' && run.wait_signal === pullSignal) return 'review';
  return run.finished_at !== null && facts.replaced === true ? 'replaced' : undefined;
}

/**
 * Builds what a row says about how a run ended or waits: its outcome, the step a failed or declined run stopped at, when a wait on a person began, whose request the card is and the pull request the run opened.
 * @param facts The run and what is known of its pull request and ticket.
 * @param current The step the run is at.
 * @returns The fields, each only when it is known.
 */
function endingOf(facts: RunFacts, current: StepBrief | undefined) {
  const { run } = facts;
  const outcome = outcomeOf(facts);
  const behalf = StoredBehalf.safeParse(run.input);
  const stopped = run.status === 'failed' || outcome === 'declined';
  const onPerson =
    run.status === 'waiting' &&
    (run.waiting_on === 'person' ||
      (run.waiting_on === 'signal' && run.wait_signal === pullSignal));
  const since = onPerson ? current?.started_at : undefined;
  return {
    ...(outcome === undefined ? {} : { outcome }),
    ...(stopped && current !== undefined ? { stoppedAt: current.name.slice(0, 120) } : {}),
    ...(since === undefined || since === null ? {} : { waitingSince: since.toISOString() }),
    ...(behalf.success ? { onBehalf: behalf.data.item.requestedBy.name.slice(0, 200) } : {}),
    ...(facts.pullUrl === undefined ? {} : { pullUrl: facts.pullUrl }),
  };
}

/**
 * Builds the run page header; no table holds approvals yet, so that is null.
 * @param facts The run and what it needs of its project, requester and steps.
 * @param now The time elapsed is counted to while the run is not finished.
 * @param question The open question of the step the run waits at, if any.
 * @returns The run detail.
 */
export function runDetail(
  facts: RunFacts,
  now: Date,
  question: z.output<typeof OpenQuestion> | null = null,
): OutputOf<'runsGet'> {
  const { run } = facts;
  return {
    ...listItem(facts, now),
    workflow: run.workflow.slice(0, 120),
    failure: failureText(run.failure)?.slice(0, 2000) ?? null,
    ...failureCodeOf(run.failure),
    retryOf: run.retry_of,
    question,
    approval: null,
  };
}

/**
 * Reads the pull request address a draft step stored.
 * @param output The step's stored output.
 * @returns The https address, or undefined when the output holds none.
 */
export function pullUrlOf(output: JsonValue | null): string | undefined {
  const stored = StoredPull.safeParse(output);
  return stored.success ? stored.data.pull.url : undefined;
}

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

/** What the runs of a page share with the other runs of their tickets: cards and the source of the first run by project and ticket, revision numbers by run id, and when the newest revision of each ticket was created. */
interface TicketFacts {
  readonly cards: ReadonlyMap<string, CardFacts>;
  readonly origins: ReadonlyMap<string, string>;
  readonly revisions: ReadonlyMap<string, number>;
  readonly newest: ReadonlyMap<string, Date>;
}

/**
 * Reads what the tickets of some runs share with their other runs: the newest card key and page one of them stored, the place of each revision among its ticket's revisions, and when its newest revision was created.
 * @param reader The typed database.
 * @param runs The runs.
 * @returns The cards and newest revisions by project and ticket, and the revision numbers by run id.
 */
async function ticketsOf(reader: Database, runs: readonly RunRecord[]): Promise<TicketFacts> {
  const tickets = [...new Set(runs.flatMap((run) => run.ticket ?? []))];
  if (tickets.length === 0)
    return { cards: new Map(), origins: new Map(), revisions: new Map(), newest: new Map() };
  const projects = [...new Set(runs.map((run) => run.project_id))];
  const cards = await reader
    .selectFrom('runs')
    .distinctOn(['project_id', 'ticket'])
    .select(['project_id', 'ticket'])
    .select(sql<string>`input #>> '{item,key}'`.as('key'))
    .select(sql<string | null>`input #>> '{item,url}'`.as('url'))
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .where(sql<boolean>`input #>> '{item,key}' <> ''`)
    .orderBy('project_id')
    .orderBy('ticket')
    .orderBy('created_at', 'desc')
    .execute();
  const revisions = await reader
    .selectFrom('runs')
    .select(['id', 'project_id', 'ticket', 'created_at'])
    .select(
      sql<number>`(row_number() over (partition by project_id, ticket order by created_at, id))::int`.as(
        'revision',
      ),
    )
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .where('trigger_key', 'like', 'revise:%')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return {
    cards: new Map(cards.map((card) => [`${card.project_id} ${card.ticket}`, cardOf(card)])),
    origins: await originsOf(reader, projects, tickets),
    revisions: new Map(revisions.map((row) => [row.id, row.revision])),
    newest: new Map(revisions.map((row) => [`${row.project_id} ${row.ticket}`, row.created_at])),
  };
}

/**
 * Reads what started the first run of each ticket, so a retry is named by the source it repeats.
 * @param reader The typed database.
 * @param projects The projects of the runs.
 * @param tickets The tickets of the runs.
 * @returns The first word of the trigger key of each ticket's first run, by project and ticket.
 */
async function originsOf(
  reader: Database,
  projects: readonly string[],
  tickets: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const firsts = await reader
    .selectFrom('runs')
    .distinctOn(['project_id', 'ticket'])
    .select(['project_id', 'ticket', 'trigger_key'])
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .orderBy('project_id')
    .orderBy('ticket')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return new Map(
    firsts.flatMap((row) => {
      const source = sourcePattern.exec(row.trigger_key)?.[1];
      return source === undefined ? [] : [[`${row.project_id} ${row.ticket}`, source] as const];
    }),
  );
}

/**
 * Builds a card from the key and page a run stored, keeping the page only when it is an https address.
 * @param card The stored key and page.
 * @returns The card.
 */
function cardOf(card: { readonly key: string; readonly url: string | null }): CardFacts {
  const url = WebLink.safeParse(card.url);
  return url.success ? { key: card.key, url: url.data } : { key: card.key };
}

/** The pull requests some runs opened, and what became of them, by run id. */
interface PullFacts {
  readonly urls: ReadonlyMap<string, string>;
  readonly ends: ReadonlyMap<string, PullEnd>;
}

/** The most runs a retry's pull request is looked for back along what it retries. */
const retryDepth = 20;

/**
 * Reads, for each run, the latest draft step with an output of the run itself or, when it drafted none, of the nearest run it retries, in one query.
 * @param reader The typed database.
 * @param runIds The runs' ids.
 * @returns Each run's draft output, by run id.
 */
async function draftsOf(reader: Database, runIds: readonly string[]) {
  const found = await sql<{ run_id: string; output: JsonValue }>`
    WITH RECURSIVE chain (run_id, ancestor, depth) AS (
      SELECT id, id, 0 FROM runs WHERE id IN (${sql.join(runIds)})
      UNION ALL
      SELECT chain.run_id, runs.retry_of, chain.depth + 1
      FROM chain JOIN runs ON runs.id = chain.ancestor
      WHERE runs.retry_of IS NOT NULL AND chain.depth < ${retryDepth}
    )
    SELECT DISTINCT ON (chain.run_id) chain.run_id::text AS run_id, steps.output
    FROM chain JOIN steps ON steps.run_id = chain.ancestor
    WHERE steps.name = 'draft' AND steps.output IS NOT NULL
    ORDER BY chain.run_id, chain.depth, steps.seq DESC`.execute(reader);
  return found.rows;
}

/**
 * Reads the pull requests some runs opened, from each one's latest draft step with an output, or for a retry that drafted none from the nearest run it retries, and what the newest merged or closed signal of each says became of it.
 * @param reader The typed database.
 * @param runIds The runs' ids.
 * @returns The addresses and ends by run id.
 */
async function pullsOf(reader: Database, runIds: readonly string[]): Promise<PullFacts> {
  if (runIds.length === 0) return { urls: new Map(), ends: new Map() };
  const drafts = await draftsOf(reader, runIds);
  const signals = await reader
    .selectFrom('signals')
    .distinctOn('run_id')
    .select('run_id')
    .select(sql<string>`payload ->> 'state'`.as('state'))
    .where('run_id', 'in', runIds)
    .where('name', '=', pullSignal)
    .where(sql<boolean>`payload ->> 'state' in ('merged', 'closed')`)
    .orderBy('run_id')
    .orderBy('created_at', 'desc')
    .execute();
  return {
    urls: new Map(
      drafts.flatMap((row): [string, string][] => {
        const url = pullUrlOf(row.output);
        return url === undefined ? [] : [[row.run_id, url]];
      }),
    ),
    ends: new Map(
      signals.flatMap((row): [string, PullEnd][] => {
        const end = PullEndWord.safeParse(row.state);
        return end.success ? [[row.run_id, end.data]] : [];
      }),
    ),
  };
}

/**
 * Picks what a run's row takes from the other runs of its ticket and from its pull request.
 * @param run The run.
 * @param tickets What the page's tickets share.
 * @param pulls The page's pull requests and what became of them.
 * @returns The card, a retry's origin, revision, pull request and its end, each only when known, and whether a newer revision started after the run.
 */
function sharedOf(run: RunRecord, tickets: TicketFacts, pulls: PullFacts) {
  const ticket = `${run.project_id} ${run.ticket}`;
  const card = tickets.cards.get(ticket);
  const revision = tickets.revisions.get(run.id);
  const pullUrl = pulls.urls.get(run.id);
  const pullEnd = pulls.ends.get(run.id);
  const latest = tickets.newest.get(ticket);
  const origin = run.trigger_key.startsWith('retry:') ? tickets.origins.get(ticket) : undefined;
  return {
    ...(card === undefined ? {} : { card }),
    ...(origin === undefined ? {} : { origin }),
    ...(revision === undefined ? {} : { revision }),
    ...(pullUrl === undefined ? {} : { pullUrl }),
    ...(pullEnd === undefined ? {} : { pullEnd }),
    replaced: latest !== undefined && latest > run.created_at,
  };
}

/**
 * Reads the requesters and steps of some runs and builds their facts.
 * @param database The typed database.
 * @param runs The runs, all in visible projects.
 * @param visible The visible projects.
 * @returns The facts in the runs' order, or the database failure.
 */
async function factsOf(
  database: Database,
  runs: readonly RunRecord[],
  visible: Visible,
): Promise<Result<RunFacts[], DatabaseFailure>> {
  const runIds = runs.map((run) => run.id);
  const memberIds = [...new Set(runs.flatMap((run) => run.requested_by ?? []))];
  const loaded = await read(database, async (reader) => ({
    members:
      memberIds.length === 0
        ? []
        : await reader
            .selectFrom('members')
            .select(['id', 'email', 'display_name'])
            .where('id', 'in', memberIds)
            .execute(),
    steps:
      runIds.length === 0
        ? []
        : await reader
            .selectFrom('steps')
            .select(['run_id', 'stage', 'name', 'status', 'started_at'])
            .where('run_id', 'in', runIds)
            .orderBy('seq')
            .execute(),
    tickets: await ticketsOf(reader, runs),
    pulls: await pullsOf(reader, runIds),
  }));
  if (!loaded.ok) return loaded;
  const names = new Map(loaded.value.members.map((m) => [m.id, m.display_name || m.email]));
  const steps = Map.groupBy(loaded.value.steps, (step) => step.run_id);
  return ok(
    runs.map((run) => ({
      run,
      project: visible.get(run.project_id) ?? '',
      requester: run.requested_by === null ? null : (names.get(run.requested_by) ?? null),
      steps: steps.get(run.id) ?? [],
      ...sharedOf(run, loaded.value.tickets, loaded.value.pulls),
    })),
  );
}

/**
 * Finds one run the member may see.
 * @param database The typed database.
 * @param scope The member's scope.
 * @param runId The run's id.
 * @returns The run and its project slug, `error_run_not_found` when it is missing or in a project the member cannot see, or the database problem.
 */
export async function findRun(
  database: Database,
  scope: Scope,
  runId: string,
): Promise<Result<{ readonly run: RunRecord; readonly project: string }, Problem>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .innerJoin('projects', 'projects.id', 'runs.project_id')
      .selectAll('runs')
      .select('projects.slug')
      .where('runs.id', '=', runId)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  if (found.value === undefined || !canSee(scope, found.value.slug))
    return err(problem(errors, 'error_run_not_found', { run: runId }));
  const { slug, ...row } = found.value;
  const run = parseRow(runRow, 'runs', runId, row);
  return run.ok ? ok({ run: run.value, project: slug }) : run;
}

/** The where-builder of a query on runs. */
type RunsWhere = ExpressionBuilder<Tables, 'runs'>;

/**
 * Builds the condition of a run that waits on a person: an answer or an approval, or the merge of the pull request it opened.
 * @param where The where-builder.
 * @returns The condition.
 */
export function waitsOnPerson(where: RunsWhere): Expression<SqlBool> {
  return where.and([
    where('status', '=', 'waiting'),
    where.or([
      where('waiting_on', '=', 'person'),
      where.and([
        where('waiting_on', '=', 'signal'),
        where('wait_signal', 'is not distinct from', pullSignal),
      ]),
    ]),
  ]);
}

/** What one run list query filters by, already checked: its input, the visible projects asked for, the place after the page before, and the member it keeps runs of. */
interface ListFilter {
  readonly input: Parameters<Handler<'runsList'>>[0];
  readonly projects: readonly string[];
  readonly after: Position | undefined;
  readonly member: string | undefined;
}

/**
 * Builds the condition of one Home group.
 * @param where The where-builder.
 * @param phase The group.
 * @returns A wait on a person or on the merge of the run's pull request; claimed, running or any other wait; pending; or succeeded, failed or cancelled.
 */
export function phaseOf(
  where: RunsWhere,
  phase: NonNullable<ListFilter['input']['phase']>,
): Expression<SqlBool> {
  switch (phase) {
    case 'waiting':
      return waitsOnPerson(where);
    case 'running':
      return where.or([
        where('status', 'in', ['claimed', 'running']),
        where.and([where('status', '=', 'waiting'), where.not(waitsOnPerson(where))]),
      ]);
    case 'queued':
      return where('status', '=', 'pending');
    case 'finished':
      return where('status', 'in', ['succeeded', 'failed', 'cancelled']);
    default:
      phase satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Builds the conditions every count of a run list shares: visible projects asked for, the runs named, starter, ticket, repository and creation time. A run a Chat message started is listed only when it is named.
 * @param where The where-builder.
 * @param filter What the list filters by.
 * @returns The conditions, all of which a run must meet.
 */
function sharedConditionsOf(where: RunsWhere, filter: ListFilter): Expression<SqlBool>[] {
  const { input, member } = filter;
  const email = input.startedBy === 'me' ? undefined : input.startedBy?.toLowerCase();
  const ids = input.ids?.split(',');
  return [
    where('project_id', 'in', filter.projects),
    ids === undefined
      ? where.not(
          where.fn<SqlBool>('starts_with', [
            where.ref('trigger_key'),
            where.val(chatTriggerPrefix),
          ]),
        )
      : where('id', 'in', ids),
    ...(member === undefined ? [] : [where('requested_by', '=', member)]),
    ...(email === undefined
      ? []
      : [
          where(
            'requested_by',
            'in',
            where.selectFrom('members').select('id').where('email', '=', email),
          ),
        ]),
    ...(input.ticket === undefined ? [] : [where('ticket', '=', input.ticket)]),
    ...(input.search === undefined ? [] : [searchOf(where, input.search)]),
    ...(input.repository === undefined
      ? []
      : [
          where.fn<SqlBool>('starts_with', [
            where.ref('ticket'),
            where.val(`${input.repository}#`),
          ]),
        ]),
    ...(input.since === undefined ? [] : [where('created_at', '>=', new Date(input.since))]),
    ...(input.finishedSince === undefined
      ? []
      : [where('finished_at', '>=', new Date(input.finishedSince))]),
  ];
}

/**
 * Builds the condition of a search: the ticket, the card's short key or the title holds the text, in any case; `%`, `_` and `\` in the text match themselves.
 * @param where The where-builder.
 * @param text The text searched for.
 * @returns The condition.
 */
function searchOf(where: RunsWhere, text: string): Expression<SqlBool> {
  const pattern = `%${text.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return where.or([
    where('ticket', 'ilike', pattern),
    where('title', 'ilike', pattern),
    where(sql<string>`input #>> '{item,key}'`, 'ilike', pattern),
  ]);
}

/**
 * Builds the conditions of the state and Home group asked for, which the tab counts leave out.
 * @param where The where-builder.
 * @param input The list's input.
 * @returns The conditions, none when neither is asked for.
 */
function groupConditionsOf(where: RunsWhere, input: ListFilter['input']): Expression<SqlBool>[] {
  return [
    ...(input.state === undefined ? [] : [where('status', '=', input.state)]),
    ...(input.phase === undefined ? [] : [phaseOf(where, input.phase)]),
  ];
}

/**
 * Builds the conditions of one run list query.
 * @param where The where-builder.
 * @param filter What the list filters by.
 * @returns The conditions, all of which a run must meet.
 */
function conditionsOf(where: RunsWhere, filter: ListFilter): Expression<SqlBool>[] {
  const { after } = filter;
  return [
    ...sharedConditionsOf(where, filter),
    ...groupConditionsOf(where, filter.input),
    ...(after === undefined
      ? []
      : [where(where.refTuple('created_at', 'id'), '<', where.tuple(after.createdAt, after.id))]),
  ];
}

/** A page's counts: every run the query matches, and what each tab matches. */
type Counted = Pick<OutputOf<'runsList'>, 'total' | 'counts'>;

/** The counts of a list that can hold no run. */
const noCounts: Counted = {
  total: 0,
  counts: { all: 0, queued: 0, running: 0, waiting: 0, failed: 0 },
};

/**
 * Counts in one query the runs a list matches, and those each tab would match without the state and group asked for.
 * @param database The typed database.
 * @param filter What the list filters by.
 * @returns The counts, or the database failure.
 */
async function countsOf(
  database: Database,
  filter: ListFilter,
): Promise<Result<Counted, DatabaseFailure>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .where((where) => where.and(sharedConditionsOf(where, filter)))
      .select((select) => [
        select.fn.countAll<number>().as('all'),
        select.fn
          .countAll<number>()
          .filterWhere((where) => where.and(groupConditionsOf(where, filter.input)))
          .as('total'),
        select.fn.countAll<number>().filterWhere('status', '=', 'pending').as('queued'),
        select.fn
          .countAll<number>()
          .filterWhere((where) => phaseOf(where, 'running'))
          .as('running'),
        select.fn
          .countAll<number>()
          .filterWhere((where) => phaseOf(where, 'waiting'))
          .as('waiting'),
        select.fn.countAll<number>().filterWhere('status', '=', 'failed').as('failed'),
      ])
      .executeTakeFirstOrThrow(),
  );
  if (!row.ok) return row;
  const { all, total, queued, running, waiting, failed } = row.value;
  return ok({
    total: Number(total),
    counts: {
      all: Number(all),
      queued: Number(queued),
      running: Number(running),
      waiting: Number(waiting),
      failed: Number(failed),
    },
  });
}

/**
 * Builds the run list: newest first by creation time then id, filtered by state, Home group, starter (`me` or a member's email), project, ticket, repository and creation time, in visible projects only; a starter by email only narrows runs the caller can already see. A run a Chat message started answers in Chat and is never listed. A run records its repository only in a forge ticket such as `owner/name#12`, so the repository filter matches those tickets. The cursor is the creation time and id of the last run of the page before (see `encodeCursor`), and `offset` skips runs after it; one more row than the limit is read to know whether a next page exists. The page counts every run it matches, and what each tab matches without the state and group asked for. The local principal started no run, so `startedBy: 'me'` lists none for it.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsList(dependencies: RunDependencies): Handler<'runsList'> {
  const { database } = dependencies;
  return async (input, context) => {
    const after = input.cursor === undefined ? ok(undefined) : decodeCursor(input.cursor);
    if (!after.ok) return after;
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const projects = [...visible.value]
      .filter(([, slug]) => input.project === undefined || input.project === slug)
      .map(([id]) => id);
    const { principal } = context.scope;
    const member = principal.kind === 'member' ? principal.member : null;
    if (projects.length === 0 || (input.startedBy === 'me' && member === null))
      return ok({ runs: [], nextCursor: null, ...noCounts, projects: projectsOf(visible.value) });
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
    return pageOf(database, rows.value, input.limit, visible.value, counted.value);
  };
}

/**
 * Turns the rows of one list query into a page and its next cursor.
 * @param database The typed database.
 * @param rows The rows, one more than the limit when a next page exists.
 * @param limit The page size.
 * @param visible The visible projects.
 * @param counted What the query and each tab match.
 * @returns The page, or the problem.
 */
async function pageOf(
  database: Database,
  rows: readonly { readonly id: string }[],
  limit: number,
  visible: Visible,
  counted: Counted,
): Promise<Result<OutputOf<'runsList'>, Problem>> {
  const runs = parseRuns(rows);
  if (!runs.ok) return runs;
  const shown = runs.value.slice(0, limit);
  const facts = await factsOf(database, shown, visible);
  if (!facts.ok) return facts;
  const now = new Date();
  const last = shown.at(-1);
  const more = runs.value.length > limit && last !== undefined;
  return ok({
    runs: facts.value.map((fact) => listItem(fact, now)),
    nextCursor: more ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
    ...counted,
    projects: projectsOf(visible),
  });
}

/**
 * Names the projects a filter may offer: every visible one, sorted, at most a page of them.
 * @param visible The visible projects.
 * @returns Their slugs.
 */
function projectsOf(visible: Visible): string[] {
  return [...visible.values()].toSorted().slice(0, 200);
}

/**
 * Reads the open question of a run: the newest one asked for the step it waits at, keyed by that step, which is what an answer names.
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
  if (row.value === undefined) return ok(null);
  return parseRow(OpenQuestion, 'questions', runId, row.value);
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
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsGet(dependencies: RunDependencies): Handler<'runsGet'> {
  const { database } = dependencies;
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
    const detail = runDetail(fact, new Date(), question.value);
    return ok({
      ...detail,
      ...(waiting.value === undefined ? {} : { waitProblem: waiting.value }),
      ...(asked.value.length === 0 ? {} : { asked: asked.value }),
    });
  };
}

import type { OutputOf } from '@edgar/contracts';
import { ok, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure, type Tables } from '@edgar/database';
import { deploySignal, pullSignal } from '@edgar/engine';
import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely';
import type { Handler } from '../http/pipeline';
import type { Position } from './cursor';
import { chatTriggerPrefix } from './format';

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

/**
 * Builds the condition of a run whose pull request merged and that only waits for its fix to deploy; it is done with its work, so lists show it with the finished runs.
 * @param where The where-builder.
 * @returns The condition.
 */
export function waitsOnDeploy(where: RunsWhere): Expression<SqlBool> {
  return where.and([
    where('status', '=', 'waiting'),
    where('wait_signal', 'is not distinct from', deploySignal),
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
 * @returns A wait on a person or on the merge of the run's pull request; claimed, running or any other wait but the deploy; pending; or succeeded, failed or cancelled, or merged and waiting for the deploy.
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
        where.and([
          where('status', '=', 'waiting'),
          where.not(waitsOnPerson(where)),
          where.not(waitsOnDeploy(where)),
        ]),
      ]);
    case 'queued':
      return where('status', '=', 'pending');
    case 'finished':
      return where.or([
        where('status', 'in', ['succeeded', 'failed', 'cancelled']),
        waitsOnDeploy(where),
      ]);
    default:
      phase satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Builds the conditions every count of a run list shares: visible projects asked for, the runs named, starter, ticket, search, the card's owner, repository and creation time. A run a Chat message started is listed only when it is named.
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
    ...(input.ticketOwner === undefined
      ? []
      : [where(sql<string>`input #>> '{item,owner,name}'`, '=', input.ticketOwner)]),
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
 * Builds the condition of a search: the ticket, the card's short key, the key of the card Edgar filed for the run or the title holds the text, in any case; `%`, `_` and `\` in the text match themselves.
 * @param where The where-builder.
 * @param text The text searched for.
 * @returns The condition.
 */
function searchOf(where: RunsWhere, text: string): Expression<SqlBool> {
  const pattern = `%${text.replaceAll(/[\\%_]/g, (char) => `\\${char}`)}%`;
  return where.or([
    where('ticket', 'ilike', pattern),
    where('title', 'ilike', pattern),
    where(sql<string>`runs.input #>> '{item,key}'`, 'ilike', pattern),
    where(sql<string>`runs.settings #>> '{filed,key}'`, 'ilike', pattern),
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
export function conditionsOf(where: RunsWhere, filter: ListFilter): Expression<SqlBool>[] {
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
export type Counted = Pick<OutputOf<'runsList'>, 'total' | 'counts'>;

/** The counts of a list that can hold no run. */
export const noCounts: Counted = {
  total: 0,
  counts: { all: 0, queued: 0, running: 0, waiting: 0, failed: 0 },
};

/**
 * Counts in one query the runs a list matches, and those each tab would match without the state and group asked for.
 * @param database The typed database.
 * @param filter What the list filters by.
 * @returns The counts, or the database failure.
 */
export async function countsOf(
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

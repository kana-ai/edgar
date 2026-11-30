import type { OutputOf } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { sql } from 'kysely';
import { read, type Database } from '@edgar/database';
import { spendState, type SpendCaps, type WindowSpend } from '@edgar/engine';
import type { Handler, ParsedOf } from '../http/pipeline';
import { definitionsOf } from './agents';
import { visibleProjects, type Visible } from './projects';
import { cents } from './format';

/** What the usage handler needs: the database and the `[limits]` money caps of the UTC day and month. */
export interface UsageDependencies {
  readonly database: Database;
  readonly spendCaps: SpendCaps;
}

/** How a usage window is grouped. */
export type Grouping = ParsedOf<'usage'>['by'];

/** The spend and tokens of one day, project, agent, runtime, run, step and model, the finest grain the query reads. */
export interface UsageCell {
  readonly day: string;
  readonly project: string;
  readonly agent: string | null;
  readonly runtime: string;
  readonly run: string;
  readonly step: string;
  readonly model: string;
  readonly microUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** The running totals of one group of cells. */
interface Group {
  readonly key: string;
  readonly project: string | null;
  micro: number;
  input: number;
  output: number;
  readonly runs: Set<string>;
  readonly runtimes: Set<string>;
  readonly steps: Map<string, number>;
}

const dayMilliseconds = 86_400_000;

/** The key and project of a cell's group, for each grouping; spend without an agent groups under `(no agent)`. */
const groupOf = {
  day: (cell) => ({ key: cell.day, project: null }),
  project: (cell) => ({ key: cell.project, project: cell.project }),
  agent: (cell) => ({ key: cell.agent ?? '(no agent)', project: cell.project }),
  runtime: (cell) => ({ key: cell.runtime, project: null }),
  run: (cell) => ({ key: cell.run, project: cell.project }),
  step: (cell) => ({ key: cell.step, project: null }),
  model: (cell) => ({ key: cell.model, project: null }),
} as const satisfies Record<
  Grouping,
  (cell: UsageCell) => { readonly key: string; readonly project: string | null }
>;

/** The page of rows asked for: how many, after which place. */
export interface UsagePage {
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** Above any spend a window can hold, so a run's place sorts the costliest first. */
const spendCeiling = 9_000_000_000_000_000;

/**
 * Names a group by its key and project, the order most groupings list in.
 * @param group The group.
 * @returns Its name.
 */
function nameOf(group: Pick<Group, 'key' | 'project'>): string {
  return `${group.key} ${group.project ?? ''}`;
}

/**
 * Gives a group its place in the list as text that sorts in list order: runs by spend, the costliest first, every other grouping by name. A cursor is the place of the last row shown.
 * @param group The group.
 * @param by The grouping.
 * @returns The place.
 */
function placeOf(group: Group, by: Grouping): string {
  if (by !== 'run') return nameOf(group);
  return `${String(spendCeiling - group.micro).padStart(16, '0')} ${nameOf(group)}`;
}

/**
 * Orders the groups by their places and keeps one page after the cursor.
 * @param groups The groups.
 * @param by The grouping.
 * @param page The page asked for.
 * @returns The page's groups and the place to continue from, null on the last page.
 */
function pageOf(groups: readonly Group[], by: Grouping, page: UsagePage) {
  const placed = groups
    .map((group) => ({ group, place: placeOf(group, by) }))
    .filter(({ place }) => page.cursor === undefined || place > page.cursor)
    .toSorted((left, right) => (left.place < right.place ? -1 : 1));
  const shown = placed.slice(0, page.limit);
  const last = shown.at(-1);
  const more = placed.length > page.limit && last !== undefined;
  return { shown: shown.map(({ group }) => group), nextCursor: more ? last.place : null };
}

/**
 * Adds cells into their groups.
 * @param cells The cells of the window.
 * @param by The grouping.
 * @returns The groups, unordered.
 */
function groupsOf(cells: readonly UsageCell[], by: Grouping): readonly Group[] {
  const groups = new Map<string, Group>();
  for (const cell of cells) {
    const { key, project } = groupOf[by](cell);
    const name = nameOf({ key, project });
    const group = groups.get(name) ?? {
      key,
      project,
      micro: 0,
      input: 0,
      output: 0,
      runs: new Set(),
      runtimes: new Set(),
      steps: new Map<string, number>(),
    };
    group.micro += cell.microUsd;
    group.input += cell.inputTokens;
    group.output += cell.outputTokens;
    group.runs.add(cell.run);
    group.runtimes.add(cell.runtime);
    group.steps.set(cell.step, (group.steps.get(cell.step) ?? 0) + cell.microUsd);
    groups.set(name, group);
  }
  return [...groups.values()];
}

/**
 * Names the step that spent the most in a group; of two that spent the same, the one first by name.
 * @param steps Each step's spend in micro-dollars.
 * @returns The step and its cents, or nothing for a group with no step.
 */
function costliestOf(steps: ReadonlyMap<string, number>) {
  const [top] = [...steps].toSorted(
    ([one, oneMicro], [two, twoMicro]) => twoMicro - oneMicro || one.localeCompare(two),
  );
  return top === undefined
    ? {}
    : { costliestStep: { name: top[0].slice(0, 120), cents: cents(top[1]) } };
}

/**
 * Folds cells into one page of the rows of a grouping, each with how many runs spent in it, on which runtimes and steps, and its costliest step; cents are rounded down per row and for the total, which with the count covers the whole window.
 * @param cells The cells of the window.
 * @param by The grouping.
 * @param page The page asked for.
 * @returns The usage answer.
 */
export function usageOf(
  cells: readonly UsageCell[],
  by: Grouping,
  page: UsagePage,
): OutputOf<'usage'> {
  const groups = groupsOf(cells, by);
  const { shown, nextCursor } = pageOf(groups, by, page);
  return {
    rows: shown.map((group) => ({
      key: group.key.slice(0, 120),
      project: group.project,
      cents: cents(group.micro),
      inputTokens: group.input,
      outputTokens: group.output,
      runs: group.runs.size,
      runtimes: [...group.runtimes].toSorted().slice(0, 10),
      steps: [...group.steps.keys()].toSorted().slice(0, 20),
      ...costliestOf(group.steps),
    })),
    count: groups.length,
    totalCents: cents(cells.reduce((total, cell) => total + cell.microUsd, 0)),
    nextCursor,
  };
}

/**
 * Reads the usage of visible projects in a window as cells of one day in the window's zone, project, agent, runtime, run, step and model. The time range is a day wider on each side than the window, so the index on the record time still narrows it, and the zone's calendar day picks the cells. The zone is written into the query as a literal, so the day grouped by is the day selected; the route only accepts zones from the runtime's list.
 * @param database The typed database.
 * @param visible The visible projects, at least one.
 * @param window The first and last day, both counted, and their zone.
 * @returns The cells, or the database failure.
 */
async function cellsOf(database: Database, visible: Visible, window: ParsedOf<'usage'>) {
  const from = new Date(Date.parse(`${window.from}T00:00:00Z`) - dayMilliseconds);
  const until = new Date(Date.parse(`${window.to}T00:00:00Z`) + 2 * dayMilliseconds);
  const day = sql<string>`(timezone(${sql.lit(window.zone)}, ${sql.ref('usage.recorded_at')}))::date::text`;
  return read(database, (reader) =>
    reader
      .selectFrom('usage')
      .innerJoin('sessions', 'sessions.id', 'usage.session_id')
      .innerJoin('steps', 'steps.id', 'sessions.step_id')
      .leftJoin(definitionsOf, (join) =>
        join.onRef('agent.definition_sha256', '=', 'sessions.definition_sha256'),
      )
      .where('usage.project_id', 'in', [...visible.keys()])
      .where('usage.recorded_at', '>=', from)
      .where('usage.recorded_at', '<', until)
      .where(day, '>=', window.from)
      .where(day, '<=', window.to)
      .select((select) => [
        day.as('day'),
        'usage.project_id',
        'agent.name as agent',
        'sessions.runtime',
        'usage.run_id',
        'steps.name as step',
        'usage.model',
        select.cast<number>(select.fn.sum('usage.cost_micro_usd'), 'bigint').as('micro'),
        select.cast<number>(select.fn.sum('usage.input_tokens'), 'bigint').as('input'),
        select.cast<number>(select.fn.sum('usage.output_tokens'), 'bigint').as('output'),
      ])
      .groupBy([
        day,
        'usage.project_id',
        'agent.name',
        'sessions.runtime',
        'usage.run_id',
        'steps.name',
        'usage.model',
      ])
      .execute(),
  );
}

/**
 * Keeps the one project asked for, when it is visible.
 * @param visible The visible projects.
 * @param project The project slug asked for, or undefined for every visible one.
 * @returns The projects to read.
 */
function narrowed(visible: Visible, project: string | undefined): Visible {
  if (project === undefined) return visible;
  return new Map([...visible].filter(([, slug]) => slug === project));
}

/**
 * Shapes one money cap's window for the API, in whole cents.
 * @param window The cap and the spend of the window.
 * @returns The route's window.
 */
function centsOf(window: WindowSpend) {
  return {
    capCents: window.cap === undefined ? null : cents(window.cap),
    spentCents: cents(window.spent),
  };
}

/**
 * Reads the workspace's money caps for a reader who sees every project, since the spend of a window covers them all.
 * @param database The typed database.
 * @param caps The `[limits]` money caps.
 * @param visible The projects the reader sees.
 * @returns The caps, the spend of the UTC day and month and whether new runs wait, undefined for a reader who does not see every project, or the database failure.
 */
async function limitsOf(database: Database, caps: SpendCaps, visible: Visible) {
  const projects = await read(database, (reader) =>
    reader
      .selectFrom('projects')
      .select((select) => select.fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow(),
  );
  if (!projects.ok) return projects;
  if (projects.value.count > visible.size) return ok(undefined);
  const state = await spendState(database, caps);
  if (!state.ok) return state;
  const { daily, monthly, held } = state.value;
  return ok({ daily: centsOf(daily), monthly: centsOf(monthly), held });
}

/**
 * Builds the handler that reads one page of spend and tokens for a window of visible projects, or the one asked for, grouped by day, project, agent, runtime, run, step or model, with the workspace's money caps for a reader who sees every project.
 * shortcut: every cell of the window is read and grouped before the page is cut; group and page in SQL when a window holds more than a few thousand cells.
 * @param dependencies The database and the `[limits]` money caps.
 * @returns The handler.
 */
export function createUsage(dependencies: UsageDependencies): Handler<'usage'> {
  const { database, spendCaps } = dependencies;
  return async (input, context) => {
    const seen = await visibleProjects(database, context.scope);
    if (!seen.ok) return seen;
    const visible = narrowed(seen.value, input.project);
    if (visible.size === 0) return ok({ rows: [], count: 0, totalCents: 0, nextCursor: null });
    const cells = await cellsOf(database, visible, input);
    if (!cells.ok) return cells;
    const shaped = cells.value.map((cell) => ({
      day: cell.day,
      project: visible.get(cell.project_id) ?? '',
      agent: cell.agent,
      runtime: cell.runtime,
      run: cell.run_id,
      step: cell.step,
      model: cell.model,
      microUsd: cell.micro,
      inputTokens: cell.input,
      outputTokens: cell.output,
    }));
    const limits = await limitsOf(database, spendCaps, seen.value);
    if (!limits.ok) return limits;
    const page = usageOf(shaped, input.by, input);
    return ok(limits.value === undefined ? page : { ...page, limits: limits.value });
  };
}

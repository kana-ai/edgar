import { declinedRun, type RunListItem, type RunOutcome, type RunState } from '@edgar/contracts';
import type { ExtensionMount } from '@edgar/core';
import { pullSignal } from '@edgar/engine';
import type { JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import type { StepBrief } from './record';

const microUsdPerCent = 10_000;

/** The first word of a trigger key, such as `linear` in `linear:card-1`, which names what started the run. */
export const sourcePattern = /^([a-z][a-z0-9-]{0,39}):/;

/** The trigger key of the first run of a retried run's ticket, selected beside a run joined as `runs`; null for a run that is no retry. */
export const originKey = sql<
  string | null
>`case when runs.trigger_key like 'retry:%' then (select earliest.trigger_key from runs as earliest where earliest.project_id = runs.project_id and earliest.ticket = runs.ticket order by earliest.created_at, earliest.id limit 1) end`.as(
  'origin_key',
);

/** The short key of the card a run joined as `runs` belongs to: the card Edgar filed on a tracker for its machine-written item, such as a Linear key, or else the key of the card it came from; null when it has neither. */
export const cardKey = sql<
  string | null
>`coalesce(runs.settings #>> '{filed,key}', nullif(runs.input #>> '{item,key}', ''))`;

/** The link of the card `cardKey` names, read beside it. */
export const cardUrl = sql<
  string | null
>`case when runs.settings #>> '{filed,key}' is not null then runs.settings #>> '{filed,url}' else runs.input #>> '{item,url}' end`;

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

/** What people call each mounted extension, by the extension's name; one that declares no title is left out. */
export type Titles = ReadonlyMap<string, string>;

/** What a handler that names a run's source needs: the titles of the mounted extensions. */
export interface NamingDependencies {
  readonly titles: Titles;
}

/**
 * Collects the titles the mounted extensions declare.
 * @param mounts The mounts edgard started with.
 * @returns Each title by its extension's name.
 */
export function titlesOf(mounts: readonly ExtensionMount[]): Titles {
  return new Map(
    mounts.flatMap(({ definition }): [string, string][] =>
      definition.title === undefined ? [] : [[definition.name, definition.title]],
    ),
  );
}

/**
 * Adds the names people know a run's source and origin by, when the extension behind them declares a title, so no screen keeps its own list of products.
 * @param start The run's source and, for a retry, its origin.
 * @param titles The titles of the mounted extensions.
 * @returns The run with `sourceName` and `originName` where a title is known.
 */
export function named<Start extends Pick<RunListItem, 'source' | 'origin'>>(
  start: Start,
  titles: Titles,
): Start & Pick<RunListItem, 'sourceName' | 'originName'> {
  const sourceName = titles.get(start.source);
  const originName = start.origin === undefined ? undefined : titles.get(start.origin);
  return {
    ...start,
    ...(sourceName === undefined ? {} : { sourceName }),
    ...(originName === undefined ? {} : { originName }),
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
export function failureCodeOf(failure: JsonValue | null): { readonly failureCode?: string } {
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
 * Finds the step a failed or declined run stopped at: the step it is at, or, when it jumped to the `ended` step every run ends at, as a declined card does, the step it jumped from.
 * @param steps The run's steps in run order.
 * @returns The step, or undefined before the first step.
 */
export function stoppedStep<Step extends StepBrief>(steps: readonly Step[]): Step | undefined {
  const current = currentStep(steps);
  return current?.name === 'ended' ? (steps.at(-2) ?? current) : current;
}

/**
 * Says what an item's run came to when its state does not say it all: a card EDGAR declined, or a pull request that waits on a person.
 * @param row The item's row with its run's state, failure and signal.
 * @param status The run's state.
 * @returns The outcome, or null.
 */
export function itemOutcome(
  row: { readonly failure: JsonValue | null; readonly wait_signal: string | null },
  status: RunState,
): RunOutcome | null {
  if (declinedRun(status, failureCodeOf(row.failure).failureCode)) return 'declined';
  return status === 'waiting' && row.wait_signal === pullSignal ? 'review' : null;
}

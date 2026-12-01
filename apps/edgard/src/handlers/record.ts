import type { Scope } from '@edgar/access';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { parseRow, read, runRow, type Database, type stepStatuses } from '@edgar/database';
import { z } from 'zod';
import { errors } from '../error';
import { canSee } from './projects';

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
export interface CardFacts {
  readonly key: string;
  readonly url?: string;
}

/** What became of a pull request a run opened, as its watch signalled it. */
export const PullEndWord = z.enum(['merged', 'closed']);

/** A parsed pull request end. */
export type PullEnd = z.output<typeof PullEndWord>;

/** What one run row is built from; `steps` are in their run order, `card` is the card another run of the ticket named, `origin` for a retry the source of its ticket's first run, `revision` which revision of its ticket the run is, `pullUrl` the pull request it opened, `branch` the branch it works on once it made one, `pullEnd` what became of that pull request, and `replaced` whether a newer revision of its ticket started after it. */
export interface RunFacts {
  readonly run: RunRecord;
  readonly project: string;
  readonly requester: string | null;
  readonly steps: readonly StepBrief[];
  readonly card?: CardFacts;
  readonly origin?: string;
  readonly revision?: number;
  readonly pullUrl?: string;
  readonly branch?: string;
  readonly pullEnd?: PullEnd;
  readonly replaced?: boolean;
}

/** What the run handlers read from. */
export interface RunDependencies {
  readonly database: Database;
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

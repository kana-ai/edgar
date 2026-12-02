import { ok, type MicroUsd, type ProjectId, type Result } from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import type { Workflow } from '../steps/define';
import { createRun, type NewRun } from '../store/runs';

/** One `[[investigate]]` entry of a project: the workflow its windows run, the log source's mount, the tracker findings go to, and how many minutes each window spans. */
export interface WindowSchedule {
  readonly projectId: ProjectId;
  readonly workflow: Pick<Workflow, 'name' | 'fingerprint'>;
  readonly source: string;
  readonly tracker: string;
  readonly everyMinutes: number;
}

/** What a scheduled window run is created with, and the time it is created at. */
export interface WindowOptions {
  readonly release: string;
  readonly budget: MicroUsd;
  readonly deadlineSeconds: number;
  readonly now: Date;
}

/** How long after its end a window is read, so a source whose newest lines settle first, as Edgar's own failed runs do for a minute, holds all of them. */
const settleMilliseconds = 120_000;

/**
 * Finds the last whole window that ended at least two minutes before a time: windows start at multiples of the span since the epoch, so every worker agrees on them.
 * @param now The time.
 * @param everyMinutes The window's span.
 * @returns The window's start and end, as ISO times.
 */
export function windowOf(
  now: Date,
  everyMinutes: number,
): { readonly since: string; readonly until: string } {
  const span = everyMinutes * 60_000;
  const until = Math.floor((now.getTime() - settleMilliseconds) / span) * span;
  return { since: new Date(until - span).toISOString(), until: new Date(until).toISOString() };
}

/**
 * Builds the run one schedule starts for its last whole window; the trigger key names the source and the window's end, so a repeat in the same window finds the run instead of making a second.
 * @param schedule The schedule.
 * @param options The release, budget, deadline and the time.
 * @returns The new run.
 */
export function windowRun(schedule: WindowSchedule, options: WindowOptions): NewRun {
  const { since, until } = windowOf(options.now, schedule.everyMinutes);
  return {
    projectId: schedule.projectId,
    workflow: schedule.workflow,
    release: options.release,
    triggerKey: `investigate:${schedule.source}:${until}`,
    title: `Investigate ${schedule.source} from ${since} to ${until}`,
    ticket: null,
    requestedBy: null,
    budget: options.budget,
    deadline: new Date(options.now.getTime() + options.deadlineSeconds * 1000),
    settings: { mode: 'investigate', tracker: schedule.tracker },
    input: { source: schedule.source, tracker: schedule.tracker, since, until },
    actor: { kind: 'engine', id: 'schedule' },
  };
}

/**
 * Starts the run of every schedule's last whole window that has none yet, all in one transaction; safe to call from every worker as often as wanted.
 * shortcut: a window missed while no worker ran is skipped, never backfilled; read the windows since the last run per schedule if a gap must be covered.
 * @param database The database.
 * @param schedules The `[[investigate]]` entries of every project.
 * @param options The release, budget, deadline and the time.
 * @returns How many runs this call created, or the database failure.
 */
export async function startWindows(
  database: Database,
  schedules: readonly WindowSchedule[],
  options: WindowOptions,
): Promise<Result<number, DatabaseFailure>> {
  return transaction(database, async (open) => {
    let created = 0;
    for (const schedule of schedules) {
      const run = await createRun(open, windowRun(schedule, options));
      if (run.created) created += 1;
    }
    return ok(created);
  });
}

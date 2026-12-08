import { quietMinutes, waitMinutes, type WorkspaceFile } from '@edgar/configuration';
import { memberId, notifyChannels, ok, runId, type Result } from '@edgar/core';
import { read, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { enqueuePersonal, personalSubscriber, pullSignal } from '@edgar/engine';

/** When reminders go out: the minutes a run waits before the first and between the ones after it, and the quiet hours, as minutes after midnight in the zone, when no reminder goes out. */
export interface ReminderPlan {
  readonly firstAfter: number;
  readonly every: number;
  readonly quiet: { readonly from: number; readonly to: number } | undefined;
  readonly zone: string;
}

/** A run that waits on a person, the wait step it waits in, and since when. */
interface WaitingRun {
  readonly id: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly requested_by: string | null;
  readonly step: string;
  readonly name: string;
  readonly since: Date;
}

/**
 * Reads the reminder plan of `[reminders]`, with its quiet hours in the workspace's zone.
 * @param reminders The parsed `[reminders]`, absent when edgar.toml has none.
 * @param zone The IANA zone quiet hours follow, EDGAR_TIME_ZONE.
 * @returns The plan, or undefined when reminders are off, so nothing is reminded.
 */
export function reminderPlanOf(
  reminders: WorkspaceFile['reminders'],
  zone: string,
): ReminderPlan | undefined {
  if (reminders === undefined || !reminders.enabled) return undefined;
  const firstAfter = waitMinutes(reminders.first_after);
  const every = waitMinutes(reminders.every);
  if (firstAfter === undefined || every === undefined)
    throw new Error('[reminders] passed its schema with a wait it cannot read');
  return { firstAfter, every, quiet: quietMinutes(reminders.quiet), zone };
}

/**
 * Reads the time of day in a zone.
 * @param now The time.
 * @param zone The IANA zone.
 * @returns The minutes after midnight there.
 */
function minuteIn(now: Date, zone: string): number {
  const format = { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const parts = new Intl.DateTimeFormat('en-GB', format).formatToParts(now);
  const part = (type: 'hour' | 'minute') => Number(parts.find((one) => one.type === type)?.value);
  return part('hour') * 60 + part('minute');
}

/**
 * Finds the latest reminder due for a run, or none during quiet hours; reminders missed while quiet are not sent one by one, so the end of a quiet window sends only the latest.
 * @param since When the run started waiting.
 * @param now The time of the pass.
 * @param plan The reminder plan.
 * @returns The reminder's number, from 1, or undefined when none is due yet or the hours are quiet.
 */
export function dueReminder(since: Date, now: Date, plan: ReminderPlan): number | undefined {
  const waited = (now.getTime() - since.getTime()) / 60_000;
  if (waited < plan.firstAfter) return undefined;
  if (plan.quiet !== undefined) {
    const minute = minuteIn(now, plan.zone);
    const { from, to } = plan.quiet;
    const quiet = from < to ? minute >= from && minute < to : minute >= from || minute < to;
    if (quiet) return undefined;
  }
  return 1 + Math.floor((waited - plan.firstAfter) / plan.every);
}

/**
 * Lists the runs that wait on the person who started them, each once with the wait step it waits in and when that wait first began; a run whose held draft asks while it watches its pull request is left out, since that run sends its own one reminder in the question's thread.
 * shortcut: only the person who started a run is reminded, since a run does not record who else may answer; remind them too once it does.
 * @param database The worker's database.
 * @returns The runs, or the database failure.
 */
function waitingRuns(database: Database): Promise<Result<readonly WaitingRun[], DatabaseFailure>> {
  return read(database, (reader) =>
    reader
      .selectFrom('runs')
      .innerJoin('steps', 'steps.run_id', 'runs.id')
      .innerJoin('step_events', (join) =>
        join
          .onRef('step_events.run_id', '=', 'runs.id')
          .onRef('step_events.step_id', '=', 'steps.id'),
      )
      .select(['runs.id', 'runs.title', 'runs.ticket', 'runs.requested_by'])
      .select(['steps.id as step', 'steps.name'])
      .select((eb) => eb.fn.min('step_events.at').as('since'))
      .where('runs.status', '=', 'waiting')
      .where('runs.waiting_on', '=', 'person')
      .where('runs.wait_signal', 'is distinct from', pullSignal)
      .where('runs.requested_by', 'is not', null)
      .where('steps.status', '=', 'waiting')
      .where('step_events.type', '=', 'run_waiting')
      // A run that wakes while its step still waits writes run_waiting again; the wait began at the first one.
      .groupBy([
        'runs.id',
        'runs.title',
        'runs.ticket',
        'runs.requested_by',
        'steps.id',
        'steps.name',
      ])
      .execute(),
  );
}

/**
 * Queues one reminder of a waiting run for the person who started it, on the channels they chose for a run that waits on them, repeating the question it waits on; its dedupe key names the run, the wait step and the reminder's number, so a second pass or worker queues it once.
 * @param database The worker's database.
 * @param run The waiting run.
 * @param reminder The reminder's number.
 * @returns Whether it was queued now, false when an earlier pass queued it, or the database failure.
 */
async function remind(
  database: Database,
  run: WaitingRun,
  reminder: number,
): Promise<Result<boolean, DatabaseFailure>> {
  const dedupeKey = `remind:${run.id}:${run.step}:${reminder}`;
  const person = memberId.parse(run.requested_by);
  const subscribers = notifyChannels.map((channel) => personalSubscriber(person, channel));
  return transaction(database, async (open) => {
    const queued = await open
      .selectFrom('outbox')
      .select('id')
      .where('subscriber', 'in', subscribers)
      .where('dedupe_key', '=', dedupeKey)
      .executeTakeFirst();
    if (queued !== undefined) return ok(false);
    const asked = await open
      .selectFrom('questions')
      .select('prompt')
      .where('run_id', '=', run.id)
      .where('wait_step', '=', run.name)
      .orderBy('asked_at', 'desc')
      .executeTakeFirst();
    const card = {
      id: run.ticket ?? undefined,
      url: undefined,
      title: run.title,
      source: undefined,
    };
    await enqueuePersonal(open, {
      runId: runId.parse(run.id),
      event: 'waiting',
      dedupeKey,
      notice: { kind: 'question', card, question: asked?.prompt ?? 'It waits for your answer.' },
      people: [person],
    });
    return ok(true);
  });
}

/**
 * Looks once at every run that waits on a person and queues the latest reminder each one is due, outside quiet hours; a run that stopped waiting is no longer read, so its reminders stop.
 * @param database The worker's database.
 * @param plan The reminder plan.
 * @param now The time of the pass.
 * @returns How many reminders this pass queued, as `checked`, or the database failure.
 */
export async function watchReminders(
  database: Database,
  plan: ReminderPlan,
  now: Date,
): Promise<Result<{ readonly checked: number }, DatabaseFailure>> {
  const runs = await waitingRuns(database);
  if (!runs.ok) return runs;
  let checked = 0;
  for (const run of runs.value) {
    const reminder = dueReminder(run.since, now, plan);
    if (reminder === undefined) continue;
    const queued = await remind(database, run, reminder);
    if (!queued.ok) return queued;
    if (queued.value) checked += 1;
  }
  return ok({ checked });
}

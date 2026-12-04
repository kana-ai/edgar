import { memberId, notifyChannels, ok, type MemberId, type Result } from '@edgar/core';
import { read, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { choicesOf, enqueuePersonal, notReplay } from '@edgar/engine';
import { sql } from 'kysely';

/** The hour of the day, in the workspace's zone, in which each person's daily summary is queued. */
const digestHour = 9;

/** The window a daily summary counts ended runs over, in milliseconds. */
const digestWindow = 86_400_000;

/** What one person's daily summary counts: their runs that succeeded and failed in the window, and those that wait on them now. */
interface Tally {
  readonly finished: number;
  readonly failed: number;
  readonly waiting: number;
}

/**
 * Reads the date and the hour in a zone.
 * @param now The time.
 * @param zone The IANA zone.
 * @returns The date there, as YYYY-MM-DD, and the hour, from 0 to 23.
 */
function localTime(now: Date, zone: string): { readonly date: string; readonly hour: number } {
  const format = {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  } as const;
  const parts = new Intl.DateTimeFormat('en-GB', format).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day' | 'hour') =>
    parts.find((one) => one.type === type)?.value ?? '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) };
}

/**
 * Writes a person's daily summary in plain sentences.
 * @param tally Their runs that finished and failed in the last 24 hours, and those that wait on them now.
 * @returns The sentences.
 */
function digestText(tally: Tally): string {
  const runs = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`;
  const waits = tally.waiting === 1 ? 'waits' : 'wait';
  return `In the last 24 hours, ${runs(tally.finished)} you started finished and ${tally.failed} failed. ${runs(tally.waiting)} ${waits} on you now.`;
}

/**
 * Lists the people who chose a daily summary and have none queued for the day yet.
 * @param database The worker's database.
 * @param keyOf The day's dedupe key of a person.
 * @returns The people, or the database failure.
 */
function dueMembers(
  database: Database,
  keyOf: (member: MemberId) => string,
): Promise<Result<readonly MemberId[], DatabaseFailure>> {
  return read(database, async (reader) => {
    const rows = await reader
      .selectFrom('members')
      .select('id')
      .where('archived_at', 'is', null)
      .execute();
    const choices = await choicesOf(
      reader,
      rows.map((row) => memberId.parse(row.id)),
    );
    const chosen = [...choices]
      .filter(([, choice]) => notifyChannels.some((channel) => choice.dailySummary[channel]))
      .map(([member]) => member);
    if (chosen.length === 0) return [];
    const queued = await reader
      .selectFrom('outbox')
      .select('dedupe_key')
      .where('dedupe_key', 'in', chosen.map(keyOf))
      .execute();
    const done = new Set(queued.map((row) => row.dedupe_key));
    return chosen.filter((member) => !done.has(keyOf(member)));
  });
}

/**
 * Counts, for each of some people, their runs, replays left out, that succeeded and failed in the 24 hours before now, and those that wait on them now.
 * @param database The worker's database.
 * @param members The people.
 * @param now The time of the pass.
 * @returns Each person's tally, only for a person with any run counted, or the database failure.
 */
function talliesOf(
  database: Database,
  members: readonly MemberId[],
  now: Date,
): Promise<Result<ReadonlyMap<MemberId, Tally>, DatabaseFailure>> {
  const since = new Date(now.getTime() - digestWindow);
  const ended = (status: 'succeeded' | 'failed') =>
    sql<number>`(count(*) filter (where status = ${status} and finished_at > ${since} and finished_at <= ${now}))::int`;
  return read(database, async (reader) => {
    const rows = await reader
      .selectFrom('runs')
      .select('requested_by')
      .select(ended('succeeded').as('finished'))
      .select(ended('failed').as('failed'))
      .select(
        sql<number>`(count(*) filter (where status = 'waiting' and waiting_on = 'person'))::int`.as(
          'waiting',
        ),
      )
      .where('requested_by', 'in', members)
      .where(notReplay('runs'))
      .groupBy('requested_by')
      .execute();
    return new Map(
      rows
        .filter((row) => row.finished + row.failed + row.waiting > 0)
        .map((row) => [
          memberId.parse(row.requested_by),
          { finished: row.finished, failed: row.failed, waiting: row.waiting },
        ]),
    );
  });
}

/**
 * Queues each person who chose a daily summary their own, once a day, in the 09:00 hour of the workspace's zone: how many of their runs finished and failed in the last 24 hours and how many wait on them now; a person with nothing to report gets none. The dedupe key names the person and the local date, so a second pass or worker queues nothing.
 * @param database The worker's database.
 * @param zone The workspace's IANA zone, EDGAR_TIME_ZONE.
 * @param now The time of the pass.
 * @returns How many summaries this pass queued, as `checked`, or the database failure.
 */
export async function watchDigests(
  database: Database,
  zone: string,
  now: Date,
): Promise<Result<{ readonly checked: number }, DatabaseFailure>> {
  const local = localTime(now, zone);
  if (local.hour !== digestHour) return ok({ checked: 0 });
  const keyOf = (member: MemberId) => `daily:${member}:${local.date}`;
  const due = await dueMembers(database, keyOf);
  if (!due.ok) return due;
  if (due.value.length === 0) return ok({ checked: 0 });
  const tallies = await talliesOf(database, due.value, now);
  if (!tallies.ok) return tallies;
  for (const [member, tally] of tallies.value) {
    const queued = await transaction(database, async (open) =>
      ok(
        await enqueuePersonal(open, {
          runId: null,
          event: 'dailySummary',
          dedupeKey: keyOf(member),
          notice: { kind: 'health', state: 'daily', summary: digestText(tally) },
          people: [member],
        }),
      ),
    );
    if (!queued.ok) return queued;
  }
  return ok({ checked: tallies.value.size });
}

import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { seedProject, seedRun, unreachableDatabase } from '../handlers/seed';
import { watchDigests } from '../../src/process/digest';

const fresh: { current?: FreshDatabase } = {};
const unreachable = unreachableDatabase();
const nine = new Date('2026-12-01T09:05:00Z');

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

/**
 * Adds a person, with the daily summary on the channels given.
 * @param name The person's identity and address.
 * @param channels The channels they turned the daily summary on for.
 * @returns The person's id.
 */
async function person(name: string, channels: readonly ('chat' | 'email')[]): Promise<string> {
  const { database } = current();
  const row = await database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const channel of channels)
    await database
      .insertInto('member_notifications')
      .values({ member_id: row.id, event: 'dailySummary', channel, enabled: true })
      .execute();
  return row.id;
}

/**
 * Adds runs a person started: some that succeeded and failed some hours before a time, and some that wait on them.
 * @param member The person.
 * @param runs How many succeeded and failed hours ago, and how many wait on them.
 * @param runs.succeeded The hours before the time each succeeded run ended.
 * @param runs.failed The hours before the time each failed run ended.
 * @param runs.waiting How many wait on the person now.
 * @param at The time the hours count back from.
 * @returns Once stored.
 */
async function runsOf(
  member: string,
  runs: {
    readonly succeeded: readonly number[];
    readonly failed: readonly number[];
    readonly waiting: number;
  },
  at: Date = nine,
): Promise<void> {
  const { database } = current();
  const project = await seedProject(database, `project-${member}`);
  const ago = (hours: number) => new Date(at.getTime() - hours * 3_600_000);
  for (const hours of runs.succeeded)
    await seedRun(database, project, {
      requested_by: member,
      status: 'succeeded',
      finished_at: ago(hours),
    });
  for (const hours of runs.failed)
    await seedRun(database, project, {
      requested_by: member,
      status: 'failed',
      failure: { code: 'error_step_failed' },
      finished_at: ago(hours),
    });
  for (let count = 0; count < runs.waiting; count += 1)
    await seedRun(database, project, {
      requested_by: member,
      status: 'waiting',
      waiting_on: 'person',
      wake_at: new Date(nine.getTime() + 86_400_000),
    });
}

/**
 * Reads the daily summaries queued for a person.
 * @param member The person.
 * @returns Each row's subscriber, dedupe key and notice.
 */
function digestsOf(member: string) {
  return current()
    .database.selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'payload'])
    .where('subscriber', 'like', `person:${member}:%`)
    .orderBy('dedupe_key')
    .orderBy('subscriber')
    .execute();
}

beforeAll(async () => {
  fresh.current = await freshDatabase(2);
});

afterAll(async () => {
  await unreachable.destroy();
  await fresh.current?.drop();
});

describe('watchDigests', () => {
  test("queues one summary of the person's own runs in the 09:00 hour, replays left out, however many passes or workers see it", async () => {
    const { database } = current();
    const ada = await person('ada', ['chat', 'email']);
    await runsOf(ada, { succeeded: [2, 30], failed: [5], waiting: 1 });
    await seedRun(database, await seedProject(database, 'replays-of-ada'), {
      requested_by: ada,
      status: 'failed',
      failure: { code: 'error_step_failed' },
      finished_at: new Date(nine.getTime() - 3_600_000),
      settings: { replay: crypto.randomUUID() },
    });
    const early = await watchDigests(database, 'UTC', new Date('2026-12-01T08:59:00Z'));
    const passes = await Promise.all([
      watchDigests(database, 'UTC', nine),
      watchDigests(database, 'UTC', nine),
    ]);
    const later = await watchDigests(database, 'UTC', new Date('2026-12-01T09:59:00Z'));
    const after = await watchDigests(database, 'UTC', new Date('2026-12-01T10:00:00Z'));
    expect([early, later, after]).toEqual(
      Array.from({ length: 3 }, () => ({ ok: true, value: { checked: 0 } })),
    );
    expect(passes.every((pass) => pass.ok)).toBe(true);
    const summary =
      'In the last 24 hours, 1 run you started finished and 1 failed. 1 run waits on you now.';
    expect(await digestsOf(ada)).toEqual(
      ['chat', 'email'].map((channel) => ({
        subscriber: `person:${ada}:${channel}`,
        dedupe_key: `daily:${ada}:2026-12-01`,
        payload: { kind: 'health', state: 'daily', summary },
      })),
    );
  });

  test('follows the workspace zone, keyed by its local date', async () => {
    const { database } = current();
    const torontoNine = new Date('2026-12-05T14:00:00Z');
    const grace = await person('grace', ['email']);
    await runsOf(grace, { succeeded: [], failed: [1, 3], waiting: 0 }, torontoNine);
    const utcNine = await watchDigests(
      database,
      'America/Toronto',
      new Date('2026-12-05T09:05:00Z'),
    );
    const queued = await digestsOf(grace);
    const due = await watchDigests(database, 'America/Toronto', torontoNine);
    expect([utcNine, queued, due]).toMatchObject([
      { ok: true, value: { checked: 0 } },
      [],
      { ok: true },
    ]);
    expect(await digestsOf(grace)).toEqual([
      {
        subscriber: `person:${grace}:email`,
        dedupe_key: `daily:${grace}:2026-12-05`,
        payload: {
          kind: 'health',
          state: 'daily',
          summary:
            'In the last 24 hours, 0 runs you started finished and 2 failed. 0 runs wait on you now.',
        },
      },
    ]);
  });

  test('skips a person with nothing to report, and one who kept the default of no summary', async () => {
    const { database } = current();
    const [linus, alan] = await Promise.all([person('linus', ['email']), person('alan', [])]);
    await runsOf(linus, { succeeded: [26], failed: [], waiting: 0 });
    await runsOf(alan, { succeeded: [1], failed: [], waiting: 1 });
    await watchDigests(database, 'UTC', nine);
    expect([await digestsOf(linus), await digestsOf(alan)]).toEqual([[], []]);
  });

  test('returns the failure of a database it cannot read', async () => {
    const watched = await watchDigests(unreachable, 'UTC', nine);
    expect(watched.ok ? undefined : watched.error.code).toBe('error_database_unavailable');
  });
});

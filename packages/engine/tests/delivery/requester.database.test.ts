import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, ok, type MemberId, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { tellRequester, tellRequesterEnded } from '../../src/delivery/requester';
import { cancelRun } from '../../src/store/cancel';
import { release, seedProject, seedRun } from '../seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

/**
 * Inserts a person.
 * @param name Their identity and the start of their email.
 * @returns Their member id.
 */
async function personNamed(name: string): Promise<MemberId> {
  const row = await fresh.database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

/**
 * Seeds a run that a person asked for.
 * @param requester Who asked for it, or nobody.
 * @returns The run.
 */
async function runOf(requester: MemberId | null): Promise<RunId> {
  const run = await seedRun(fresh.database, await seedProject(fresh.database));
  await fresh.database
    .updateTable('runs')
    .set({ requested_by: requester, title: 'Fix the login page' })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Tells a run's requester that it ended.
 * @param run The run.
 * @param to The state it ended in.
 * @returns Once told.
 */
async function end(run: RunId, to: 'succeeded' | 'failed'): Promise<void> {
  await transaction(fresh.database, async (open) => {
    await tellRequesterEnded(open, run, to);
    return ok(undefined);
  });
}

/**
 * Cancels a waiting-to-start run as a member.
 * @param run The run.
 * @param member Who cancels it.
 * @returns Once cancelled.
 */
async function cancelAs(run: RunId, member: MemberId): Promise<void> {
  const cancelled = await transaction(fresh.database, (open) =>
    cancelRun(open, run, { kind: 'member', id: member }, release),
  );
  if (!cancelled.ok) throw new Error(`the cancel failed: ${cancelled.error.code}`);
}

/**
 * Reads the personal rows queued for a run.
 * @param run The run.
 * @returns Each row's subscriber, dedupe key and notice kind, sorted.
 */
async function personalRows(run: RunId) {
  const rows = await fresh.database
    .selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'payload'])
    .where('run_id', '=', run)
    .where('subscriber', 'like', 'person:%')
    .execute();
  return rows
    .map((row) => ({
      subscriber: row.subscriber,
      key: row.dedupe_key,
      payload: row.payload,
    }))
    .toSorted((a, b) => a.subscriber.localeCompare(b.subscriber));
}

describe('notices for the person who started a run', () => {
  test('a finished run tells them by chat, as the defaults say, naming its card', async () => {
    const ada = await personNamed('ada');
    const run = await runOf(ada);
    await end(run, 'succeeded');
    expect(await personalRows(run)).toEqual([
      {
        subscriber: `person:${ada}:chat`,
        key: `${run}:requester-ended`,
        payload: {
          kind: 'ended',
          outcome: 'finished',
          card: { title: 'Fix the login page' },
          text: 'It finished. Its page shows what it did.',
          link: 'Open run',
        },
      },
    ]);
  });

  test('a run of a card names the card by its key and links it', async () => {
    const dee = await personNamed('dee');
    const run = await runOf(dee);
    await fresh.database
      .updateTable('runs')
      .set({
        input: jsonb({ item: { key: 'ENG-7', url: 'https://tracker.example.com/ENG-7' } }),
      })
      .where('id', '=', run)
      .execute();
    await end(run, 'succeeded');
    expect(await personalRows(run)).toMatchObject([
      {
        payload: {
          card: { id: 'ENG-7', url: 'https://tracker.example.com/ENG-7' },
          link: 'Open run',
        },
      },
    ]);
  });

  test('a failed run tells them by chat and by email', async () => {
    const bo = await personNamed('bo');
    const run = await runOf(bo);
    await end(run, 'failed');
    expect((await personalRows(run)).map((row) => row.subscriber)).toEqual([
      `person:${bo}:chat`,
      `person:${bo}:email`,
    ]);
  });

  test('a run nobody asked for tells nobody', async () => {
    const run = await runOf(null);
    await end(run, 'succeeded');
    expect(await personalRows(run)).toEqual([]);
  });

  test('a change they made themselves tells them nothing, and a question waits on them once', async () => {
    const cy = await personNamed('cy');
    const run = await runOf(cy);
    const notice = {
      kind: 'question',
      card: { id: 'ENG-1', url: undefined, title: 'Fix', source: undefined },
      question: 'Which page?',
    } as const;
    await transaction(fresh.database, async (open) => {
      await tellRequester(open, run, {
        event: 'finished',
        notice,
        dedupeKey: 'mine',
        by: cy,
      });
      const asked = { event: 'waiting', notice, dedupeKey: 'asked' } as const;
      await tellRequester(open, run, asked);
      await tellRequester(open, run, asked);
      return ok(undefined);
    });
    expect((await personalRows(run)).map(({ subscriber, key }) => ({ subscriber, key }))).toEqual([
      { subscriber: `person:${cy}:chat`, key: 'asked' },
    ]);
  });

  test('a cancel by someone else tells them, and their own cancel tells them nothing', async () => {
    const di = await personNamed('di');
    const ed = await personNamed('ed');
    const theirs = await runOf(di);
    const own = await runOf(di);
    await cancelAs(theirs, ed);
    await cancelAs(own, di);
    expect((await personalRows(theirs)).map((row) => row.payload)).toEqual([
      {
        kind: 'ended',
        outcome: 'cancelled',
        card: { title: 'Fix the login page' },
        text: 'ed cancelled it.',
        link: 'Open run',
      },
      {
        kind: 'ended',
        outcome: 'cancelled',
        card: { title: 'Fix the login page' },
        text: 'ed cancelled it.',
        link: 'Open run',
      },
    ]);
    expect(await personalRows(own)).toEqual([]);
  });
});

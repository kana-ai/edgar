import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, ok, type MemberId, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import type { QueuedNotice } from '../../src/delivery/notify';
import { tellEnded } from '../../src/delivery/endings';
import { report } from '../../src/delivery/report';
import { tellRequesterEnded } from '../../src/delivery/requester';
import { cancelRun } from '../../src/store/cancel';
import { release, seedProject, seedRun, sendBack } from '../seed';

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
    await (to === 'failed' ? tellEnded(open, run, 'failed') : tellRequesterEnded(open, run, to));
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

/**
 * Ends a run whose work was left unfinished, as a workflow's last step and the engine after it do.
 * @param run The run.
 * @returns Once told.
 */
async function endUnfinished(run: RunId): Promise<void> {
  await transaction(fresh.database, async (open) => {
    await tellRequesterEnded(open, run, 'unfinished', { text: 'I pushed nothing.' });
    return ok(undefined);
  });
  await end(run, 'succeeded');
}

describe('notices for the person who started a run', () => {
  test('a finished run tells them on one channel, by email when they linked no chat account, naming its card', async () => {
    const ada = await personNamed('ada');
    const run = await runOf(ada);
    await end(run, 'succeeded');
    expect(await personalRows(run)).toEqual([
      {
        subscriber: `person:${ada}:email`,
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

  test('a failed run tells them nothing, by chat or by email, since its card says why', async () => {
    const bo = await personNamed('bo');
    const run = await runOf(bo);
    await end(run, 'failed');
    expect(await personalRows(run)).toEqual([]);
  });

  test('a run that left its work unfinished says why, in place of the plain ending after it', async () => {
    const fay = await personNamed('fay');
    const run = await runOf(fay);
    await endUnfinished(run);
    expect(await personalRows(run)).toEqual([
      {
        subscriber: `person:${fay}:email`,
        key: `${run}:requester-ended`,
        payload: {
          kind: 'ended',
          outcome: 'stopped',
          card: { title: 'Fix the login page' },
          text: 'I pushed nothing.',
          link: 'Open run',
        },
      },
    ]);
  });

  test.each([
    ['by email only hears it there, once', true, ['email']],
    ['nowhere hears nothing', false, []],
  ] as const)(
    'a person who chose to hear finished runs %s when one is left unfinished',
    async (name, email, channels) => {
      const person = await personNamed(name);
      const run = await runOf(person);
      await fresh.database
        .insertInto('member_notifications')
        .values([
          { member_id: person, event: 'finished', channel: 'chat', enabled: false },
          { member_id: person, event: 'finished', channel: 'email', enabled: email },
        ])
        .execute();
      await endUnfinished(run);
      const rows = await personalRows(run);
      expect(rows.map((row) => row.subscriber)).toEqual(
        channels.map((channel) => `person:${person}:${channel}`),
      );
      for (const row of rows) expect(row.payload).toMatchObject({ text: 'I pushed nothing.' });
    },
  );

  test('a run nobody asked for tells nobody', async () => {
    const run = await runOf(null);
    await endUnfinished(run);
    expect(await personalRows(run)).toEqual([]);
  });

  test('a cancel tells them nothing, whoever cancelled it', async () => {
    const di = await personNamed('di');
    const ed = await personNamed('ed');
    const theirs = await runOf(di);
    const own = await runOf(di);
    await cancelAs(theirs, ed);
    await cancelAs(own, di);
    expect(await personalRows(theirs)).toEqual([]);
    expect(await personalRows(own)).toEqual([]);
  });

  test('tells whoever asked again that a run finished after it stopped once and was sent back, and not how it stopped', async () => {
    const run = await runOf(await personNamed(`sent-back-${crypto.randomUUID()}`));
    await end(run, 'failed');
    await sendBack(fresh.database, run);
    await end(run, 'succeeded');
    await end(run, 'succeeded');
    const told = await fresh.database
      .selectFrom('outbox')
      .select(sql<string>`payload->>'outcome'`.as('outcome'))
      .where('run_id', '=', run)
      .orderBy('id')
      .execute();
    expect(told.map((row) => row.outcome)).toEqual(['finished']);
  });
});

/** A review done on one pull request, as card.revise and pr.review queue it. */
const reviewDone: QueuedNotice = {
  kind: 'review_done',
  card: undefined,
  summary: 'Performed the requested review and fixes.',
  behalf: undefined,
  pulls: [
    {
      repository: 'acme/web',
      number: 7,
      url: 'https://forge.example.com/acme/web/pull/7',
      title: 'Fix the login page',
    },
  ],
  risk: undefined,
};

/** How the person who asked for a run hears notices in a test. */
interface Asker {
  readonly linked: boolean;
  readonly chat?: boolean;
  readonly email?: boolean;
  readonly left?: boolean;
}

/**
 * Inserts a person under a fresh name, with their chat account, choices for finished runs, and whether they left.
 * @param asker How they hear notices.
 * @returns Their member id.
 */
async function askerOf(asker: Asker): Promise<MemberId> {
  const person = await personNamed(`acme-${crypto.randomUUID()}`);
  await fresh.database
    .updateTable('members')
    .set({
      chat_user: asker.linked ? `U${crypto.randomUUID().slice(0, 8)}` : null,
      chat_handle: asker.linked ? 'acme' : null,
      ...(asker.left === true ? { archived_at: sql`created_at + interval '1 second'` } : {}),
    })
    .where('id', '=', person)
    .execute();
  const choices = (['chat', 'email'] as const).flatMap((channel) => {
    const enabled = asker[channel];
    return enabled === undefined
      ? []
      : [{ member_id: person, event: 'finished', channel, enabled }];
  });
  if (choices.length > 0)
    await fresh.database.insertInto('member_notifications').values(choices).execute();
  return person;
}

/**
 * Queues a run's notice as a workflow's notify port does, and reads every row it queued.
 * @param run The run.
 * @param notice The notice.
 * @returns Each row's subscriber and dedupe key.
 */
async function routed(run: RunId, notice: QueuedNotice) {
  const dedupeKey = `${run}:${notice.kind}:${crypto.randomUUID()}`;
  await transaction(fresh.database, async (open) => {
    await report(open, { runId: run, dedupeKey, notice });
    return ok(undefined);
  });
  const rows = await fresh.database
    .selectFrom('outbox')
    .select(['subscriber', 'dedupe_key'])
    .where('run_id', '=', run)
    .execute();
  expect(rows.every((row) => row.dedupe_key === dedupeKey)).toBe(true);
  return rows.map((row) => row.subscriber);
}

/** A request done, the finish a run's person hears as the result of their request. */
const requestDone: QueuedNotice = {
  kind: 'ended',
  outcome: 'finished',
  card: { id: undefined, url: undefined, title: 'Fix the login page', source: undefined },
  text: 'It finished. Its page shows what it did.',
};

describe("a reply to one person's own request", () => {
  test.each([
    ['in chat when they linked an account', { linked: true }, 'chat'],
    ['by email when they linked no chat account', { linked: false }, 'email'],
    ['by email when they turned chat off', { linked: true, chat: false, email: true }, 'email'],
    ['nowhere when they turned both off', { linked: true, chat: false, email: false }, undefined],
  ] as const)(
    'is queued for the person who asked %s, and never for the channel',
    async (_case, asker, channel) => {
      const person = await askerOf(asker);
      const run = await runOf(person);
      expect(await routed(run, requestDone)).toEqual(
        channel === undefined ? ['notifier'] : [`person:${person}:${channel}`],
      );
    },
  );

  test('is kept as a notifier row, which delivery skips, when nobody asked for the run or they left', async () => {
    const left = await askerOf({ linked: true, left: true });
    expect(await routed(await runOf(null), requestDone)).toEqual(['notifier']);
    expect(await routed(await runOf(left), requestDone)).toEqual(['notifier']);
  });

  test('tells nobody by email of an announcement when the person who asked linked no chat account', async () => {
    const person = await askerOf({ linked: false });
    const ready: QueuedNotice = {
      kind: 'pulls_ready',
      card: undefined,
      change: undefined,
      summary: 'Fix the login page',
      source: undefined,
      behalf: undefined,
      pulls: [
        {
          repository: 'acme/web',
          number: 7,
          url: 'https://forge.example.com/acme/web/pull/7',
          title: 'Fix the login page',
        },
      ],
      risk: undefined,
    };
    expect(await routed(await runOf(person), ready)).toEqual(['notifier']);
  });

  test('leaves an announcement where the notifier posts, and tells the person who asked in chat', async () => {
    const person = await askerOf({ linked: true });
    const ready: QueuedNotice = {
      kind: 'pulls_ready',
      card: undefined,
      change: undefined,
      summary: 'Fix the login page',
      source: undefined,
      behalf: undefined,
      pulls: [
        {
          repository: 'acme/web',
          number: 7,
          url: 'https://forge.example.com/acme/web/pull/7',
          title: 'Fix the login page',
        },
      ],
      risk: undefined,
    };
    expect((await routed(await runOf(person), ready)).toSorted()).toEqual([
      'notifier',
      `person:${person}:chat`,
    ]);
  });
});

describe('a review done', () => {
  test.each([
    ['in chat when they linked an account', { linked: true }, 'chat'],
    ['by email when they linked no chat account', { linked: false }, 'email'],
    ['by email when they turned chat off', { linked: true, chat: false, email: true }, 'email'],
    ['to nobody when they turned both off', { linked: true, chat: false, email: false }, undefined],
  ] as const)(
    'is queued for the channel, and for the person who asked %s',
    async (_case, asker, channel) => {
      const person = await askerOf(asker);
      const run = await runOf(person);
      expect((await routed(run, reviewDone)).toSorted()).toEqual(
        channel === undefined ? ['notifier'] : ['notifier', `person:${person}:${channel}`],
      );
    },
  );

  test('is queued for the channel alone when nobody asked for the run or they left', async () => {
    const left = await askerOf({ linked: true, left: true });
    expect(await routed(await runOf(null), reviewDone)).toEqual(['notifier']);
    expect(await routed(await runOf(left), reviewDone)).toEqual(['notifier']);
  });

  test('is queued once for the channel and once for its person when a step queues it again', async () => {
    const person = await askerOf({ linked: true });
    const run = await runOf(person);
    for (const _attempt of [1, 2])
      await transaction(fresh.database, async (open) => {
        await report(open, { runId: run, dedupeKey: `${run}:review_done:c1`, notice: reviewDone });
        return ok(undefined);
      });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select('subscriber')
      .where('run_id', '=', run)
      .execute();
    expect(rows.map((row) => row.subscriber).toSorted()).toEqual([
      'notifier',
      `person:${person}:chat`,
    ]);
  });
});

describe('a finish after a review done', () => {
  /**
   * Reads the kinds of the notices queued for a run's person.
   * @param run The run.
   * @returns The kinds, in the order they were queued.
   */
  async function personalKinds(run: RunId): Promise<readonly string[]> {
    const rows = await fresh.database
      .selectFrom('outbox')
      .select(sql<string>`payload->>'kind'`.as('kind'))
      .where('run_id', '=', run)
      .where('subscriber', 'like', 'person:%')
      .orderBy('id')
      .execute();
    return rows.map((row) => row.kind);
  }

  test('tells the person once: the review done, with no plain finish after it', async () => {
    const run = await runOf(await askerOf({ linked: true, chat: true }));
    await routed(run, reviewDone);
    await end(run, 'succeeded');
    expect(await personalKinds(run)).toEqual(['review_done']);
  });

  test('tells the person nothing more when a run failed after its review done', async () => {
    const run = await runOf(await askerOf({ linked: true, chat: true }));
    await routed(run, reviewDone);
    await end(run, 'failed');
    expect(await personalKinds(run)).toEqual(['review_done']);
  });

  test('still tells the person a run finished after it was sent back, when its review done came before', async () => {
    const run = await runOf(await askerOf({ linked: true, chat: true }));
    await routed(run, reviewDone);
    await sendBack(fresh.database, run);
    await end(run, 'succeeded');
    expect(await personalKinds(run)).toEqual(['review_done', 'ended']);
  });

  test('still tells the person a run finished when no review done was sent', async () => {
    const run = await runOf(await askerOf({ linked: true, chat: true }));
    await end(run, 'succeeded');
    expect(await personalKinds(run)).toEqual(['ended']);
  });
});

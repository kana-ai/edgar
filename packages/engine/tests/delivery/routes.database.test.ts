import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  memberId,
  ok,
  type MemberId,
  type NoticeDelivery,
  type NoticePull,
  type Notifier,
  type RunId,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { drain } from '../../src/delivery/drain';
import { tellEnded } from '../../src/delivery/endings';
import {
  deliverNotice,
  enqueueHealth,
  followThread,
  notifierSubscriber,
  type AskedNotice,
  type QueuedNotice,
} from '../../src/delivery/notify';
import { outboxLane } from '../../src/delivery/outbox';
import { outwardRedactor } from '../../src/delivery/owe';
import { deliverPersonal, personOf } from '../../src/delivery/personal';
import { enqueueQuestion, report } from '../../src/delivery/report';
import { tellRequesterEnded } from '../../src/delivery/requester';
import { cancelRun } from '../../src/store/cancel';
import { release, seedCardThread, seedProject, seedRun, sendBack } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * This test's database, once beforeEach made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeEach did not run');
  return fresh.current.database;
}

beforeEach(async () => {
  fresh.current = await freshDatabase();
});

afterEach(async () => {
  await fresh.current?.drop();
});

const card = { id: 'ACME-7', url: undefined, title: 'Fix the login', source: undefined };
const pull: NoticePull = {
  repository: 'acme/web',
  number: 7,
  url: 'https://forge.example.com/acme/web/pull/7',
  title: 'Fix the login',
};
const ready: Extract<QueuedNotice, { readonly kind: 'pulls_ready' }> = {
  kind: 'pulls_ready',
  card,
  change: undefined,
  summary: 'Fix the login',
  source: undefined,
  behalf: undefined,
  pulls: [pull],
  risk: undefined,
};
const done: QueuedNotice = {
  kind: 'review_done',
  card,
  summary: 'Fix the login',
  behalf: undefined,
  pulls: [pull],
  risk: undefined,
};
const question: AskedNotice = { kind: 'question', card, question: 'Ship it?' };
const declined: Extract<QueuedNotice, { readonly kind: 'declined' }> = {
  kind: 'declined',
  card,
  reason: 'A person must rotate the key.',
};
const options = [{ id: 'yes', label: 'Yes' }];

/**
 * Builds an ask that follows a question.
 * @param named The ask's options.
 * @returns The ask.
 */
function askOf(named: readonly { readonly id: string; readonly label: string }[]): QueuedNotice {
  return {
    kind: 'ask',
    follows: 'q',
    card,
    question: 'Ship it?',
    ask: { kind: 'question', questionId: 'step', options: named, recommended: undefined },
    people: [],
  };
}

/**
 * Seeds a run that a person with a linked chat account asked for.
 * @returns The run and the person.
 */
async function askedRun(): Promise<{ readonly run: RunId; readonly who: MemberId }> {
  const row = await database()
    .insertInto('members')
    .values({
      identity: 'acme-ada',
      email: 'ada@example.com',
      display_name: 'Ada',
      chat_user: 'U0ADA00001',
      chat_handle: 'ada',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const who = memberId.parse(row.id);
  const run = await seedRun(database(), await seedProject(database()));
  await database().updateTable('runs').set({ requested_by: who }).where('id', '=', run).execute();
  return { run, who };
}

/**
 * Queues a run's notice where the reporting table routes it.
 * @param run The run.
 * @param notice The notice.
 * @param key Its dedupe key.
 * @returns Once stored or skipped.
 */
async function queue(run: RunId, notice: QueuedNotice, key = 'q'): Promise<void> {
  await transaction(database(), async (open) => {
    await (notice.kind === 'question'
      ? enqueueQuestion(open, { runId: run, dedupeKey: key, notice })
      : report(open, { runId: run, dedupeKey: key, notice }));
    return ok(undefined);
  });
}

/**
 * Reads the subscribers of every row queued, sorted.
 * @returns The subscribers.
 */
async function queued(): Promise<readonly string[]> {
  const rows = await database().selectFrom('outbox').select('subscriber').execute();
  return rows.map((row) => row.subscriber).toSorted();
}

/** A chat notifier that posts to channels and threads and holds direct conversations, and a mail list that mails the admins; each records what it sent. */
function notifiers() {
  const chatted: NoticeDelivery[] = [];
  const mailed: NoticeDelivery[] = [];
  const direct: NoticeDelivery[] = [];
  const recorded = async (delivery: NoticeDelivery) => {
    direct.push(delivery);
    return ok(undefined);
  };
  const chat = {
    personal: {
      channel: 'chat',
      service: 'Teamchat',
      send: recorded,
      holds: (thread) => thread.startsWith('direct-'),
    },
    post: async (delivery) => {
      chatted.push(delivery);
      const { notice } = delivery;
      if ('thread' in notice && notice.thread !== undefined) return ok({ thread: notice.thread });
      return ok({
        thread: `${delivery.to === undefined ? 'channel' : 'direct'}-${chatted.length}`,
      });
    },
    find: async () => ok('absent' as const),
  } satisfies Notifier;
  const mail = {
    personal: { channel: 'email', service: 'Mail', send: recorded },
    post: async (delivery) => {
      mailed.push(delivery);
      return ok({ thread: `mail-${mailed.length}` });
    },
    find: async () => ok('absent' as const),
  } satisfies Notifier;
  return { chat, mail, chatted, mailed, direct };
}

/**
 * Delivers every queued row as workers do: the first notifier is chat, the second a mail list, and personal rows go to their person.
 * @param mounted The two notifiers.
 * @returns Once drained.
 */
async function deliver(mounted: ReturnType<typeof notifiers>): Promise<void> {
  const senders = [mounted.chat.personal, mounted.mail.personal];
  const lane = outboxLane(
    (message, signal) => {
      if (personOf(message.subscriber) !== undefined)
        return deliverPersonal(database(), senders, message, signal, () => undefined, mounted.chat);
      return message.subscriber === notifierSubscriber
        ? deliverNotice(database(), mounted.chat, message, signal, undefined, ['mail'])
        : deliverNotice(database(), mounted.mail, message, signal);
    },
    release,
    outwardRedactor([]),
  );
  await drain(database(), lane, {
    batch: 20,
    maxBatches: 8,
    signal: new AbortController().signal,
    log: () => undefined,
  });
}

/**
 * Queues a health notice of one kind.
 * @param event Its kind of message.
 * @returns Once stored or skipped.
 */
async function health(event: 'feed_problem' | 'outage' | 'own_fault' | 'other'): Promise<void> {
  await transaction(database(), async (open) => {
    const summary = 'The acme feed failed 3 polls in a row.';
    await enqueueHealth(open, {
      runId: null,
      dedupeKey: `health:${event}`,
      event,
      state: 'unhealthy',
      summary,
    });
    return ok(undefined);
  });
}

/**
 * Cancels a run as a member or as the feeder whose card closed.
 * @param run The run.
 * @param kind Who cancels it.
 * @returns Once cancelled.
 */
async function cancel(run: RunId, kind: 'member' | 'feeder'): Promise<void> {
  const id = kind === 'member' ? 'member-1' : 'tracker';
  const cancelled = await transaction(database(), (open) =>
    cancelRun(open, run, { kind, id }, release),
  );
  if (!cancelled.ok) throw new Error(`the cancel failed: ${cancelled.error.code}`);
}

describe('the reporting table', () => {
  test('a ready pull request goes to the requests channel and to its asker by direct message, never to a mail list, and says it is ready', async () => {
    const { run, who } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...ready, draft: false });
    await deliver(mounted);
    expect(await queued()).toEqual(['notifier', 'notifier:mail', `person:${who}:chat`]);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['pulls_ready', undefined],
    ]);
    expect(mounted.chatted[0]?.notice).toMatchObject({ draft: false });
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['pulls_ready']);
    expect(mounted.mailed).toEqual([]);
  });

  test('a review done goes to its asker only', async () => {
    const { run, who } = await askedRun();
    const mounted = notifiers();
    await queue(run, done);
    await deliver(mounted);
    expect(await queued()).toEqual([`person:${who}:chat`]);
    expect([mounted.chatted, mounted.mailed]).toEqual([[], []]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
  });

  test('a request done goes to its asker only', async () => {
    const { run, who } = await askedRun();
    await transaction(database(), async (open) => {
      await tellRequesterEnded(open, run, 'succeeded');
      return ok(undefined);
    });
    expect(await queued()).toEqual([`person:${who}:chat`]);
  });

  test('a question goes to the questions channel once per card, and a later ask goes in its thread, never to a mail list', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, question, 'q');
    await deliver(mounted);
    await queue(run, { ...question, question: 'Ship it today?' }, 'q-2');
    await queue(run, askOf(options), 'a-2');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['question', undefined],
      ['ask', undefined],
    ]);
    expect(mounted.chatted[1]?.notice).toMatchObject({ thread: 'channel-1' });
    expect(mounted.mailed).toEqual([]);
  });

  test('a decline that needs a person goes to the questions channel, never to a mail list', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, declined);
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['declined']);
    expect([mounted.direct, mounted.mailed]).toEqual([[], []]);
  });

  test("a thread's status goes into that thread only", async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, question);
    await deliver(mounted);
    await transaction(database(), async (open) => {
      await followThread(open, run, 'u', {
        kind: 'answered',
        by: { name: 'Ada', email: undefined },
      });
      return ok(undefined);
    });
    await deliver(mounted);
    expect(mounted.chatted.at(-1)?.notice).toMatchObject({
      kind: 'question_update',
      thread: 'channel-1',
    });
    expect([mounted.direct, mounted.mailed]).toEqual([[], []]);
  });

  test("a pull request review's question and its result go to the pull request's author by direct message", async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...question, personal: true });
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['question', { email: 'ada@example.com', chatUser: 'U0ADA00001' }],
    ]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
    expect(mounted.mailed).toEqual([]);
  });

  test('a stopped or failed run is told on its card only', async () => {
    const { run } = await askedRun();
    await seedCardThread(database(), run);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'failed');
      return ok(undefined);
    });
    expect(await queued()).toEqual(['notifier']);
    const owed = await database()
      .selectFrom('owed_writes')
      .select('slot')
      .where('run_id', '=', run)
      .execute();
    expect(owed).toEqual([{ slot: `comment:ended:${run}` }]);
  });

  test('a cancelled run is told nowhere', async () => {
    const { run } = await askedRun();
    await cancel(run, 'member');
    expect(await queued()).toEqual([]);
  });

  test('a feed or credential problem a person must fix is mailed to the admins only', async () => {
    const mounted = notifiers();
    await health('feed_problem');
    await deliver(mounted);
    expect(mounted.mailed.map(({ notice }) => notice.kind)).toEqual(['health']);
    expect([mounted.chatted, mounted.direct]).toEqual([[], []]);
  });

  test.each(['outage', 'own_fault', 'other'] as const)(
    'a health notice of kind %s stays on the run page and in the logs',
    async (event) => {
      await health(event);
      expect(await queued()).toEqual([]);
    },
  );

  test('a stored row whose kind the table does not list posts nothing, and an old queued stop update is read and skipped', async () => {
    const rows = [
      ['unlisted', { kind: 'shouted', text: 'Hello' }],
      [
        'stop',
        { kind: 'question_update', question: 'q', update: { kind: 'ended', outcome: 'failed' } },
      ],
    ] as const;
    for (const [key, payload] of rows) {
      const run = await seedRun(database(), await seedProject(database()));
      await database()
        .insertInto('outbox')
        .values({
          subscriber: notifierSubscriber,
          run_id: run,
          dedupe_key: key,
          payload: jsonb(payload),
          max_attempts: 1,
        })
        .execute();
    }
    const mounted = notifiers();
    await deliver(mounted);
    const statuses = await database()
      .selectFrom('outbox')
      .select(['dedupe_key', 'status'])
      .orderBy('dedupe_key')
      .execute();
    expect([mounted.chatted, mounted.mailed, mounted.direct]).toEqual([[], [], []]);
    expect(statuses).toEqual([
      { dedupe_key: 'stop', status: 'skipped' },
      { dedupe_key: 'unlisted', status: 'dead' },
    ]);
  });
});

describe('junk no person should read', () => {
  test('eight shapes the reporting table sends nowhere', async () => {
    const mounted = notifiers();
    await health('own_fault');
    const { run: reposted } = await askedRun();
    await queue(reposted, { ...question, personal: true }, 'q');
    await deliver(mounted);
    await queue(reposted, { ...question, personal: true }, 'q-2');
    const twice = await seedRun(database(), await seedProject(database()));
    for (const _time of [1, 2]) {
      await transaction(database(), async (open) => {
        await tellEnded(open, twice, 'failed');
        return ok(undefined);
      });
      await sendBack(database(), twice);
    }
    const junk = await seedRun(database(), await seedProject(database()));
    const shapes: readonly QueuedNotice[] = [
      { ...declined, reason: ' ' },
      askOf([]),
      askOf([{ id: 'yes', label: '' }]),
      { ...question, question: 'The build is red. Should I ship the docs?' },
      { ...question, card: { ...card, title: '{"decision":"stop"}' } },
      { ...ready, summary: '{"pulls":[]}' },
    ];
    for (const [index, shape] of shapes.entries()) await queue(junk, shape, `junk-${index}`);
    const merged = await seedRun(database(), await seedProject(database()));
    await queue(merged, ready, 'ready');
    await deliver(mounted);
    await cancel(merged, 'feeder');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'pulls_ready']);
    expect(mounted.mailed).toEqual([]);
    const rows = await database().selectFrom('outbox').select('run_id').execute();
    expect(
      rows.filter((row) => row.run_id === junk || row.run_id === twice || row.run_id === null),
    ).toEqual([]);
  });
});

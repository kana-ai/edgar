import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  memberId,
  ok,
  problem,
  stepId,
  type MemberId,
  type NoticeDelivery,
  type NoticePull,
  type Notifier,
  type ProviderError,
  type RunId,
} from '@edgar/core';
import { sql } from 'kysely';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { drain } from '../../src/delivery/drain';
import { tellEnded } from '../../src/delivery/endings';
import {
  deliverNotice,
  enqueueAsk,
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
import { routeOf } from '../../src/delivery/routes';
import { errors } from '../../src/error';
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
/** What the person who asked for a run set up: whether they linked a chat account, and whether they turned every notice of a run waiting on them off. */
interface Asker {
  readonly linked?: boolean;
  readonly quiet?: boolean;
}

/**
 * Seeds a run that a person asked for, with a linked chat account unless told otherwise.
 * @param asker What they set up.
 * @returns The run and the person.
 */
async function askedRun(
  asker: Asker = {},
): Promise<{ readonly run: RunId; readonly who: MemberId }> {
  const row = await database()
    .insertInto('members')
    .values({
      identity: `acme-${crypto.randomUUID()}`,
      email: 'ada@example.com',
      display_name: 'Ada',
      ...(asker.linked === false ? {} : { chat_user: 'U0ADA00001', chat_handle: 'ada' }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const who = memberId.parse(row.id);
  if (asker.quiet === true)
    await database()
      .insertInto('member_notifications')
      .values([
        { member_id: who, event: 'waiting', channel: 'chat', enabled: false },
        { member_id: who, event: 'waiting', channel: 'email', enabled: false },
      ])
      .execute();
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

const wait = { id: stepId.parse('00000000-0000-4000-8000-000000000002'), name: 'approve' };

/**
 * Records the question a run waits on and queues its ask, as a run that parks at a person wait does.
 * @param run The run.
 * @param labels The labels of the options the wait offers.
 * @returns Once queued or skipped.
 */
async function askAt(run: RunId, labels: readonly string[] = ['Yes']): Promise<void> {
  await transaction(database(), async (open) => {
    await open
      .insertInto('questions')
      .values({
        run_id: run,
        wait_step: wait.name,
        prompt: 'Ship it?',
        options: jsonb(labels.map((label, index) => ({ optionId: `option-${index}`, label }))),
      })
      .execute();
    await enqueueAsk(open, run, wait);
    return ok(undefined);
  });
}

/**
 * Gives a run the card ACME-7 of a mount, read by a feed of that mount in the run's project, as intake does.
 * @param run The run.
 * @param mount The mount the card came from.
 * @param retry The run it retries, if any.
 * @returns Once stored.
 */
async function carded(run: RunId, mount: string, retry?: RunId): Promise<void> {
  const row = await database()
    .selectFrom('runs')
    .select('project_id')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('feeds')
    .values({
      project_id: row.project_id,
      extension: mount,
      name: 'acme-feed',
      settings: jsonb({}),
      poll_seconds: 60,
    })
    .execute();
  await database()
    .updateTable('runs')
    .set({
      ticket: 'ACME-7',
      settings: jsonb({ feed: 'acme-feed' }),
      retry_of: retry ?? null,
      retry_from_stage: retry === undefined ? null : 0,
    })
    .where('id', '=', run)
    .execute();
}

/**
 * Seeds a run on the card of an earlier run, as a retry of it or a run of the same card in another project, or a run of a card with the same id from another mount.
 * @param earlier The earlier run.
 * @param retry Whether the new run is a retry of it.
 * @param mount The mount the new run's card came from; the earlier one's is acme-tracker.
 * @returns The new run.
 */
async function sameCard(earlier: RunId, retry: boolean, mount = 'acme-tracker'): Promise<RunId> {
  const run = await seedRun(database(), await seedProject(database()));
  await carded(earlier, 'acme-tracker');
  await carded(run, mount, retry ? earlier : undefined);
  return run;
}

/**
 * A chat's refusal of a post into a thread whose first message is gone.
 * @returns The failure.
 */
function gone(): ProviderError {
  return {
    ...problem(errors, 'error_notice_invalid', { row: 'fake' }),
    kind: 'not_found',
    retry: 'permanent',
    progress: 'refused',
    provider: 'fake',
    operation: 'post',
    vendorCode: 'thread_not_found',
    target: undefined,
    cause: undefined,
  };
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
function notifiers(goneThread?: string) {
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
      const { notice } = delivery;
      if ('thread' in notice && goneThread !== undefined && notice.thread === goneThread)
        return { ok: false, error: gone() };
      chatted.push(delivery);
      if ('thread' in notice && notice.thread !== undefined) return ok({ thread: notice.thread });
      return ok({
        thread: `${delivery.to === undefined ? 'channel' : 'direct'}-${chatted.length}`,
      });
    },
    find: async (delivery) => {
      const { notice } = delivery;
      if ('thread' in notice && goneThread !== undefined && notice.thread === goneThread)
        return { ok: false, error: gone() };
      return ok('absent' as const);
    },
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
async function health(
  event: 'feed_problem' | 'admin_problem' | 'outage' | 'own_fault' | 'other',
): Promise<void> {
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

  test('a review done goes to the requests channel and to its asker by direct message, never to a mail list', async () => {
    const { run, who } = await askedRun();
    const mounted = notifiers();
    await queue(run, done);
    await deliver(mounted);
    expect(await queued()).toEqual(['notifier', 'notifier:mail', `person:${who}:chat`]);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['review_done', undefined],
    ]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
    expect(mounted.mailed).toEqual([]);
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
    await askAt(run);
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

  test("a pull request review's question goes to the pull request's author by direct message, and its result to the channel and the author", async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...question, personal: true, context: { pulls: [pull] } });
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['question', { email: 'ada@example.com', chatUser: 'U0ADA00001' }],
      ['review_done', undefined],
    ]);
    expect(postedDone(mounted)).not.toHaveProperty('thread');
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

  test.each(['feed_problem', 'admin_problem'] as const)(
    'a %s a person must fix is mailed to the admins only',
    async (event) => {
      const mounted = notifiers();
      await health(event);
      await deliver(mounted);
      expect(mounted.mailed.map(({ notice }) => notice.kind)).toEqual(['health']);
      expect([mounted.chatted, mounted.direct]).toEqual([[], []]);
    },
  );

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

/**
 * Reads the review done the chat notifier posted, as it was handed over.
 * @param mounted The notifiers.
 * @returns The notice, or undefined when none was posted.
 */
function postedDone(mounted: ReturnType<typeof notifiers>) {
  return mounted.chatted.find(({ notice }) => notice.kind === 'review_done')?.notice;
}

/**
 * Delivers every queued row with a mail list as the only notifier, as an email-only workspace does.
 * @param mounted The notifiers, of which only the mail list is mounted.
 * @returns Once drained.
 */
async function deliverByMail(mounted: ReturnType<typeof notifiers>): Promise<void> {
  const lane = outboxLane(
    (message, signal) =>
      personOf(message.subscriber) === undefined
        ? deliverNotice(database(), mounted.mail, message, signal)
        : deliverPersonal(database(), [mounted.mail.personal], message, signal),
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
 * Seeds another run the same person asked for, such as a retry or a revision.
 * @param who The person.
 * @returns The run.
 */
async function askedAgain(who: MemberId): Promise<RunId> {
  const run = await seedRun(database(), await seedProject(database()));
  await database().updateTable('runs').set({ requested_by: who }).where('id', '=', run).execute();
  return run;
}

/**
 * A signal nobody aborts.
 * @returns The signal.
 */
function signal(): AbortSignal {
  return new AbortController().signal;
}

/**
 * Reads the status of the first notifier's row with a dedupe key.
 * @param key The dedupe key.
 * @returns The status.
 */
async function statusOf(key: string): Promise<string> {
  const row = await database()
    .selectFrom('outbox')
    .select('status')
    .where('subscriber', '=', notifierSubscriber)
    .where('dedupe_key', '=', key)
    .executeTakeFirstOrThrow();
  return row.status;
}

/**
 * Reads the first notifier's latest row of a run and a kind as a worker claims it, on a given attempt of ten.
 * @param kind The kind of notice.
 * @param run The run it belongs to.
 * @param attempts The attempts spent, this one included.
 * @returns The claimed message.
 */
async function claimed(kind: string, run: RunId, attempts: number) {
  const row = await database()
    .selectFrom('outbox')
    .select(['id', 'payload', 'dedupe_key'])
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where(sql<boolean>`payload->>'kind' = ${kind}`)
    .orderBy('id', 'desc')
    .executeTakeFirstOrThrow();
  return {
    id: row.id,
    subscriber: notifierSubscriber,
    runId: run,
    dedupeKey: row.dedupe_key,
    payload: row.payload,
    attempts,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('lease') },
  };
}

describe('a review done and the announcement of its pull request', () => {
  const other: NoticePull = {
    ...pull,
    number: 8,
    url: 'https://forge.example.com/acme/web/pull/8',
  };

  test('replies in the thread of the announcement, from another run, and its asker hears it by direct message', async () => {
    const { run: opened, who } = await askedRun();
    const mounted = notifiers();
    await queue(opened, ready, 'ready');
    await deliver(mounted);
    const revised = await askedAgain(who);
    await queue(revised, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).toMatchObject({ thread: 'channel-1' });
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['pulls_ready', 'review_done']);
    expect(mounted.direct.at(-1)?.notice).not.toHaveProperty('thread');
    expect(mounted.mailed).toEqual([]);
  });

  test('is posted on its own, also in the shape stored before threads, when its pull request was never announced', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, done);
    await deliver(mounted);
    expect(postedDone(mounted)).toMatchObject({ kind: 'review_done' });
    expect(postedDone(mounted)).not.toHaveProperty('thread');
  });

  test('never replies under a question or a decline about its pull request, which are posted elsewhere, and a later review done replies under the first', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...question, context: { pulls: [pull] } }, 'q');
    await queue(run, { ...declined, context: { pulls: [pull] } }, 'q-2');
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    await queue(run, done, 'done-2');
    await deliver(mounted);
    const posted = mounted.chatted.filter(({ notice }) => notice.kind === 'review_done');
    const first = mounted.chatted.findIndex(({ notice }) => notice.kind === 'review_done') + 1;
    expect(posted.map(({ notice }) => ('thread' in notice ? notice.thread : 'none'))).toEqual([
      'none',
      `channel-${first}`,
    ]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done', 'review_done']);
  });

  test('with no post about its pull request is posted on its own, and a later review done replies under it', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, done, 'done');
    await deliver(mounted);
    await queue(run, done, 'done-2');
    await deliver(mounted);
    const posted = mounted.chatted.filter(({ notice }) => notice.kind === 'review_done');
    expect(posted.map(({ notice }) => ('thread' in notice ? notice.thread : 'none'))).toEqual([
      'none',
      'channel-1',
    ]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done', 'review_done']);
  });

  test('replies under the latest announcement of its pull request', async () => {
    const mounted = notifiers();
    const { run: first, who } = await askedRun();
    await queue(first, ready, 'ready');
    await deliver(mounted);
    const retried = await askedAgain(who);
    await queue(retried, ready, 'ready-again');
    await deliver(mounted);
    await queue(retried, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).toMatchObject({ thread: 'channel-2' });
  });

  test('finds an announcement that lists its pull request among others', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...ready, pulls: [other, pull] }, 'ready');
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).toMatchObject({ thread: 'channel-1' });
  });

  test('never replies under an announcement of another pull request, or one another mount posted', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...ready, pulls: [other] }, 'ready');
    await deliver(mounted);
    await database()
      .insertInto('outbox')
      .values({
        subscriber: 'notifier:other',
        run_id: run,
        dedupe_key: 'elsewhere',
        payload: jsonb({
          kind: 'pulls_ready',
          card: { id: 'ACME-7', title: 'Fix the login' },
          summary: 'Fix the login',
          pulls: [{ repository: 'acme/web', number: 7, url: pull.url, title: 'Fix the login' }],
        }),
        status: 'delivered',
        thread: 'other-1',
        max_attempts: 1,
      })
      .execute();
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).not.toHaveProperty('thread');
  });

  test('waits while the announcement still waits to post, then replies under it', async () => {
    const { run: opened, who } = await askedRun();
    const mounted = notifiers();
    await queue(opened, ready, 'ready');
    const revised = await askedAgain(who);
    await queue(revised, done, 'done');
    const row = await database()
      .selectFrom('outbox')
      .select(['id', 'payload'])
      .where('subscriber', '=', notifierSubscriber)
      .where('dedupe_key', '=', 'done')
      .executeTakeFirstOrThrow();
    const message = {
      id: row.id,
      subscriber: notifierSubscriber,
      runId: revised,
      dedupeKey: 'done',
      payload: row.payload,
      attempts: 1,
      maxAttempts: 5,
      lease: { epoch: 1, tokenHash: Buffer.from('lease') },
    };
    const sent = await deliverNotice(
      database(),
      mounted.chat,
      message,
      new AbortController().signal,
    );
    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'error_notice_announcement_pending', retry: 'temporary' },
    });
    expect(mounted.chatted).toEqual([]);
    await deliver(mounted);
    await database()
      .updateTable('outbox')
      .set({ ready_at: new Date(0) })
      .execute();
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual([
      'pulls_ready',
      'review_done',
    ]);
    expect(postedDone(mounted)).toMatchObject({ thread: 'channel-1' });
  });

  test('is posted on its own when the announcement it replies under is gone', async () => {
    const { run } = await askedRun();
    const mounted = notifiers('channel-1');
    await queue(run, ready, 'ready');
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual([
      'pulls_ready',
      'review_done',
    ]);
    expect(postedDone(mounted)).toMatchObject({ thread: undefined });
  });

  test('goes on without an announcement that failed for good, and is never dead for waiting', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, ready, 'ready');
    await database()
      .updateTable('outbox')
      .set({ status: 'dead' })
      .where('dedupe_key', '=', 'ready')
      .execute();
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).not.toHaveProperty('thread');
    expect(await statusOf('done')).toBe('delivered');
  });

  test('stops waiting for an announcement still waiting at its own last attempt, and posts without it', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, ready, 'ready');
    await queue(run, done, 'done');
    const early = await deliverNotice(
      database(),
      mounted.chat,
      await claimed('review_done', run, 9),
      signal(),
    );
    expect(early).toMatchObject({
      ok: false,
      error: { code: 'error_notice_announcement_pending' },
    });
    const last = await deliverNotice(
      database(),
      mounted.chat,
      await claimed('review_done', run, 10),
      signal(),
    );
    expect(last).toMatchObject({ ok: true });
    expect(postedDone(mounted)).not.toHaveProperty('thread');
  });

  test('on a retry whose thread is gone, is looked up and posted on its own, never dead', async () => {
    const { run } = await askedRun();
    const mounted = notifiers('channel-1');
    await queue(run, ready, 'ready');
    await deliver(mounted);
    await queue(run, done, 'done');
    const sent = await deliverNotice(
      database(),
      mounted.chat,
      await claimed('review_done', run, 2),
      signal(),
    );
    expect(sent).toMatchObject({ ok: true });
    expect(postedDone(mounted)).toMatchObject({ thread: undefined });
  });

  test('replies under the first review done that opened its own thread once the announcement is gone', async () => {
    const { run } = await askedRun();
    const mounted = notifiers('channel-1');
    await queue(run, ready, 'ready');
    await deliver(mounted);
    await queue(run, done, 'done');
    await deliver(mounted);
    await queue(run, done, 'done-2');
    await deliver(mounted);
    const posted = mounted.chatted.filter(({ notice }) => notice.kind === 'review_done');
    expect(posted.map(({ notice }) => ('thread' in notice ? notice.thread : 'none'))).toEqual([
      undefined,
      'channel-2',
    ]);
  });

  test('never replies under an announcement in a direct conversation', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await database()
      .insertInto('outbox')
      .values({
        subscriber: notifierSubscriber,
        run_id: run,
        dedupe_key: 'direct-ready',
        payload: jsonb({
          kind: 'pulls_ready',
          card: { id: 'ACME-7', title: 'Fix the login' },
          summary: 'Fix the login',
          pulls: [{ repository: 'acme/web', number: 7, url: pull.url, title: 'Fix the login' }],
        }),
        status: 'delivered',
        thread: 'direct-9',
        max_attempts: 1,
      })
      .execute();
    await queue(run, done, 'done');
    await deliver(mounted);
    expect(postedDone(mounted)).not.toHaveProperty('thread');
  });

  test('reaches an asker with no chat account by email, and is still posted in the channel', async () => {
    const { run, who } = await askedRun({ linked: false });
    const mounted = notifiers();
    await queue(run, done);
    await deliver(mounted);
    expect(await queued()).toEqual(['notifier', 'notifier:mail', `person:${who}:email`]);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['review_done']);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
  });

  test('in an email-only workspace is never mailed to the list, and reaches its asker by email', async () => {
    const { run } = await askedRun({ linked: false });
    const mounted = notifiers();
    await queue(run, done);
    await deliverByMail(mounted);
    expect([mounted.chatted, mounted.mailed]).toEqual([[], []]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
    const skipped = await database()
      .selectFrom('outbox')
      .select('status')
      .where('subscriber', '=', notifierSubscriber)
      .execute();
    expect(skipped).toEqual([{ status: 'skipped' }]);
  });
});

describe('routing by kind, never by text', () => {
  const titled = { ...card, title: '[Bug] Login fails' };

  test.each([
    ['a ready pull request', { ...ready, card: titled }],
    ['a review done', { ...done, card: titled }],
    ['a question', { ...question, card: titled }],
    ['a decline', { ...declined, card: titled }],
    ["a pull request author's question", { ...question, card: titled, personal: true }],
  ] as const)(
    '%s whose title starts with a bracket still reaches people',
    async (_name, notice) => {
      const { run } = await askedRun();
      const mounted = notifiers();
      await queue(run, notice);
      await deliver(mounted);
      expect([...mounted.chatted, ...mounted.direct].map((each) => each.notice.kind)).toContain(
        notice.kind,
      );
    },
  );

  test('a request done whose title starts with a bracket still reaches its asker', async () => {
    const { run, who } = await askedRun();
    await database()
      .updateTable('runs')
      .set({ title: '[Bug] Login fails' })
      .where('id', '=', run)
      .execute();
    await transaction(database(), async (open) => {
      await tellRequesterEnded(open, run, 'succeeded');
      return ok(undefined);
    });
    expect(await queued()).toEqual([`person:${who}:chat`]);
  });

  test('an ask names every option, an unnamed one by its id', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, question);
    await askAt(run, ['Yes', ' ']);
    await deliver(mounted);
    expect(mounted.chatted.at(-1)?.notice).toMatchObject({
      kind: 'ask',
      ask: {
        options: [
          { id: 'option-0', label: 'Yes' },
          { id: 'option-1', label: 'option-1' },
        ],
      },
    });
  });
});

describe("a pull request author's question", () => {
  test('goes by email to an author who linked no chat account, and its ask is never posted in a channel', async () => {
    const { run, who } = await askedRun({ linked: false });
    const mounted = notifiers();
    await queue(run, { ...question, personal: true });
    await askAt(run);
    await deliver(mounted);
    expect(await queued()).toEqual([`person:${who}:email`]);
    expect(mounted.chatted).toEqual([]);
    expect(mounted.direct.map(({ notice }) => notice.kind)).toEqual(['question']);
  });

  test('is held with a note in the run journal when the author hears it nowhere, and its ask is never posted in a channel', async () => {
    const { run } = await askedRun({ quiet: true });
    const mounted = notifiers();
    await queue(run, { ...question, personal: true });
    await askAt(run);
    await deliver(mounted);
    expect([mounted.chatted, mounted.direct, mounted.mailed]).toEqual([[], [], []]);
    const noted = await database()
      .selectFrom('step_events')
      .select('type')
      .where('run_id', '=', run)
      .where('type', '=', 'delivery_dead')
      .execute();
    expect(noted).toEqual([{ type: 'delivery_dead' }]);
  });

  test('has its ask wait, posting nothing, when the ask is taken before its question posted', async () => {
    const { run } = await askedRun();
    const mounted = notifiers();
    await queue(run, { ...question, personal: true });
    await askAt(run);
    const row = await database()
      .selectFrom('outbox')
      .select(['id', 'payload'])
      .where('dedupe_key', 'like', '%:ask:%')
      .executeTakeFirstOrThrow();
    const message = {
      id: row.id,
      subscriber: notifierSubscriber,
      runId: run,
      dedupeKey: `${run}:ask:${wait.id}`,
      payload: row.payload,
      attempts: 1,
      maxAttempts: 5,
      lease: { epoch: 1, tokenHash: Buffer.from('lease') },
    };
    const sent = await deliverNotice(
      database(),
      mounted.chat,
      message,
      new AbortController().signal,
    );
    expect(sent).toMatchObject({ ok: false, error: { retry: 'temporary' } });
    expect(mounted.chatted).toEqual([]);
    await deliver(mounted);
    await database()
      .updateTable('outbox')
      .set({ ready_at: new Date(0) })
      .execute();
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice, to }) => [notice.kind, to?.chatUser])).toEqual([
      ['question', 'U0ADA00001'],
      ['ask', undefined],
    ]);
    expect(mounted.chatted[1]?.notice).toMatchObject({ thread: 'direct-1' });
  });
});

describe('the rows of a run that ended', () => {
  test('a stopped run is told on its card, and a cancelled one nowhere', () => {
    expect([routeOf('run_stopped'), routeOf('run_cancelled')]).toEqual([
      { to: 'card' },
      { to: 'none' },
    ]);
  });
});

describe('one post per card', () => {
  test.each([
    ['a retry', true],
    ['a run of the same card in another project', false],
  ])(
    '%s asks again in the thread of the earlier run, with no second post',
    async (_name, retry) => {
      const { run: first } = await askedRun();
      const mounted = notifiers();
      await queue(first, question, 'q');
      await deliver(mounted);
      const second = await sameCard(first, retry);
      await queue(second, { ...question, question: 'Ship it today?' }, 'q-2');
      await askAt(second);
      await deliver(mounted);
      expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'ask']);
      expect(mounted.chatted[1]?.notice).toMatchObject({ thread: 'channel-1' });
    },
  );

  test('a card with the same id from another mount gets its own post', async () => {
    const { run: first } = await askedRun();
    const mounted = notifiers();
    await queue(first, question, 'q');
    await deliver(mounted);
    const second = await sameCard(first, false, 'acme-scanner');
    await queue(second, { ...question, question: 'Ship it today?' }, 'q-2');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'question']);
    expect(mounted.chatted[1]?.notice).toMatchObject({ question: 'Ship it today?' });
  });

  test('two runs of one card that ask at once share one post', async () => {
    const { run: first } = await askedRun();
    const second = await sameCard(first, false);
    const mounted = notifiers();
    let asked = (): void => undefined;
    const firstAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const asking = transaction(database(), async (open) => {
      await enqueueQuestion(open, { runId: first, dedupeKey: 'q', notice: question });
      asked();
      await Bun.sleep(300);
      return ok(undefined);
    });
    await firstAsked;
    await queue(second, { ...question, question: 'Ship it today?' }, 'q-2');
    await asking;
    await askAt(second);
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'ask']);
    expect(mounted.chatted[1]?.notice).toMatchObject({ thread: 'channel-1' });
  });

  test('an ask retried after its thread is gone is looked up and posted on its own, never dead', async () => {
    const { run: first } = await askedRun();
    const mounted = notifiers('channel-1');
    await queue(first, question, 'q');
    await deliver(mounted);
    const second = await sameCard(first, true);
    await queue(second, { ...question, question: 'Ship it today?' }, 'q-2');
    await askAt(second);
    const sent = await deliverNotice(
      database(),
      mounted.chat,
      await claimed('ask', second, 2),
      signal(),
    );
    expect(sent).toMatchObject({ ok: true });
    expect(mounted.chatted.at(-1)?.notice).toMatchObject({ kind: 'ask', thread: undefined });
  });

  test('a card whose earlier post is gone asks in a new post of its own', async () => {
    const { run: first } = await askedRun();
    const mounted = notifiers('channel-1');
    await queue(first, question, 'q');
    await deliver(mounted);
    const second = await sameCard(first, true);
    await queue(second, { ...question, question: 'Ship it today?' }, 'q-2');
    await askAt(second);
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'ask']);
    expect(mounted.chatted[1]?.notice).toMatchObject({ thread: undefined, question: 'Ship it?' });
  });
});

describe('junk no person should read', () => {
  test('four shapes the reporting table sends nowhere by their kind', async () => {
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
    const merged = await seedRun(database(), await seedProject(database()));
    await queue(merged, ready, 'ready');
    await deliver(mounted);
    await cancel(merged, 'feeder');
    await deliver(mounted);
    expect(mounted.chatted.map(({ notice }) => notice.kind)).toEqual(['question', 'pulls_ready']);
    expect(mounted.mailed).toEqual([]);
    const rows = await database().selectFrom('outbox').select('run_id').execute();
    expect(rows.filter((row) => row.run_id === twice || row.run_id === null)).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  memberId,
  ok,
  problem,
  type MemberId,
  type NoticeDelivery,
  type NoticeRecipient,
  type Notifier,
  type ProviderError,
  type RunId,
} from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { drain } from '../../src/delivery/drain';
import { deliverNotice, followThread } from '../../src/delivery/notify';
import type { QueuedNotice } from '../../src/delivery/notify';
import { outboxLane } from '../../src/delivery/outbox';
import { outwardRedactor } from '../../src/delivery/owe';
import { deliverPersonal, enqueuePersonal, personOf } from '../../src/delivery/personal';
import { errors } from '../../src/error';
import { tellEnded } from '../../src/delivery/endings';
import { report } from '../../src/delivery/report';
import { tellRequesterEnded } from '../../src/delivery/requester';
import { release, seedProject, seedRun, sendBack } from '../seed';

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

const ada: NoticeRecipient = { email: 'ada@example.com', chatUser: 'U0ADA00001' };

/** What becomes of a person's chat account in a test. */
interface Person {
  readonly linked?: boolean;
  readonly left?: boolean;
  readonly quiet?: boolean;
}

/**
 * Seeds a run a person asked for.
 * @param person Whether they linked their chat account, left, or turned chat off.
 * @returns The run and the person.
 */
async function askedRun(
  person: Person = {},
): Promise<{ readonly run: RunId; readonly who: MemberId }> {
  const row = await database()
    .insertInto('members')
    .values({
      identity: 'ada',
      email: ada.email,
      display_name: 'Ada',
      ...(person.linked === false ? {} : { chat_user: ada.chatUser, chat_handle: 'ada' }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const who = memberId.parse(row.id);
  if (person.left === true)
    await database()
      .updateTable('members')
      .set({ archived_at: sql`created_at + interval '1 second'` })
      .where('id', '=', who)
      .execute();
  if (person.quiet === true)
    await database()
      .insertInto('member_notifications')
      .values([
        { member_id: who, event: 'waiting', channel: 'chat', enabled: false },
        { member_id: who, event: 'failed', channel: 'chat', enabled: false },
      ])
      .execute();
  const run = await seedRun(database(), await seedProject(database()));
  await database().updateTable('runs').set({ requested_by: who }).where('id', '=', run).execute();
  return { run, who };
}

/**
 * Builds a failure of a post.
 * @param progress How far it got.
 * @param retry Whether a later attempt may succeed.
 * @returns The failure.
 */
function failure(
  progress: ProviderError['progress'],
  retry: ProviderError['retry'],
): ProviderError {
  return {
    ...problem(errors, 'error_notice_invalid', { row: 'fake' }),
    kind: 'unavailable',
    retry,
    progress,
    provider: 'fake',
    operation: 'post',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/** A fake chat notifier: what it posted and to whom, and the direct messages it sent apart from its posts. */
function chat(refusal?: ProviderError) {
  const posts: NoticeDelivery[] = [];
  const direct: NoticeDelivery[] = [];
  const notifier = {
    personal: {
      channel: 'chat',
      service: 'Teamchat',
      send: async (delivery) => {
        direct.push(delivery);
        return ok(undefined);
      },
      holds: (thread) => thread.startsWith('direct-'),
    },
    post: async (delivery) => {
      if (refusal !== undefined && delivery.to !== undefined) return { ok: false, error: refusal };
      posts.push(delivery);
      const { notice } = delivery;
      if ('thread' in notice && notice.thread !== undefined) return ok({ thread: notice.thread });
      const place = delivery.to === undefined ? 'channel' : 'direct';
      return ok({ thread: `${place}-${posts.length}` });
    },
    find: async () => ok('absent' as const),
  } satisfies Notifier;
  return { notifier, posts, direct };
}

const card = { id: 'ENG-7', url: undefined, title: 'Fix the login', source: undefined };
const question: QueuedNotice = { kind: 'question', card, question: 'Ship it?' };
const authors: QueuedNotice = { ...question, personal: true };
const ask: QueuedNotice = {
  kind: 'ask',
  follows: 'q',
  card,
  question: 'Ship it?',
  ask: {
    kind: 'question',
    questionId: 'step',
    options: [{ id: 'yes', label: 'Yes' }],
    recommended: undefined,
  },
  people: [],
};
const declined: QueuedNotice = { kind: 'declined', card, reason: 'A person must rotate the key.' };

/**
 * Queues a run's notice where the reporting table routes it.
 * @param run The run.
 * @param notice The notice.
 * @param key Its dedupe key.
 * @returns Once stored.
 */
async function queue(run: RunId, notice: QueuedNotice, key: string): Promise<void> {
  await transaction(database(), async (open) => {
    await report(open, { runId: run, dedupeKey: key, notice });
    return ok(undefined);
  });
}

/**
 * Delivers every queued row as a worker does.
 * @param notifier The first notifier.
 * @returns Once drained.
 */
async function deliver(notifier: Notifier): Promise<void> {
  const senders = notifier.personal === undefined ? [] : [notifier.personal];
  const lane = outboxLane(
    (message, signal) =>
      personOf(message.subscriber) === undefined
        ? deliverNotice(database(), notifier, message, signal)
        : deliverPersonal(database(), senders, message, signal, () => undefined, notifier),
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

describe('a notice of a run someone asked for', () => {
  test('a question goes to the channel, never to the person who asked, though they hear questions in chat', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, question, 'q');
    await deliver(notifier);
    expect(posts.map(({ notice, to }) => [notice.kind, to])).toEqual([['question', undefined]]);
    expect(direct).toEqual([]);
  });

  test("a question for a pull request's author goes once, to them alone, with its buttons and updates in that conversation", async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, authors, 'q');
    await queue(run, ask, 'a');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      const by = { name: 'Ada', email: undefined };
      await followThread(open, run, 'u', { kind: 'answered', by });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(direct).toEqual([]);
    expect(posts.map(({ notice, to }) => [notice.kind, to])).toEqual([
      ['question', ada],
      ['ask', undefined],
      ['question_update', undefined],
    ]);
    expect(posts[1]?.notice).toMatchObject({ thread: 'direct-1' });
    expect(posts[2]?.notice).toMatchObject({ thread: 'direct-1' });
  });

  test.each([
    ['linked no chat account', { linked: false }],
    ['left the workspace', { left: true }],
    ['turned chat off', { quiet: true }],
  ])(
    "a question for a pull request's author reaches nobody, never the channel, when they %s",
    async (_case, person) => {
      const { run } = await askedRun(person);
      const { notifier, posts, direct } = chat();
      await queue(run, authors, 'q');
      await deliver(notifier);
      expect([posts, direct]).toEqual([[], []]);
    },
  );

  test("a question for a pull request's author reaches nobody when nobody asked for the run", async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const { notifier, posts } = chat();
    await queue(run, authors, 'q');
    await deliver(notifier);
    expect(posts).toEqual([]);
  });

  test("a question for a pull request's author is never posted to the channel when the chat refuses to reach them for good", async () => {
    const { run } = await askedRun();
    const { notifier, posts } = chat(failure('refused', 'permanent'));
    await queue(run, authors, 'q');
    await deliver(notifier);
    expect(posts).toEqual([]);
  });

  test('a card only a person can resolve goes to the channel, and how its run then stops is told nowhere', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, declined, `${run}:declined`);
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'failed');
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice, to }) => [notice.kind, to])).toEqual([['declined', undefined]]);
    expect(direct).toEqual([]);
  });

  test('a run that stopped tells nobody, in the conversation that asked or apart from it', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, authors, 'q');
    await deliver(notifier);
    for (const ending of ['crashed', 'failed'] as const) {
      await transaction(database(), async (open) => {
        await tellEnded(open, run, ending);
        return ok(undefined);
      });
      await deliver(notifier);
      await sendBack(database(), run);
    }
    expect(posts.map(({ notice }) => notice.kind)).toEqual(['question']);
    expect(direct).toEqual([]);
  });

  test('a run left unfinished after it was sent back still tells the person why, as the result of their request', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, authors, 'q');
    await deliver(notifier);
    await sendBack(database(), run);
    await transaction(database(), async (open) => {
      await tellRequesterEnded(open, run, 'unfinished', { text: 'The branch moved.' });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice }) => notice.kind)).toEqual(['question']);
    expect(direct).toMatchObject([{ notice: { kind: 'ended', text: 'The branch moved.' } }]);
  });

  test('a question asked again is not sent to them again in the conversation that holds it', async () => {
    const { run, who } = await askedRun();
    const { notifier, direct } = chat();
    await queue(run, authors, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await enqueuePersonal(open, {
        runId: run,
        event: 'waiting',
        dedupeKey: 'q',
        notice: question,
        people: [who],
      });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(direct).toEqual([]);
  });

  test('a finished run still tells the person, whatever the channel heard before', async () => {
    const { run, who } = await askedRun();
    const { notifier, direct } = chat();
    await queue(run, declined, `${run}:declined`);
    await transaction(database(), async (open) => {
      await enqueuePersonal(open, {
        runId: run,
        event: 'finished',
        dedupeKey: `${run}:requester-ended`,
        notice: { kind: 'ended', outcome: 'finished', card, text: 'It finished.' },
        people: [who],
      });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(direct.map(({ notice }) => notice.kind)).toEqual(['ended']);
  });
});

describe('a review done', () => {
  const done: QueuedNotice = {
    kind: 'review_done',
    card,
    summary: 'Performed the requested review and fixes.',
    behalf: undefined,
    pulls: [],
    risk: undefined,
  };

  /**
   * Queues a review done of a run as a workflow does.
   * @param run The run.
   * @param notice The review done, nobody's by default.
   * @returns Once queued.
   */
  async function reviewed(run: RunId, notice: QueuedNotice = done): Promise<void> {
    await transaction(database(), async (open) => {
      await report(open, {
        runId: run,
        dedupeKey: `${run}:review_done:${crypto.randomUUID()}`,
        notice,
      });
      return ok(undefined);
    });
  }

  test('is posted in the channel and reaches the person who asked in a direct message', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await reviewed(run);
    await deliver(notifier);
    expect(posts.map(({ notice, to }) => [notice.kind, to])).toEqual([['review_done', undefined]]);
    expect(direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
  });

  test('names whoever it is on behalf of by the chat account they linked, in the channel and in the direct message alike', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await reviewed(run, { ...done, behalf: { name: 'Ada', email: 'Ada@Example.com' } });
    await deliver(notifier);
    const named = [...posts, ...direct].map(({ notice }) =>
      notice.kind === 'review_done' ? notice.behalf : undefined,
    );
    const ada = { name: 'Ada', email: 'Ada@Example.com', chatUser: 'U0ADA00001' };
    expect(named).toEqual([
      { ...ada, emails: ['ada@example.com'] },
      { ...ada, emails: ['ada@example.com'] },
    ]);
  });

  test('gives every address known for whoever it is on behalf of, the sign-in address first, when they linked no chat account', async () => {
    const { run } = await askedRun({ linked: false });
    const { notifier, posts } = chat();
    const behalf = { name: 'Ada', email: 'ada@acme-labs.example.com' };
    await reviewed(run, { ...done, behalf });
    await deliver(notifier);
    const notice = posts[0]?.notice;
    expect(notice?.kind === 'review_done' ? notice.behalf : undefined).toEqual({
      ...behalf,
      emails: ['ada@example.com', 'ada@acme-labs.example.com'],
    });
  });

  test('names a person nobody signed in as by the address the notice gives only', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const { notifier, posts } = chat();
    const behalf = { name: 'grace@example.com', email: 'grace@example.com' };
    await reviewed(run, { ...done, behalf });
    await deliver(notifier);
    const notice = posts[0]?.notice;
    expect(notice?.kind === 'review_done' ? notice.behalf : undefined).toEqual({
      ...behalf,
      emails: ['grace@example.com'],
    });
  });

  test('is still posted in the channel when nobody asked for the run, and messages nobody', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const { notifier, posts, direct } = chat();
    await reviewed(run);
    await deliver(notifier);
    expect([posts.length, direct]).toEqual([1, []]);
    const rows = await database()
      .selectFrom('outbox')
      .select(['subscriber', 'status'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([{ subscriber: 'notifier', status: 'delivered' }]);
  });
});

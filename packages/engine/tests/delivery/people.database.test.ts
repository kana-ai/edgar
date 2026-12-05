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
import { deliverNotice, enqueueNotice, followThread } from '../../src/delivery/notify';
import type { QueuedNotice } from '../../src/delivery/notify';
import { outboxLane } from '../../src/delivery/outbox';
import { outwardRedactor } from '../../src/delivery/owe';
import { deliverPersonal, enqueuePersonal, personOf } from '../../src/delivery/personal';
import { errors } from '../../src/error';
import { tellEnded } from '../../src/delivery/endings';
import { enqueueRunNotice, tellRequesterEnded } from '../../src/delivery/requester';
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
const ask: QueuedNotice = {
  kind: 'ask',
  follows: 'q',
  card,
  question: 'Ship it?',
  ask: { kind: 'question', questionId: 'step', options: [], recommended: undefined },
  people: [],
};
const declined: QueuedNotice = { kind: 'declined', card, reason: 'A person must rotate the key.' };

/**
 * Queues a notice for the channel and the same one for the person.
 * @param run The run.
 * @param who The person, or nobody.
 * @param notice The notice.
 * @param key Its dedupe key.
 * @returns Once both are stored.
 */
async function queue(
  run: RunId,
  who: MemberId | undefined,
  notice: QueuedNotice,
  key: string,
): Promise<void> {
  await transaction(database(), async (open) => {
    await enqueueNotice(open, { runId: run, dedupeKey: key, notice });
    if (who !== undefined)
      await enqueuePersonal(open, {
        runId: run,
        event: 'waiting',
        dedupeKey: key,
        notice,
        people: [who],
      });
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
  test('a question goes once, to the person who asked, with its buttons and updates in that conversation', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, who, question, 'q');
    await queue(run, undefined, ask, 'a');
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
  ])('a question goes to the channel once when they %s', async (_case, person) => {
    const { run, who } = await askedRun(person);
    const { notifier, posts, direct } = chat();
    await queue(run, who, question, 'q');
    await deliver(notifier);
    expect(posts.map(({ to }) => to)).toEqual([undefined]);
    expect(direct).toEqual([]);
  });

  test('a question goes to the channel when nobody asked for the run', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const { notifier, posts } = chat();
    await queue(run, undefined, question, 'q');
    await deliver(notifier);
    expect(posts.map(({ to }) => to)).toEqual([undefined]);
  });

  test('a question goes to the channel once when the chat refuses to reach them for good', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts } = chat(failure('refused', 'permanent'));
    await queue(run, who, question, 'q');
    await deliver(notifier);
    expect(posts.map(({ to }) => to)).toEqual([undefined]);
  });

  test.each([
    ['may have gone out', failure('sent_without_answer', 'permanent')],
    ['may pass', failure('refused', 'temporary')],
  ])('a question is not posted to the channel when its failure %s', async (_case, refusal) => {
    const { run, who } = await askedRun();
    const { notifier, posts } = chat(refusal);
    await queue(run, who, question, 'q');
    await deliver(notifier);
    expect(posts).toEqual([]);
  });

  test('a notifier that cannot hold a conversation posts to the channel, and the person hears it too', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    const { holds: _holds, ...personal } = notifier.personal;
    await queue(run, who, question, 'q');
    await deliver({ ...notifier, personal });
    expect(posts.map(({ to }) => to)).toEqual([undefined]);
    expect(direct).toHaveLength(1);
  });

  test('a card only a person can resolve, and how its run then ends, is told once', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, undefined, declined, `${run}:declined`);
    await sendBack(database(), await seedRun(database(), await seedProject(database())));
    await transaction(database(), async (open) => {
      await enqueuePersonal(open, {
        runId: run,
        event: 'failed',
        dedupeKey: `${run}:requester-ended`,
        notice: { kind: 'ended', outcome: 'cancelled', card, text: 'Declined.' },
        people: [who],
      });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice, to }) => [notice.kind, to])).toEqual([['declined', ada]]);
    expect(direct).toEqual([]);
  });

  test('how a run ended is told once, on its own or in the conversation that asked', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, who, question, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'failed');
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice }) => notice.kind)).toEqual(['question', 'question_update']);
    expect(direct).toEqual([]);
  });

  test('how a run ended after it was sent back is told, though the conversation heard how it stopped before', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, who, question, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'crashed');
      return ok(undefined);
    });
    await deliver(notifier);
    await sendBack(database(), run);
    await transaction(database(), async (open) => {
      await tellRequesterEnded(open, run, 'unfinished', { text: 'The branch moved.' });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice }) => notice.kind)).toEqual(['question', 'question_update']);
    expect(direct).toMatchObject([{ notice: { kind: 'ended', text: 'The branch moved.' } }]);
  });

  test('a stop the conversation told is not told again because a person sent the run back before the chat notice went out', async () => {
    const { run, who } = await askedRun();
    const { notifier, direct } = chat();
    await queue(run, who, question, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'crashed');
      return ok(undefined);
    });
    await sendBack(database(), run);
    await deliver(notifier);
    expect(direct).toEqual([]);
  });

  test('a second stop the conversation told is not told again after a person sent the run back', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat();
    await queue(run, who, question, 'q');
    await deliver(notifier);
    for (const ending of ['crashed', 'failed'] as const) {
      await transaction(database(), async (open) => {
        await tellEnded(open, run, ending);
        return ok(undefined);
      });
      await deliver(notifier);
      await sendBack(database(), run);
    }
    expect(posts.map(({ notice }) => notice.kind)).toEqual([
      'question',
      'question_update',
      'question_update',
    ]);
    expect(direct).toEqual([]);
  });

  test('a run whose question is in a channel thread still tells the person how it ended', async () => {
    const { run, who } = await askedRun();
    const { notifier, posts, direct } = chat(failure('refused', 'permanent'));
    await queue(run, who, question, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'failed');
      return ok(undefined);
    });
    await deliver(notifier);
    expect(posts.map(({ notice }) => notice.kind)).toEqual(['question', 'question_update']);
    expect(direct.map(({ notice }) => notice.kind)).toEqual(['ended']);
  });

  test.each([
    ['is not sent to them again in the conversation that holds it', undefined, 0],
    [
      'still reaches them when the run waits in a channel thread',
      failure('refused', 'permanent'),
      1,
    ],
  ])('a question asked again %s', async (_case, refusal, told) => {
    const { run, who } = await askedRun();
    const { notifier, direct } = chat(refusal);
    await queue(run, who, question, 'q');
    await deliver(notifier);
    await transaction(database(), async (open) => {
      const update = { kind: 'asked_again', question: 'And now?', by: undefined } as const;
      const again: QueuedNotice = { kind: 'question_update', question: 'q', update, held: true };
      await enqueueNotice(open, { runId: run, dedupeKey: 'q:2', notice: again });
      await enqueuePersonal(open, {
        runId: run,
        event: 'waiting',
        dedupeKey: 'q:2',
        notice: question,
        people: [who],
      });
      return ok(undefined);
    });
    await deliver(notifier);
    expect(direct).toHaveLength(told);
  });

  test('a finished run still tells the person, whatever the channel heard before', async () => {
    const { run, who } = await askedRun();
    const { notifier, direct } = chat();
    await queue(run, undefined, declined, `${run}:declined`);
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

describe("a reply to one person's own request", () => {
  const done: QueuedNotice = {
    kind: 'review_done',
    card,
    summary: 'Applied the changes asked for in review.',
    behalf: undefined,
    pulls: [],
    risk: undefined,
  };

  /**
   * Queues a review done of a run as a workflow does.
   * @param run The run.
   * @returns Once queued.
   */
  async function reviewed(run: RunId): Promise<void> {
    await transaction(database(), async (open) => {
      await enqueueRunNotice(open, {
        runId: run,
        dedupeKey: `${run}:review_done:${crypto.randomUUID()}`,
        notice: done,
      });
      return ok(undefined);
    });
  }

  test('reaches the person who asked in a direct message, and nothing is posted to the channel', async () => {
    const { run } = await askedRun();
    const { notifier, posts, direct } = chat();
    await reviewed(run);
    await deliver(notifier);
    expect(posts).toEqual([]);
    expect(direct.map(({ notice }) => notice.kind)).toEqual(['review_done']);
  });

  test('is sent nowhere when nobody asked for the run, and its row says it was skipped', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const { notifier, posts, direct } = chat();
    await reviewed(run);
    await deliver(notifier);
    expect([posts, direct]).toEqual([[], []]);
    const rows = await database()
      .selectFrom('outbox')
      .select(['subscriber', 'status'])
      .where('run_id', '=', run)
      .execute();
    expect(rows).toEqual([{ subscriber: 'notifier', status: 'skipped' }]);
  });
});

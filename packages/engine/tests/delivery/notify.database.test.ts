import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  ok,
  problem,
  type ChatAsk,
  type Notifier,
  type Notice,
  type NoticeDelivery,
  type NoticePull,
  type ProviderError,
  stepId,
  type RunId,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { drain } from '../../src/delivery/drain';
import { outwardRedactor } from '../../src/delivery/owe';
import {
  deliverNotice,
  enqueueAsk,
  enqueueHealth,
  enqueueNotice,
  extraNotifierSubscriber,
  notifierSubscriber,
  postedQuestion,
  type AskedNotice,
  type QueuedNotice,
} from '../../src/delivery/notify';
import { enqueue, outboxLane } from '../../src/delivery/outbox';
import { enqueueQuestion } from '../../src/delivery/report';
import { errors } from '../../src/error';
import { tokenHash, newLeaseToken } from '../../src/store/leases';
import { release, seedProject, seedRun } from '../seed';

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

const card = { id: 'card-1', url: undefined, title: 'Fix the login', source: undefined };

const question: QueuedNotice = {
  kind: 'question',
  card,
  question: 'Should the old sessions stay valid?',
};

/**
 * A failure of the notifier's post.
 * @param retry Whether a later attempt may succeed.
 * @returns The failure.
 */
function failure(retry: ProviderError['retry']): ProviderError {
  return {
    ...problem(errors, 'error_notice_invalid', { row: 'fake' }),
    kind: 'unavailable',
    retry,
    progress: 'refused',
    provider: 'fake',
    operation: 'post',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/** A fake notifier: what it posted, by operation id, and the thread each post opened. */
function fakeNotifier(failure?: ProviderError) {
  const posts: NoticeDelivery[] = [];
  const threads = new Map<string, string>();
  const notifier: Notifier = {
    post: async (delivery) => {
      if (failure !== undefined) return { ok: false, error: failure };
      posts.push(delivery);
      const thread =
        delivery.notice.kind === 'question_update'
          ? delivery.notice.thread
          : `thread-${posts.length}`;
      threads.set(delivery.operationId, thread);
      return ok({ thread });
    },
    find: async (delivery) => {
      const thread = threads.get(delivery.operationId);
      return ok(thread === undefined ? 'absent' : { thread });
    },
  };
  return { notifier, posts };
}

/**
 * Queues notices for a new run, in order.
 * @param notices Each notice with its dedupe key.
 * @returns The run.
 */
async function queue(notices: readonly (readonly [string, QueuedNotice])[]): Promise<RunId> {
  const run = await seedRun(database(), await seedProject(database()));
  await transaction(database(), async (open) => {
    for (const [dedupeKey, notice] of notices)
      await enqueueNotice(open, { runId: run, dedupeKey, notice });
    return ok(undefined);
  });
  return run;
}

/**
 * Drains the outbox through the notifier subscriber.
 * @param notifier The notifier, or undefined for none mounted.
 * @param runPage Links a run to its page, when the web console's address is known.
 * @param batches How many batches the drain may take; as few as a test needs where it counts attempts, so a retry whose jitter came out near zero waits for the next call.
 * @returns The drain's tally.
 */
async function drainNotices(
  notifier: Notifier | undefined,
  runPage?: (run: RunId) => string | undefined,
  batches = 5,
) {
  const lane = outboxLane(
    (message, signal) => deliverNotice(database(), notifier, message, signal, runPage),
    release,
    outwardRedactor([]),
  );
  return drain(database(), lane, {
    batch: 20,
    maxBatches: batches,
    signal: new AbortController().signal,
    log: () => undefined,
  });
}

/**
 * Reads the outbox rows in order.
 * @returns Their status, attempts and thread.
 */
async function rows() {
  return database()
    .selectFrom('outbox')
    .select(['dedupe_key', 'status', 'attempts', 'thread'])
    .orderBy('id')
    .execute();
}

describe('the notifier subscriber', () => {
  test("posts each notice with its stored context and its run's page, and an update keeps its own", async () => {
    const pull: NoticePull = {
      repository: 'acme/web',
      number: 13,
      url: 'https://github.com/acme/web/pull/13',
      title: 'Stop the crash',
    };
    const update: QueuedNotice = {
      kind: 'question_update',
      question: 'question-1',
      update: { kind: 'ended', outcome: 'cancelled' },
      context: { pulls: [pull] },
    };
    const run = await queue([
      ['question-1', question],
      ['update-1', update],
    ]);
    const fake = fakeNotifier();
    const page = `https://edgar.example.com/runs/${run}`;
    expect(
      await drainNotices(fake.notifier, (id) => `https://edgar.example.com/runs/${id}`),
    ).toEqual(ok({ sent: 2, dead: 0 }));
    expect(fake.posts.map((post) => post.notice)).toEqual([
      { ...question, context: { run: page } },
      {
        kind: 'question_update',
        thread: 'thread-1',
        update: { kind: 'ended', outcome: 'cancelled' },
        context: { pulls: [pull], run: page },
      },
    ]);
  });

  test('names the card filed for a finding when it posts, with the source linked to the finding', async () => {
    const ready: QueuedNotice = {
      kind: 'pulls_ready',
      card: {
        id: undefined,
        url: 'https://scanner.example.com/findings/41',
        title: 'Old lodash',
        source: undefined,
      },
      change: 'security_fix',
      summary: 'Update lodash',
      source: undefined,
      behalf: undefined,
      pulls: [],
      risk: undefined,
    };
    const run = await queue([['ready-1', ready]]);
    const filed = { key: 'ENG-700', url: 'https://tracker.example.com/issue/ENG-700' };
    await database()
      .updateTable('runs')
      .set({ settings: jsonb({ source: 'scanner', filed }) })
      .where('id', '=', run)
      .execute();
    const fake = fakeNotifier();
    await drainNotices(fake.notifier);
    expect(fake.posts.map((post) => post.notice)).toEqual([
      {
        ...ready,
        card: {
          id: 'ENG-700',
          url: 'https://tracker.example.com/issue/ENG-700',
          title: 'Old lodash',
          source: 'scanner',
          finding: 'https://scanner.example.com/findings/41',
        },
        source: 'scanner',
      },
    ]);
  });

  test('posts a question with every key shape in its text redacted', async () => {
    const leaked: QueuedNotice = {
      ...question,
      question: `Should I rotate xoxb-${'1'.repeat(12)}-abcdef before the deploy?`,
    };
    await queue([['question-1', leaked]]);
    const fake = fakeNotifier();
    await drainNotices(fake.notifier);
    expect(fake.posts.map((post) => post.notice)).toEqual([
      { ...question, question: 'Should I rotate [redacted] before the deploy?' },
    ]);
  });

  test('posts a notice stored before notices had a context as it was', async () => {
    await queue([['question-1', question]]);
    const fake = fakeNotifier();
    await drainNotices(fake.notifier);
    expect(fake.posts.map((post) => Object.keys(post.notice))).toEqual([
      ['kind', 'card', 'question'],
    ]);
  });

  test('posts a notice once when the process died between the post and its settle', async () => {
    await queue([['question-1', question]]);
    const fake = fakeNotifier();
    const lane = outboxLane(async () => ok(undefined), release, outwardRedactor([]));
    const claimed = await transaction(database(), async (open) =>
      ok((await lane.claim(open, 20, tokenHash(newLeaseToken()))).rows),
    );
    const [message] = claimed.ok ? claimed.value : [];
    const died =
      message === undefined
        ? undefined
        : await deliverNotice(database(), fake.notifier, message, new AbortController().signal);
    await database()
      .updateTable('outbox')
      .set({ lease_expires_at: new Date(Date.now() - 1_000) })
      .execute();
    const drained = await drainNotices(fake.notifier);
    expect(died).toEqual(ok({ thread: 'thread-1' }));
    expect(drained).toEqual(ok({ sent: 1, dead: 0 }));
    expect(fake.posts.map((post) => post.operationId)).toEqual([String(message?.id)]);
    expect(await rows()).toEqual([
      { dedupe_key: 'question-1', status: 'delivered', attempts: 2, thread: 'thread-1' },
    ]);
  });

  test("posts a question's updates into the thread its post opened", async () => {
    await queue([
      ['question-1', question],
      [
        'update-1',
        {
          kind: 'question_update',
          question: 'question-1',
          update: { kind: 'ended', outcome: 'cancelled' },
        },
      ],
    ]);
    const fake = fakeNotifier();
    expect(await drainNotices(fake.notifier)).toEqual(ok({ sent: 2, dead: 0 }));
    expect(fake.posts.map((post) => post.notice)).toEqual([
      question,
      {
        kind: 'question_update',
        thread: 'thread-1',
        update: { kind: 'ended', outcome: 'cancelled' },
      },
    ]);
    expect((await rows()).map((row) => row.thread)).toEqual(['thread-1', 'thread-1']);
  });

  test("posts an ask into its question's thread, and never one whose question was not queued", async () => {
    const ask = {
      kind: 'ask',
      card,
      question: 'Should the old sessions stay valid?',
      ask: { kind: 'question', questionId: 'step-1', options: [], recommended: undefined },
      people: [],
    } as const;
    await queue([
      ['question-1', question],
      ['ask-1', { ...ask, follows: 'question-1' }],
      ['ask-2', { ...ask, follows: 'question-9' }],
    ]);
    const fake = fakeNotifier();
    await drainNotices(fake.notifier);
    expect(fake.posts.map((post) => post.notice).slice(1)).toEqual([
      { ...ask, thread: 'thread-1' },
    ]);
    expect((await rows()).map((row) => row.status)).toEqual(['delivered', 'delivered', 'skipped']);
  });

  test("queues no update that a run stopped into its question's thread, since a stopped run is told on its card", async () => {
    const ended = { kind: 'ended', outcome: 'timed_out' } as const;
    await queue([
      ['question-1', question],
      ['update-1', { kind: 'question_update', question: 'question-1', update: ended }],
    ]);
    const fake = fakeNotifier();
    expect(await drainNotices(fake.notifier)).toEqual(ok({ sent: 1, dead: 0 }));
    expect(fake.posts.map((post) => post.notice)).toEqual([question]);
  });

  test('skips every notice when no notifier is mounted, as no failure', async () => {
    await queue([
      ['question-1', question],
      [
        'update-1',
        {
          kind: 'question_update',
          question: 'question-1',
          update: { kind: 'ended', outcome: 'cancelled' },
        },
      ],
    ]);
    const drained = await drainNotices(undefined);
    const events = await database()
      .selectFrom('step_events')
      .select('type')
      .where('type', '=', 'delivery_dead')
      .execute();
    expect(drained).toEqual(ok({ sent: 2, dead: 0 }));
    expect((await rows()).map((row) => [row.status, row.thread])).toEqual([
      ['skipped', null],
      ['skipped', null],
    ]);
    expect(events).toEqual([]);
  });

  test('retries a temporary failure and gives up on a permanent one at once', async () => {
    await queue([['question-1', question]]);
    await drainNotices(fakeNotifier(failure('temporary')).notifier, undefined, 1);
    const retried = await rows();
    await database()
      .updateTable('outbox')
      .set({ ready_at: new Date(0) })
      .execute();
    await drainNotices(fakeNotifier(failure('permanent')).notifier);
    expect(retried.map((row) => [row.status, row.attempts])).toEqual([['pending', 1]]);
    expect((await rows()).map((row) => [row.status, row.attempts])).toEqual([['dead', 2]]);
  });

  test('keeps retrying a notice past three temporary failures, while a row queued with three attempts still stops at three', async () => {
    const run = await queue([['question-1', question]]);
    await transaction(database(), async (open) => {
      await enqueue(open, {
        subscriber: 'notifier',
        runId: null,
        dedupeKey: 'queued-before',
        payload: { kind: 'question', card: { title: 'Fix the login' }, question: 'Queued before?' },
        maxAttempts: 3,
      });
      return ok(undefined);
    });
    const failing = fakeNotifier(failure('temporary')).notifier;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await database()
        .updateTable('outbox')
        .set({ ready_at: new Date(0) })
        .execute();
      await drainNotices(failing, undefined, 1);
    }
    const kept = await database()
      .selectFrom('outbox')
      .select(['run_id', 'status', 'attempts', 'max_attempts'])
      .orderBy('id')
      .execute();
    expect(kept).toEqual([
      { run_id: run, status: 'pending', attempts: 3, max_attempts: 10 },
      { run_id: null, status: 'dead', attempts: 3, max_attempts: 3 },
    ]);
  });
});

/**
 * Drains the outbox through two notifier mounts: the first one's rows, copied to the mount named mail, and mail's own rows.
 * @param first The first notifier.
 * @param mail The notifier of the mail mount.
 * @param batches How many batches the drain may take; as few as a test needs where it counts attempts, so a retry whose jitter came out near zero waits for the next call.
 * @returns The drain's tally.
 */
async function drainBoth(first: Notifier, mail: Notifier, batches = 5) {
  const lane = outboxLane(
    (message, signal) =>
      message.subscriber === notifierSubscriber
        ? deliverNotice(database(), first, message, signal, undefined, ['mail'])
        : deliverNotice(database(), mail, message, signal),
    release,
    outwardRedactor([]),
  );
  return drain(database(), lane, {
    batch: 20,
    maxBatches: batches,
    signal: new AbortController().signal,
    log: () => undefined,
  });
}

/**
 * Makes a notifier a mail list: its sender to one person sends email.
 * @param notifier The notifier.
 * @returns The same notifier as a mail list.
 */
function listOf(notifier: Notifier): Notifier {
  const send = async () => ok(undefined);
  return { ...notifier, personal: { channel: 'email', service: 'Mail', send } };
}

/**
 * Reads the outbox rows in order, with their subscriber.
 * @returns Their subscriber, dedupe key, status and attempts.
 */
async function lanes() {
  return database()
    .selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'status', 'attempts'])
    .orderBy('id')
    .execute();
}

/**
 * Makes every pending row ready now.
 * @returns Once updated.
 */
async function readyNow(): Promise<void> {
  await database()
    .updateTable('outbox')
    .set({ ready_at: new Date(0) })
    .execute();
}

describe('notifier mounts after the first', () => {
  test('get a copy of a feed problem, which is queued once however often it is enqueued, and only a mail list posts it', async () => {
    const health = {
      runId: null,
      dedupeKey: 'health:unhealthy:feed-1',
      event: 'feed_problem',
      state: 'unhealthy',
      summary: 'The acme feed failed 3 polls in a row.',
    } as const;
    for (let times = 0; times < 2; times += 1)
      await transaction(database(), async (open) => {
        await enqueueHealth(open, health);
        return ok(undefined);
      });
    const [first, mail] = [fakeNotifier(), fakeNotifier()];
    await drainBoth(first.notifier, listOf(mail.notifier));
    const notice: Notice = {
      kind: 'health',
      state: 'unhealthy',
      summary: 'The acme feed failed 3 polls in a row.',
    };
    expect(first.posts).toEqual([]);
    expect(mail.posts.map((post) => post.notice)).toEqual([notice]);
    expect((await lanes()).map((row) => [row.subscriber, row.dedupe_key, row.status])).toEqual([
      ['notifier', 'health:unhealthy:feed-1', 'skipped'],
      ['notifier:mail', 'health:unhealthy:feed-1', 'delivered'],
    ]);
  });

  test('get each notice once, from their own row', async () => {
    await queue([['question-1', question]]);
    const [first, mail] = [fakeNotifier(), fakeNotifier()];
    expect(await drainBoth(first.notifier, mail.notifier)).toEqual(ok({ sent: 2, dead: 0 }));
    expect(first.posts.map((post) => post.notice)).toEqual([question]);
    expect(mail.posts.map((post) => post.notice)).toEqual([question]);
    expect(await lanes()).toEqual([
      { subscriber: 'notifier', dedupe_key: 'question-1', status: 'delivered', attempts: 1 },
      {
        subscriber: extraNotifierSubscriber('mail'),
        dedupe_key: 'question-1',
        status: 'delivered',
        attempts: 1,
      },
    ]);
  });

  test("retry their own failure without posting the first notifier's notice again", async () => {
    await queue([['question-1', question]]);
    const first = fakeNotifier();
    await drainBoth(first.notifier, fakeNotifier(failure('temporary')).notifier, 2);
    const failed = await lanes();
    await readyNow();
    const mail = fakeNotifier();
    await drainBoth(first.notifier, mail.notifier);
    expect(failed.map((row) => [row.subscriber, row.status])).toEqual([
      ['notifier', 'delivered'],
      ['notifier:mail', 'pending'],
    ]);
    expect(first.posts).toHaveLength(1);
    expect(mail.posts).toHaveLength(1);
    expect((await lanes()).map((row) => [row.status, row.attempts])).toEqual([
      ['delivered', 1],
      ['delivered', 2],
    ]);
  });

  test("get no copy of a reply to one person's own request, which the first notifier skips too, so it never reaches a channel or a list", async () => {
    const done: QueuedNotice = {
      kind: 'ended',
      outcome: 'finished',
      card: { id: undefined, url: undefined, title: 'Fix the login', source: undefined },
      text: 'It finished. Its page shows what it did.',
    };
    const key = `requester-ended:${crypto.randomUUID()}`;
    await queue([
      [key, done],
      ['question-1', question],
    ]);
    const [first, mail] = [fakeNotifier(), fakeNotifier()];
    await drainBoth(first.notifier, mail.notifier);
    expect(first.posts.map((post) => post.notice.kind)).toEqual(['question']);
    expect(mail.posts.map((post) => post.notice.kind)).toEqual(['question']);
    expect((await lanes()).map((row) => [row.subscriber, row.dedupe_key, row.status])).toEqual([
      ['notifier', key, 'skipped'],
      ['notifier', 'question-1', 'delivered'],
      ['notifier:mail', 'question-1', 'delivered'],
    ]);
  });

  test("get no copy of a question's update, whose thread belongs to the first notifier", async () => {
    await queue([
      ['question-1', question],
      [
        'update-1',
        {
          kind: 'question_update',
          question: 'question-1',
          update: { kind: 'ended', outcome: 'cancelled' },
        },
      ],
    ]);
    const [first, mail] = [fakeNotifier(), fakeNotifier()];
    await drainBoth(first.notifier, mail.notifier);
    expect(first.posts.map((post) => post.notice.kind)).toEqual(['question', 'question_update']);
    expect(mail.posts.map((post) => post.notice.kind)).toEqual(['question']);
    expect((await lanes()).map((row) => [row.subscriber, row.dedupe_key])).toEqual([
      ['notifier', 'question-1'],
      ['notifier', 'update-1'],
      ['notifier:mail', 'question-1'],
    ]);
  });

  test('get no copy of an ask, whose thread belongs to the first notifier', async () => {
    await queue([
      ['question-1', question],
      [
        'ask-1',
        {
          kind: 'ask',
          follows: 'question-1',
          card,
          question: 'Should the old sessions stay valid?',
          ask: { kind: 'question', questionId: 'step-1', options: [], recommended: undefined },
          people: [],
        },
      ],
    ]);
    const [first, mail] = [fakeNotifier(), fakeNotifier()];
    await drainBoth(first.notifier, mail.notifier);
    expect(first.posts.map((post) => post.notice.kind)).toEqual(['question', 'ask']);
    expect(mail.posts.map((post) => post.notice.kind)).toEqual(['question']);
  });

  test('get their notice once while the first notifier fails, then refuses for good', async () => {
    await queue([['question-1', question]]);
    const mail = fakeNotifier();
    await drainBoth(fakeNotifier(failure('temporary')).notifier, mail.notifier, 1);
    await readyNow();
    await drainBoth(fakeNotifier(failure('permanent')).notifier, mail.notifier);
    expect(mail.posts).toHaveLength(1);
    expect(await lanes()).toEqual([
      { subscriber: 'notifier', dedupe_key: 'question-1', status: 'dead', attempts: 2 },
      { subscriber: 'notifier:mail', dedupe_key: 'question-1', status: 'delivered', attempts: 1 },
    ]);
  });
});

describe('a question asked again', () => {
  const lena = { name: 'Lena', email: 'lena@example.com' };
  const again: AskedNotice = {
    kind: 'question',
    card: { id: 'card-1', url: undefined, title: 'Fix the login', source: undefined },
    question: 'Should the new sessions expire?',
    brief: 'Should the new sessions expire after a day?',
  };
  const wait = { id: stepId.parse('00000000-0000-4000-8000-000000000002'), name: 'approve' };
  const ask: ChatAsk = {
    kind: 'question',
    questionId: wait.id,
    options: [{ id: 'stop', label: 'Stop' }],
    recommended: undefined,
  };

  /**
   * Queues a second question and its wait's ask for a run that already posted its first, after the answers given.
   * @param answers The answers the first question's thread heard.
   * @returns What the notifier posted after the first question and its answers.
   */
  async function askAgainAfter(answers: readonly (typeof lena)[]) {
    const run = await queue([['question-1', question]]);
    const fake = fakeNotifier();
    await drainNotices(fake.notifier);
    await transaction(database(), async (open) => {
      for (const [index, by] of answers.entries())
        await enqueueNotice(open, {
          runId: run,
          dedupeKey: `answered-${index}`,
          notice: {
            kind: 'question_update',
            question: 'question-1',
            update: { kind: 'answered', by },
          },
        });
      await open
        .insertInto('questions')
        .values({
          run_id: run,
          wait_step: wait.name,
          prompt: again.question,
          options: jsonb([{ optionId: 'stop', label: 'Stop' }]),
        })
        .execute();
      await enqueueQuestion(open, { runId: run, dedupeKey: 'question-2', notice: again });
      await enqueueAsk(open, run, wait);
      return ok(undefined);
    });
    await drainNotices(fake.notifier);
    return fake.posts.slice(1 + answers.length).map((post) => post.notice);
  }

  test('is one ask in the thread of the first, with its own brief, naming whoever answered last by every address known for them, and no second card', async () => {
    const posts = await askAgainAfter([{ name: 'Sam', email: 'sam@example.com' }, lena]);
    expect(posts).toEqual([
      {
        kind: 'ask',
        card: again.card,
        question: again.question,
        brief: again.brief,
        ask,
        people: [],
        again: { ...lena, emails: ['lena@example.com'] },
        thread: 'thread-1',
      },
    ]);
  });

  test('is one ask in the thread of the first, with its own brief, naming nobody while nobody answered in the thread, and no second card', async () => {
    const posts = await askAgainAfter([]);
    expect(posts).toEqual([
      {
        kind: 'ask',
        card: again.card,
        question: again.question,
        brief: again.brief,
        ask,
        people: [],
        thread: 'thread-1',
      },
    ]);
  });
});

describe("a moved card's family", () => {
  test('finds the question its card posted in the project it came from, for a run moved to a project that reads no feed of its mount', async () => {
    const home = await seedProject(database());
    await database()
      .insertInto('feeds')
      .values({
        project_id: home,
        extension: 'acme-scanner',
        name: 'findings',
        settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
        poll_seconds: 60,
      })
      .execute();
    const settings = { mode: 'feeder_team', feed: 'findings', tracker: 'none' };
    const first = await seedRun(database(), home);
    const moved = await seedRun(database(), await seedProject(database()));
    await database()
      .updateTable('runs')
      .set({ ticket: 'finding-1', settings: jsonb(settings) })
      .where('id', '=', first)
      .execute();
    await database()
      .updateTable('runs')
      .set({ ticket: 'finding-1', settings: jsonb({ ...settings, feed_project: home }) })
      .where('id', '=', moved)
      .execute();
    await transaction(database(), async (open) => {
      await enqueueNotice(open, { runId: first, dedupeKey: 'question-1', notice: question });
      return ok(undefined);
    });
    await database()
      .updateTable('outbox')
      .set({ status: 'delivered', delivered_at: new Date(), thread: 'thread-1' })
      .execute();
    const found = await transaction(database(), async (open) =>
      ok(await postedQuestion(open, moved)),
    );
    expect(found).toEqual(ok('question-1'));
  });
});

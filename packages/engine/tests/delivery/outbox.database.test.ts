import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, type CallFailure, type Result } from '@edgar/core';
import { race } from '@edgar/database/harness';
import { transaction } from '@edgar/database';
import { sql } from 'kysely';
import { drain, noAnswer } from '../../src/delivery/drain';
import { outwardRedactor } from '../../src/delivery/owe';
import { enqueue, outboxLane, type OutboxMessage } from '../../src/delivery/outbox';
import { tokenHash, newLeaseToken } from '../../src/store/leases';
import { markReplay, release, seedProject, seedRun } from '../seed';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

const delivered = outboxLane(async () => ok(undefined), release, outwardRedactor([]));

/**
 * Enqueues messages for one subscriber, each its own lane unless a run is given.
 * @param subscriber The subscriber.
 * @param keys The dedupe keys, in order.
 * @param options The run whose lane they share, and the attempts each may spend.
 * @returns Once they are stored.
 */
async function enqueueAll(
  subscriber: string,
  keys: readonly string[],
  options: { readonly runId: Parameters<typeof enqueue>[1]['runId']; readonly maxAttempts: number },
): Promise<void> {
  await transaction(database(), async (open) => {
    for (const key of keys) {
      await enqueue(open, {
        subscriber,
        runId: options.runId,
        dedupeKey: key,
        payload: { key },
        maxAttempts: options.maxAttempts,
      });
    }
    return ok(undefined);
  });
}

/**
 * Claims outbox messages of one subscriber in a transaction of their own.
 * @param subscriber Only this subscriber's messages are returned.
 * @param limit How many to claim.
 * @returns The claimed messages of that subscriber.
 */
async function claimFor(subscriber: string, limit: number): Promise<readonly OutboxMessage[]> {
  const claimed = await transaction(database(), async (open) =>
    ok((await delivered.claim(open, limit, tokenHash(newLeaseToken()))).rows),
  );
  return (claimed.ok ? claimed.value : []).filter((message) => message.subscriber === subscriber);
}

/**
 * Settles a message in a transaction of its own.
 * @param message The claimed message.
 * @param outcome What its send returned.
 * @returns How it settled, or the refusal.
 */
async function settle(
  message: OutboxMessage,
  outcome: Result<void, CallFailure>,
): Promise<Result<string, unknown>> {
  return transaction(database(), (open) => delivered.settle(open, message, outcome));
}

/**
 * A sender that stops the drain while it sends one subscriber's message, then finishes that send.
 * @param subscriber The subscriber whose message stops the drain.
 * @param controller The drain's stop.
 * @param seen Gets whether the send's signal was aborted when it finished.
 * @returns The sender.
 */
function stoppingOn(
  subscriber: string,
  controller: AbortController,
  seen: boolean[],
): (message: OutboxMessage, signal: AbortSignal) => Promise<Result<void, CallFailure>> {
  return async (message, signal) => {
    if (message.subscriber !== subscriber) return ok(undefined);
    controller.abort();
    await Bun.sleep(50);
    seen.push(signal.aborted);
    return ok(undefined);
  };
}

describe('outbox', () => {
  test('stores no message of a replay, so nobody hears of it, while a real run still sends', async () => {
    const subscriber = `replay-${crypto.randomUUID()}`;
    const project = await seedProject(database());
    const real = await seedRun(database(), project);
    const replay = await seedRun(database(), project);
    await markReplay(database(), replay, real);
    await enqueueAll(subscriber, ['replayed'], { runId: replay, maxAttempts: 3 });
    await enqueueAll(subscriber, ['real'], { runId: real, maxAttempts: 3 });
    const rows = await database()
      .selectFrom('outbox')
      .select(['dedupe_key', 'run_id'])
      .where('subscriber', '=', subscriber)
      .execute();
    expect(rows).toEqual([{ dedupe_key: 'real', run_id: real }]);
  });

  test('two dispatchers claim disjoint rows', async () => {
    const subscriber = `race-${crypto.randomUUID()}`;
    await enqueueAll(subscriber, ['a', 'b', 'c', 'd'], { runId: null, maxAttempts: 3 });
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return ok((await delivered.claim(open, 2, tokenHash(newLeaseToken()))).rows);
      },
      async (open, meet) => {
        await meet();
        return ok((await delivered.claim(open, 2, tokenHash(newLeaseToken()))).rows);
      },
    );
    const ids = [first, second]
      .flatMap((result) => (result.ok ? result.value : []))
      .map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });

  test('holds a lane to its order: the second message waits until the first settles', async () => {
    const subscriber = `order-${crypto.randomUUID()}`;
    const run = await seedRun(database(), await seedProject(database()));
    await enqueueAll(subscriber, ['first', 'second'], { runId: run, maxAttempts: 3 });
    const before = await claimFor(subscriber, 10);
    const waiting = await claimFor(subscriber, 10);
    await Promise.all(before.map((message) => settle(message, ok(undefined))));
    const after = await claimFor(subscriber, 10);
    expect(before.map((message) => message.payload)).toEqual([{ key: 'first' }]);
    expect(waiting).toEqual([]);
    expect(after.map((message) => message.payload)).toEqual([{ key: 'second' }]);
  });

  test('refuses the settle of a sender whose lease lapsed with error_delivery_lease_lost', async () => {
    const subscriber = `lapsed-${crypto.randomUUID()}`;
    await enqueueAll(subscriber, ['only'], { runId: null, maxAttempts: 3 });
    const [lapsed] = await claimFor(subscriber, 10);
    await database()
      .updateTable('outbox')
      .set({ lease_expires_at: new Date(Date.now() - 1000) })
      .where('subscriber', '=', subscriber)
      .execute();
    const [current] = await claimFor(subscriber, 10);
    const late =
      lapsed === undefined ? err('nothing claimed') : await settle(lapsed, ok(undefined));
    const fresh =
      current === undefined ? err('nothing reclaimed') : await settle(current, ok(undefined));
    expect(late).toMatchObject({ ok: false, error: { code: 'error_delivery_lease_lost' } });
    expect(fresh).toEqual(ok('delivered'));
  });

  test('marks a row dead after its attempts and appends delivery_dead on its run', async () => {
    const subscriber = `dead-${crypto.randomUUID()}`;
    const run = await seedRun(database(), await seedProject(database()));
    await enqueueAll(subscriber, ['doomed'], { runId: run, maxAttempts: 1 });
    const failing = outboxLane(
      async (message) =>
        message.subscriber === subscriber
          ? err({ kind: 'unavailable', retry: 'temporary', progress: 'sent_without_answer' })
          : ok(undefined),
      release,
      outwardRedactor([]),
    );
    const tally = await drain(database(), failing, {
      batch: 50,
      maxBatches: 5,
      signal: new AbortController().signal,
      log: () => undefined,
    });
    const row = await database()
      .selectFrom('outbox')
      .select(['status', 'attempts'])
      .where('subscriber', '=', subscriber)
      .executeTakeFirstOrThrow();
    const events = await database()
      .selectFrom('step_events')
      .select('type')
      .where('run_id', '=', run)
      .orderBy('n')
      .execute();
    expect(tally).toMatchObject({ ok: true, value: { dead: 1 } });
    expect(row).toEqual({ status: 'dead', attempts: 1 });
    expect(events.map((event) => event.type)).toEqual(['run_created', 'delivery_dead']);
  });

  test('fails a row whose sender threw for good, and goes on with the next row', async () => {
    const prefix = `threw-${crypto.randomUUID()}`;
    await enqueueAll(`${prefix}-a`, ['a'], { runId: null, maxAttempts: 3 });
    await enqueueAll(`${prefix}-b`, ['b'], { runId: null, maxAttempts: 3 });
    const throwing = outboxLane(
      async (message) => {
        if (message.subscriber === `${prefix}-a`) throw new Error('sender broke');
        return ok(undefined);
      },
      release,
      outwardRedactor([]),
    );
    const tally = await drain(database(), throwing, {
      batch: 50,
      maxBatches: 5,
      signal: new AbortController().signal,
      log: () => undefined,
    });
    const rows = await database()
      .selectFrom('outbox')
      .select(['subscriber', 'status', sql<string | null>`last_failure->>'code'`.as('code')])
      .where('subscriber', 'in', [`${prefix}-a`, `${prefix}-b`])
      .orderBy('subscriber')
      .execute();
    expect(tally.ok).toBe(true);
    expect(rows).toEqual([
      { subscriber: `${prefix}-a`, status: 'dead', code: 'error_delivery_threw' },
      { subscriber: `${prefix}-b`, status: 'delivered', code: null },
    ]);
  });

  test('passes the dedupe key to the sender as the idempotency key', async () => {
    const subscriber = `keyed-${crypto.randomUUID()}`;
    await enqueueAll(subscriber, ['key-1'], { runId: null, maxAttempts: 3 });
    const keys: string[] = [];
    const keyed = outboxLane(
      async (message) => {
        keys.push(message.subscriber === subscriber ? message.dedupeKey : 'other');
        return ok(undefined);
      },
      release,
      outwardRedactor([]),
    );
    await drain(database(), keyed, {
      batch: 50,
      maxBatches: 5,
      signal: new AbortController().signal,
      log: () => undefined,
    });
    expect(keys.filter((key) => key !== 'other')).toEqual(['key-1']);
  });

  test('marks a message dead at claim when its sender lapsed during the last attempt, dated now', async () => {
    const subscriber = `crashed-${crypto.randomUUID()}`;
    const run = await seedRun(database(), await seedProject(database()));
    await enqueueAll(subscriber, ['crash'], { runId: run, maxAttempts: 1 });
    const first = await claimFor(subscriber, 50);
    await database()
      .updateTable('outbox')
      .set({
        lease_expires_at: new Date(Date.now() - 1000),
        ready_at: new Date(Date.now() - 2 * 86_400_000),
      })
      .where('subscriber', '=', subscriber)
      .execute();
    const second = await claimFor(subscriber, 50);
    const row = await database()
      .selectFrom('outbox')
      .select([
        'status',
        'attempts',
        sql<boolean>`ready_at > now() - interval '1 minute'`.as('now'),
      ])
      .where('subscriber', '=', subscriber)
      .executeTakeFirstOrThrow();
    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
    expect(row).toEqual({ status: 'dead', attempts: 1, now: true });
  });

  test('hands unsent rows back when the drain stops, without spending their attempt', async () => {
    const prefix = `stop-${crypto.randomUUID()}`;
    await enqueueAll(`${prefix}-a`, ['a'], { runId: null, maxAttempts: 3 });
    await enqueueAll(`${prefix}-b`, ['b'], { runId: null, maxAttempts: 3 });
    const controller = new AbortController();
    const stopping = outboxLane(
      async (message) => {
        if (message.subscriber === `${prefix}-a`) controller.abort();
        return ok(undefined);
      },
      release,
      outwardRedactor([]),
    );
    await drain(database(), stopping, {
      batch: 50,
      maxBatches: 5,
      signal: controller.signal,
      log: () => undefined,
    });
    const rows = await database()
      .selectFrom('outbox')
      .select(['status', 'attempts'])
      .where('subscriber', 'in', [`${prefix}-a`, `${prefix}-b`])
      .orderBy('status')
      .execute();
    expect(rows).toEqual([
      { status: 'delivered', attempts: 1 },
      { status: 'pending', attempts: 0 },
    ]);
  });

  test('lets a send in flight finish when the drain stops, so its attempt is not spent for nothing', async () => {
    const subscriber = `in-flight-${crypto.randomUUID()}`;
    await enqueueAll(subscriber, ['a'], { runId: null, maxAttempts: 3 });
    const controller = new AbortController();
    const seen: boolean[] = [];
    const stopping = outboxLane(
      stoppingOn(subscriber, controller, seen),
      release,
      outwardRedactor([]),
    );
    await drain(database(), stopping, {
      batch: 50,
      maxBatches: 5,
      signal: controller.signal,
      log: () => undefined,
    });
    const rows = await database()
      .selectFrom('outbox')
      .select(['status', 'attempts'])
      .where('subscriber', '=', subscriber)
      .execute();
    expect(seen).toEqual([false]);
    expect(rows).toEqual([{ status: 'delivered', attempts: 1 }]);
  });

  test('gives a send that never answers only a short grace once the drain stops, then hands its row back', async () => {
    const subscriber = `silent-${crypto.randomUUID()}`;
    await enqueueAll(subscriber, ['a'], { runId: null, maxAttempts: 3 });
    const controller = new AbortController();
    const seen: boolean[] = [];
    const silent = outboxLane(
      async (message, signal) => {
        if (message.subscriber !== subscriber) return ok(undefined);
        controller.abort();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        seen.push(signal.aborted);
        return err(noAnswer);
      },
      release,
      outwardRedactor([]),
    );
    const drained = drain(database(), silent, {
      batch: 50,
      maxBatches: 5,
      signal: controller.signal,
      log: () => undefined,
    });
    const settled = await Promise.race([
      drained.then(() => 'settled'),
      Bun.sleep(8000).then(() => 'hung'),
    ]);
    const rows = await database()
      .selectFrom('outbox')
      .select(['status', 'attempts', 'lease_token_hash'])
      .where('subscriber', '=', subscriber)
      .execute();
    expect(settled).toBe('settled');
    expect(seen).toEqual([true]);
    expect(rows).toEqual([{ status: 'pending', attempts: 1, lease_token_hash: null }]);
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { cardIdOf, ok, type CallFailure, type Result } from '@edgar/core';
import { transaction } from '@edgar/database';
import { deliveryRetryPolicy } from '../../src/budget/budget';
import { drain } from '../../src/delivery/drain';
import { owe, outwardRedactor } from '../../src/delivery/owe';
import { owedLane, resendOwed, type OwedTarget, type OwedWrite } from '../../src/delivery/owed';
import { newLeaseToken, tokenHash } from '../../src/store/leases';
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

/**
 * Owes one slot a desired state in a transaction of its own.
 * @param target The outside object.
 * @param desired Its desired state.
 * @param slot The slot, `status` unless given.
 * @returns Once it is owed.
 */
async function oweSlot(target: string, desired: string, slot: string = 'status'): Promise<void> {
  await transaction(database(), async (open) => {
    await owe(open, { extension: 'tracker', target, slot, desired, runId: null });
    return ok(undefined);
  });
}

/**
 * Reads one slot's row.
 * @param target The outside object.
 * @returns Its status and versions.
 */
async function slotOf(target: string): Promise<{
  readonly status: string;
  readonly version: number;
  readonly delivered_version: number;
}> {
  return database()
    .selectFrom('owed_writes')
    .select(['status', 'version', 'delivered_version'])
    .where('target', '=', target)
    .executeTakeFirstOrThrow();
}

/** A send whose answer was lost, classified as not worth retrying by the target. */
const lostAnswer: Result<undefined, CallFailure> = {
  ok: false,
  error: { kind: 'unavailable', retry: 'permanent', progress: 'sent_without_answer' },
};

/**
 * Drains the owed lane once over a system, after making every owed row of a target ready.
 * @param target The outside object.
 * @param system The outside system.
 * @returns Once the pass ended.
 */
async function drainNow(target: string, system: OwedTarget): Promise<void> {
  await database()
    .updateTable('owed_writes')
    .set({ ready_at: new Date(Date.now() - 1000) })
    .where('target', '=', target)
    .execute();
  await drain(database(), owedLane(system, release, outwardRedactor([])), {
    batch: 50,
    maxBatches: 1,
    signal: new AbortController().signal,
    log: () => undefined,
  });
}

/**
 * An outside system that records every write to the given targets, in order, and fails the ones whose desired state is `flaky`.
 * @param targets The targets whose writes are recorded.
 * @returns The system and the writes it saw, as target:desired.
 */
function ordered(targets: readonly string[]): {
  readonly system: OwedTarget;
  readonly writes: string[];
} {
  const writes: string[] = [];
  const flaky: CallFailure = { kind: 'unavailable', retry: 'temporary', progress: 'not_sent' };
  const system: OwedTarget = {
    find: async () => ok('absent'),
    write: async (write) => {
      writes.push(
        ...(targets.includes(write.target)
          ? [`${write.target}:${JSON.stringify(write.desired)}`]
          : []),
      );
      return write.desired === 'flaky' ? { ok: false, error: flaky } : ok(undefined);
    },
  };
  return { system, writes };
}

/**
 * Drains the owed lane once over a system, without touching when rows are ready.
 * @param system The outside system.
 * @returns Once the pass ended.
 */
async function drainOnce(system: OwedTarget): Promise<void> {
  await drain(database(), owedLane(system, release, outwardRedactor([])), {
    batch: 50,
    maxBatches: 1,
    signal: new AbortController().signal,
    log: () => undefined,
  });
}

/**
 * Moves a target's owed writes an hour out, so a test reads what is held back whatever the retry's random wait drew.
 * @param target The outside object.
 * @returns Once the rows moved.
 */
async function postpone(target: string): Promise<void> {
  await database()
    .updateTable('owed_writes')
    .set({ ready_at: sql<Date>`now() + interval '1 hour'` })
    .where('target', '=', target)
    .execute();
}

/**
 * Reads the status of each slot of a target.
 * @param target The outside object.
 * @returns The slots and their statuses, by slot.
 */
async function slotsOf(
  target: string,
): Promise<readonly { readonly slot: string; readonly status: string }[]> {
  return database()
    .selectFrom('owed_writes')
    .select(['slot', 'status'])
    .where('target', '=', target)
    .orderBy('slot')
    .execute();
}

/**
 * An outside system that records each call for one target.
 * @param target Only calls for this target are recorded.
 * @param answers What `find` and `write` return.
 * @returns The system and the calls it saw.
 */
function recorder(
  target: string,
  answers: { readonly find: 'present' | 'absent'; readonly write: Result<undefined, CallFailure> },
): { readonly system: OwedTarget; readonly calls: string[] } {
  const calls: string[] = [];
  const system: OwedTarget = {
    find: async (write) => {
      calls.push(write.target === target ? 'find' : 'other');
      return ok(answers.find);
    },
    write: async (write) => {
      calls.push(write.target === target ? `write:${JSON.stringify(write.desired)}` : 'other');
      return write.target === target ? answers.write : ok(undefined);
    },
  };
  return { system, calls };
}

/**
 * Reads the tracker each kept comment id was written on.
 * @param ids The comment ids.
 * @returns The kept ids and their trackers, by id.
 */
async function keptComments(
  ids: readonly string[],
): Promise<readonly { readonly comment: string; readonly tracker: string }[]> {
  return database()
    .selectFrom('own_comments')
    .select(['comment', 'tracker'])
    .where('comment', 'in', ids)
    .orderBy('comment')
    .execute();
}

describe('owed writes', () => {
  test('keeps the id a tracker gave a comment once its write lands, and none for a failed send or a write that is no comment', async () => {
    const landed = `c-${crypto.randomUUID()}`;
    const failed = `c-${crypto.randomUUID()}`;
    const target = `issue-${crypto.randomUUID()}`;
    const refused: CallFailure = { kind: 'rejected', retry: 'permanent', progress: 'not_sent' };
    const system: OwedTarget = {
      find: async () => ok('absent'),
      write: async (write) => {
        if (write.slot === 'comment:landed') return ok({ comment: landed, tracker: 'linear' });
        if (write.slot === 'comment:refused') return { ok: false, error: refused };
        return ok(undefined);
      },
    };
    await oweSlot(target, 'Done.', 'comment:landed');
    await oweSlot(`${target}-b`, 'No.', 'comment:refused');
    await oweSlot(`${target}-c`, 'Done', 'status');
    await drainNow(target, system);
    await drainNow(`${target}-b`, system);
    expect(await keptComments([landed, failed])).toEqual([{ comment: landed, tracker: 'linear' }]);
    expect((await slotOf(`${target}-b`)).status).toBe('failed');
  });

  test('keeps the id a read-back found for a comment that may have landed, and sends nothing again', async () => {
    const found = `c-${crypto.randomUUID()}`;
    const target = `issue-${crypto.randomUUID()}`;
    const writes: string[] = [];
    const system: OwedTarget = {
      find: async () => ok({ comment: found, tracker: 'linear' }),
      write: async (write) => {
        writes.push(write.target);
        return ok(undefined);
      },
    };
    await oweSlot(target, 'Done.', 'comment:summary');
    await database()
      .updateTable('owed_writes')
      .set({ possibly_sent: true })
      .where('target', '=', target)
      .execute();
    await drainNow(target, system);
    expect(await keptComments([found])).toEqual([{ comment: found, tracker: 'linear' }]);
    expect(writes.filter((each) => each === target)).toEqual([]);
    expect((await slotOf(target)).status).toBe('settled');
  });

  test('keeps the comment a write will create under an id Edgar chooses before it is sent, and keeps it when the answer is lost and the write dies', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    const chosen = `c-${crypto.randomUUID()}`;
    const seen: string[][] = [];
    const system: OwedTarget = {
      find: async () => ok('absent'),
      own: (write) =>
        write.target === target ? { comment: chosen, tracker: 'linear' } : undefined,
      write: async (write) => {
        if (write.target !== target) return ok(undefined);
        seen.push((await keptComments([chosen])).map((row) => row.tracker));
        return lostAnswer;
      },
    };
    await oweSlot(target, 'Done.', 'comment:summary');
    await database()
      .updateTable('owed_writes')
      .set({ attempts: 99 })
      .where('target', '=', target)
      .execute();
    await drainNow(target, system);
    expect(seen).toEqual([['linear']]);
    expect(await keptComments([chosen])).toEqual([{ comment: chosen, tracker: 'linear' }]);
    expect((await slotOf(target)).status).toBe('failed');
  });

  test("owes nothing for a replay, so its card never hears of it, while the card's real run still owes", async () => {
    const target = `ENG-${crypto.randomUUID()}`;
    const project = await seedProject(database());
    const real = await seedRun(database(), project);
    const replay = await seedRun(database(), project);
    await markReplay(database(), replay, real);
    await transaction(database(), async (open) => {
      await owe(open, {
        extension: 'tracker',
        target,
        slot: 'status',
        desired: 'Done',
        runId: replay,
      });
      await owe(open, {
        extension: 'tracker',
        target,
        slot: 'comment',
        desired: 'Hi.',
        runId: real,
      });
      return ok(undefined);
    });
    const rows = await database()
      .selectFrom('owed_writes')
      .select(['slot', 'run_id'])
      .where('target', '=', target)
      .execute();
    expect(rows).toEqual([{ slot: 'comment', run_id: real }]);
  });

  test('records the card a file write files, once, with its source and incident, and nothing for a replay or any other slot', async () => {
    const key = `logs:2026-12-05:${crypto.randomUUID()}`;
    const replayed = `logs:2026-12-05:${crypto.randomUUID()}`;
    const project = await seedProject(database());
    const real = await seedRun(database(), project);
    const replay = await seedRun(database(), project);
    await markReplay(database(), replay, real);
    const card = (cardKey: string) =>
      JSON.stringify({ key: cardKey, title: 'Timeouts', body: 'Seen.' });
    const filing = {
      extension: 'board',
      slot: 'file',
      source: 'logs',
      fingerprint: '0123456789abcdef',
    };
    await transaction(database(), async (open) => {
      await owe(open, { ...filing, target: key, desired: card(key), runId: real });
      await owe(open, { ...filing, target: key, desired: card(key), runId: real });
      await owe(open, { ...filing, target: replayed, desired: card(replayed), runId: replay });
      await owe(open, {
        ...filing,
        slot: 'comment:incident-1',
        target: cardIdOf(key),
        desired: 'Seen again.',
        runId: real,
      });
      return ok(undefined);
    });
    const recorded = await database()
      .selectFrom('filed_cards')
      .select(['tracker', 'card', 'source', 'fingerprint', 'key'])
      .where('card', 'in', [cardIdOf(key), cardIdOf(replayed)])
      .execute();
    expect(recorded).toEqual([
      {
        tracker: 'board',
        card: cardIdOf(key),
        source: 'logs',
        fingerprint: '0123456789abcdef',
        key: null,
      },
    ]);
  });

  test('stores a write with every key shape redacted, so neither the target nor the database keeps one', async () => {
    const target = `ENG-${crypto.randomUUID()}`;
    await oweSlot(target, `I stopped: the log shows ghp_${'a'.repeat(36)}.`, 'comment:ended');
    const row = await database()
      .selectFrom('owed_writes')
      .select('desired')
      .where('target', '=', target)
      .executeTakeFirstOrThrow();
    expect(row.desired).toBe('I stopped: the log shows [redacted].');
  });

  test('hands the sender the upstream comment a reply answers, and none for a write that answers nothing', async () => {
    const parents: string[] = [];
    const system: OwedTarget = {
      find: async () => ok('absent'),
      write: async (write) => {
        if (write.target.startsWith('thread-'))
          parents.push(`${write.target}:${write.parentId ?? 'none'}:${'parentId' in write}`);
        return ok(undefined);
      },
    };
    await transaction(database(), async (open) => {
      await owe(open, {
        extension: 'tracker',
        target: 'thread-1',
        slot: 'comment:reply:c-2',
        desired: 'Yes.',
        runId: null,
        parentId: 'c-1',
      });
      return ok(undefined);
    });
    await oweSlot('thread-2', 'Done.', 'comment:summary');
    await drainOnce(system);
    expect(parents.toSorted()).toEqual(['thread-1:c-1:true', 'thread-2:none:false']);
  });

  test('keeps a version owed during the send owed, so an older send never settles it', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'in progress');
    const lane = owedLane(
      recorder(target, { find: 'absent', write: ok(undefined) }).system,
      release,
      outwardRedactor([]),
    );
    const claimed = await transaction(database(), async (open) =>
      ok((await lane.claim(open, 50, tokenHash(newLeaseToken()))).rows),
    );
    const sending = (claimed.ok ? claimed.value : []).filter(
      (write: OwedWrite) => write.target === target,
    );
    await oweSlot(target, 'done');
    await Promise.all(
      sending.map((write) =>
        transaction(database(), (open) => lane.settle(open, write, ok(undefined))),
      ),
    );
    expect(sending.map((write) => write.version)).toEqual([1]);
    expect(await slotOf(target)).toEqual({ status: 'owed', version: 2, delivered_version: 1 });
  });

  test('looks a possibly sent write up before any resend, and settles it when it already landed', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'done');
    const lost = recorder(target, {
      find: 'absent',
      write: {
        ok: false,
        error: { kind: 'unavailable', retry: 'temporary', progress: 'sent_without_answer' },
      },
    });
    const landed = recorder(target, { find: 'present', write: ok(undefined) });
    const signal = new AbortController().signal;
    await drain(database(), owedLane(lost.system, release, outwardRedactor([])), {
      batch: 50,
      maxBatches: 1,
      signal,
      log: () => undefined,
    });
    await database()
      .updateTable('owed_writes')
      .set({ ready_at: new Date(Date.now() - 1000) })
      .where('target', '=', target)
      .execute();
    await drain(database(), owedLane(landed.system, release, outwardRedactor([])), {
      batch: 50,
      maxBatches: 1,
      signal,
      log: () => undefined,
    });
    expect(lost.calls.filter((call) => call !== 'other')).toEqual(['write:"done"']);
    expect(landed.calls.filter((call) => call !== 'other')).toEqual(['find']);
    expect(await slotOf(target)).toEqual({ status: 'settled', version: 1, delivered_version: 1 });
  });

  test('retries a write whose answer was lost, reading it back before any second send', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'done');
    const lost = recorder(target, { find: 'absent', write: lostAnswer });
    const landed = recorder(target, { find: 'present', write: ok(undefined) });
    await drainNow(target, lost.system);
    const between = await slotOf(target);
    await drainNow(target, landed.system);
    expect(between.status).toBe('owed');
    expect(lost.calls.filter((call) => call !== 'other')).toEqual(['write:"done"']);
    expect(landed.calls.filter((call) => call !== 'other')).toEqual(['find']);
    expect(await slotOf(target)).toEqual({ status: 'settled', version: 1, delivered_version: 1 });
  });

  test('marks a write whose answers keep getting lost failed once its attempts are spent', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'done');
    const lost = recorder(target, { find: 'absent', write: lostAnswer });
    for (let attempt = 0; attempt < deliveryRetryPolicy.attempts; attempt += 1)
      await drainNow(target, lost.system);
    const writes = lost.calls.filter((call) => call.startsWith('write'));
    expect(writes).toHaveLength(deliveryRetryPolicy.attempts);
    expect(await slotOf(target)).toEqual({ status: 'failed', version: 1, delivered_version: 0 });
  });

  test('delivers the writes of one target in the order they were owed, even when the later one is ready first', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'comment', 'comment');
    await oweSlot(target, 'done', 'status');
    await database()
      .updateTable('owed_writes')
      .set({ ready_at: new Date(Date.now() - 10_000) })
      .where('target', '=', target)
      .where('slot', '=', 'status')
      .execute();
    const card = ordered([target]);
    for (let pass = 0; pass < 3; pass += 1) await drainOnce(card.system);
    expect(card.writes).toEqual([`${target}:"comment"`, `${target}:"done"`]);
    expect(await slotsOf(target)).toEqual([
      { slot: 'comment', status: 'settled' },
      { slot: 'status', status: 'settled' },
    ]);
  });

  test('claims the oldest write of two targets in one claim, so targets run in parallel', async () => {
    const targets = [`issue-${crypto.randomUUID()}`, `issue-${crypto.randomUUID()}`];
    for (const target of targets) {
      await oweSlot(target, 'comment', 'comment');
      await oweSlot(target, 'done', 'status');
    }
    const lane = owedLane(ordered(targets).system, release, outwardRedactor([]));
    const claimed = await transaction(database(), async (open) =>
      ok((await lane.claim(open, 50, tokenHash(newLeaseToken()))).rows),
    );
    const mine = (claimed.ok ? claimed.value : []).filter((write) =>
      targets.includes(write.target),
    );
    expect(mine.map((write) => `${write.target}:${write.slot}`).sort()).toEqual(
      targets.map((target) => `${target}:comment`).sort(),
    );
  });

  test('holds back the later writes of a target whose oldest write is retrying, and only that target', async () => {
    const blocked = `issue-${crypto.randomUUID()}`;
    const free = `issue-${crypto.randomUUID()}`;
    await oweSlot(blocked, 'flaky', 'comment');
    await oweSlot(blocked, 'done', 'status');
    await oweSlot(free, 'comment', 'comment');
    await oweSlot(free, 'done', 'status');
    const cards = ordered([blocked, free]);
    await drainOnce(cards.system);
    await postpone(blocked);
    for (let pass = 0; pass < 2; pass += 1) await drainOnce(cards.system);
    expect(cards.writes).toEqual([`${blocked}:"flaky"`, `${free}:"comment"`, `${free}:"done"`]);
    expect(await slotsOf(blocked)).toEqual([
      { slot: 'comment', status: 'owed' },
      { slot: 'status', status: 'owed' },
    ]);
    expect(await slotsOf(free)).toEqual([
      { slot: 'comment', status: 'settled' },
      { slot: 'status', status: 'settled' },
    ]);
  });

  test('queues a slot owed again after it settled behind the earlier writes of its target', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'started', 'status');
    const card = ordered([target]);
    await drainOnce(card.system);
    await oweSlot(target, 'comment', 'comment');
    await oweSlot(target, 'done', 'status');
    for (let pass = 0; pass < 3; pass += 1) await drainOnce(card.system);
    expect(card.writes).toEqual([`${target}:"started"`, `${target}:"comment"`, `${target}:"done"`]);
  });

  test('records a temporary failure on the last attempt as exhausted, keeping its code and message', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'done');
    const notFound: CallFailure & { readonly code: string; readonly message: string } = {
      code: 'error_github_not_found',
      kind: 'not_found',
      message: 'GitHub answered 404 Not Found to comments.create.',
      retry: 'temporary',
      progress: 'refused',
    };
    const missing: Result<undefined, CallFailure> = { ok: false, error: notFound };
    const refusing = recorder(target, { find: 'absent', write: missing });
    for (let attempt = 0; attempt < deliveryRetryPolicy.attempts; attempt += 1)
      await drainNow(target, refusing.system);
    const row = await database()
      .selectFrom('owed_writes')
      .select(['status', 'last_failure'])
      .where('target', '=', target)
      .executeTakeFirstOrThrow();
    expect(refusing.calls.filter((call) => call.startsWith('write'))).toHaveLength(
      deliveryRetryPolicy.attempts,
    );
    expect(row).toEqual({
      status: 'failed',
      last_failure: {
        code: 'error_github_not_found',
        kind: 'not_found',
        message: 'GitHub answered 404 Not Found to comments.create.',
        retry: 'exhausted',
        progress: 'refused',
      },
    });
  });

  test('resends a failed write under its id and version, reading it back first so a landed one is never sent twice', async () => {
    const target = `issue-${crypto.randomUUID()}`;
    await oweSlot(target, 'done');
    const refused: Result<undefined, CallFailure> = {
      ok: false,
      error: { kind: 'not_found', retry: 'permanent', progress: 'not_sent' },
    };
    await drainNow(target, recorder(target, { find: 'absent', write: refused }).system);
    const failed = await database()
      .selectFrom('owed_writes')
      .select(['id', 'status'])
      .where('target', '=', target)
      .executeTakeFirstOrThrow();
    const resent = await transaction(database(), (open) => resendOwed(open, failed.id));
    const again = await transaction(database(), (open) => resendOwed(open, failed.id));
    const landed = recorder(target, { find: 'present', write: ok(undefined) });
    await drainNow(target, landed.system);
    expect(failed.status).toBe('failed');
    expect(resent).toEqual({ ok: true, value: { id: failed.id, status: 'owed' } });
    expect(again).toEqual({ ok: true, value: { id: failed.id, status: 'owed' } });
    expect(landed.calls.filter((call) => call !== 'other')).toEqual(['find']);
    expect(await slotOf(target)).toEqual({ status: 'settled', version: 1, delivered_version: 1 });
    const settled = await transaction(database(), (open) => resendOwed(open, failed.id));
    expect(settled).toEqual({ ok: true, value: { id: failed.id, status: 'settled' } });
  });

  test('refuses to resend a write that does not exist', async () => {
    const missing = crypto.randomUUID();
    const resent = await transaction(database(), (open) => resendOwed(open, missing));
    expect(resent).toMatchObject({ ok: false, error: { code: 'error_owed_not_found' } });
  });
});

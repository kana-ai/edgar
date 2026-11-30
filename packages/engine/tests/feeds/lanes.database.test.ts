import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, operationId, type ProviderError, type Tracker } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { drain } from '../../src/delivery/drain';
import { owe, outwardRedactor } from '../../src/delivery/owe';
import { owedLane } from '../../src/delivery/owed';
import { trackerTarget } from '../../src/feeds/lanes';
import { release } from '../seed';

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

const signal = new AbortController().signal;

const lostAnswer: ProviderError = {
  code: 'error_tracker_unavailable',
  kind: 'unavailable',
  message: 'The tracker did not answer.',
  fix: 'Try again later.',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'tracker',
  operation: 'comment',
  vendorCode: '503',
  target: undefined,
  cause: undefined,
};

/**
 * A tracker that records each call for one card and answers from a script.
 * @param card Only calls for this card are recorded.
 * @param answers What find and each write return, in order.
 * @returns The tracker and the calls it saw.
 */
function scripted(
  card: string,
  answers: { readonly find: 'present' | 'absent'; readonly writes: readonly boolean[] },
): { readonly tracker: Tracker; readonly calls: string[] } {
  const calls: string[] = [];
  const tracker: Tracker = {
    find: async (write) => {
      if (write.target === card) calls.push(`find ${write.operationId}`);
      return ok(answers.find);
    },
    write: async (write) => {
      if (write.target !== card) return ok({ remoteId: 'other' });
      const landed =
        answers.writes[calls.filter((call) => call.startsWith('write')).length] ?? true;
      calls.push(`write ${write.operationId} ${write.slot} ${write.desired}`);
      return landed ? ok({ remoteId: 'comment-1' }) : err(lostAnswer);
    },
  };
  return { tracker, calls };
}

/**
 * Owes a comment on a card and returns its row id.
 * @param card The card.
 * @returns The owed write's row id.
 */
async function oweComment(card: string): Promise<string> {
  const owed = await transaction(database(), async (open) => {
    await owe(open, {
      extension: 'cards',
      target: card,
      slot: 'comment:summary',
      desired: 'Done.',
      runId: null,
    });
    return ok(
      await open
        .selectFrom('owed_writes')
        .select('id')
        .where('target', '=', card)
        .executeTakeFirstOrThrow(),
    );
  });
  if (!owed.ok) throw new Error('owing failed', { cause: owed.error });
  return owed.value.id;
}

/**
 * Drains the owed writes through one tracker, after making every owed row ready.
 * @param tracker The tracker behind the mount "cards".
 * @returns Once one pass ran.
 */
async function drainThrough(tracker: Tracker): Promise<void> {
  await database()
    .updateTable('owed_writes')
    .set({ ready_at: new Date(Date.now() - 1000) })
    .where('status', '=', 'owed')
    .execute();
  await drain(
    database(),
    owedLane(trackerTarget(new Map([['cards', tracker]])), release, outwardRedactor([])),
    {
      batch: 50,
      maxBatches: 1,
      signal,
      log: () => undefined,
    },
  );
}

/**
 * Reads one card's owed write.
 * @param card The card.
 * @returns Its status, delivered version and whether it may have been sent.
 */
async function rowOf(card: string) {
  return database()
    .selectFrom('owed_writes')
    .select(['status', 'delivered_version', 'possibly_sent'])
    .where('target', '=', card)
    .executeTakeFirstOrThrow();
}

describe('owed writes through a tracker', () => {
  test('resend a write whose answer was lost with the same operation id when the read-back finds it absent', async () => {
    const card = `card-${crypto.randomUUID()}`;
    const id = await oweComment(card);
    const lost = scripted(card, { find: 'absent', writes: [false] });
    await drainThrough(lost.tracker);
    const parked = await rowOf(card);
    const absent = scripted(card, { find: 'absent', writes: [true] });
    await drainThrough(absent.tracker);
    const operation = operationId(id, 1);
    expect({ lost: lost.calls, parked, absent: absent.calls, settled: await rowOf(card) }).toEqual({
      lost: [`write ${operation} comment:summary Done.`],
      parked: { status: 'owed', delivered_version: 0, possibly_sent: true },
      absent: [`find ${operation}`, `write ${operation} comment:summary Done.`],
      settled: { status: 'settled', delivered_version: 1, possibly_sent: false },
    });
  });

  test('settle a write whose answer was lost without a resend when the read-back finds it present', async () => {
    const card = `card-${crypto.randomUUID()}`;
    const id = await oweComment(card);
    await drainThrough(scripted(card, { find: 'absent', writes: [false] }).tracker);
    const present = scripted(card, { find: 'present', writes: [] });
    await drainThrough(present.tracker);
    expect({ calls: present.calls, row: await rowOf(card) }).toEqual({
      calls: [`find ${operationId(id, 1)}`],
      row: { status: 'settled', delivered_version: 1, possibly_sent: false },
    });
  });
});

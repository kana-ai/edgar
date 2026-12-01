import { afterAll, describe, expect, test } from 'bun:test';
import { ok, type Notifier } from '@edgar/core';
import { createDatabase, DatabaseURL, defaultSessionLimits, type JsonValue } from '@edgar/database';
import { settlementOf } from '../../src/delivery/drain';
import { deliverNotice, notifierSubscriber, queuedOf } from '../../src/delivery/notify';
import type { OutboxMessage } from '../../src/delivery/outbox';

const database = createDatabase({
  ...defaultSessionLimits,
  url: DatabaseURL.parse('postgres://edgar@127.0.0.1:1/edgar'),
});
const signal = new AbortController().signal;
const posted: string[] = [];
const notifier: Notifier = {
  post: async (delivery) => {
    posted.push(delivery.operationId);
    return ok({ thread: 'thread-1' });
  },
  find: async () => ok('absent'),
};

afterAll(async () => {
  await database.destroy();
});

/**
 * Builds a claimed outbox message for the first notifier.
 * @param payload The payload.
 * @param attempts The attempts spent, this one included.
 * @returns The message.
 */
function messageOf(payload: JsonValue, attempts: number): OutboxMessage {
  return {
    id: 'row-1',
    subscriber: notifierSubscriber,
    runId: null,
    dedupeKey: 'notice-1',
    payload,
    attempts,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('hash') },
  };
}

describe('deliverNotice', () => {
  test('retries a notice of a kind this release does not know, so a newer release can post it, until its attempts run out', async () => {
    const unknown = { kind: 'digest', summary: 'Three runs finished today.' };
    const first = await deliverNotice(database, notifier, messageOf(unknown, 1), signal);
    const last = await deliverNotice(database, notifier, messageOf(unknown, 10), signal);
    expect(first).toMatchObject({
      ok: false,
      error: { code: 'error_notice_unknown', retry: 'temporary', progress: 'not_sent' },
    });
    expect(settlementOf(first, 1, 10)).toBe('retrying');
    expect(settlementOf(last, 10, 10)).toBe('dead');
    expect(posted).toEqual([]);
  });

  test('gives up at once on an unreadable notice written before this worker started, since no newer release wrote it, and retries one written since', async () => {
    const broken = { kind: 'question', question: 'Which way?' };
    const before = Bun.randomUUIDv7('hex', new Date(performance.timeOrigin - 60_000));
    const since = Bun.randomUUIDv7('hex', new Date(Date.now() + 60_000));
    const old = await deliverNotice(
      database,
      notifier,
      { ...messageOf(broken, 1), id: before },
      signal,
    );
    const fresh = await deliverNotice(
      database,
      notifier,
      { ...messageOf(broken, 1), id: since },
      signal,
    );
    expect(old).toMatchObject({
      ok: false,
      error: { code: 'error_notice_invalid', retry: 'permanent' },
    });
    expect(fresh).toMatchObject({
      ok: false,
      error: { code: 'error_notice_unknown', retry: 'temporary' },
    });
    expect(posted).toEqual([]);
  });

  test('gives up at once on a payload that names no kind', async () => {
    const outcome = await deliverNotice(database, notifier, messageOf(['digest'], 1), signal);
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: 'error_notice_invalid', retry: 'permanent' },
    });
    expect(settlementOf(outcome, 1, 10)).toBe('dead');
    expect(posted).toEqual([]);
  });
});

describe('queuedOf', () => {
  test('reads an ended notice queued before endings kept their outcome as a stopped run, the only kind that queued one', () => {
    const queued = queuedOf(
      messageOf({ kind: 'ended', card: { title: 'Fix the build' }, text: 'I stopped.' }, 1),
    );
    expect(queued).toEqual(
      ok({
        kind: 'ended',
        outcome: 'stopped',
        card: { id: undefined, url: undefined, title: 'Fix the build', source: undefined },
        text: 'I stopped.',
      }),
    );
  });
});

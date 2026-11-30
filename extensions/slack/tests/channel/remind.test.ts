import { describe, expect, test } from 'bun:test';
import { ok, Secret, type ExtensionState, type Logger } from '@edgar/core';
import { remind } from '../../src/channel/remind';
import { accounts, type Accounts } from '../../src/notifier/people';
import { answer, fixture, replay } from '../fixtures/replay';
import { memoryState } from '../fixtures/state';

const hour = 3_600_000;
const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const thread = 'C0QUESTION1:1795701157.992089';
const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });

/**
 * Runs one reminder pass over the given asks.
 * @param asks The open asks.
 * @param answers The fetcher's answers.
 * @param now The time of the pass.
 * @returns What was sent and what the state holds after.
 */
async function pass(asks: readonly object[], answers: readonly (Response | Error)[], now: number) {
  const fake = replay(answers);
  const memory = memoryState();
  memory.entries.set('asks', { value: asks, version: 1 });
  const context = {
    options: { reminderHours: 8 },
    environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
    fetch: fake.fetch,
    state: memory.state,
    log: silent,
  };
  await remind(context, accounts(context), now, new AbortController().signal);
  return { sent: fake.sent, asks: memory.entries.get('asks')?.value };
}

describe('remind', () => {
  const people = [
    { name: 'Ada Lovelace', email: 'ada@example.com' },
    { name: 'Bob', email: null },
  ];

  test('reminds an ask past its hours under its thread, tagging who can act, once', async () => {
    const ask = { thread, kind: 'question', id: 'q-1', people, at: 0 };
    const first = await pass([ask], [await fixture('lookup'), posted], 8 * hour);
    expect(first.sent.map((request) => request.body)).toEqual([
      undefined,
      {
        channel: 'C0QUESTION1',
        thread_ts: '1795701157.992089',
        text: 'Still waiting on an answer from <@U0ADA00001>, *Bob*.',
        metadata: { event_type: 'edgar_notice', event_payload: { op: 'remind:q-1:0' } },
      },
    ]);
    expect(first.asks).toEqual([{ ...ask, at: 8 * hour }]);
    const again = await pass(first.asks instanceof Array ? first.asks : [], [], 8 * hour + 600_000);
    expect(again.sent).toHaveLength(0);
  });

  test('posts nothing when another listener claimed the reminder between the read and the write', async () => {
    const ask = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    const fake = replay([]);
    const memory = memoryState();
    memory.entries.set('asks', { value: [ask], version: 1 });
    const raced = { done: false };
    const state: ExtensionState = {
      read: memory.state.read,
      write: async (key, value, version) => {
        if (!raced.done) {
          raced.done = true;
          await memory.state.write(key, [{ ...ask, at: 9 * hour }], version);
        }
        return memory.state.write(key, value, version);
      },
    };
    const context = {
      options: { reminderHours: 8 },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state,
      log: silent,
    };
    await remind(context, accounts(context), 9 * hour, new AbortController().signal);
    expect(fake.sent).toHaveLength(0);
    expect(memory.entries.get('asks')?.value).toEqual([{ ...ask, at: 9 * hour }]);
  });

  test('looks up at most four of the people to tag at once', async () => {
    const running = { now: 0, most: 0 };
    const counting: Accounts = {
      mention: async () => {
        running.now += 1;
        running.most = Math.max(running.most, running.now);
        await Bun.sleep(2);
        running.now -= 1;
        return ok('U0ADA00001');
      },
      own: () => Promise.resolve(ok({ userId: 'U0EDGAR001', botId: 'B0EDGAR001' })),
    };
    const many = Array.from({ length: 20 }, (_, index) => ({
      name: `Person ${index}`,
      email: `p${index}@example.com`,
    }));
    const memory = memoryState();
    memory.entries.set('asks', {
      value: [{ thread, kind: 'question', id: 'q-2', people: many, at: 0 }],
      version: 1,
    });
    const fake = replay([posted]);
    const context = {
      options: { reminderHours: 8 },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state: memory.state,
      log: silent,
    };
    await remind(context, counting, 8 * hour, new AbortController().signal);
    expect(running.most).toBe(4);
    expect(fake.sent).toHaveLength(1);
  });

  test('posts no reminder when the lookup of someone to tag fails for now, and keeps the claimed time', async () => {
    const ask = { thread, kind: 'question', id: 'q-1', people, at: 0 };
    const failed = await pass([ask], [await fixture('errors/ratelimited'), posted], 9 * hour);
    expect(failed.sent).toHaveLength(1);
    expect(failed.asks).toEqual([{ ...ask, at: 9 * hour }]);
  });

  test('leaves an ask alone before its hours, and keeps the claimed time when the post fails', async () => {
    const ask = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    expect((await pass([ask], [], 7 * hour)).sent).toHaveLength(0);
    const failed = await pass([ask], [new TypeError('down')], 9 * hour);
    expect(failed.sent[0]?.body).toMatchObject({ text: 'Still waiting on a decision here.' });
    expect(failed.asks).toEqual([{ ...ask, at: 9 * hour }]);
  });
});

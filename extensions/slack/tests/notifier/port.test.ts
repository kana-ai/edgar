import { describe, expect, test } from 'bun:test';
import { err, problem, Secret, type ExtensionState, type Notice } from '@edgar/core';
import { errors } from '../../src/error';
import { slackNotifier } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';
import { memoryState } from '../fixtures/state';

const thread = 'C0QUESTION1:1795701157.992089';
const ask: Notice = {
  kind: 'ask',
  card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
  question: 'Which way?',
  ask: {
    kind: 'question',
    questionId: 'q-1',
    options: [{ id: 'a', label: 'Left' }],
    recommended: 'a',
  },
  people: [{ name: 'Ada', email: 'ada@example.com' }],
  thread,
};

describe('slackNotifier', () => {
  test('posts an ask with buttons under its thread, tagging who can act, and remembers it', async () => {
    const fake = replay([
      await fixture('lookup'),
      answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' }),
    ]);
    const memory = memoryState();
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state: memory.state,
    });
    const result = await notifier.post(
      { operationId: 'op-9', notice: ask },
      new AbortController().signal,
    );
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(fake.sent[1]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      thread_ts: '1795701157.992089',
      text: 'For <@U0ADA00001>:\nENG-1 - Fix it\n*Requires a human:* Which way?\nEDGAR',
      blocks: [{ type: 'section' }, { type: 'actions' }, { type: 'context' }],
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-9' } },
    });
    expect(memory.entries.get('asks')?.value).toMatchObject([
      { thread, kind: 'question', id: 'q-1', people: [{ name: 'Ada', email: 'ada@example.com' }] },
    ]);
  });

  test('still returns the post, and logs its code, when the ask cannot be remembered', async () => {
    const fake = replay([
      await fixture('lookup'),
      answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' }),
    ]);
    const memory = memoryState();
    const state: ExtensionState = {
      read: memory.state.read,
      write: async () => err(problem(errors, 'error_slack_unavailable', { operation: 'state' })),
    };
    const warnings: string[] = [];
    const log = {
      info: () => undefined,
      warn: (message: string, fields?: Readonly<Record<string, unknown>>) =>
        warnings.push(`${message} ${String(fields?.['code'])}`),
      error: () => undefined,
    };
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state,
      log,
    });
    const result = await notifier.post(
      { operationId: 'op-9', notice: ask },
      new AbortController().signal,
    );
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(warnings).toEqual(['slack ask not remembered error_slack_unavailable']);
  });

  test('puts a new ask to the questions channel, and remembers nothing when the post fails', async () => {
    const fake = replay([await fixture('errors/channel')]);
    const memory = memoryState();
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state: memory.state,
    });
    const notice: Notice = { ...ask, people: [], thread: undefined };
    const result = await notifier.post(
      { operationId: 'op-9', notice },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_not_found' } });
    expect(fake.sent[0]?.body).toMatchObject({ channel: 'C0QUESTION1' });
    expect(memory.entries.size).toBe(0);
  });
});

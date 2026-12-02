import { describe, expect, test } from 'bun:test';
import { err, problem, Secret, type ExtensionState, type Notice, type Problem } from '@edgar/core';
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
      text: 'For <@U0ADA00001>:\nENG-1 - Fix it\nRequires a human: Which way?',
      blocks: [{ type: 'section' }, { type: 'actions' }, { type: 'context' }],
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-9' } },
    });
    expect(memory.entries.get('asks')?.value).toMatchObject([
      { thread, kind: 'question', id: 'q-1', people: [{ name: 'Ada', email: 'ada@example.com' }] },
    ]);
  });

  test('fails a posted ask it cannot remember, so the retry finds the post and remembers it once, never posting again', async () => {
    const replies = () =>
      answer(200, {
        ok: true,
        messages: [
          {
            type: 'message',
            text: 'hello',
            ts: '1795709999.000001',
            user: 'U0BOT00001',
            bot_id: 'B0BOT00001',
            metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-9' } },
          },
        ],
        has_more: false,
        response_metadata: { next_cursor: '' },
      });
    const fake = replay([
      await fixture('lookup'),
      answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' }),
      await fixture('identity'),
      replies(),
      replies(),
    ]);
    const memory = memoryState();
    const writes = { failing: 3 };
    const state: ExtensionState = {
      read: memory.state.read,
      write: async (key, value, version) => {
        if (writes.failing === 0) return memory.state.write(key, value, version);
        writes.failing -= 1;
        return err(problem(errors, 'error_slack_unavailable', { operation: 'state' }));
      },
    };
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state,
    });
    const delivery = { operationId: 'op-9', notice: ask };
    const posted = await notifier.post(delivery, AbortSignal.any([]));
    expect(posted).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_ask_unrecorded',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
    const found = await notifier.find(delivery, AbortSignal.any([]));
    const again = await notifier.find(delivery, AbortSignal.any([]));
    expect([found, again]).toEqual([
      { ok: true, value: { thread } },
      { ok: true, value: { thread } },
    ]);
    expect(memory.entries.get('asks')?.value).toMatchObject([{ thread, id: 'q-1' }]);
    expect(fake.sent.filter((request) => request.url.endsWith('chat.postMessage'))).toHaveLength(1);
  });

  test('fails an update it cannot close the ask of, so the retry finds the post and closes it', async () => {
    const memory = memoryState();
    memory.entries.set('asks', {
      value: [{ thread, kind: 'question', id: 'q-1', people: [], at: 0 }],
      version: 1,
    });
    const writes = { failing: 3 };
    const state: ExtensionState = {
      read: memory.state.read,
      write: async (key, value, version) => {
        if (writes.failing === 0) return memory.state.write(key, value, version);
        writes.failing -= 1;
        return err(problem(errors, 'error_slack_unavailable', { operation: 'state' }));
      },
    };
    const fake = replay([
      answer(200, { ok: true }),
      await fixture('identity'),
      answer(200, {
        ok: true,
        messages: [
          {
            type: 'message',
            text: 'hello',
            ts: '1795709999.000002',
            user: 'U0BOT00001',
            bot_id: 'B0BOT00001',
            metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-10' } },
          },
        ],
        has_more: false,
        response_metadata: { next_cursor: '' },
      }),
    ]);
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state,
    });
    const notice: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
    const delivery = { operationId: 'op-10', notice };
    const posted = await notifier.post(delivery, AbortSignal.any([]));
    expect(posted).toMatchObject({ ok: false, error: { code: 'error_slack_ask_unrecorded' } });
    expect(await notifier.find(delivery, AbortSignal.any([]))).toEqual({
      ok: true,
      value: { thread },
    });
    expect(memory.entries.get('asks')?.value).toEqual([]);
  });

  test('posts an ask once with nothing recorded when the host gives the mount no state store', async () => {
    const fake = replay([
      await fixture('lookup'),
      answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' }),
    ]);
    const missing: Problem = {
      code: 'error_extension_state_unavailable',
      kind: 'unavailable',
      message: 'slack has no state store in this host.',
      fix: 'Run slack under edgard, which gives each mount its own state.',
    };
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state: { read: async () => err(missing), write: async () => err(missing) },
    });
    const result = await notifier.post({ operationId: 'op-9', notice: ask }, AbortSignal.any([]));
    expect(result).toEqual({ ok: true, value: { thread } });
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

  test.each([
    ['ended', { kind: 'ended', outcome: 'cancelled' }],
    ['taken', { kind: 'taken', by: { name: 'Ada', email: undefined } }],
  ] as const)(
    'closes the open ask of a thread once the thread says it was %s, and keeps the others',
    async (_case, update) => {
      const other = { thread: 'C0QUESTION1:1795700000.000001', kind: 'question', id: 'q-2' };
      const open = { thread, kind: 'question', id: 'q-1' };
      const asks = [open, other].map((each) => ({ ...each, people: [], at: 0 }));
      const memory = memoryState();
      memory.entries.set('asks', { value: asks, version: 1 });
      const fake = replay([answer(200, { ok: true })]);
      const notifier = slackNotifier({
        options: { questions: 'C0QUESTION1' },
        environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
        fetch: fake.fetch,
        state: memory.state,
      });
      const notice: Notice = { kind: 'question_update', thread, update };
      const result = await notifier.post({ operationId: 'op-9', notice }, AbortSignal.any([]));
      expect(result).toEqual({ ok: true, value: { thread } });
      expect(memory.entries.get('asks')?.value).toEqual([asks[1]]);
    },
  );

  test('keeps the open questions of a thread that says it was answered, since the wait may refuse the answer, and closes its approvals', async () => {
    const question = { thread, kind: 'question', id: 'q-1', people: [], at: 0 };
    const approval = { ...question, kind: 'approval', id: 'deploy-7:3' };
    const memory = memoryState();
    memory.entries.set('asks', { value: [question, approval], version: 1 });
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: replay([answer(200, { ok: true })]).fetch,
      state: memory.state,
    });
    const update = { kind: 'answered', by: { name: 'Ada', email: undefined } } as const;
    const notice: Notice = { kind: 'question_update', thread, update };
    const result = await notifier.post({ operationId: 'op-9', notice }, AbortSignal.any([]));
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(memory.entries.get('asks')?.value).toEqual([question]);
  });

  test('keeps the open ask of a thread when the question is asked again there', async () => {
    const asks = [{ thread, kind: 'question', id: 'q-1', people: [], at: 0 }];
    const memory = memoryState();
    memory.entries.set('asks', { value: asks, version: 1 });
    const fake = replay([await fixture('lookup'), answer(200, { ok: true })]);
    const notifier = slackNotifier({
      options: { questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
      fetch: fake.fetch,
      state: memory.state,
    });
    const by = { name: 'Ada', email: 'ada@example.com' };
    const notice: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'asked_again', question: 'Still?', by },
    };
    const result = await notifier.post({ operationId: 'op-9', notice }, AbortSignal.any([]));
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(memory.entries.get('asks')).toEqual({ value: asks, version: 1 });
  });
});

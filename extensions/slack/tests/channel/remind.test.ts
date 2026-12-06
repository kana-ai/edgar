import { describe, expect, test } from 'bun:test';
import {
  err,
  ok,
  problem,
  Secret,
  type ExtensionState,
  type LiveQuestion,
  type LinkedChatAccounts,
  type LiveQuestions,
  type Logger,
} from '@edgar/core';
import { errors } from '../../src/error';
import { remind } from '../../src/channel/remind';
import { accounts, type Accounts } from '../../src/notifier/people';
import { answer, fixture, replay } from '../fixtures/replay';
import { memoryState } from '../fixtures/state';

const hour = 3_600_000;
const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const thread = 'C0QUESTION1:1795701157.992089';
/**
 * Builds Slack's answer to a post.
 * @returns The answer.
 */
const post = () => answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
const posted = post();

/**
 * Runs one reminder pass over the given asks.
 * @param asks The open asks.
 * @param answers The fetcher's answers.
 * @param now The time of the pass.
 * @param live What the host says of the questions, if it can tell.
 * @param linked What the host says of who linked which chat account, if it can tell.
 * @returns What was sent and what the state holds after.
 */
async function pass(
  asks: readonly object[],
  answers: readonly (Response | Error)[],
  now: number,
  live?: LiveQuestions,
  linked?: LinkedChatAccounts,
) {
  const lines: string[] = [];
  const log: Logger = { ...silent, info: (message) => void lines.push(message) };
  const fake = replay(answers);
  const memory = memoryState();
  memory.entries.set('asks', { value: asks, version: 1 });
  const context = {
    options: { reminderHours: 8 },
    environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
    fetch: fake.fetch,
    state: memory.state,
    log,
  };
  await remind(context, accounts(context), now, new AbortController().signal, live, linked);
  const entry = memory.entries.get('asks');
  return { sent: fake.sent, asks: entry?.value, version: entry?.version, lines };
}

/**
 * Builds a host that knows how some questions stand.
 * @param known The questions that can still take an answer.
 * @returns The lookup and the ids each call asked about.
 */
function host(known: Readonly<Record<string, LiveQuestion>>) {
  const calls: (readonly string[])[] = [];
  const live: LiveQuestions = async (ids) => {
    calls.push(ids);
    return ok(new Map(Object.entries(known)));
  };
  return { live, calls };
}

/**
 * Runs one pass over a state that changes while the host is asked.
 * @param before The asks the pass reads.
 * @param after The asks the state holds once the host answered.
 * @param known The questions that can still take an answer.
 * @returns What was sent and the asks after.
 */
async function racing(
  before: readonly object[],
  after: readonly object[],
  known: Readonly<Record<string, LiveQuestion>>,
) {
  const fake = replay([post()]);
  const memory = memoryState();
  memory.entries.set('asks', { value: before, version: 1 });
  const context = {
    options: { reminderHours: 8 },
    environment: { SLACK_BOT_TOKEN: new Secret('xoxb-1') },
    fetch: fake.fetch,
    state: memory.state,
    log: silent,
  };
  await remind(context, accounts(context), 8 * hour, new AbortController().signal, async () => {
    memory.entries.set('asks', { value: after, version: 2 });
    return ok(new Map(Object.entries(known)));
  });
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

  describe('tags the chat account each person linked when the reminder is posted', () => {
    const ada = { name: 'Ada Lovelace', email: 'ada@example.com' };

    /**
     * Reads the text of the reminder a pass posted.
     * @param sent What the pass sent.
     * @returns The text of its last post.
     */
    function textOf(sent: readonly { readonly body?: unknown }[]): unknown {
      const last = sent.at(-1)?.body;
      return typeof last === 'object' && last !== null && 'text' in last ? last.text : undefined;
    }

    test('an account linked after the ask was posted, with no lookup', async () => {
      const ask = { thread, kind: 'question', id: 'q-1', people: [ada], at: 0 };
      const now: LinkedChatAccounts = async () => ok(new Map([['ada@example.com', 'U0ADA00009']]));
      const { sent } = await pass([ask], [posted], 8 * hour, undefined, now);
      expect(sent).toHaveLength(1);
      expect(textOf(sent)).toBe('Still waiting on an answer from <@U0ADA00009>.');
    });

    test('no kept account once the person unlinked it, looking their address up instead', async () => {
      const kept = { ...ada, chatUser: 'U0ADA00009' };
      const ask = { thread, kind: 'question', id: 'q-1', people: [kept], at: 0 };
      const now: LinkedChatAccounts = async () => ok(new Map());
      const { sent } = await pass(
        [ask],
        [await fixture('lookup'), posted],
        8 * hour,
        undefined,
        now,
      );
      expect(sent).toHaveLength(2);
      expect(textOf(sent)).toBe('Still waiting on an answer from <@U0ADA00001>.');
    });

    test('the account kept when it was asked, while the host cannot tell or has no lookup', async () => {
      const kept = { ...ada, chatUser: 'U0ADA00009' };
      const ask = { thread, kind: 'question', id: 'q-1', people: [kept], at: 0 };
      const down: LinkedChatAccounts = async () =>
        err(problem(errors, 'error_slack_reminders_unchecked'));
      for (const linked of [down, undefined]) {
        const { sent } = await pass([ask], [posted], 8 * hour, undefined, linked);
        expect(textOf(sent)).toBe('Still waiting on an answer from <@U0ADA00009>.');
      }
    });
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

  const question = { thread, kind: 'question', id: 'q-1', people: [], at: 0 };
  const waits = { current: 'q-1', waits: true };

  test('drops a closed question without a post, due or not, and keeps the one its run waits on', async () => {
    const other = { ...question, id: 'q-2' };
    const early = await pass([question, other], [], hour, host({ 'q-1': waits }).live);
    expect([early.sent, early.asks]).toEqual([[], [question]]);
    const late = await pass([question, other], [post()], 8 * hour, host({ 'q-1': waits }).live);
    expect(late.sent).toHaveLength(1);
    expect(late.asks).toEqual([{ ...question, at: 8 * hour }]);
  });

  test('reminds a live question each window, and writes nothing when nothing is due or closed', async () => {
    const { live, calls } = host({ 'q-1': waits });
    const first = await pass([question], [post()], 8 * hour, live);
    const next = [{ ...question, at: 8 * hour }];
    expect(first.asks).toEqual(next);
    const quiet = await pass(next, [], 15 * hour, live);
    expect([quiet.sent.length, quiet.version, first.lines]).toEqual([0, 1, []]);
    expect((await pass(next, [post()], 16 * hour, live)).sent).toHaveLength(1);
    expect(calls).toEqual([['q-1'], ['q-1'], ['q-1']]);
  });

  test('keeps a question whose run is not waiting on a person now, reminds nobody, and reminds once it waits again', async () => {
    const paused = host({ 'q-1': { current: 'q-1', waits: false } });
    const held = await pass([question], [], 9 * hour, paused.live);
    expect([held.sent, held.asks, held.version]).toEqual([[], [question], 1]);
    const again = await pass([question], [post()], 9 * hour, host({ 'q-1': waits }).live);
    expect(again.sent).toHaveLength(1);
  });

  test('reminds one ask of a question asked again: the current one, else the last kept', async () => {
    const current = { current: 'q-2', waits: true };
    const newer = { ...question, id: 'q-2' };
    const both = host({ 'q-1': current, 'q-2': current });
    const once = await pass([newer, question], [post()], 8 * hour, both.live);
    expect(once.sent.map((request) => request.body)).toMatchObject([
      { metadata: { event_payload: { op: 'remind:q-2:0' } } },
    ]);
    expect(once.asks).toEqual([{ ...newer, at: 8 * hour }, question]);
    const third = { current: 'q-3', waits: true };
    const lost = host({ 'q-1': third, 'q-2': third });
    const last = await pass([question, newer], [post()], 8 * hour, lost.live);
    expect(last.sent.map((request) => request.body)).toMatchObject([
      { metadata: { event_payload: { op: 'remind:q-2:0' } } },
    ]);
  });

  test('posts and drops nothing while the host cannot tell, and goes on at the next pass', async () => {
    const cannot: LiveQuestions = async () =>
      err(problem(errors, 'error_slack_unavailable', { operation: 'questions' }));
    const failed = await pass([question], [], 9 * hour, cannot);
    expect([failed.sent, failed.asks, failed.version]).toEqual([[], [question], 1]);
    expect(
      (await pass([question], [post()], 9 * hour, host({ 'q-1': waits }).live)).sent,
    ).toHaveLength(1);
  });

  test('keeps an ask that arrived while the host was asked, and drops the closed one', async () => {
    const fresh = { ...question, id: 'q-9', at: 8 * hour };
    const raced = await racing([question], [question, fresh], {});
    expect([raced.sent, raced.asks]).toEqual([[], [fresh]]);
  });

  test('posts nothing for a question another listener reminded while the host was asked', async () => {
    const claimed = { ...question, at: 8 * hour };
    const raced = await racing([question], [claimed], { 'q-1': waits });
    expect([raced.sent, raced.asks]).toEqual([[], [claimed]]);
  });

  test('leaves approvals as they were and never asks the host about them', async () => {
    const approval = { thread, kind: 'approval', id: 'deploy-7:3', people: [], at: 0 };
    const { live, calls } = host({});
    const done = await pass([approval], [post()], 8 * hour, live);
    expect([done.sent.length, done.asks]).toEqual([1, [{ ...approval, at: 8 * hour }]]);
    expect(calls).toEqual([]);
  });

  test('judges an approval that shares the id of a question by itself', async () => {
    const approval = { ...question, kind: 'approval' };
    const shut = await pass([question, approval], [post()], 8 * hour, host({}).live);
    expect([shut.sent.length, shut.asks]).toEqual([1, [{ ...approval, at: 8 * hour }]]);
    const both = await pass(
      [approval, question],
      [post(), post()],
      8 * hour,
      host({ 'q-1': waits }).live,
    );
    expect(both.sent).toHaveLength(2);
  });

  test('leaves an earlier ask alone once the one its question names now is kept, even one that arrived while the host was asked', async () => {
    const newer = { ...question, id: 'q-2', at: 8 * hour };
    const current = { current: 'q-2', waits: true };
    const raced = await racing([question], [question, newer], { 'q-1': current, 'q-2': current });
    expect([raced.sent, raced.asks]).toEqual([[], [question, newer]]);
  });
});

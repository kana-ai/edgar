import { describe, expect, test } from 'bun:test';
import { Secret, type Notice, type NoticeDelivery } from '@edgar/core';
import { slackNotifier } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'xoxb-test-token-never-logged';
const options = { requests: 'C0123456789', questions: 'C0QUESTION1' };
const thread = 'C0QUESTION1:1795701157.992089';
const ready: Notice = {
  kind: 'pulls_ready',
  card: undefined,
  change: undefined,
  summary: 'Stop the crash',
  source: undefined,
  behalf: undefined,
  pulls: [],
  risk: undefined,
};

/**
 * Builds a message as conversations.history lists it.
 * @param ts Its timestamp.
 * @param facts Who posted it and the operation its metadata carries, if any.
 * @returns The message.
 */
function message(
  ts: string,
  facts: { readonly user: string; readonly bot?: string; readonly op?: string },
) {
  return {
    type: 'message',
    text: 'hello',
    ts,
    user: facts.user,
    ...(facts.bot === undefined ? {} : { bot_id: facts.bot }),
    ...(facts.op === undefined
      ? {}
      : { metadata: { event_type: 'edgar_notice', event_payload: { op: facts.op } } }),
  };
}

/**
 * Builds one page of messages.
 * @param messages The messages.
 * @param cursor The next page's cursor, if any.
 * @returns The answer.
 */
function page(messages: readonly object[], cursor = ''): Response {
  return answer(200, {
    ok: true,
    messages,
    has_more: cursor !== '',
    response_metadata: { next_cursor: cursor },
  });
}

/**
 * Looks for a notice's post through a notifier answered by the given responses.
 * @param notice The notice.
 * @param answers The fetcher's answers, in order.
 * @returns The result, what was sent and the notifier, to look again.
 */
async function find(notice: Notice, answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const notifier = slackNotifier({
    options,
    environment: { SLACK_BOT_TOKEN: new Secret(token) },
    fetch: fake.fetch,
  });
  const delivery: NoticeDelivery = { operationId: 'op-1', notice };
  const result = await notifier.find(delivery, new AbortController().signal);
  return { result, sent: fake.sent, notifier, delivery };
}

const own = { user: 'U0BOT00001', bot: 'B0BOT00001' };
const other = { user: 'U0OTHER001', bot: 'B0OTHER001' };

describe('find', () => {
  test('finds a health notice at once under its operation id, reading nothing from Slack', async () => {
    const health: Notice = { kind: 'health', state: 'daily', summary: 'In the last 24 hours.' };
    const { result, sent } = await find(health, []);
    expect(result).toEqual({ ok: true, value: { thread: 'op-1' } });
    expect(sent).toEqual([]);
  });

  test('finds its own post carrying the operation, reading history with all metadata', async () => {
    const messages = [
      message('1795794472.000001', { ...other, op: 'op-1' }),
      message('1795794471.929239', { ...own, op: 'op-1' }),
    ];
    const { result, sent } = await find(ready, [await fixture('identity'), page(messages)]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent.map((request) => request.url)).toEqual([
      'https://slack.com/api/auth.test',
      'https://slack.com/api/conversations.history?channel=C0123456789&limit=200&include_all_metadata=true',
    ]);
  });

  test("ignores another bot's post with the same operation, a person's, and its own with another operation", async () => {
    const messages = [
      message('1795794473.000001', { ...other, op: 'op-1' }),
      message('1795794472.000001', { user: own.user, op: 'op-1' }),
      message('1795794471.000001', { ...own, op: 'op-2' }),
      message('1795794470.000001', { ...own }),
    ];
    const { result } = await find(ready, [await fixture('identity'), page(messages)]);
    expect(result).toEqual({ ok: true, value: 'absent' });
  });

  test('reads further pages by cursor, and asks who it is only once per mount', async () => {
    const first = page([message('1795794473.000001', { ...other, op: 'op-1' })], 'next-1');
    const second = page([message('1795794471.929239', { ...own, op: 'op-1' })]);
    const again = page([]);
    const { result, sent, notifier, delivery } = await find(ready, [
      await fixture('identity'),
      first,
      second,
      again,
    ]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent[2]?.url).toEndWith('&cursor=next-1');
    expect(await notifier.find(delivery, new AbortController().signal)).toEqual({
      ok: true,
      value: 'absent',
    });
    expect(sent.filter((request) => request.url.endsWith('auth.test'))).toHaveLength(1);
  });

  test("reads an update's replies and answers with the question's thread", async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
    const replies = page([
      message('1795701157.992089', { ...own, op: 'op-0' }),
      message('1795709999.000001', { ...own, op: 'op-1' }),
    ]);
    const { result, sent } = await find(update, [await fixture('identity'), replies]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[1]?.url).toBe(
      'https://slack.com/api/conversations.replies?channel=C0QUESTION1&ts=1795701157.992089&limit=200&include_all_metadata=true',
    );
  });

  test("finds a retried review done among its announcement's replies, answering with that thread", async () => {
    const done: Notice = {
      kind: 'review_done',
      card: undefined,
      summary: 'Performed the requested review and fixes.',
      behalf: undefined,
      pulls: [],
      risk: undefined,
      thread: 'C0123456789:1795794471.929239',
    };
    const replies = page([message('1795809999.000001', { ...own, op: 'op-1' })]);
    const { result, sent } = await find(done, [await fixture('identity'), replies]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent[1]?.url).toBe(
      'https://slack.com/api/conversations.replies?channel=C0123456789&ts=1795794471.929239&limit=200&include_all_metadata=true',
    );
  });

  test('stops after five pages and says it could not read everything back', async () => {
    const pages = Array.from({ length: 5 }, (_, index) => page([], `next-${index}`));
    const { result, sent } = await find(ready, [await fixture('identity'), ...pages]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_readback_incomplete' } });
    expect(sent).toHaveLength(6);
  });

  test('returns a failed identity or history read as it is, never the token', async () => {
    const unknown = await find(ready, [await fixture('errors/auth')]);
    const limited = await find(ready, [
      await fixture('identity'),
      await fixture('errors/ratelimited'),
    ]);
    expect([unknown.result, limited.result]).toMatchObject([
      { ok: false, error: { code: 'error_slack_unauthenticated' } },
      { ok: false, error: { code: 'error_slack_rate_limited', retry: 'temporary' } },
    ]);
    expect(JSON.stringify([unknown.result, limited.result])).not.toContain(token);
  });

  test('reads an identity without a bot as a bad answer', async () => {
    const { result } = await find(ready, [answer(200, { ok: true, user_id: 'U0BOT00001' })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_bad_answer' } });
  });
});

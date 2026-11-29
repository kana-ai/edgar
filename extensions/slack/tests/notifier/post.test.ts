import { describe, expect, test } from 'bun:test';
import { Secret, type Notice, type NoticeDelivery } from '@edgar/core';
import { slackNotifier } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'xoxb-test-token-never-logged';
const options = { requests: 'C0123456789', questions: 'C0QUESTION1' };
const thread = 'C0QUESTION1:1795701157.992089';

/**
 * Posts one notice through a notifier answered by the given responses.
 * @param notice The notice.
 * @param answers The fetcher's answers, in order.
 * @param mountOptions The mount's channels.
 * @returns The result and what was sent.
 */
async function post(
  notice: Notice,
  answers: readonly (Response | Error)[],
  mountOptions: { readonly requests?: string; readonly questions?: string } = options,
) {
  const fake = replay(answers);
  const notifier = slackNotifier({
    options: mountOptions,
    environment: { SLACK_BOT_TOKEN: new Secret(token) },
    fetch: fake.fetch,
  });
  const delivery: NoticeDelivery = { operationId: 'op-1', notice };
  const result = await notifier.post(delivery, new AbortController().signal);
  return { result, sent: fake.sent };
}

const ready: Notice = {
  kind: 'pulls_ready',
  card: undefined,
  change: 'bug_fix',
  summary: 'Stop the crash',
  source: undefined,
  behalf: { name: 'Ada Lovelace', email: 'ada@example.com' },
  pulls: [],
  risk: undefined,
};

describe('post', () => {
  test('posts an announcement to the requests channel with its operation, unfurling nothing', async () => {
    const { result, sent } = await post(ready, [await fixture('lookup'), await fixture('posted')]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent.map((request) => request.url)).toEqual([
      'https://slack.com/api/users.lookupByEmail?email=ada%40example.com',
      'https://slack.com/api/chat.postMessage',
    ]);
    expect(sent[1]?.body).toEqual({
      channel: 'C0123456789',
      text: '_On behalf of <@U0ADA00001>:_\nBug-fix: Stop the crash',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  test('names whoever asked in bold when the lookup finds nobody or fails', async () => {
    const missed = await post(ready, [await fixture('nobody'), await fixture('posted')]);
    const failed = await post(ready, [new TypeError('network down'), await fixture('posted')]);
    const refused = await post(ready, [await fixture('errors/scope'), await fixture('posted')]);
    for (const { sent } of [missed, failed, refused]) {
      expect(sent[1]?.body).toMatchObject({
        text: '_On behalf of *Ada Lovelace*:_\nBug-fix: Stop the crash',
      });
    }
  });

  test('posts a card only a person can resolve to the questions channel', async () => {
    const declined: Notice = {
      kind: 'declined',
      card: { id: 'ENG-2', url: undefined, title: 'Justify the merge', source: undefined },
      reason: 'Add a justification for the merged pull request.',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(declined, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-2 - Justify the merge\n*Needs a person, not code.*\n>Add a justification for the merged pull request.',
    });
  });

  test('puts a question to the questions channel', async () => {
    const question: Notice = {
      kind: 'question',
      card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
      question: 'May it?',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(question, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-1 - Fix it\n*Requires a human:* May it?',
    });
  });

  test("replies to an update under the question, and returns the question's thread", async () => {
    const update: Notice = { kind: 'question_update', thread, update: { kind: 'moved_on' } };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { result, sent } = await post(update, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toEqual({
      channel: 'C0QUESTION1',
      text: 'The card was moved on. Picking it back up.',
      thread_ts: '1795701157.992089',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  test('asks again under the question, mentioning whoever answered', async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: {
        kind: 'asked_again',
        question: 'Still?',
        by: { name: 'Ada', email: 'ada@example.com' },
      },
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { sent } = await post(update, [await fixture('lookup'), posted]);
    expect(sent[1]?.body).toMatchObject({
      text: '*Requires a human again* (<@U0ADA00001>): Still?',
    });
  });

  test.each([
    ['nobody answered before', undefined, []],
    ['Slack knows nobody at the address', { name: 'Ada', email: 'ada@example.com' }, ['nobody']],
    ['whoever answered has no address', { name: 'Ada', email: undefined }, []],
  ])(
    'posts nothing when asking again and %s, as a typed nothing to post',
    async (_case, by, fixtures) => {
      const update: Notice = {
        kind: 'question_update',
        thread,
        update: { kind: 'asked_again', question: 'Still?', by },
      };
      const answers = await Promise.all(fixtures.map((name) => fixture(name)));
      const { result, sent } = await post(update, answers);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_slack_nobody_to_ask', progress: 'not_sent', retry: 'permanent' },
      });
      expect(sent.filter((request) => request.url.endsWith('chat.postMessage'))).toHaveLength(0);
    },
  );

  test.each([
    'C0QUESTION1',
    'C0QUESTION1:1795701157',
    'X0QUESTION1:1795701157.992089',
    `${thread}:x`,
  ])('refuses the update thread %s before sending anything', async (bad) => {
    const update: Notice = { kind: 'question_update', thread: bad, update: { kind: 'moved_on' } };
    const { result, sent } = await post(update, []);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_thread_invalid', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('looks up at most twenty of the people an ask names', async () => {
    const people = Array.from({ length: 25 }, (_unused, index) => ({
      name: `Person ${index}`,
      email: `person${index}@example.com`,
    }));
    const notice: Notice = {
      kind: 'ask',
      card: { id: 'ENG-1', url: undefined, title: 'Fix it', source: undefined },
      question: 'Which way?',
      ask: { kind: 'approval', approvalId: 'deploy-7', version: 3 },
      people,
      thread,
    };
    const lookups = await Promise.all(Array.from({ length: 20 }, () => fixture('lookup')));
    const { result, sent } = await post(notice, [...lookups, await fixture('posted')]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent).toHaveLength(21);
  });

  test('refuses a notice for a channel the mount does not name', async () => {
    const { result, sent } = await post(ready, [], { questions: 'C0QUESTION1' });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_channel_unset', progress: 'not_sent' },
    });
    expect(sent).toHaveLength(0);
  });

  test('reports a timeout after sending as sent without answer, so the caller looks first', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const { result } = await post({ ...ready, behalf: undefined }, [timeout]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_unavailable',
        progress: 'sent_without_answer',
        retry: 'permanent',
      },
    });
  });

  test('reports a 429 as a temporary refusal', async () => {
    const { result } = await post({ ...ready, behalf: undefined }, [
      await fixture('errors/ratelimited'),
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_rate_limited', retry: 'temporary' },
    });
  });

  test('reports an answer without a channel and timestamp as a bad answer', async () => {
    const { result } = await post({ ...ready, behalf: undefined }, [answer(200, { ok: true })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_bad_answer' } });
  });

  test('keeps the token out of every failure', async () => {
    const failures = await Promise.all([
      post({ ...ready, behalf: undefined }, [await fixture('errors/auth')]),
      post({ ...ready, behalf: undefined }, [new TypeError(`boom ${'x'}`)]),
      post({ ...ready, behalf: undefined }, [await fixture('errors/unknown')]),
      post({ ...ready, behalf: undefined }, [answer(503, null)]),
      post(ready, [], {}),
    ]);
    for (const { result } of failures) {
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(token);
    }
  });
});

import { describe, expect, test } from 'bun:test';
import {
  Secret,
  type Notice,
  type NoticeCard,
  type NoticeContext,
  type NoticeDelivery,
  type NoticePull,
} from '@edgar/core';
import { z } from 'zod';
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
  test('never posts a health notice, and answers with its operation id so a retry never posts it either', async () => {
    const health: Notice = { kind: 'health', state: 'budget', summary: 'A run spent its budget.' };
    const { result, sent } = await post(health, []);
    expect(result).toEqual({ ok: true, value: { thread: 'op-1' } });
    expect(sent).toEqual([]);
  });

  test('posts an announcement to the requests channel with its operation, unfurling nothing', async () => {
    const { result, sent } = await post(ready, [await fixture('lookup'), await fixture('posted')]);
    expect(result).toEqual({ ok: true, value: { thread: 'C0123456789:1795794471.929239' } });
    expect(sent.map((request) => request.url)).toEqual([
      'https://slack.com/api/users.lookupByEmail?email=ada%40example.com',
      'https://slack.com/api/chat.postMessage',
    ]);
    expect(sent[1]?.body).toEqual({
      channel: 'C0123456789',
      text: '_On behalf of <@U0ADA00001>:_\nBug-fix: Stop the crash\nEDGAR',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  test('names whoever asked in bold when Slack knows nobody at the address or refuses the lookup for good', async () => {
    const missed = await post(ready, [await fixture('nobody'), await fixture('posted')]);
    const refused = await post(ready, [await fixture('errors/scope'), await fixture('posted')]);
    for (const { sent } of [missed, refused]) {
      expect(sent[1]?.body).toMatchObject({
        text: '_On behalf of *Ada Lovelace*:_\nBug-fix: Stop the crash\nEDGAR',
      });
    }
  });

  test.each([
    ['the network fails', new TypeError('network down'), 'error_slack_unavailable'],
    ['Slack rate limits it', 'errors/ratelimited', 'error_slack_rate_limited'],
  ])(
    'posts nothing and fails for now when the lookup of whoever asked fails because %s',
    async (_case, failure, code) => {
      const first = typeof failure === 'string' ? await fixture(failure) : failure;
      const { result, sent } = await post(ready, [first, await fixture('posted')]);
      expect(result).toMatchObject({ ok: false, error: { code, retry: 'temporary' } });
      expect(sent).toHaveLength(1);
    },
  );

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
      text: 'ENG-2 - Justify the merge\n*Needs a person, not code.*\n>Add a justification for the merged pull request.\nEDGAR',
    });
  });

  test("posts how a run that never posted ended to the questions channel, with its card's key and the card comment's sentence", async () => {
    const ended: Notice = {
      kind: 'ended',
      card: { id: 'ENG-3', url: undefined, title: 'Fix the login', source: undefined },
      text: 'I stopped: the run ran out of time. Retry the run from its page.',
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795701157.992089' });
    const { result, sent } = await post(ended, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toMatchObject({
      channel: 'C0QUESTION1',
      text: 'ENG-3 - Fix the login\nI stopped: the run ran out of time. Retry the run from its page.\nEDGAR',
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
      text: 'ENG-1 - Fix it\n*Requires a human:* May it?\nEDGAR',
    });
  });

  test("replies to an update under the question, and returns the question's thread", async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { result, sent } = await post(update, [posted]);
    expect(result).toEqual({ ok: true, value: { thread } });
    expect(sent[0]?.body).toEqual({
      channel: 'C0QUESTION1',
      text: 'No longer needed. Now cancelled.\nEDGAR',
      thread_ts: '1795701157.992089',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-1' } },
    });
  });

  test.each([
    ['answered', 'It was taken by <@U0ADA00001>.\nEDGAR'],
    ['taken', 'It was taken by <@U0ADA00001>.\nEDGAR'],
  ] as const)(
    'tags the person when the question was %s, looked up by address',
    async (kind, text) => {
      const update: Notice = {
        kind: 'question_update',
        thread,
        update: { kind, by: { name: 'Ada', email: 'ada@example.com' } },
      };
      const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
      const { sent } = await post(update, [await fixture('lookup'), posted]);
      expect(sent[0]?.url).toEndWith('users.lookupByEmail?email=ada%40example.com');
      expect(sent[1]?.body).toMatchObject({ text });
    },
  );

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
      text: '*Requires a human again* (<@U0ADA00001>): Still?\nEDGAR',
    });
  });

  test('fails for now, instead of finding nobody to ask, when the lookup of whoever answered fails', async () => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: {
        kind: 'asked_again',
        question: 'Still?',
        by: { name: 'Ada', email: 'ada@example.com' },
      },
    };
    const { result, sent } = await post(update, [await fixture('errors/internal')]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_unavailable', retry: 'temporary' },
    });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['Slack knows nobody at the address', { name: 'Ada', email: 'ada@example.com' }, ['nobody']],
    ['whoever answered has no address', { name: 'Ada', email: undefined }, []],
  ])('asks again naming whoever answered by name when %s', async (_case, by, fixtures) => {
    const update: Notice = {
      kind: 'question_update',
      thread,
      update: { kind: 'asked_again', question: 'Still?', by },
    };
    const answers = await Promise.all([...fixtures, 'posted'].map((name) => fixture(name)));
    const { result, sent } = await post(update, answers);
    expect(result.ok).toBe(true);
    const posted = sent.filter((request) => request.url.endsWith('chat.postMessage'));
    expect(posted).toMatchObject([
      {
        body: {
          text: '*Requires a human again* (Ada): Still?\nEDGAR',
          thread_ts: '1795701157.992089',
        },
      },
    ]);
  });

  test.each([['nobody answered before', undefined, []]])(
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
    const update: Notice = {
      kind: 'question_update',
      thread: bad,
      update: { kind: 'ended', outcome: 'cancelled' },
    };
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

/**
 * Reads the text a post sent.
 * @param body The request body.
 * @returns Its text.
 */
function textOf(body: unknown): string {
  return z.object({ text: z.string() }).parse(body).text;
}

describe('every post ends with who wrote it, the open pull requests and the run', () => {
  const run = 'https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412';
  const card: NoticeCard = {
    id: 'ENG-412',
    url: 'https://tracker.example.com/issue/ENG-412',
    title: 'Export fails',
    source: undefined,
  };
  const pull: NoticePull = {
    repository: 'acme/web',
    number: 13,
    url: 'https://github.com/acme/web/pull/13',
    title: 'Stop the crash',
  };
  const context: NoticeContext = { run, pulls: [pull] };
  const announced = {
    card,
    summary: 'Stop the crash',
    behalf: undefined,
    pulls: [pull],
    risk: undefined,
  };
  const notices: readonly (readonly [string, Notice, string])[] = [
    [
      'pulls ready (A7)',
      { kind: 'pulls_ready', change: 'bug_fix', source: undefined, ...announced, context },
      `EDGAR · <${run}|Run>`,
    ],
    ['review done', { kind: 'review_done', ...announced, context }, `EDGAR · <${run}|Run>`],
    [
      'a question (Q1)',
      { kind: 'question', card, question: 'May it?', context },
      `EDGAR · <${run}|Run>`,
    ],
    [
      'a card only a person can resolve',
      { kind: 'declined', card, reason: 'Justify the merge.', context },
      `EDGAR · <${pull.url}|acme/web#13> · <${run}|Run>`,
    ],
    [
      'an ask',
      {
        kind: 'ask',
        card,
        question: 'Which way?',
        ask: { kind: 'approval', approvalId: 'deploy-7', version: 3 },
        people: [],
        thread: undefined,
        context,
      },
      `EDGAR · <${run}|Run>`,
    ],
  ];

  test.each(notices)(
    '%s names the ticket, every open pull request and the run once each',
    async (_case, notice, line) => {
      const { sent } = await post(notice, [await fixture('posted')]);
      const text = textOf(sent[0]?.body);
      expect(text.split('\n').at(-1)).toBe(line);
      for (const url of [card.url ?? '', pull.url, run]) expect(text.split(url).length - 1).toBe(1);
      expect(text).toContain(`<${card.url ?? ''}|ENG-412>`);
    },
  );

  test.each([
    ['answered (Q4)', { kind: 'answered', by: { name: 'Ada', email: undefined } }],
    ['ended', { kind: 'ended', outcome: 'closed' }],
  ] as const)('a thread reply when %s carries the line too', async (_case, update) => {
    const notice: Notice = { kind: 'question_update', thread, update, context };
    const posted = answer(200, { ok: true, channel: 'C0QUESTION1', ts: '1795709999.000001' });
    const { sent } = await post(notice, [posted]);
    expect(textOf(sent[0]?.body).split('\n').at(-1)).toBe(
      `EDGAR · <${pull.url}|acme/web#13> · <${run}|Run>`,
    );
  });

  test('a question shows its open pull request as a bullet, and links where to answer', async () => {
    const notice: Notice = {
      kind: 'question',
      card,
      question: "Should I stop? Reply on the card, or answer in EDGAR's web app.",
      context,
    };
    const { sent } = await post(notice, [await fixture('posted')]);
    expect(textOf(sent[0]?.body)).toBe(
      [
        '<https://tracker.example.com/issue/ENG-412|ENG-412> - Export fails',
        `*Requires a human:* Should I stop? Reply on the card, or <${run}|answer in EDGAR's web app>.`,
        `• <${pull.url}|acme/web#13>`,
        `EDGAR · <${run}|Run>`,
      ].join('\n'),
    );
  });
});

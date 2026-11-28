import { describe, expect, test } from 'bun:test';
import { FetchRefused, Secret } from '@edgar/core';
import { maximumBytes, slack, slackApi } from '../../src/client/api';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'xoxb-test-token-never-logged';

/**
 * Sends one Slack call through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param write True to send chat.postMessage with a JSON body, false for a read with a query.
 * @returns The result and what was sent.
 */
async function call(answers: readonly (Response | Error)[], write = false) {
  const fake = replay(answers);
  const result = await slack(
    {
      fetch: fake.fetch,
      token: new Secret(token),
      method: write ? 'chat.postMessage' : 'conversations.history',
      ...(write
        ? { body: { channel: 'C0123456789', text: 'hi' } }
        : { query: { channel: 'C0123456789', limit: '200' } }),
      target: 'C0123456789',
    },
    new AbortController().signal,
  );
  return { result, sent: fake.sent };
}

describe('slack', () => {
  test('reads with a GET to the method, the bearer token in a header, a timeout and no redirects', async () => {
    const { result, sent } = await call([await fixture('identity')]);
    expect(result).toMatchObject({ ok: true, value: { ok: true, user_id: 'U0BOT00001' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: `${slackApi}/conversations.history?channel=C0123456789&limit=200`,
      init: { method: 'GET', redirect: 'manual' },
      body: undefined,
    });
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(sent[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
    expect(slackApi).toBe('https://slack.com/api');
  });

  test('writes with a JSON POST', async () => {
    const { sent } = await call([await fixture('posted')], true);
    expect(sent[0]).toMatchObject({
      url: `${slackApi}/chat.postMessage`,
      init: { method: 'POST', redirect: 'manual' },
      body: { channel: 'C0123456789', text: 'hi' },
    });
    expect(sent[0]?.headers.get('content-type')).toBe('application/json; charset=utf-8');
  });

  test.each([
    [false, 'temporary'],
    [true, 'permanent'],
  ] as const)(
    'maps a lost answer (write %p) to unavailable, sent without answer: %s',
    async (write, retry) => {
      const timeout = new DOMException('The operation timed out.', 'TimeoutError');
      const { result } = await call([timeout], write);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_slack_unavailable', progress: 'sent_without_answer', retry },
      });
      expect(JSON.stringify(result)).not.toContain(token);
    },
  );

  test('maps a body read cut off after the post was sent to sent without answer', async () => {
    const cut = new ReadableStream({
      pull: (controller) => controller.error(new DOMException('timed out', 'TimeoutError')),
    });
    const { result } = await call([new Response(cut, { status: 200 })], true);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_unavailable',
        progress: 'sent_without_answer',
        retry: 'permanent',
      },
    });
  });

  test('maps a fetch the host refused to a permanent, unsent refusal', async () => {
    const refused = new FetchRefused(
      'fetch refused: https://example.com is not a declared https host',
    );
    const { result } = await call([refused]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_fetch_refused', retry: 'permanent', progress: 'not_sent' },
    });
  });

  test('refuses a body over the size cap', async () => {
    const { result } = await call([new Response('x'.repeat(maximumBytes + 1), { status: 200 })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_slack_bad_answer' } });
  });

  test.each([
    ['not JSON', new Response('<html>', { status: 200 })],
    ['JSON without ok', answer(200, { channel: 'C0123456789' })],
  ])('maps a 200 body that is %s to a bad answer', async (_case, response) => {
    const { result } = await call([response]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_bad_answer', progress: 'bad_answer' },
    });
  });

  test('sends nothing for an aborted signal', async () => {
    const fake = replay([]);
    const controller = new AbortController();
    controller.abort();
    const result = await slack(
      { fetch: fake.fetch, token: new Secret(token), method: 'auth.test', target: undefined },
      controller.signal,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_slack_unavailable', progress: 'not_sent' },
    });
    expect(fake.sent).toHaveLength(0);
  });
});

import { describe, expect, test } from 'bun:test';
import { FetchRefused, Secret } from '@edgar/core';
import { mailSend, maximumBytes, sendgrid } from '../../src/client/api';
import { answer, replay } from '../fixtures/replay';

const key = 'SG.test-key-never-logged';

/**
 * Sends one mail through a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The result and what was sent.
 */
async function call(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const result = await sendgrid(
    {
      fetch: fake.fetch,
      key: new Secret(key),
      body: { subject: 'hi' },
      target: 'team@example.com',
    },
    new AbortController().signal,
  );
  return { result, sent: fake.sent };
}

describe('sendgrid', () => {
  test('posts the JSON body to mail send with the bearer key, a timeout and no redirects', async () => {
    const { result, sent } = await call([answer(202, null)]);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: mailSend,
      init: { method: 'POST', redirect: 'manual' },
      body: { subject: 'hi' },
    });
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(sent[0]?.headers.get('authorization')).toBe(`Bearer ${key}`);
    expect(sent[0]?.headers.get('content-type')).toBe('application/json');
    expect(mailSend).toBe('https://api.sendgrid.com/v3/mail/send');
  });

  test('maps a lost answer to unavailable, maybe sent, permanent, without the key', async () => {
    const { result } = await call([new DOMException('The operation timed out.', 'TimeoutError')]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_email_unavailable',
        progress: 'sent_without_answer',
        retry: 'permanent',
      },
    });
    expect(JSON.stringify(result)).not.toContain(key);
  });

  test('maps a fetch the host refused to a permanent, unsent refusal', async () => {
    const refused = new FetchRefused(
      'fetch refused: https://example.com is not a declared https host',
    );
    const { result } = await call([refused]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_email_fetch_refused', retry: 'permanent', progress: 'not_sent' },
    });
  });

  test('refuses an error body over the size cap', async () => {
    const { result } = await call([new Response('x'.repeat(maximumBytes + 1), { status: 400 })]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_email_bad_answer', progress: 'bad_answer' },
    });
  });

  test('sends nothing for an aborted signal', async () => {
    const fake = replay([]);
    const controller = new AbortController();
    controller.abort();
    const result = await sendgrid(
      { fetch: fake.fetch, key: new Secret(key), body: {}, target: undefined },
      controller.signal,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_email_unavailable', progress: 'not_sent' },
    });
    expect(fake.sent).toHaveLength(0);
  });
});

import { describe, expect, test } from 'bun:test';
import { Secret, type Notice } from '@edgar/core';
import { slackNotifier } from '../../src/notifier/port';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Sends one person's notice through a notifier answered by the given responses.
 * @param notice The notice.
 * @param slackUser The person's linked Slack account, if any.
 * @param answers The fetcher's answers, in order.
 * @returns The result and what was sent.
 */
async function sendTo(notice: Notice, slackUser: string | undefined, answers: readonly Response[]) {
  const fake = replay(answers);
  const notifier = slackNotifier({
    options: { requests: 'C0123456789' },
    environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test-token') },
    fetch: fake.fetch,
  });
  const result = await notifier.personal?.send(
    { operationId: 'op-7', notice },
    { slackUser, email: 'ada@example.com' },
    signal,
  );
  return { result, sent: fake.sent };
}

const daily: Notice = { kind: 'health', state: 'daily', summary: 'Two runs finished today.' };

describe('a direct message', () => {
  test("goes to the person's own Slack account with the notice's sentences and its operation", async () => {
    const { result, sent } = await sendTo(daily, 'U0ADA00001', [
      answer(200, { ok: true, channel: 'D0ADA00001', ts: '1795794471.929239' }),
    ]);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent.map((request) => request.url)).toEqual(['https://slack.com/api/chat.postMessage']);
    expect(sent[0]?.body).toEqual({
      channel: 'U0ADA00001',
      text: 'Two runs finished today.',
      unfurl_links: false,
      unfurl_media: false,
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'op-7' } },
    });
  });

  test('is not sent to a person who linked no Slack account', async () => {
    const { result, sent } = await sendTo(daily, undefined, []);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent).toEqual([]);
  });

  test("fails with Slack's code when Slack refuses it", async () => {
    const { result } = await sendTo(daily, 'U0ADA00001', [
      answer(200, { ok: false, error: 'channel_not_found' }),
    ]);
    expect(result).toMatchObject({ ok: false, error: { vendorCode: 'channel_not_found' } });
  });
});

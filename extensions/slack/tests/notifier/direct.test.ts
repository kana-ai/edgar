import { describe, expect, test } from 'bun:test';
import { Secret, type Notice } from '@edgar/core';
import { slackNotifier } from '../../src/notifier/port';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Sends one person's notice through a notifier answered by the given responses.
 * @param notice The notice.
 * @param chatUser The person's linked Slack account, if any.
 * @param answers The fetcher's answers, in order.
 * @returns The result and what was sent.
 */
async function sendTo(notice: Notice, chatUser: string | undefined, answers: readonly Response[]) {
  const fake = replay(answers);
  const notifier = slackNotifier({
    options: { requests: 'C0123456789', questions: 'C0QUESTION1' },
    environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test-token') },
    fetch: fake.fetch,
  });
  const result = await notifier.personal?.send(
    { operationId: 'op-7', notice },
    { chatUser, email: 'ada@example.com' },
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

  test('goes to the account their address finds when they linked no Slack account', async () => {
    const { result, sent } = await sendTo(daily, undefined, [
      await fixture('lookup'),
      answer(200, { ok: true, channel: 'D0ADA00001', ts: '1795794471.929239' }),
    ]);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent.map((request) => request.url)).toEqual([
      'https://slack.com/api/users.lookupByEmail?email=ada%40example.com',
      'https://slack.com/api/chat.postMessage',
    ]);
    expect(sent[1]?.body).toMatchObject({ channel: 'U0ADA00001' });
  });

  test('is not sent to a person Slack knows by neither a linked account nor their address', async () => {
    const { result, sent } = await sendTo(daily, undefined, [await fixture('nobody')]);
    expect(result).toEqual({ ok: true, value: undefined });
    expect(sent).toHaveLength(1);
  });

  test('mentions whoever a pull request is on behalf of by the account they linked, looking nobody up', async () => {
    const ready: Notice = {
      kind: 'pulls_ready',
      card: undefined,
      change: 'bug_fix',
      summary: 'Stop the crash',
      source: undefined,
      behalf: { name: 'Grace', email: 'grace@example.com', chatUser: 'U0GRACE001' },
      pulls: [],
      risk: undefined,
    };
    const { sent } = await sendTo(ready, 'U0ADA00001', [
      answer(200, { ok: true, channel: 'D0ADA00001', ts: '1795794471.929239' }),
    ]);
    expect(sent.map((request) => request.url)).toEqual(['https://slack.com/api/chat.postMessage']);
    expect(sent[0]?.body).toMatchObject({
      text: '_On behalf of <@U0GRACE001>:_\nBug-fix: Stop the crash',
    });
  });

  test("fails with Slack's code when Slack refuses it", async () => {
    const { result } = await sendTo(daily, 'U0ADA00001', [
      answer(200, { ok: false, error: 'channel_not_found' }),
    ]);
    expect(result).toMatchObject({ ok: false, error: { vendorCode: 'channel_not_found' } });
  });
});

describe('a notice posted to one person', () => {
  const asked: Notice = {
    kind: 'question',
    card: { id: 'ENG-2', url: undefined, title: 'Fix the login', source: undefined },
    question: 'Should the old sessions stay valid?',
  };
  const to = { chatUser: 'U0ADA00001', email: 'ada@example.com' };

  /**
   * Builds a notifier answered by the given responses.
   * @param answers The fetcher's answers, in order.
   * @returns The notifier and what was sent.
   */
  function notifierOf(answers: readonly Response[]) {
    const fake = replay(answers);
    const notifier = slackNotifier({
      options: { requests: 'C0REQUESTS1', questions: 'C0QUESTION1' },
      environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test-token') },
      fetch: fake.fetch,
    });
    return { notifier, sent: fake.sent };
  }

  test('goes to them instead of the channel, and opens the thread its buttons and updates use', async () => {
    const { notifier, sent } = notifierOf([
      answer(200, { ok: true, channel: 'D0ADA00001', ts: '1795794471.929239' }),
      answer(200, { ok: true, channel: 'D0ADA00001', ts: '1795794472.929239' }),
    ]);
    const posted = await notifier.post({ operationId: 'op-8', notice: asked, to }, signal);
    expect(posted).toEqual({ ok: true, value: { thread: 'D0ADA00001:1795794471.929239' } });
    const ended: Notice = {
      kind: 'question_update',
      thread: 'D0ADA00001:1795794471.929239',
      update: { kind: 'ended', outcome: 'closed' },
    };
    await notifier.post({ operationId: 'op-9', notice: ended }, signal);
    expect(sent.map((request) => request.body)).toMatchObject([
      { channel: 'U0ADA00001' },
      { channel: 'D0ADA00001', thread_ts: '1795794471.929239' },
    ]);
  });

  test('is known by its thread, which a channel thread is not', () => {
    const { notifier } = notifierOf([]);
    expect(notifier.personal?.holds?.('D0ADA00001:1795794471.929239')).toBe(true);
    expect(notifier.personal?.holds?.('C0QUESTION1:1795794471.929239')).toBe(false);
  });

  test('reads no channel back for a retry, since it was never posted in one', async () => {
    const { notifier, sent } = notifierOf([]);
    expect(await notifier.find({ operationId: 'op-8', notice: asked, to }, signal)).toEqual({
      ok: true,
      value: 'absent',
    });
    expect(sent).toEqual([]);
  });
});

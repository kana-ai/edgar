import { describe, expect, test } from 'bun:test';
import { ok, Secret } from '@edgar/core';
import { replied, reply } from '../../src/channel/reply';
import { replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const people = {
  mention: async () => ok(undefined),
  own: async () => ok({ userId: 'U0EDGAR0001', botId: 'B0EDGAR0001' }),
};

/**
 * Builds a reply in a thread's read-back.
 * @param facts Who posted it and the operation it carries.
 * @param facts.user The posting user.
 * @param facts.operationId The operation in its metadata, if any.
 * @returns The message.
 */
function posted(facts: { readonly user: string; readonly operationId?: string }) {
  return {
    ts: '1795701158.000100',
    user: facts.user,
    bot_id: facts.user === 'U0EDGAR0001' ? 'B0EDGAR0001' : undefined,
    ...(facts.operationId === undefined
      ? {}
      : { metadata: { event_type: 'edgar_notice', event_payload: { op: facts.operationId } } }),
  };
}

describe('reply', () => {
  test('posts plain text under the thread, unfurling nothing', async () => {
    const fake = replay([
      Response.json({ ok: true, channel: 'C0ASKS00001', ts: '1795701158.000100' }),
    ]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const sent = await reply(access, 'C0ASKS00001:1795701157.992089', 'On it.', signal);
    expect(sent).toEqual({ ok: true, value: undefined });
    expect(fake.sent[0]?.body).toEqual({
      channel: 'C0ASKS00001',
      text: 'On it.',
      thread_ts: '1795701157.992089',
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  test('escapes what it posts, so no broadcast, mention or disguised link reaches Slack, and a bare link still reads', async () => {
    const fake = replay([Response.json({ ok: true })]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const link =
      'Continue in EDGAR: https://edgar.example.com/chat?thread=0195f0a0-0000-7000-8000-0000000000d1';
    const text = `<!channel> <!here> <@U0ATTACK01> read <https://x|Docs> & more\n\n${link}`;
    await reply(access, 'C0ASKS00001:1795701157.992089', text, signal);
    expect(fake.sent[0]?.body).toMatchObject({
      text: `&lt;!channel&gt; &lt;!here&gt; &lt;@U0ATTACK01&gt; read &lt;https://x|Docs&gt; &amp; more\n\n${link}`,
    });
  });

  test('posts under a direct message too', async () => {
    const fake = replay([Response.json({ ok: true })]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const sent = await reply(access, 'D0DIRECT001:1795710001.000200', 'On it.', signal);
    expect(sent).toEqual({ ok: true, value: undefined });
    expect(fake.sent[0]?.body).toMatchObject({ channel: 'D0DIRECT001' });
  });

  test('refuses a thread that does not read, sending nothing', async () => {
    const fake = replay([]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const sent = await reply(access, 'not-a-thread', 'On it.', signal);
    expect(sent.ok === false ? sent.error.code : undefined).toBe('error_slack_thread_invalid');
    expect(fake.sent).toHaveLength(0);
  });

  test('carries the operation it is given in the post metadata, as a notice does', async () => {
    const fake = replay([Response.json({ ok: true })]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    await reply(access, 'C0ASKS00001:1795701157.992089', 'On it.', signal, 'ask:7');
    expect(fake.sent[0]?.body).toMatchObject({
      metadata: { event_type: 'edgar_notice', event_payload: { op: 'ask:7' } },
    });
  });
});

describe('replied', () => {
  test('finds its own reply carrying the operation in the thread', async () => {
    const fake = replay([
      Response.json({
        ok: true,
        messages: [
          posted({ user: 'U0PERSON001' }),
          posted({ user: 'U0EDGAR0001', operationId: 'ask:7' }),
        ],
      }),
    ]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const found = await replied(access, people, 'C0ASKS00001:1795701157.992089', 'ask:7', signal);
    expect(found).toEqual({ ok: true, value: true });
    expect(fake.sent[0]?.url).toContain('conversations.replies');
    expect(fake.sent[0]?.url).toContain('ts=1795701157.992089');
  });

  test('reads a reply of another operation, or one a person wrote with the same metadata, as absent', async () => {
    const fake = replay([
      Response.json({
        ok: true,
        messages: [
          posted({ user: 'U0EDGAR0001', operationId: 'ask:8' }),
          posted({ user: 'U0PERSON001', operationId: 'ask:7' }),
        ],
      }),
    ]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const found = await replied(access, people, 'C0ASKS00001:1795701157.992089', 'ask:7', signal);
    expect(found).toEqual({ ok: true, value: false });
  });

  test('refuses a thread that does not read, reading nothing', async () => {
    const fake = replay([]);
    const access = { environment: { SLACK_BOT_TOKEN: new Secret('xoxb-test') }, fetch: fake.fetch };
    const found = await replied(access, people, 'not-a-thread', 'ask:7', signal);
    expect(found.ok === false ? found.error.code : undefined).toBe('error_slack_thread_invalid');
    expect(fake.sent).toHaveLength(0);
  });
});

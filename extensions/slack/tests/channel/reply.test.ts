import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { reply } from '../../src/channel/reply';
import { replay } from '../fixtures/replay';

const signal = new AbortController().signal;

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
});

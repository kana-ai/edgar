import { describe, expect, test } from 'bun:test';
import { slack } from '../src/index';

describe('slack extension', () => {
  const { options, environment, hosts } = slack.definition;

  test('takes channel ids only, both optional, and nothing else', () => {
    expect(options.safeParse(undefined).success).toBe(true);
    expect(options.safeParse({ requests: 'C0123456789', questions: 'G0123456789' }).success).toBe(
      true,
    );
    expect(options.safeParse({ requests: '#requests' }).success).toBe(false);
    expect(options.safeParse({ requests: 'C0123' }).success).toBe(false);
    expect(options.safeParse({ channel: 'C0123456789' }).success).toBe(false);
  });

  test('needs a bot token and calls slack.com only', () => {
    expect(environment.safeParse({ SLACK_BOT_TOKEN: 'xoxb-1-2-abc' }).success).toBe(true);
    expect(environment.safeParse({ SLACK_BOT_TOKEN: 'xoxp-1-2-abc' }).success).toBe(false);
    expect(environment.safeParse({ SLACK_BOT_TOKEN: `xoxb-${'a'.repeat(300)}` }).success).toBe(
      false,
    );
    expect(hosts).toEqual(['slack.com', '*.slack.com']);
  });

  test('keeps the bot token as a secret that prints hidden', () => {
    const parsed = environment.safeParse({ SLACK_BOT_TOKEN: 'xoxb-1-2-abc' });
    expect(JSON.stringify(parsed.data)).toBe('{"SLACK_BOT_TOKEN":"[secret]"}');
  });

  test('mounts a notifier', () => {
    const mount = slack({ requests: 'C0123456789' });
    const built = mount.notifier?.({
      environment: { SLACK_BOT_TOKEN: 'xoxb-1' },
      fetch: async () => new Response(null),
    });
    expect(built).toMatchObject({ ok: true });
  });
});

import { describe, expect, test } from 'bun:test';
import { slack } from '../src/index';

describe('slack extension', () => {
  const { options, environment, hosts } = slack.definition;

  test('takes channel ids only, both required, since the notifier posts to both, and nothing else', () => {
    expect(options.safeParse(undefined).success).toBe(false);
    expect(options.safeParse({ requests: 'C0123456789' }).success).toBe(false);
    expect(options.safeParse({ questions: 'C0123456789' }).success).toBe(false);
    expect(options.safeParse({ requests: 'C0123456789', questions: 'G0123456789' }).success).toBe(
      true,
    );
    expect(options.safeParse({ requests: '#requests', questions: 'C0123456789' }).success).toBe(
      false,
    );
    expect(options.safeParse({ requests: 'C0123', questions: 'C0123456789' }).success).toBe(false);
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

  test('listens on a channel only with its app token, an empty one counting as unset', () => {
    const mount = slack({ requests: 'C0REQUESTS1', questions: 'C0123456789' });
    const build = (environment: Record<string, string>) =>
      mount.channel?.({ environment, fetch: async () => new Response(null) });
    expect(build({ SLACK_BOT_TOKEN: 'xoxb-1' })).toEqual({ ok: true, value: undefined });
    expect(build({ SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: '' })).toEqual({
      ok: true,
      value: undefined,
    });
    const heard = build({ SLACK_BOT_TOKEN: 'xoxb-1', SLACK_APP_TOKEN: 'xapp-1' });
    expect(heard?.ok === true && heard.value !== undefined).toBe(true);
  });

  test('mounts a notifier', () => {
    const mount = slack({ requests: 'C0123456789', questions: 'C0QUESTION1' });
    const built = mount.notifier?.({
      environment: { SLACK_BOT_TOKEN: 'xoxb-1' },
      fetch: async () => new Response(null),
    });
    expect(built).toMatchObject({ ok: true });
  });
});

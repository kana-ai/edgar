import type { LoadedExtension } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { checkReplies } from '../../src/checks/replies';

const slack: LoadedExtension = {
  mountId: 'team-chat',
  name: 'slack',
  version: '0.1.0',
  options: {},
  variables: ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'],
};

describe('checkReplies', () => {
  test('says nothing without a Slack mount', () => {
    expect(checkReplies([], { SLACK_APP_TOKEN: 'xapp-1' })).toEqual([]);
  });

  test('says Slack replies are on when the app token is set', () => {
    expect(checkReplies([slack], { SLACK_APP_TOKEN: 'xapp-1' })).toEqual([
      {
        name: 'slack replies',
        status: 'pass',
        detail: 'on: a worker listens for answers in Slack',
        mount: 'team-chat',
      },
    ]);
  });

  test.each([[{}], [{ SLACK_APP_TOKEN: '' }]])(
    'warns that replies are off with %p',
    (environment) => {
      expect(checkReplies([slack], environment)).toEqual([
        {
          name: 'slack replies',
          status: 'warn',
          detail:
            'Slack replies are off: SLACK_APP_TOKEN is not set, so Edgar cannot hear answers in Slack.',
          fix: 'Create an app-level token with connections:write and set SLACK_APP_TOKEN to it (it starts with xapp-).',
          code: 'error_slack_replies_off',
          mount: 'team-chat',
        },
      ]);
    },
  );
});

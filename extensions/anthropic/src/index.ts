import { defineProvider } from '@edgar/runtime';
import { messagesBody } from './request/body';
import { judge } from './request/judge';
import { host, outgoing, probe } from './request/sign';
import { foldUsage } from './usage/fold';
import { limits } from './usage/limits';

export { foldUsage } from './usage/fold';

/** Anthropic's Messages API, which Claude runtimes call through the proxy with an API key or a Claude subscription token. */
export const anthropic = defineProvider({
  id: 'anthropic',
  host,
  prefix: '/anthropic',
  base: '/anthropic',
  name: 'Anthropic',
  labels: { api_key: 'Anthropic API key', subscription: 'Claude subscription' },
  aliases: new Map([
    ['opus', 'claude-opus-5-5'],
    ['sonnet', 'claude-sonnet-5-5'],
    ['fable', 'claude-fable-5-2'],
    ['haiku', 'claude-haiku-5-5'],
  ]),
  variables: {
    baseUrl: 'ANTHROPIC_BASE_URL',
    apiKey: 'ANTHROPIC_API_KEY',
    subscriptions: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKENS'],
  },
  usage: foldUsage,
  calls: new Map([
    ['/v1/messages', { body: messagesBody, metered: true }],
    ['/v1/messages/count_tokens', { body: messagesBody, metered: false }],
  ]),
  outgoing,
  probe,
  limits,
  judge,
});

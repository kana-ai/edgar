import { defineProvider } from '@edgar/runtime';
import { foldUsage } from './usage/fold';

export { foldUsage } from './usage/fold';

/** Anthropic's Messages API, which Claude runtimes call through the proxy with an API key or a Claude subscription token. */
export const anthropic = defineProvider({
  id: 'anthropic',
  host: 'api.anthropic.com',
  prefix: '/anthropic',
  base: '/anthropic',
  variables: {
    baseUrl: 'ANTHROPIC_BASE_URL',
    apiKey: 'ANTHROPIC_API_KEY',
    subscriptions: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKENS'],
  },
  usage: foldUsage,
});

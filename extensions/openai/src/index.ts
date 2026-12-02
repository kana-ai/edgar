import { defineProvider } from '@edgar/runtime';
import { foldUsage } from './usage/fold';

export { foldUsage } from './usage/fold';

/** OpenAI's Responses API, which OpenAI runtimes call through the proxy with an API key or a member's ChatGPT login. */
export const openai = defineProvider({
  id: 'openai',
  host: 'api.openai.com',
  prefix: '/openai',
  base: '/openai/v1',
  variables: { baseUrl: 'OPENAI_BASE_URL', apiKey: 'OPENAI_API_KEY', subscriptions: [] },
  usage: foldUsage,
});

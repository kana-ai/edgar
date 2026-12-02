import { defineProvider } from '@edgar/runtime';
import { embedder } from './embedding/embedder';
import { responsesBody } from './request/body';
import { host, outgoing, probe } from './request/sign';
import { foldUsage } from './usage/fold';
import { limits } from './usage/limits';
import { logins } from './login/renew';

export { foldUsage } from './usage/fold';

/** OpenAI's Responses API, which OpenAI runtimes call through the proxy with an API key or a member's ChatGPT login, which it reads and renews. */
export const openai = defineProvider({
  id: 'openai',
  host,
  prefix: '/openai',
  base: '/openai/v1',
  name: 'OpenAI',
  labels: { api_key: 'OpenAI API key', subscription: 'ChatGPT login' },
  variables: { baseUrl: 'OPENAI_BASE_URL', apiKey: 'OPENAI_API_KEY', subscriptions: [] },
  usage: foldUsage,
  calls: new Map([['/v1/responses', { body: responsesBody, metered: true }]]),
  outgoing,
  probe,
  limits,
  logins,
  embedder,
});

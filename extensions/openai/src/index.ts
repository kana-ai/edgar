import { defineProvider } from '@edgar/runtime';
import { responsesBody } from './request/body';
import { host, outgoing, probe } from './request/sign';
import { foldUsage } from './usage/fold';
import { limits } from './usage/limits';

export { foldUsage } from './usage/fold';

/** OpenAI's Responses API, which OpenAI runtimes call through the proxy with an API key or a member's ChatGPT login. */
export const openai = defineProvider({
  id: 'openai',
  host,
  prefix: '/openai',
  base: '/openai/v1',
  variables: { baseUrl: 'OPENAI_BASE_URL', apiKey: 'OPENAI_API_KEY', subscriptions: [] },
  usage: foldUsage,
  calls: new Map([['/v1/responses', { body: responsesBody, metered: true }]]),
  outgoing,
  probe,
  limits,
});

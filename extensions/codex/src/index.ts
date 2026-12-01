import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { codexAdapter } from './adapter/session';

export { codexAdapter, codexRuntime, type CodexOptions } from './adapter/session';

/** Codex: agent sessions and reviews on a member's ChatGPT plan, or an OpenAI API key. */
export const codex = defineExtension({
  name: 'codex',
  title: 'Codex',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ OPENAI_API_KEY: secret }),
  runtime: codexAdapter,
});

import { defineExtension } from '@edgar/core';
import { claudeVariables } from '@edgar/extension-claude-code';
import { z } from 'zod';
import { claudeSdkAdapter } from './adapter/session';

export {
  claudeSdkAdapter,
  claudeSdkRuntime,
  type ClaudeSdkOptions,
  type Query,
} from './adapter/session';

/** Claude Agent SDK: agent sessions driven in process, with the same guard as Claude Code. */
export const claudeSdk = defineExtension({
  name: 'claude-sdk',
  title: 'Claude SDK',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: claudeVariables,
  runtime: claudeSdkAdapter,
});

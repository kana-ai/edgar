import { defineExtension, secret } from '@edgar/core';
import { z } from 'zod';
import { claudeCodeAdapter } from './adapter/session';

export { blockingExit, hookOutput, hookRequest } from './admission/hook';
export { editsCheckout, permissionOutput, refusedEdit } from './admission/notes';
export { claudeToolsFor, guardToolOf, toolServersFor } from './admission/tools';
export { readClaudeMessage } from './adapter/events';
export { claudeCodeFailure } from './adapter/mapping';
export {
  claudeCodeAdapter,
  claudeCodeRuntime,
  shellToolOf,
  type ClaudeCodeOptions,
} from './adapter/session';

/** The variables a Claude runtime signs in with: a subscription token, a list of them separated by commas or newlines, or an API key; at least one of them. */
export const claudeVariables = z
  .object({
    CLAUDE_CODE_OAUTH_TOKEN: secret.optional(),
    CLAUDE_CODE_OAUTH_TOKENS: secret.optional(),
    ANTHROPIC_API_KEY: secret.optional(),
  })
  .refine(
    (variables) =>
      variables.CLAUDE_CODE_OAUTH_TOKEN !== undefined ||
      variables.CLAUDE_CODE_OAUTH_TOKENS !== undefined ||
      variables.ANTHROPIC_API_KEY !== undefined,
    {
      message:
        'set CLAUDE_CODE_OAUTH_TOKEN or CLAUDE_CODE_OAUTH_TOKENS (subscription) or ANTHROPIC_API_KEY',
    },
  );

/** Claude Code: agent sessions signed in with a subscription token or an API key. */
export const claudeCode = defineExtension({
  name: 'claude-code',
  title: 'Claude Code',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: claudeVariables,
  runtime: claudeCodeAdapter,
});

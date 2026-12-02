import type { ProviderError } from '@edgar/core';
import { classifyText, proxyRows, type TextRow } from '@edgar/runtime';

/** The oldest Claude Code version the adapter is tested against. */
export const minimumVersion = '2.1.332';

/** Claude Code's failure texts and what each means; the CLI prints no code, so rows match its text. */
const claudeCodeTable: readonly TextRow[] = [
  ...proxyRows,
  {
    pattern: /invalid api key|authentication_error|oauth token has expired|please run \/login/i,
    code: 'error_runtime_unauthenticated',
    retry: 'permanent',
    progress: 'refused',
  },
  {
    pattern: /rate_limit_error|api error: 429|usage limit reached/i,
    code: 'error_runtime_rate_limited',
    retry: 'temporary',
    progress: 'refused',
  },
  {
    pattern: /overloaded_error|api error: 529/i,
    code: 'error_runtime_overloaded',
    retry: 'temporary',
    progress: 'refused',
  },
  {
    pattern: /safeguards flagged this message|blocked by content filtering policy/i,
    code: 'error_runtime_refused',
    retry: 'permanent',
    progress: 'refused',
  },
  {
    pattern: /prompt is too long|context window|context_length_exceeded/i,
    code: 'error_runtime_context_too_long',
    retry: 'permanent',
    progress: 'refused',
  },
];

/**
 * Classifies a Claude Code failure text.
 * @param text The result text or stderr.
 * @returns The provider error.
 */
export function claudeCodeFailure(text: string): ProviderError {
  return classifyText('claude-code', 'turn', claudeCodeTable, text);
}

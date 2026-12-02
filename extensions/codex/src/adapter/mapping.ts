import type { ProviderError } from '@edgar/core';
import { classifyText, proxyRows, type TextRow } from '@edgar/runtime';

/** The oldest Codex CLI version the adapter is tested against. */
export const minimumVersion = '0.172.0';

/** Codex's failure texts and what each means; the CLI prints no code, so rows match its text. */
const codexTable: readonly TextRow[] = [
  ...proxyRows,
  {
    pattern: /401 unauthorized|invalid_api_key|incorrect api key/i,
    code: 'error_runtime_unauthenticated',
    retry: 'permanent',
    progress: 'refused',
  },
  {
    pattern: /429 too many requests|rate_limit_exceeded|rate limit reached/i,
    code: 'error_runtime_rate_limited',
    retry: 'temporary',
    progress: 'refused',
  },
  {
    pattern:
      /server_is_overloaded|503 service unavailable|model is overloaded|model is at capacity/i,
    code: 'error_runtime_overloaded',
    retry: 'temporary',
    progress: 'refused',
  },
  {
    pattern: /flagged as potentially violating our usage policy|"code":\s*"invalid_prompt"/i,
    code: 'error_runtime_refused',
    retry: 'permanent',
    progress: 'refused',
  },
  {
    pattern: /context_length_exceeded|exceeds the context window/i,
    code: 'error_runtime_context_too_long',
    retry: 'permanent',
    progress: 'refused',
  },
  {
    pattern: /failed to initialize in-process app-server client/i,
    code: 'error_runtime_setup_failed',
    retry: 'permanent',
    progress: 'not_sent',
  },
];

/**
 * Classifies a Codex failure text.
 * @param text The error message or stderr.
 * @returns The provider error.
 */
export function codexFailure(text: string): ProviderError {
  return classifyText('codex', 'turn', codexTable, text);
}

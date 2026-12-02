import type { Usage } from '@edgar/runtime';
import { UsageEvent } from './events';

/**
 * Reads a Responses completed event or whole response into the usage: its input counts without the cached and written part, which are counted on their own, and the usage is complete.
 * @param usage The usage counted so far.
 * @param payload The event or answer, parsed from JSON.
 * @returns The usage, unchanged when the payload carries none.
 */
export function foldUsage(usage: Usage, payload: unknown): Usage {
  const event = UsageEvent.safeParse(payload);
  if (!event.success) return usage;
  const response = 'response' in event.data ? event.data.response : event.data;
  const cached = response.usage.input_tokens_details?.cached_tokens ?? 0;
  const written = response.usage.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    model: response.model,
    inputTokens: Math.max(0, response.usage.input_tokens - cached - written),
    outputTokens: response.usage.output_tokens,
    cacheReadTokens: cached,
    cacheWriteTokens: written,
    complete: true,
  };
}

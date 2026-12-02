import type { Usage } from '@edgar/runtime';
import { UsageEvent } from './events';

/**
 * Reads one Messages event or answer into the usage so far: the start names the model and the first counts, each delta updates the counts, and a whole message gives them all; the usage is complete once a delta or a whole message is read.
 * @param usage The usage counted so far.
 * @param payload The event or answer, parsed from JSON.
 * @returns The usage, unchanged when the payload carries none.
 */
export function foldUsage(usage: Usage, payload: unknown): Usage {
  const event = UsageEvent.safeParse(payload);
  if (!event.success) return usage;
  const data = event.data;
  const fields = data.type === 'message_start' ? data.message.usage : data.usage;
  const model =
    data.type === 'message_delta'
      ? usage.model
      : data.type === 'message'
        ? data.model
        : data.message.model;
  return {
    model,
    inputTokens: fields.input_tokens ?? usage.inputTokens,
    outputTokens: fields.output_tokens ?? usage.outputTokens,
    cacheReadTokens: fields.cache_read_input_tokens ?? usage.cacheReadTokens,
    cacheWriteTokens: fields.cache_creation_input_tokens ?? usage.cacheWriteTokens,
    complete: usage.complete || data.type !== 'message_start',
  };
}

import { z } from 'zod';
import type { UsageFold } from '../../src/port/provider';

/** The token counts a captured stream event carries. */
const counts = z.object({ input_tokens: z.int().optional(), output_tokens: z.int().optional() });

/** A captured stream event: the start names the model and the first counts, a delta updates them. */
const StreamEvent = z.object({
  type: z.string(),
  message: z.object({ model: z.string(), usage: counts }).optional(),
  usage: counts.optional(),
});

/** The usage fold the proxy tests meter the captured stream with, as a provider gives the proxy its own. */
export const streamFold: UsageFold = (usage, payload) => {
  const event = StreamEvent.safeParse(payload);
  if (!event.success) return usage;
  const fields = event.data.message?.usage ?? event.data.usage;
  if (fields === undefined) return usage;
  return {
    ...usage,
    model: event.data.message?.model ?? usage.model,
    inputTokens: fields.input_tokens ?? usage.inputTokens,
    outputTokens: fields.output_tokens ?? usage.outputTokens,
    complete: usage.complete || event.data.type === 'message_delta',
  };
};
